from __future__ import annotations

import base64
import json
import re
from datetime import datetime
from typing import Any
from uuid import UUID

from app.core.errors import HttpError
from app.core.metrics import OUTBOX_DEPTH
from app.db.pool import get_pool, transaction
from app.services.llm.client import provider_status

AI_NOTICE = (
    "This feedback was written by AI and can contain mistakes. "
    "Please check facts at their original source."
)

_UUID_RE = re.compile(r"^[0-9a-f-]{36}$", re.IGNORECASE)


def _validate_uuid(value: str, label: str = "room id") -> str:
    try:
        return str(UUID(value))
    except ValueError as exc:
        raise HttpError(400, f"Invalid {label}") from exc


def _parse_json(val: Any, fallback: Any) -> Any:
    if val is None:
        return fallback
    if isinstance(val, (list, dict)):
        return val
    if isinstance(val, str):
        try:
            return json.loads(val)
        except json.JSONDecodeError:
            return fallback
    return fallback


def _iso(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, datetime):
        return val.isoformat()
    return str(val)


def encode_cursor(timestamp_text: str, row_id: str) -> str:
    raw = json.dumps({"t": timestamp_text, "id": row_id}).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        padded = cursor + "=" * ((4 - len(cursor) % 4) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        t = payload.get("t")
        row_id = payload.get("id")
        if isinstance(t, str) and isinstance(row_id, str) and _UUID_RE.match(row_id):
            datetime.fromisoformat(t.replace("Z", "+00:00"))
            return t, row_id
    except Exception:
        pass
    raise HttpError(400, "Invalid cursor")


def _status_of(row: Any) -> str:
    call_status = row["call_status"]
    if call_status in ("WAITING", "ACTIVE"):
        return "call_in_progress"
    if call_status == "ENDED":
        return "no_analysis"
    if row["ai_status"] == "FAILED":
        return "failed"
    if row["ai_status"] == "COMPLETED":
        return "completed"
    return "processing" if row["outbox_status"] == "PROCESSING" else "pending"


def _room_view(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "mode": row["mode"],
        "isRated": bool(row["is_rated"]),
        "durationMinutes": int(row["duration_minutes"]),
        "topic": row["topic"],
        "matchedTopic": (
            {"title": row["matched_title"], "category": row["matched_category"]}
            if row["matched_title"]
            else None
        ),
        "callStatus": row["call_status"],
        "endedAt": _iso(row["ended_at"]),
    }


async def _assert_participant(room_id: str, user_id: str) -> None:
    pool = get_pool()
    exists = await pool.fetchval(
        "SELECT 1 FROM room_participants WHERE room_id = $1::uuid AND user_id = $2::uuid LIMIT 1",
        room_id,
        user_id,
    )
    if not exists:
        raise HttpError(404, "Report not found")


async def _load_room(room_id: str):
    pool = get_pool()
    row = await pool.fetchrow(
        "SELECT r.id::text, r.mode, r.is_rated, r.duration_minutes, r.topic, r.call_status, "
        "r.ended_at, r.ai_status, r.ai_error_message, "
        "t.title AS matched_title, t.category AS matched_category, o.status AS outbox_status "
        "FROM rooms r "
        "LEFT JOIN topics t ON t.id = r.matched_topic_id "
        "LEFT JOIN ai_outbox o ON o.room_id = r.id "
        "WHERE r.id = $1::uuid",
        room_id,
    )
    if row is None:
        raise HttpError(404, "Report not found")
    return row


async def load_mcqs(room_id: str, user_id: str, answers: bool) -> list[dict[str, Any]]:
    pool = get_pool()
    rows = await pool.fetch(
        "SELECT id::text, user_id::text, question, options_json, correct_index, explanation, "
        "grounded_segment_index FROM room_mcqs "
        "WHERE room_id = $1::uuid AND (user_id IS NULL OR user_id = $2::uuid) "
        "ORDER BY (user_id IS NOT NULL), created_at, id",
        room_id,
        user_id,
    )
    out: list[dict[str, Any]] = []
    for m in rows:
        item: dict[str, Any] = {
            "id": m["id"],
            "scope": "personal" if m["user_id"] else "shared",
            "question": m["question"],
            "options": _parse_json(m["options_json"], []),
            "segmentIndex": m["grounded_segment_index"],
        }
        if answers:
            item["correctIndex"] = int(m["correct_index"])
            item["explanation"] = m["explanation"]
        out.append(item)
    return out


async def get_mcqs(room_id: str, user_id: str, answers: bool) -> dict[str, Any]:
    rid = _validate_uuid(room_id)
    await _assert_participant(rid, user_id)
    row = await _load_room(rid)
    st = _status_of(row)
    mcqs = await load_mcqs(rid, user_id, answers) if st == "completed" else []
    return {"status": st, "aiGenerated": True, "notice": AI_NOTICE, "mcqs": mcqs}


async def get_report(room_id: str, user_id: str) -> dict[str, Any]:
    rid = _validate_uuid(room_id)
    await _assert_participant(rid, user_id)
    row = await _load_room(rid)
    st = _status_of(row)
    base = {"room": _room_view(row), "aiGenerated": True, "notice": AI_NOTICE}

    if st == "failed":
        return {"status": st, "error": row["ai_error_message"], **base}
    if st != "completed":
        return {"status": st, **base}

    pool = get_pool()
    report = await pool.fetchrow(
        "SELECT summary, overall_feedback, insufficient_speech, provider, model, created_at "
        "FROM room_ai_reports WHERE room_id = $1::uuid",
        rid,
    )
    if report is None:
        return {"status": "pending", **base}

    insufficient = bool(report["insufficient_speech"])
    parts = await pool.fetch(
        "SELECT DISTINCT ON (rp.user_id) rp.user_id::text, u.display_name, rp.elo_before, rp.elo_after, "
        "f.overall_score, f.communication_score, f.domain_score, "
        "f.strengths_json, f.improvements_json, f.grounded_quotes_json "
        "FROM room_participants rp "
        "JOIN users u ON u.id = rp.user_id "
        "LEFT JOIN user_room_feedback f ON f.room_id = rp.room_id AND f.user_id = rp.user_id "
        "WHERE rp.room_id = $1::uuid ORDER BY rp.user_id, rp.joined_at",
        rid,
    )

    def _delta(p: Any) -> int | None:
        return None if p["elo_after"] is None else int(p["elo_after"]) - int(p["elo_before"])

    mine = next((p for p in parts if p["user_id"] == user_id), None)
    you = (
        None
        if (insufficient or mine is None or mine["overall_score"] is None)
        else {
            "communicationScore": int(mine["communication_score"]),
            "domainScore": int(mine["domain_score"]),
            "overallScore": int(mine["overall_score"]),
            "strengths": _parse_json(mine["strengths_json"], []),
            "improvements": _parse_json(mine["improvements_json"], []),
            "groundedQuotes": _parse_json(mine["grounded_quotes_json"], []),
            "eloBefore": int(mine["elo_before"]),
            "eloAfter": int(mine["elo_after"]) if mine["elo_after"] is not None else None,
            "eloDelta": _delta(mine),
        }
    )

    return {
        "status": "insufficient_speech" if insufficient else "completed",
        **base,
        "eloApplied": bool(row["is_rated"]) and not insufficient,
        "report": {
            "summary": report["summary"],
            "overallFeedback": report["overall_feedback"],
            "insufficientSpeech": insufficient,
            "generatedBy": {"provider": report["provider"], "model": report["model"]},
            "generatedAt": _iso(report["created_at"]),
        },
        "you": you,
        "participants": [
            {
                "userId": p["user_id"],
                "displayName": p["display_name"],
                "overallScore": int(p["overall_score"]) if p["overall_score"] is not None else None,
                "eloBefore": int(p["elo_before"]),
                "eloAfter": int(p["elo_after"]) if p["elo_after"] is not None else None,
                "eloDelta": _delta(p),
            }
            for p in parts
        ],
        "mcqs": [] if insufficient else await load_mcqs(rid, user_id, True),
    }


async def retry_failed_report(room_id: str, user_id: str) -> dict[str, Any]:
    """Re-queues a DEAD/FAILED room job so the outbox relay & AI worker pick it up again."""
    rid = _validate_uuid(room_id)
    await _assert_participant(rid, user_id)
    async with transaction() as conn:
        room = await conn.fetchrow(
            "SELECT call_status, ai_status FROM rooms WHERE id = $1::uuid FOR UPDATE",
            rid,
        )
        if room is None:
            raise HttpError(404, "Report not found")
        if room["call_status"] != "COMPLETED":
            raise HttpError(409, "Only completed calls can be re-analyzed")
        if room["ai_status"] == "COMPLETED":
            return {"requeued": False, "status": "completed"}

        updated = await conn.fetchrow(
            "UPDATE ai_outbox SET status = 'PENDING', attempts = 0, next_run_at = NOW(), "
            "locked_at = NULL, locked_by = NULL, last_error = NULL "
            "WHERE room_id = $1::uuid AND status = 'DEAD' RETURNING id::text",
            rid,
        )
        if updated is None:
            raise HttpError(409, "This job is not in a failed state")
        await conn.execute(
            "UPDATE rooms SET ai_status = 'PENDING', ai_error_message = NULL WHERE id = $1::uuid",
            rid,
        )
    return {"requeued": True, "status": "pending"}


async def list_revision_notes(user_id: str, limit: int = 20, cursor: str | None = None) -> dict[str, Any]:
    cursor_pair = decode_cursor(cursor) if cursor else None
    pool = get_pool()
    rows = await pool.fetch(
        "SELECT n.id::text, n.room_id::text, n.title, n.markdown_notes, n.key_takeaways_json, "
        "n.created_at::text AS created_text, r.mode, r.is_rated, r.topic, f.overall_score "
        "FROM user_revision_notes n "
        "JOIN rooms r ON r.id = n.room_id "
        "LEFT JOIN user_room_feedback f ON f.room_id = n.room_id AND f.user_id = n.user_id "
        "WHERE n.user_id = $1::uuid "
        "AND ($2::text IS NULL OR (n.created_at, n.id) < ($2::timestamptz, $3::uuid)) "
        "ORDER BY n.created_at DESC, n.id DESC LIMIT $4",
        user_id,
        cursor_pair[0] if cursor_pair else None,
        cursor_pair[1] if cursor_pair else None,
        limit + 1,
    )
    has_more = len(rows) > limit
    page = rows[:limit]
    last = page[-1] if page else None

    mem = await pool.fetchrow(
        "SELECT recurring_weaknesses_json, improved_areas_json, mastered_topics_json, "
        "recent_focus_json, updated_at FROM user_ai_memory WHERE user_id = $1::uuid",
        user_id,
    )

    return {
        "aiGenerated": True,
        "notice": AI_NOTICE,
        "notes": [
            {
                "id": n["id"],
                "roomId": n["room_id"],
                "title": n["title"],
                "markdown": n["markdown_notes"],
                "keyTakeaways": _parse_json(n["key_takeaways_json"], []),
                "createdAt": n["created_text"],
                "room": {"mode": n["mode"], "isRated": bool(n["is_rated"]), "topic": n["topic"]},
                "overallScore": int(n["overall_score"]) if n["overall_score"] is not None else None,
            }
            for n in page
        ],
        "nextCursor": encode_cursor(last["created_text"], last["id"]) if (has_more and last) else None,
        "progress": (
            {
                "recurringWeaknesses": _parse_json(mem["recurring_weaknesses_json"], []),
                "improvedAreas": _parse_json(mem["improved_areas_json"], []),
                "masteredTopics": _parse_json(mem["mastered_topics_json"], []),
                "recentFocus": _parse_json(mem["recent_focus_json"], []),
                "updatedAt": _iso(mem["updated_at"]),
            }
            if mem
            else None
        ),
    }


async def list_call_history(user_id: str, limit: int = 20) -> dict[str, Any]:
    pool = get_pool()
    rows = await pool.fetch(
        "SELECT DISTINCT ON (r.id) r.id::text, r.mode, r.is_rated, r.duration_minutes, r.topic, "
        "r.call_status, r.ai_status, r.ai_error_message, r.created_at, r.ended_at, "
        "t.title AS matched_title, t.category AS matched_category, "
        "rp.elo_before, rp.elo_after, "
        "f.communication_score, f.domain_score, f.overall_score, "
        "o.status AS outbox_status, rep.insufficient_speech, "
        "(SELECT COUNT(*)::int FROM room_participants rp2 WHERE rp2.room_id = r.id) AS participant_count "
        "FROM room_participants rp "
        "JOIN rooms r ON r.id = rp.room_id "
        "LEFT JOIN topics t ON t.id = r.matched_topic_id "
        "LEFT JOIN user_room_feedback f ON f.room_id = r.id AND f.user_id = rp.user_id "
        "LEFT JOIN ai_outbox o ON o.room_id = r.id "
        "LEFT JOIN room_ai_reports rep ON rep.room_id = r.id "
        "WHERE rp.user_id = $1::uuid "
        "ORDER BY r.id, rp.joined_at ASC",
        user_id,
    )
    sorted_rows = sorted(
        rows,
        key=lambda r: r["ended_at"] or r["created_at"],
        reverse=True,
    )[:limit]

    calls = []
    for r in sorted_rows:
        st = _status_of(r)
        if st == "completed" and r["insufficient_speech"]:
            st = "insufficient_speech"
        elo_after = int(r["elo_after"]) if r["elo_after"] is not None else None
        elo_before = int(r["elo_before"])
        calls.append(
            {
                "roomId": r["id"],
                "mode": r["mode"],
                "isRated": bool(r["is_rated"]),
                "durationMinutes": int(r["duration_minutes"]),
                "topic": r["topic"],
                "matchedTopic": r["matched_title"],
                "category": r["matched_category"],
                "callStatus": r["call_status"],
                "reportStatus": st,
                "errorMessage": r["ai_error_message"],
                "participantCount": int(r["participant_count"]),
                "eloBefore": elo_before,
                "eloAfter": elo_after,
                "eloDelta": (elo_after - elo_before) if elo_after is not None else None,
                "communicationScore": int(r["communication_score"]) if r["communication_score"] is not None else None,
                "domainScore": int(r["domain_score"]) if r["domain_score"] is not None else None,
                "overallScore": int(r["overall_score"]) if r["overall_score"] is not None else None,
                "createdAt": _iso(r["created_at"]),
                "endedAt": _iso(r["ended_at"]),
            }
        )
    return {"calls": calls}


async def get_user_progress(user_id: str) -> dict[str, Any]:
    pool = get_pool()
    user = await pool.fetchrow(
        "SELECT id::text, display_name, elo_rating, total_rated_calls, created_at "
        "FROM users WHERE id = $1::uuid",
        user_id,
    )
    if user is None:
        raise HttpError(404, "User not found")

    trend_rows = await pool.fetch(
        "SELECT DISTINCT ON (r.id) r.id::text AS room_id, r.topic, r.mode, r.is_rated, "
        "COALESCE(r.ended_at, r.created_at) AS at, rp.elo_before, rp.elo_after, "
        "f.communication_score, f.domain_score, f.overall_score "
        "FROM room_participants rp "
        "JOIN rooms r ON r.id = rp.room_id "
        "LEFT JOIN user_room_feedback f ON f.room_id = r.id AND f.user_id = rp.user_id "
        "WHERE rp.user_id = $1::uuid AND r.call_status = 'COMPLETED' "
        "ORDER BY r.id, rp.joined_at ASC",
        user_id,
    )
    ordered = sorted(trend_rows, key=lambda r: r["at"])

    notes_count = await pool.fetchval(
        "SELECT COUNT(*)::int FROM user_revision_notes WHERE user_id = $1::uuid",
        user_id,
    )
    scored = [r for r in ordered if r["overall_score"] is not None]
    avg_comm = round(sum(int(r["communication_score"]) for r in scored) / len(scored)) if scored else None
    avg_domain = round(sum(int(r["domain_score"]) for r in scored) / len(scored)) if scored else None
    avg_overall = round(sum(int(r["overall_score"]) for r in scored) / len(scored)) if scored else None

    mem = await pool.fetchrow(
        "SELECT recurring_weaknesses_json, improved_areas_json, mastered_topics_json, "
        "recent_focus_json, updated_at FROM user_ai_memory WHERE user_id = $1::uuid",
        user_id,
    )

    return {
        "user": {
            "id": user["id"],
            "displayName": user["display_name"],
            "eloRating": int(user["elo_rating"]),
            "totalRatedCalls": int(user["total_rated_calls"]),
            "createdAt": _iso(user["created_at"]),
        },
        "stats": {
            "completedCalls": len(ordered),
            "analyzedCalls": len(scored),
            "notesCount": int(notes_count or 0),
            "avgCommunication": avg_comm,
            "avgDomain": avg_domain,
            "avgOverall": avg_overall,
        },
        "trend": [
            {
                "roomId": r["room_id"],
                "topic": r["topic"] or "Untitled session",
                "mode": r["mode"],
                "isRated": bool(r["is_rated"]),
                "date": _iso(r["at"]),
                "eloAfter": int(r["elo_after"]) if r["elo_after"] is not None else int(r["elo_before"]),
                "communicationScore": int(r["communication_score"]) if r["communication_score"] is not None else None,
                "domainScore": int(r["domain_score"]) if r["domain_score"] is not None else None,
                "overallScore": int(r["overall_score"]) if r["overall_score"] is not None else None,
            }
            for r in ordered[-30:]
        ],
        "progress": (
            {
                "recurringWeaknesses": _parse_json(mem["recurring_weaknesses_json"], []),
                "improvedAreas": _parse_json(mem["improved_areas_json"], []),
                "masteredTopics": _parse_json(mem["mastered_topics_json"], []),
                "recentFocus": _parse_json(mem["recent_focus_json"], []),
                "updatedAt": _iso(mem["updated_at"]),
            }
            if mem
            else None
        ),
    }


async def get_pipeline_ops_snapshot(user_id: str) -> dict[str, Any]:
    from app.core.config import get_settings

    settings = get_settings()
    pool = get_pool()

    counts_rows = await pool.fetch(
        "SELECT o.status, COUNT(DISTINCT o.id)::int AS cnt "
        "FROM ai_outbox o "
        "JOIN room_participants rp ON rp.room_id = o.room_id "
        "WHERE rp.user_id = $1::uuid "
        "GROUP BY o.status",
        user_id,
    )
    counts = {"PENDING": 0, "PUBLISHED": 0, "PROCESSING": 0, "COMPLETED": 0, "DEAD": 0}
    for row in counts_rows:
        st = row["status"]
        counts[st] = int(row["cnt"])
        OUTBOX_DEPTH.labels(status=st).set(int(row["cnt"]))

    recent_rows = await pool.fetch(
        "SELECT DISTINCT ON (o.id) o.id::text, o.room_id::text, r.topic, r.mode, o.status, "
        "o.attempts, o.max_attempts, o.last_error, o.locked_by, o.next_run_at, o.created_at, o.updated_at "
        "FROM ai_outbox o "
        "JOIN room_participants rp ON rp.room_id = o.room_id "
        "LEFT JOIN rooms r ON r.id = o.room_id "
        "WHERE rp.user_id = $1::uuid "
        "ORDER BY o.id, o.updated_at DESC",
        user_id,
    )
    recent_sorted = sorted(recent_rows, key=lambda r: r["updated_at"], reverse=True)[:20]

    totals_row = await pool.fetchrow(
        "SELECT "
        "(SELECT COUNT(DISTINCT rep.id)::int FROM room_ai_reports rep "
        "  JOIN room_participants rp ON rp.room_id = rep.room_id WHERE rp.user_id = $1::uuid) AS total_reports, "
        "(SELECT COUNT(DISTINCT rep.id)::int FROM room_ai_reports rep "
        "  JOIN room_participants rp ON rp.room_id = rep.room_id "
        "  WHERE rp.user_id = $1::uuid AND rep.insufficient_speech = TRUE) AS insufficient_reports, "
        "(SELECT COUNT(DISTINCT m.id)::int FROM room_mcqs m "
        "  JOIN room_participants rp ON rp.room_id = m.room_id "
        "  WHERE rp.user_id = $1::uuid AND (m.user_id IS NULL OR m.user_id = $1::uuid)) AS total_mcqs, "
        "(SELECT COUNT(*)::int FROM user_revision_notes WHERE user_id = $1::uuid) AS total_notes",
        user_id,
    )

    return {
        "counts": counts,
        "providers": provider_status(),
        "kafkaTopics": {
            "finalized": settings.kafka_topic_finalized,
            "dlq": settings.kafka_topic_dlq,
            "groupId": settings.kafka_group_id,
        },
        "recentJobs": [
            {
                "id": r["id"],
                "roomId": r["room_id"],
                "topic": r["topic"],
                "mode": r["mode"],
                "status": r["status"],
                "attempts": int(r["attempts"]),
                "maxAttempts": int(r["max_attempts"]),
                "lastError": r["last_error"],
                "lockedBy": r["locked_by"],
                "nextRunAt": _iso(r["next_run_at"]),
                "createdAt": _iso(r["created_at"]),
                "updatedAt": _iso(r["updated_at"]),
            }
            for r in recent_sorted
        ],
        "totals": {
            "reports": int(totals_row["total_reports"] or 0),
            "insufficientReports": int(totals_row["insufficient_reports"] or 0),
            "mcqs": int(totals_row["total_mcqs"] or 0),
            "notes": int(totals_row["total_notes"] or 0),
        },
    }

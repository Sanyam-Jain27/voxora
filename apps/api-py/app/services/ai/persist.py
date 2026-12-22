from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import asyncpg

from app.core.config import get_settings
from app.core.errors import PermanentError
from app.db.pool import transaction
from app.services.ai.pipeline import AnalyzeOutcome, PipelineResult
from app.services.elo import EloChange, EloPlayer, compute_elo


@dataclass
class SaveReport:
    applied: bool
    skipped_reason: str | None = None
    elo: list[EloChange] = field(default_factory=list)


def _j(val: Any) -> str:
    return json.dumps(val if val is not None else None)


async def _insert_report(
    conn: asyncpg.Connection, room_id: str, outcome: AnalyzeOutcome
) -> bool:
    settings = get_settings()
    if outcome.kind == "insufficient":
        provider = "none"
        model = "none"
        summary = f"Not enough speech to analyse this call: {outcome.reason}."
        feedback = f"{summary} Ratings were not changed."
        insufficient = True
        retries = 0
        raw: Any = {"insufficientReason": outcome.reason}
    else:
        assert outcome.result is not None
        r = outcome.result
        synth_run = next((u for u in reversed(r.usage) if u.get("agent") == "synth"), None)
        provider = (synth_run or {}).get("provider") or "unknown"
        model = (synth_run or {}).get("model") or "unknown"
        summary = r.room_summary
        feedback = r.overall_feedback
        insufficient = False
        retries = r.critic_retries
        raw = {
            "usage": r.usage,
            "remainingIssues": r.remaining_issues,
            "removedMcqs": r.removed_mcqs,
            "criticSkipped": r.critic_skipped,
            **r.raw,
        }

    row_id = await conn.fetchval(
        "INSERT INTO room_ai_reports (room_id, provider, model, prompt_version, summary, overall_feedback, "
        "insufficient_speech, critic_retries, raw_output_json) "
        "VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) "
        "ON CONFLICT (room_id) DO NOTHING RETURNING id",
        room_id,
        provider,
        model,
        settings.prompt_version,
        summary,
        feedback,
        insufficient,
        retries,
        _j(raw),
    )
    return row_id is not None


async def _save_user_material(
    conn: asyncpg.Connection, room_id: str, result: PipelineResult
) -> None:
    for u in result.users:
        quotes = [q.model_dump() for q in u.grounded_quotes]
        await conn.execute(
            "INSERT INTO user_room_feedback (room_id, user_id, communication_score, domain_score, overall_score, "
            "strengths_json, improvements_json, grounded_quotes_json) "
            "VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb) "
            "ON CONFLICT (room_id, user_id) DO UPDATE SET "
            "communication_score = EXCLUDED.communication_score, "
            "domain_score = EXCLUDED.domain_score, "
            "overall_score = EXCLUDED.overall_score, "
            "strengths_json = EXCLUDED.strengths_json, "
            "improvements_json = EXCLUDED.improvements_json, "
            "grounded_quotes_json = EXCLUDED.grounded_quotes_json",
            room_id,
            u.user_id,
            u.communication_score,
            u.domain_score,
            u.overall_score,
            _j(u.strengths),
            _j(u.improvements),
            _j(quotes),
        )

        await conn.execute(
            "INSERT INTO user_revision_notes (room_id, user_id, title, markdown_notes, key_takeaways_json) "
            "VALUES ($1::uuid, $2::uuid, $3, $4, $5::jsonb) "
            "ON CONFLICT (room_id, user_id) DO UPDATE SET "
            "title = EXCLUDED.title, "
            "markdown_notes = EXCLUDED.markdown_notes, "
            "key_takeaways_json = EXCLUDED.key_takeaways_json",
            room_id,
            u.user_id,
            u.revision_note.title,
            u.revision_note.markdown,
            _j(u.revision_note.keyTakeaways),
        )

        m = u.updated_memory
        await conn.execute(
            "INSERT INTO user_ai_memory (user_id, recurring_weaknesses_json, improved_areas_json, "
            "mastered_topics_json, recent_focus_json, last_room_id) "
            "VALUES ($1::uuid, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb, $6::uuid) "
            "ON CONFLICT (user_id) DO UPDATE SET "
            "recurring_weaknesses_json = EXCLUDED.recurring_weaknesses_json, "
            "improved_areas_json = EXCLUDED.improved_areas_json, "
            "mastered_topics_json = EXCLUDED.mastered_topics_json, "
            "recent_focus_json = EXCLUDED.recent_focus_json, "
            "last_room_id = EXCLUDED.last_room_id, "
            "updated_at = NOW()",
            u.user_id,
            _j(m.recurringWeaknesses),
            _j(m.improvedAreas),
            _j(m.masteredTopics),
            _j(m.recentFocus),
            room_id,
        )

    await conn.execute("DELETE FROM room_mcqs WHERE room_id = $1::uuid", room_id)
    for q in result.mcqs:
        await conn.execute(
            "INSERT INTO room_mcqs (room_id, user_id, question, options_json, correct_index, "
            "explanation, grounded_segment_index) "
            "VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, $5, $6, $7)",
            room_id,
            q.userId,
            q.question,
            _j(q.options),
            q.correctIndex,
            q.explanation,
            q.groundedSegmentIndex,
        )


async def _settle_elo(
    conn: asyncpg.Connection, room_id: str, result: PipelineResult
) -> list[EloChange]:
    settings = get_settings()
    rows = await conn.fetch(
        "SELECT DISTINCT ON (user_id) user_id::text, elo_before "
        "FROM room_participants WHERE room_id = $1::uuid ORDER BY user_id, joined_at",
        room_id,
    )
    scores = {u.user_id: u.overall_score for u in result.users}
    players = [
        EloPlayer(user_id=r["user_id"], rating=int(r["elo_before"]), score=float(scores[r["user_id"]]))
        for r in rows
        if r["user_id"] in scores
    ]
    changes = compute_elo(players)
    for c in changes:
        await conn.execute(
            "UPDATE room_participants SET elo_after = $3 WHERE room_id = $1::uuid AND user_id = $2::uuid",
            room_id,
            c.user_id,
            c.after,
        )
        await conn.execute(
            "UPDATE users SET elo_rating = GREATEST($3::int, elo_rating + $2::int), "
            "total_rated_calls = total_rated_calls + 1 WHERE id = $1::uuid",
            c.user_id,
            c.delta,
            settings.elo_floor,
        )
    return changes


async def persist_analysis(room_id: str, outcome: AnalyzeOutcome) -> SaveReport:
    """Single-transaction atomic persistence for report, feedback, notes, MCQs, memory, ELO, and outbox."""
    async with transaction() as conn:
        room = await conn.fetchrow("SELECT is_rated FROM rooms WHERE id = $1::uuid FOR UPDATE", room_id)
        if room is None:
            raise PermanentError(f"room {room_id} does not exist")
        is_rated = bool(room["is_rated"])

        ob = await conn.fetchrow(
            "SELECT id::text, status FROM ai_outbox WHERE room_id = $1::uuid FOR UPDATE",
            room_id,
        )
        if ob is None:
            return SaveReport(applied=False, skipped_reason="there is no outbox row for this room")
        if ob["status"] != "PROCESSING":
            return SaveReport(
                applied=False, skipped_reason=f"the job is {ob['status']}, not PROCESSING"
            )

        if not await _insert_report(conn, room_id, outcome):
            return SaveReport(applied=False, skipped_reason="a report already exists")

        elo: list[EloChange] = []
        if outcome.kind == "analyzed":
            assert outcome.result is not None
            await _save_user_material(conn, room_id, outcome.result)
            if is_rated:
                elo = await _settle_elo(conn, room_id, outcome.result)

        await conn.execute("UPDATE ai_outbox SET status = 'COMPLETED' WHERE id = $1::uuid", ob["id"])
        await conn.execute(
            "UPDATE rooms SET ai_status = 'COMPLETED', ai_error_message = NULL WHERE id = $1::uuid",
            room_id,
        )
        return SaveReport(applied=True, elo=elo)

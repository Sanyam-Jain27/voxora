from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from app.core.config import get_settings
from app.db.pool import get_pool, transaction
from app.services.kafka_bus import get_producer

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ClaimedJob:
    outbox_id: str
    room_id: str
    transcript_key: str
    attempts: int
    max_attempts: int


def _short(msg: str, limit: int = 300) -> str:
    return msg if len(msg) <= limit else msg[:limit]


async def already_done(room_id: str) -> bool:
    pool = get_pool()
    done = await pool.fetchval(
        "SELECT EXISTS (SELECT 1 FROM room_ai_reports WHERE room_id = $1::uuid) "
        "OR COALESCE((SELECT ai_status = 'COMPLETED' FROM rooms WHERE id = $1::uuid), FALSE)",
        room_id,
    )
    return bool(done)


async def mark_outbox_completed(room_id: str) -> None:
    pool = get_pool()
    await pool.execute(
        "UPDATE ai_outbox SET status = 'COMPLETED' WHERE room_id = $1::uuid AND status <> 'COMPLETED'",
        room_id,
    )


async def claim_job(room_id: str, worker_id: str) -> ClaimedJob | None:
    """Atomic single-statement compare-and-swap claim; only one worker wins."""
    pool = get_pool()
    row = await pool.fetchrow(
        "UPDATE ai_outbox SET status = 'PROCESSING', attempts = attempts + 1, "
        "locked_at = NOW(), locked_by = $2 "
        "WHERE room_id = $1::uuid AND status IN ('PENDING', 'PUBLISHED') AND next_run_at <= NOW() "
        "RETURNING id::text, room_id::text, transcript_r2_key, attempts, max_attempts",
        room_id,
        worker_id,
    )
    if row is None:
        return None
    return ClaimedJob(
        outbox_id=row["id"],
        room_id=row["room_id"],
        transcript_key=row["transcript_r2_key"],
        attempts=int(row["attempts"]),
        max_attempts=int(row["max_attempts"]),
    )


async def schedule_retry(job: ClaimedJob, error: str) -> int:
    settings = get_settings()
    schedule = settings.backoff_schedule
    delay = schedule[min(job.attempts - 1, len(schedule) - 1)]
    pool = get_pool()
    await pool.execute(
        "UPDATE ai_outbox SET status = 'PENDING', "
        "next_run_at = NOW() + ($2 * INTERVAL '1 second'), "
        "last_error = $3, locked_at = NULL, locked_by = NULL "
        "WHERE id = $1::uuid AND status = 'PROCESSING'",
        job.outbox_id,
        delay,
        _short(error),
    )
    return delay


async def mark_dead(job: ClaimedJob, error: str) -> None:
    msg = _short(error)
    async with transaction() as conn:
        await conn.execute(
            "UPDATE ai_outbox SET status = 'DEAD', last_error = $2 WHERE id = $1::uuid",
            job.outbox_id,
            msg,
        )
        await conn.execute(
            "UPDATE rooms SET ai_status = 'FAILED', ai_error_message = $2 WHERE id = $1::uuid",
            job.room_id,
            msg,
        )
    await publish_dlq(
        job.room_id,
        {
            "reason": "failed",
            "eventId": job.outbox_id,
            "roomId": job.room_id,
            "transcriptR2Key": job.transcript_key,
            "attempts": job.attempts,
            "error": msg,
        },
    )


async def publish_dlq(key: str, payload: dict[str, Any]) -> None:
    settings = get_settings()
    if settings.worker_mode.lower() != "kafka":
        logger.warning("dlq_skipped_non_kafka_mode", extra={"key": key, "payload": payload})
        return
    body = json.dumps({**payload, "failedAt": datetime.now(UTC).isoformat()}).encode("utf-8")
    key_bytes = key.encode("utf-8")

    for attempt in range(1, settings.worker_dlq_publish_retries + 1):
        try:
            producer = await get_producer()
            await producer.send_and_wait(settings.kafka_topic_dlq, key=key_bytes, value=body)
            return
        except Exception as exc:
            logger.error(
                "dlq_publish_failed",
                extra={"attempt": attempt, "key": key, "error": str(exc)},
            )
            await asyncio.sleep(0.5 * attempt)


async def reap_stuck_jobs() -> tuple[int, int]:
    """Recovers jobs stuck in PROCESSING after a worker crash."""
    settings = get_settings()
    pool = get_pool()
    sec = settings.worker_stuck_after_sec

    requeued_rows = await pool.fetch(
        "UPDATE ai_outbox SET status = 'PENDING', next_run_at = NOW(), "
        "locked_at = NULL, locked_by = NULL, last_error = 'worker did not finish in time' "
        "WHERE status = 'PROCESSING' AND locked_at < NOW() - ($1 * INTERVAL '1 second') "
        "AND attempts < max_attempts RETURNING room_id::text",
        sec,
    )

    dead_rows = await pool.fetch(
        "UPDATE ai_outbox SET status = 'DEAD', "
        "last_error = 'worker did not finish in time and no attempts are left' "
        "WHERE status = 'PROCESSING' AND locked_at < NOW() - ($1 * INTERVAL '1 second') "
        "AND attempts >= max_attempts "
        "RETURNING id::text, room_id::text, transcript_r2_key, attempts",
        sec,
    )
    for row in dead_rows:
        await pool.execute(
            "UPDATE rooms SET ai_status = 'FAILED', ai_error_message = $2 WHERE id = $1::uuid",
            row["room_id"],
            "AI processing did not finish in time",
        )
        await publish_dlq(
            row["room_id"],
            {
                "reason": "stuck",
                "eventId": row["id"],
                "roomId": row["room_id"],
                "transcriptR2Key": row["transcript_r2_key"],
                "attempts": int(row["attempts"]),
                "error": "AI processing did not finish in time",
            },
        )
    return len(requeued_rows), len(dead_rows)

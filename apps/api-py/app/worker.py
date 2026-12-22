from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import time
from contextlib import suppress

from pydantic import BaseModel, ValidationError

from app.core.config import get_settings
from app.core.errors import PermanentError
from app.core.logging import configure_logging, room_id_ctx, worker_id_ctx
from app.core.metrics import AI_JOB_DURATION, AI_JOBS_TOTAL
from app.db.pool import close_db_pool, get_pool, init_db_pool
from app.services.ai_processor import ProcessInput, process_room
from app.services.kafka_bus import create_consumer, disconnect_producer, ensure_topics
from app.services.outbox_state import (
    already_done,
    claim_job,
    mark_dead,
    mark_outbox_completed,
    publish_dlq,
    reap_stuck_jobs,
    schedule_retry,
)

logger = logging.getLogger(__name__)
WORKER_ID = f"worker-py-{os.getpid()}"


class OutboxEvent(BaseModel):
    eventId: str
    roomId: str
    transcriptR2Key: str


async def handle_message(raw_value: bytes | None) -> str:
    raw = raw_value.decode("utf-8", errors="replace") if raw_value else ""
    try:
        parsed_json = json.loads(raw)
        event = OutboxEvent.model_validate(parsed_json)
    except (json.JSONDecodeError, ValidationError):
        logger.error("worker_invalid_event_sent_to_dlq")
        AI_JOBS_TOTAL.labels(outcome="invalid").inc()
        await publish_dlq(
            "invalid",
            {"reason": "invalid_message", "error": "message is not a valid event", "raw": raw[:500]},
        )
        return "invalid"

    token = room_id_ctx.set(event.roomId)
    try:
        pool = get_pool()
        exists = await pool.fetchval("SELECT 1 FROM rooms WHERE id = $1::uuid", event.roomId)
        if not exists:
            logger.info("worker_room_missing_skipped")
            AI_JOBS_TOTAL.labels(outcome="skipped").inc()
            return "skipped"

        if await already_done(event.roomId):
            await mark_outbox_completed(event.roomId)
            logger.info("worker_room_already_done_skipped")
            AI_JOBS_TOTAL.labels(outcome="skipped").inc()
            return "skipped"

        claimed = await claim_job(event.roomId, WORKER_ID)
        if claimed is None:
            logger.info("worker_job_not_claimable_skipped")
            AI_JOBS_TOTAL.labels(outcome="skipped").inc()
            return "skipped"

        logger.info(
            "worker_job_started",
            extra={"attempt": claimed.attempts, "max_attempts": claimed.max_attempts},
        )
        started = time.monotonic()
        try:
            outcome = await process_room(
                ProcessInput(
                    room_id=claimed.room_id,
                    transcript_key=claimed.transcript_key,
                    attempt=claimed.attempts,
                    max_attempts=claimed.max_attempts,
                )
            )
            AI_JOB_DURATION.observe(time.monotonic() - started)
            AI_JOBS_TOTAL.labels(outcome=outcome).inc()
            logger.info("worker_job_finished", extra={"outcome": outcome})
            return outcome
        except Exception as exc:
            AI_JOB_DURATION.observe(time.monotonic() - started)
            msg = str(exc)
            if isinstance(exc, PermanentError) or claimed.attempts >= claimed.max_attempts:
                await mark_dead(claimed, msg)
                AI_JOBS_TOTAL.labels(outcome="dead").inc()
                logger.error("worker_job_dead", extra={"error": msg})
                return "dead"
            delay = await schedule_retry(claimed, msg)
            AI_JOBS_TOTAL.labels(outcome="retried").inc()
            logger.warning("worker_job_retrying", extra={"delay_sec": delay, "error": msg})
            return "retried"
    finally:
        room_id_ctx.reset(token)


async def _reaper_loop(stop_event: asyncio.Event) -> None:
    settings = get_settings()
    interval = max(1.0, settings.worker_reap_every_ms / 1000.0)
    while not stop_event.is_set():
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval)
            return
        except TimeoutError:
            pass
        try:
            requeued, dead = await reap_stuck_jobs()
            if requeued > 0 or dead > 0:
                logger.info("worker_reaped_stuck_jobs", extra={"requeued": requeued, "dead": dead})
        except Exception as exc:
            logger.error("worker_reaper_failed", extra={"error": str(exc)})


async def run_outbox_polling_worker(stop_event: asyncio.Event | None = None) -> None:
    """Direct PostgreSQL outbox worker (FOR UPDATE SKIP LOCKED) for zero-cost hosting without Kafka."""
    settings = get_settings()
    worker_id_ctx.set(WORKER_ID)
    own_stop = stop_event is None
    stop = stop_event or asyncio.Event()
    if own_stop:
        await init_db_pool()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            with suppress(NotImplementedError):
                loop.add_signal_handler(sig, stop.set)

    reaper_task = asyncio.create_task(_reaper_loop(stop))
    poll_sec = max(1.0, settings.outbox_poll_ms / 1000.0)
    logger.info("outbox_worker_started", extra={"worker_id": WORKER_ID, "poll_sec": poll_sec})

    try:
        while not stop.is_set():
            try:
                pool = get_pool()
                row = await pool.fetchrow(
                    "UPDATE ai_outbox SET status = 'PROCESSING', attempts = attempts + 1, "
                    "locked_at = NOW(), locked_by = $1 "
                    "WHERE id = ("
                    "  SELECT id FROM ai_outbox "
                    "  WHERE status IN ('PENDING', 'PUBLISHED') AND next_run_at <= NOW() "
                    "  ORDER BY next_run_at, created_at LIMIT 1 FOR UPDATE SKIP LOCKED"
                    ") "
                    "RETURNING id::text, room_id::text, transcript_r2_key, attempts, max_attempts",
                    WORKER_ID,
                )
                if row is None:
                    with suppress(TimeoutError):
                        await asyncio.wait_for(stop.wait(), timeout=poll_sec)
                    continue

                room_id = row["room_id"]
                token = room_id_ctx.set(room_id)
                try:
                    if await already_done(room_id):
                        await mark_outbox_completed(room_id)
                        AI_JOBS_TOTAL.labels(outcome="skipped").inc()
                        continue
                    started = time.monotonic()
                    try:
                        outcome = await process_room(
                            ProcessInput(
                                room_id=room_id,
                                transcript_key=row["transcript_r2_key"],
                                attempt=int(row["attempts"]),
                                max_attempts=int(row["max_attempts"]),
                            )
                        )
                        AI_JOB_DURATION.observe(time.monotonic() - started)
                        AI_JOBS_TOTAL.labels(outcome=outcome).inc()
                        logger.info("outbox_worker_job_finished", extra={"outcome": outcome})
                    except Exception as exc:
                        from app.services.outbox_state import ClaimedJob

                        AI_JOB_DURATION.observe(time.monotonic() - started)
                        claimed = ClaimedJob(
                            outbox_id=row["id"],
                            room_id=room_id,
                            transcript_key=row["transcript_r2_key"],
                            attempts=int(row["attempts"]),
                            max_attempts=int(row["max_attempts"]),
                        )
                        msg = str(exc)
                        if isinstance(exc, PermanentError) or claimed.attempts >= claimed.max_attempts:
                            await mark_dead(claimed, msg)
                            AI_JOBS_TOTAL.labels(outcome="dead").inc()
                        else:
                            await schedule_retry(claimed, msg)
                            AI_JOBS_TOTAL.labels(outcome="retried").inc()
                finally:
                    room_id_ctx.reset(token)
            except Exception as exc:
                logger.error("outbox_worker_loop_error", extra={"error": str(exc)})
                with suppress(TimeoutError):
                    await asyncio.wait_for(stop.wait(), timeout=3.0)
    finally:
        stop.set()
        reaper_task.cancel()
        with suppress(asyncio.CancelledError):
            await reaper_task
        if own_stop:
            await close_db_pool()
        logger.info("outbox_worker_stopped")


async def run_worker() -> None:
    settings = get_settings()
    configure_logging(settings.log_level)
    if settings.worker_mode.lower() == "outbox":
        await run_outbox_polling_worker()
        return

    worker_id_ctx.set(WORKER_ID)

    await init_db_pool()
    await ensure_topics()

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        with suppress(NotImplementedError):
            loop.add_signal_handler(sig, stop_event.set)

    consumer = create_consumer()
    await consumer.start()
    reaper_task = asyncio.create_task(_reaper_loop(stop_event))
    logger.info("worker_started", extra={"topic": settings.kafka_topic_finalized, "group": settings.kafka_group_id})

    try:
        while not stop_event.is_set():
            records = await consumer.getmany(timeout_ms=1000, max_records=1)
            for msgs in records.values():
                for msg in msgs:
                    await handle_message(msg.value)
    finally:
        stop_event.set()
        reaper_task.cancel()
        with suppress(asyncio.CancelledError):
            await reaper_task
        await consumer.stop()
        await disconnect_producer()
        await close_db_pool()
        logger.info("worker_stopped")


def main() -> None:
    asyncio.run(run_worker())


if __name__ == "__main__":
    main()

from __future__ import annotations

import asyncio
import json
import logging
import time
from contextlib import suppress

from app.core.config import get_settings
from app.core.metrics import OUTBOX_PUBLISHED
from app.db.pool import transaction
from app.services.kafka_bus import ensure_topics, get_producer

logger = logging.getLogger(__name__)


async def relay_once() -> int:
    """Fetches due PENDING outbox rows with FOR UPDATE SKIP LOCKED, publishes to Kafka, marks PUBLISHED."""
    settings = get_settings()
    async with transaction() as conn:
        rows = await conn.fetch(
            "SELECT id::text, room_id::text, transcript_r2_key, attempts FROM ai_outbox "
            "WHERE status = 'PENDING' AND next_run_at <= NOW() "
            "ORDER BY next_run_at, created_at LIMIT $1 FOR UPDATE SKIP LOCKED",
            settings.outbox_batch_size,
        )
        if not rows:
            return 0

        producer = await get_producer()
        for r in rows:
            payload = json.dumps(
                {
                    "eventId": r["id"],
                    "roomId": r["room_id"],
                    "transcriptR2Key": r["transcript_r2_key"],
                    "attempt": int(r["attempts"]) + 1,
                }
            ).encode("utf-8")
            await producer.send_and_wait(
                settings.kafka_topic_finalized,
                key=r["room_id"].encode("utf-8"),
                value=payload,
            )

        ids = [r["id"] for r in rows]
        await conn.execute(
            "UPDATE ai_outbox SET status = 'PUBLISHED', published_at = NOW() "
            "WHERE id = ANY($1::uuid[])",
            ids,
        )
        OUTBOX_PUBLISHED.inc(len(ids))
        return len(ids)


async def run_outbox_relay(stop_event: asyncio.Event) -> None:
    settings = get_settings()
    try:
        await ensure_topics()
    except Exception as exc:
        logger.warning("outbox_relay_topics_init_deferred", extra={"error": str(exc)})

    last_log = 0.0
    poll_sec = max(0.2, settings.outbox_poll_ms / 1000.0)
    throttle_sec = settings.outbox_log_throttle_ms / 1000.0

    logger.info("outbox_relay_started", extra={"poll_ms": settings.outbox_poll_ms})
    while not stop_event.is_set():
        try:
            while not stop_event.is_set():
                published = await relay_once()
                if published < settings.outbox_batch_size:
                    break
        except Exception as exc:
            now = time.monotonic()
            if now - last_log > throttle_sec:
                last_log = now
                logger.error("outbox_relay_publish_failed", extra={"error": str(exc)})

        with suppress(TimeoutError):
            await asyncio.wait_for(stop_event.wait(), timeout=poll_sec)
    logger.info("outbox_relay_stopped")

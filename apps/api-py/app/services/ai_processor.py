from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass

from botocore.exceptions import ClientError
from pydantic import ValidationError

from app.core.config import get_settings
from app.core.errors import PermanentError, TransientError
from app.schemas.ai import TranscriptDocument
from app.services.ai.input_builder import build_pipeline_input
from app.services.ai.persist import persist_analysis
from app.services.ai.pipeline import analyze_call
from app.services.storage import get_text

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ProcessInput:
    room_id: str
    transcript_key: str
    attempt: int
    max_attempts: int


async def load_transcript(key: str) -> TranscriptDocument:
    try:
        raw_text = await get_text(key)
    except ClientError as exc:
        code = str(exc.response.get("Error", {}).get("Code", ""))
        status_code = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        if code in ("NoSuchKey", "404") or status_code == 404:
            raise PermanentError("transcript file not found in storage") from exc
        raise TransientError(f"could not read the transcript from storage: {exc}") from exc
    except Exception as exc:
        raise TransientError(f"could not read the transcript from storage: {exc}") from exc

    try:
        raw_obj = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise PermanentError("transcript is not valid JSON") from exc

    try:
        return TranscriptDocument.model_validate(raw_obj)
    except ValidationError as exc:
        raise PermanentError(f"transcript has an unexpected shape: {exc.errors()[:2]}") from exc


async def process_room(inp: ProcessInput) -> str:
    """Returns outcome label: 'completed', 'insufficient_speech', or 'skipped'."""
    settings = get_settings()
    transcript = await load_transcript(inp.transcript_key)

    if settings.ai_test_hooks:
        topic = transcript.topic or ""
        if topic.startswith("__FAIL_PERMANENT__"):
            raise PermanentError("simulated permanent failure")
        if topic.startswith("__FAIL_ALWAYS__"):
            raise TransientError("simulated provider outage")
        if topic.startswith("__FAIL_ONCE__") and inp.attempt < 2:
            raise TransientError("simulated temporary error")
        if topic.startswith("__SLOW__"):
            await asyncio.sleep(4)

    pipeline_input = await build_pipeline_input(inp.room_id, transcript)
    outcome = await analyze_call(pipeline_input)
    save = await persist_analysis(inp.room_id, outcome)

    if not save.applied:
        reason = save.skipped_reason or ""
        if "COMPLETED" in reason or "report already exists" in reason:
            return "skipped"
        raise TransientError(f"could not save the analysis: {reason}")

    logger.info(
        "analysis_persisted",
        extra={
            "outcome": outcome.kind,
            "elo_changes": [
                {"user_id": c.user_id, "before": c.before, "after": c.after, "delta": c.delta}
                for c in save.elo
            ],
        },
    )
    return "insufficient_speech" if outcome.kind == "insufficient" else "completed"

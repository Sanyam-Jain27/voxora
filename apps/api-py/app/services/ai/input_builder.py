from __future__ import annotations

from typing import Any

from app.core.config import get_settings
from app.db.pool import get_pool
from app.schemas.ai import MemoryProfile, Participant, PipelineInput, Segment, TranscriptDocument


def _as_str_list(val: Any) -> list[str]:
    return [x for x in val if isinstance(x, str)] if isinstance(val, list) else []


async def build_pipeline_input(room_id: str, transcript: TranscriptDocument) -> PipelineInput:
    settings = get_settings()
    known: set[str] = set()
    participants: list[Participant] = []
    for p in transcript.participants:
        if p.userId in known:
            continue
        known.add(p.userId)
        participants.append(Participant(userId=p.userId, displayName=p.displayName))

    segments = [
        Segment(
            userId=s.userId,
            displayName=s.displayName,
            text=s.text,
            timestamp=s.timestamp,
            isFinal=s.isFinal,
        )
        for s in transcript.segments
        if s.isFinal and s.userId in known
    ][: settings.max_segments]

    memories: dict[str, MemoryProfile] = {}
    if participants:
        pool = get_pool()
        rows = await pool.fetch(
            "SELECT user_id::text, recurring_weaknesses_json, improved_areas_json, "
            "mastered_topics_json, recent_focus_json "
            "FROM user_ai_memory WHERE user_id = ANY($1::uuid[])",
            [p.userId for p in participants],
        )
        for row in rows:
            memories[row["user_id"]] = MemoryProfile(
                recurringWeaknesses=_as_str_list(row["recurring_weaknesses_json"]),
                improvedAreas=_as_str_list(row["improved_areas_json"]),
                masteredTopics=_as_str_list(row["mastered_topics_json"]),
                recentFocus=_as_str_list(row["recent_focus_json"]),
            )

    return PipelineInput(
        roomId=room_id,
        mode=transcript.mode,
        isRated=transcript.isRated,
        durationMinutes=transcript.durationMinutes,
        topic=transcript.topic,
        matchedTopic=transcript.matchedTopic,
        participants=participants,
        segments=segments,
        memories=memories,
    )

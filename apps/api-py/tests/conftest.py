from __future__ import annotations

import pytest

from app.schemas.ai import MemoryProfile, Participant, PipelineInput, Segment


@pytest.fixture
def sample_input() -> PipelineInput:
    alice = Participant(userId="11111111-1111-1111-1111-111111111111", displayName="Alice")
    bob = Participant(userId="22222222-2222-2222-2222-222222222222", displayName="Bob")
    segments = [
        Segment(
            userId=alice.userId,
            displayName="Alice",
            text="Remote work boosts developer productivity because it cuts daily commuting stress and enables deep focus.",
            timestamp="2026-01-01T10:00:00Z",
            isFinal=True,
        ),
        Segment(
            userId=bob.userId,
            displayName="Bob",
            text="Remote work weakens spontaneous mentorship and junior onboarding across engineering teams.",
            timestamp="2026-01-01T10:00:15Z",
            isFinal=True,
        ),
        Segment(
            userId=alice.userId,
            displayName="Alice",
            text="Structured documentation and async code reviews offset mentorship gaps while preserving flexibility.",
            timestamp="2026-01-01T10:00:30Z",
            isFinal=True,
        ),
        Segment(
            userId=bob.userId,
            displayName="Bob",
            text="Hybrid schedules combine focused remote days with in-person collaboration for architecture decisions.",
            timestamp="2026-01-01T10:00:45Z",
            isFinal=True,
        ),
        Segment(
            userId=alice.userId,
            displayName="Alice",
            text="Hiring globally also expands talent diversity beyond expensive metropolitan tech hubs.",
            timestamp="2026-01-01T10:01:00Z",
            isFinal=True,
        ),
        Segment(
            userId=bob.userId,
            displayName="Bob",
            text="Compensation parity and timezone overlap remain difficult operational trade-offs for global teams.",
            timestamp="2026-01-01T10:01:15Z",
            isFinal=True,
        ),
    ]
    return PipelineInput(
        roomId="33333333-3333-3333-3333-333333333333",
        mode="ONE_ON_ONE",
        isRated=True,
        durationMinutes=10,
        topic="Should tech companies stay remote-first?",
        participants=[alice, bob],
        segments=segments,
        memories={alice.userId: MemoryProfile(), bob.userId: MemoryProfile()},
    )

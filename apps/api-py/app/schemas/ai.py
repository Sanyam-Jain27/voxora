from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class CamelModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")


class TranscriptParticipant(CamelModel):
    userId: str
    displayName: str
    eloBefore: int | None = None


class TranscriptSegment(CamelModel):
    userId: str
    displayName: str
    text: str
    timestamp: str
    isFinal: bool = True


class MatchedTopicInfo(CamelModel):
    id: str | None = None
    title: str
    category: str
    matchScore: float | None = None


class TranscriptDocument(CamelModel):
    schemaVersion: Literal[1]
    roomId: str
    mode: str
    isRated: bool
    durationMinutes: int
    topic: str | None = None
    matchedTopic: MatchedTopicInfo | None = None
    participants: list[TranscriptParticipant]
    segments: list[TranscriptSegment]


class Participant(CamelModel):
    userId: str
    displayName: str


class Segment(CamelModel):
    userId: str
    displayName: str
    text: str
    timestamp: str
    isFinal: bool = True


class MemoryProfile(CamelModel):
    recurringWeaknesses: list[str] = Field(default_factory=list)
    improvedAreas: list[str] = Field(default_factory=list)
    masteredTopics: list[str] = Field(default_factory=list)
    recentFocus: list[str] = Field(default_factory=list)


class PipelineInput(CamelModel):
    roomId: str
    mode: str
    isRated: bool
    durationMinutes: int
    topic: str | None = None
    matchedTopic: MatchedTopicInfo | None = None
    participants: list[Participant]
    segments: list[Segment]
    memories: dict[str, MemoryProfile] = Field(default_factory=dict)


# ---- Agent Output Schemas ----


class CoachSpeaker(CamelModel):
    userId: str
    communicationScore: float = Field(ge=0, le=100)
    strengths: list[str] = Field(min_length=1, max_length=5)
    improvements: list[str] = Field(min_length=1, max_length=5)
    segmentRefs: list[int] = Field(default_factory=list, max_length=10)


class CoachOutput(CamelModel):
    speakers: list[CoachSpeaker] = Field(min_length=1)


class CoachSpeakerEnriched(CamelModel):
    userId: str
    communicationScore: int = Field(ge=0, le=100)
    strengths: list[str]
    improvements: list[str]
    segmentRefs: list[int] = Field(default_factory=list)
    participationWeight: float = 0.0


class CoachResult(CamelModel):
    speakers: list[CoachSpeakerEnriched]


class GroundedQuote(CamelModel):
    segmentIndex: int = Field(ge=0)
    quote: str = Field(min_length=1)
    note: str = Field(min_length=1)


class DomainSpeaker(CamelModel):
    userId: str
    domainScore: float = Field(ge=0, le=100)
    groundedQuotes: list[GroundedQuote] = Field(default_factory=list, max_length=5)


class DomainIssues(CamelModel):
    factualErrors: list[str] = Field(default_factory=list)
    missedTradeoffs: list[str] = Field(default_factory=list)
    offTopicDrift: list[str] = Field(default_factory=list)


class DomainOutput(CamelModel):
    speakers: list[DomainSpeaker] = Field(min_length=1)
    issues: DomainIssues = Field(default_factory=DomainIssues)


class McqOutput(CamelModel):
    userId: str | None = None
    question: str = Field(min_length=5)
    options: list[str] = Field(min_length=4, max_length=4)
    correctIndex: int = Field(ge=0, le=3)
    explanation: str = Field(min_length=5)
    groundedSegmentIndex: int = Field(ge=0)


class RevisionNoteDraft(CamelModel):
    title: str = Field(min_length=3)
    markdown: str = Field(min_length=50)
    keyTakeaways: list[str] = Field(min_length=1, max_length=6)


class UpdatedMemoryDraft(CamelModel):
    recurringWeaknesses: list[str] = Field(default_factory=list, max_length=8)
    improvedAreas: list[str] = Field(default_factory=list, max_length=8)
    masteredTopics: list[str] = Field(default_factory=list, max_length=8)
    recentFocus: str = ""


class SynthUserDraft(CamelModel):
    userId: str
    strengths: list[str] = Field(min_length=1, max_length=6)
    improvements: list[str] = Field(min_length=1, max_length=6)
    revisionNote: RevisionNoteDraft
    updatedMemory: UpdatedMemoryDraft


class SynthOutput(CamelModel):
    roomSummary: str = Field(min_length=10)
    overallFeedback: str = Field(min_length=10)
    perUser: list[SynthUserDraft] = Field(min_length=1)
    mcqs: list[McqOutput] = Field(min_length=1)


class CriticIssue(CamelModel):
    area: Literal["mcq", "feedback", "notes", "scores", "other"]
    detail: str = Field(min_length=1)


class CriticOutput(CamelModel):
    verdict: Literal["pass", "fail"]
    issues: list[CriticIssue] = Field(default_factory=list)

from __future__ import annotations

import pytest

from app.schemas.ai import (
    CoachResult,
    CoachSpeakerEnriched,
    CriticIssue,
    CriticOutput,
    DomainOutput,
    DomainSpeaker,
    GroundedQuote,
    McqOutput,
    PipelineInput,
    RevisionNoteDraft,
    SynthOutput,
    SynthUserDraft,
    UpdatedMemoryDraft,
)
from app.services.ai.pipeline import AgentDeps, analyze_call, run_pipeline


def _build_valid_synth(inp: PipelineInput, *, bad_mcq: bool = False) -> SynthOutput:
    alice_id = inp.participants[0].userId
    bob_id = inp.participants[1].userId
    markdown = (
        "## What went well\nYou framed your points clearly and answered your partner directly.\n\n"
        "## What to improve\nBack up broad productivity claims with specific metrics and trade-offs.\n\n"
        "## Practice for next time\n1. Open with a single thesis statement. 2. Summarize the counterpoint.\n\n"
        "## Facts to double-check\nVerify remote productivity surveys before citing exact percentages."
    )
    users = [
        SynthUserDraft(
            userId=uid,
            strengths=["Clear structure"],
            improvements=["Cite stronger trade-offs"],
            revisionNote=RevisionNoteDraft(
                title="Remote Work Debate Notes",
                markdown=markdown,
                keyTakeaways=["Lead with a clear thesis", "Acknowledge trade-offs", "Verify cited stats"],
            ),
            updatedMemory=UpdatedMemoryDraft(
                recurringWeaknesses=["Missing counter-evidence"],
                improvedAreas=[],
                masteredTopics=[],
                recentFocus="Balance thesis statements with concrete trade-offs.",
            ),
        )
        for uid in (alice_id, bob_id)
    ]
    mcqs = [
        McqOutput(
            userId=None,
            question=f"Which remote work factor was discussed in segment {i}?",
            options=[
                "Commuting stress and focus" if i == 0 else f"Option A {i}",
                "Unrelated topic B",
                "Unrelated topic C",
                "Unrelated topic D",
            ],
            correctIndex=0,
            explanation="Directly grounded in remote work discussion about productivity and focus.",
            groundedSegmentIndex=i % len(inp.segments),
        )
        for i in range(5)
    ]
    mcqs = [
        McqOutput(
            userId=None,
            question="What boosts developer productivity in remote work?",
            options=["Less commuting stress", "Longer meetings", "More noise", "No reviews"],
            correctIndex=0,
            explanation="Remote work cuts commuting stress and supports deep focus.",
            groundedSegmentIndex=0,
        ),
        McqOutput(
            userId=None,
            question="What suffers without spontaneous mentorship in remote teams?",
            options=["Junior onboarding", "Server uptime", "CSS styling", "DNS routing"],
            correctIndex=0,
            explanation="Spontaneous mentorship supports junior onboarding across engineering teams.",
            groundedSegmentIndex=1,
        ),
        McqOutput(
            userId=None,
            question="What helps offset mentorship gaps in remote teams?",
            options=["Structured documentation", "Zero reviews", "No meetings", "Secret code"],
            correctIndex=0,
            explanation="Structured documentation and async code reviews offset mentorship gaps.",
            groundedSegmentIndex=2,
        ),
        McqOutput(
            userId=None,
            question="What do hybrid schedules combine?",
            options=["Focused remote days and in-person work", "No remote days", "No collaboration", "Night shifts"],
            correctIndex=0,
            explanation="Hybrid schedules blend focused remote days with in-person collaboration.",
            groundedSegmentIndex=3,
        ),
        McqOutput(
            userId=None,
            question="What does hiring globally expand?",
            options=["Talent diversity", "Office rent", "Commute time", "Hardware weight"],
            correctIndex=0,
            explanation="Hiring globally expands talent diversity beyond metropolitan hubs.",
            groundedSegmentIndex=4,
        ),
        McqOutput(
            userId=alice_id,
            question="How did you describe remote work and focus?",
            options=["Cuts commuting stress", "Increases commutes", "Blocks focus", "Halts hiring"],
            correctIndex=0,
            explanation="Your point emphasized lower commuting stress for deep focus.",
            groundedSegmentIndex=0,
        ),
        McqOutput(
            userId=alice_id,
            question="How do async code reviews help remote teams?",
            options=["Offset mentorship gaps", "Remove documentation", "Slow builds", "Drop tests"],
            correctIndex=0,
            explanation="Async code reviews and documentation support mentorship.",
            groundedSegmentIndex=2,
        ),
        McqOutput(
            userId=bob_id,
            question="What trade-off exists for global hiring?",
            options=["Compensation parity and timezones", "Office lunches", "Desk sizes", "Keyboard layouts"],
            correctIndex=0,
            explanation="Compensation parity and timezone overlap remain hard trade-offs.",
            groundedSegmentIndex=5,
        ),
        McqOutput(
            userId=bob_id,
            question="When is in-person collaboration especially useful?",
            options=["Architecture decisions", "Solo typing", "Sleeping", "Commuting"],
            correctIndex=0,
            explanation="Hybrid models reserve in-person time for architecture decisions.",
            groundedSegmentIndex=3,
        ),
    ]
    if bad_mcq:
        mcqs[0] = mcqs[0].model_copy(update={"groundedSegmentIndex": 99})
    return SynthOutput(
        roomSummary="Alice and Bob debated remote-first versus hybrid engineering cultures.",
        overallFeedback="Both speakers argued coherently and addressed trade-offs including mentorship and timezone overlap.",
        perUser=users,
        mcqs=mcqs,
    )


def _fake_coach(inp: PipelineInput) -> CoachResult:
    return CoachResult(
        speakers=[
            CoachSpeakerEnriched(
                userId=inp.participants[0].userId,
                communicationScore=82,
                strengths=["Clear thesis"],
                improvements=["Slow down transitions"],
                segmentRefs=[0, 2],
                participationWeight=0.5,
            ),
            CoachSpeakerEnriched(
                userId=inp.participants[1].userId,
                communicationScore=76,
                strengths=["Strong counterpoints"],
                improvements=["Summarize action items"],
                segmentRefs=[1, 3],
                participationWeight=0.5,
            ),
        ]
    )


def _fake_domain(inp: PipelineInput) -> DomainOutput:
    return DomainOutput(
        speakers=[
            DomainSpeaker(
                userId=inp.participants[0].userId,
                domainScore=78,
                groundedQuotes=[GroundedQuote(segmentIndex=0, quote="cuts daily commuting stress", note="Clear point")],
            ),
            DomainSpeaker(
                userId=inp.participants[1].userId,
                domainScore=80,
                groundedQuotes=[GroundedQuote(segmentIndex=5, quote="timezone overlap", note="Real trade-off")],
            ),
        ]
    )


@pytest.mark.asyncio
async def test_analyze_call_short_circuits_insufficient_speech(sample_input: PipelineInput):
    short = sample_input.model_copy(update={"segments": sample_input.segments[:3]})
    outcome = await analyze_call(short)
    assert outcome.kind == "insufficient"
    assert outcome.reason is not None


@pytest.mark.asyncio
async def test_pipeline_retries_once_on_critic_fail(sample_input: PipelineInput):
    synth_calls = 0
    critic_calls = 0

    async def coach(inp):
        return _fake_coach(inp), None

    async def domain(inp):
        return _fake_domain(inp), None

    async def synth(inp, _c, _d, _prev):
        nonlocal synth_calls
        synth_calls += 1
        return _build_valid_synth(inp), None, []

    async def critic(_inp, _c, _d, _s):
        nonlocal critic_calls
        critic_calls += 1
        if critic_calls == 1:
            return CriticOutput(verdict="fail", issues=[CriticIssue(area="mcq", detail="refine distractor")]), None
        return CriticOutput(verdict="pass", issues=[]), None

    result = await run_pipeline(sample_input, AgentDeps(coach=coach, domain=domain, synth=synth, critic=critic))
    assert synth_calls == 2
    assert critic_calls == 2
    assert result.critic_retries == 1
    assert result.users[0].overall_score == 80  # (82 + 78) / 2
    assert result.users[1].overall_score == 78  # (76 + 80) / 2


@pytest.mark.asyncio
async def test_pipeline_caps_retries_and_sanitizes_bad_mcqs(sample_input: PipelineInput):
    synth_calls = 0

    async def coach(inp):
        return _fake_coach(inp), None

    async def domain(inp):
        return _fake_domain(inp), None

    async def synth(inp, _c, _d, _prev):
        nonlocal synth_calls
        synth_calls += 1
        return _build_valid_synth(inp, bad_mcq=True), None, ["question 0 does not exist"]

    async def critic(_inp, _c, _d, _s):
        raise AssertionError("critic should not run when code checks already failed")

    result = await run_pipeline(sample_input, AgentDeps(coach=coach, domain=domain, synth=synth, critic=critic))
    assert synth_calls == 2  # initial + max 1 retry
    assert result.removed_mcqs == 1
    assert len(result.mcqs) == 8

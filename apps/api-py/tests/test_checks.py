from __future__ import annotations

from app.schemas.ai import DomainOutput, DomainSpeaker, GroundedQuote, McqOutput, PipelineInput
from app.services.ai.checks import (
    check_domain_quotes,
    insufficient_speech,
    mcq_grounded,
    quote_grounded,
    speaking_stats,
)


def test_speaking_stats_shares_sum_near_one(sample_input: PipelineInput):
    stats = speaking_stats(sample_input)
    alice_id = sample_input.participants[0].userId
    bob_id = sample_input.participants[1].userId
    assert stats.per_user[alice_id][0] == 3
    assert stats.per_user[bob_id][0] == 3
    assert 0.99 <= sum(stats.shares.values()) <= 1.01


def test_insufficient_speech_detects_too_few_segments(sample_input: PipelineInput):
    short = sample_input.model_copy(update={"segments": sample_input.segments[:2]})
    is_short, reason = insufficient_speech(short)
    assert is_short is True
    assert reason is not None


def test_insufficient_speech_passes_balanced_call(sample_input: PipelineInput):
    is_short, reason = insufficient_speech(sample_input)
    assert is_short is False
    assert reason is None


def test_quote_grounding_and_domain_filter(sample_input: PipelineInput):
    alice_id = sample_input.participants[0].userId
    assert quote_grounded("boosts developer productivity", sample_input.segments[0].text) is True
    assert quote_grounded("completely fabricated quote", sample_input.segments[0].text) is False

    domain = DomainOutput(
        speakers=[
            DomainSpeaker(
                userId=alice_id,
                domainScore=78,
                groundedQuotes=[
                    GroundedQuote(segmentIndex=0, quote="boosts developer productivity", note="Strong claim"),
                    GroundedQuote(segmentIndex=1, quote="spontaneous mentorship", note="Wrong speaker"),
                    GroundedQuote(segmentIndex=0, quote="quantum teleportation", note="Hallucinated"),
                ],
            )
        ]
    )
    filtered = check_domain_quotes(sample_input, domain)
    assert len(filtered.speakers[0].groundedQuotes) == 1
    assert filtered.speakers[0].groundedQuotes[0].quote == "boosts developer productivity"


def test_mcq_grounding_rules(sample_input: PipelineInput):
    alice_id = sample_input.participants[0].userId
    shared_ok = McqOutput(
        userId=None,
        question="Why can remote work improve developer productivity?",
        options=[
            "It cuts commuting stress and supports deep focus",
            "It doubles office space",
            "It removes all code reviews",
            "It bans documentation",
        ],
        correctIndex=0,
        explanation="Alice highlighted lower commuting stress and deeper focus.",
        groundedSegmentIndex=0,
    )
    assert mcq_grounded(shared_ok, sample_input) is True

    wrong_speaker_personal = shared_ok.model_copy(update={"userId": alice_id, "groundedSegmentIndex": 1})
    assert mcq_grounded(wrong_speaker_personal, sample_input) is False


def test_hindi_devanagari_quote_and_mcq_grounding(sample_input: PipelineInput):
    alice_id = sample_input.participants[0].userId
    hindi_seg = sample_input.segments[0].model_copy(
        update={"text": "मुझे लगता है कि remote work बहुत अच्छा है"}
    )
    hindi_input = sample_input.model_copy(update={"segments": [hindi_seg, *sample_input.segments[1:]]})
    assert quote_grounded("मुझे लगता है", hindi_seg.text) is True

    hindi_mcq = McqOutput(
        userId=alice_id,
        question="How can you naturally say 'मुझे लगता है' in spoken English?",
        options=["I think / In my view", "I am thinking yesterday", "Me think so", "I felt to think"],
        correctIndex=0,
        explanation="'I think' or 'In my view' is the natural English equivalent of 'मुझे लगता है'.",
        groundedSegmentIndex=0,
    )
    assert mcq_grounded(hindi_mcq, hindi_input) is True

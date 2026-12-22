from __future__ import annotations

from typing import TypeVar

from app.core.errors import TransientError
from app.schemas.ai import (
    CoachOutput,
    CoachResult,
    CoachSpeakerEnriched,
    CriticOutput,
    DomainOutput,
    PipelineInput,
    SynthOutput,
)
from app.services.ai.checks import check_domain_quotes, check_synth, speaking_stats
from app.services.ai.prompts import (
    COACH_SYSTEM,
    CRITIC_SYSTEM,
    DOMAIN_SYSTEM,
    SYNTH_SYSTEM,
    coach_prompt,
    critic_prompt,
    domain_prompt,
    synth_prompt,
)
from app.services.llm.client import LlmMeta, generate_json
from app.services.llm.providers import LlmRequest

T = TypeVar("T")


def _one_each_and_complete(agent_name: str, inp: PipelineInput, items: list[T]) -> list[T]:
    known = {p.userId for p in inp.participants}
    by_id: dict[str, T] = {}
    for item in items:
        uid = getattr(item, "userId", None)
        if uid in known and uid not in by_id:
            by_id[uid] = item
    missing = [p.displayName for p in inp.participants if p.userId not in by_id]
    if missing:
        raise TransientError(f"{agent_name} did not cover: {', '.join(missing)}")
    return [by_id[p.userId] for p in inp.participants]


async def run_coach(inp: PipelineInput) -> tuple[CoachResult, LlmMeta]:
    data, meta = await generate_json(
        CoachOutput,
        LlmRequest(system=COACH_SYSTEM, user=coach_prompt(inp), temperature=0.2),
    )
    shares = speaking_stats(inp).shares
    complete = _one_each_and_complete("the Communication Coach", inp, data.speakers)
    speakers = [
        CoachSpeakerEnriched(
            userId=s.userId,
            communicationScore=round(s.communicationScore),
            strengths=s.strengths,
            improvements=s.improvements,
            segmentRefs=s.segmentRefs,
            participationWeight=shares.get(s.userId, 0.0),
        )
        for s in complete
    ]
    return CoachResult(speakers=speakers), meta


async def run_domain(inp: PipelineInput) -> tuple[DomainOutput, LlmMeta]:
    data, meta = await generate_json(
        DomainOutput,
        LlmRequest(system=DOMAIN_SYSTEM, user=domain_prompt(inp), temperature=0.2),
    )
    complete = _one_each_and_complete("the Domain Reviewer", inp, data.speakers)
    normalized = [s.model_copy(update={"domainScore": round(s.domainScore)}) for s in complete]
    checked = check_domain_quotes(inp, data.model_copy(update={"speakers": normalized}))
    return checked, meta


async def run_synth(
    inp: PipelineInput,
    coach: CoachResult,
    domain: DomainOutput,
    previous_issues: list[str] | None = None,
) -> tuple[SynthOutput, LlmMeta, list[str]]:
    data, meta = await generate_json(
        SynthOutput,
        LlmRequest(
            system=SYNTH_SYSTEM,
            user=synth_prompt(
                inp,
                coach.model_dump(),
                domain.model_dump(),
                previous_issues or [],
            ),
            temperature=0.4,
            max_output_tokens=12000,
        ),
    )
    return data, meta, check_synth(inp, data)


async def run_critic(
    inp: PipelineInput,
    coach: CoachResult,
    domain: DomainOutput,
    synth: SynthOutput,
) -> tuple[CriticOutput, LlmMeta]:
    return await generate_json(
        CriticOutput,
        LlmRequest(
            system=CRITIC_SYSTEM,
            user=critic_prompt(inp, coach.model_dump(), domain.model_dump(), synth.model_dump()),
            temperature=0.1,
        ),
    )

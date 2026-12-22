from __future__ import annotations

import logging
import operator
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Annotated, Any, Literal, TypedDict

from langgraph.graph import END, START, StateGraph

from app.core.config import get_settings
from app.core.errors import TransientError
from app.schemas.ai import (
    CoachResult,
    CriticOutput,
    DomainOutput,
    GroundedQuote,
    McqOutput,
    MemoryProfile,
    PipelineInput,
    RevisionNoteDraft,
    SynthOutput,
)
from app.services.ai.agents import run_coach, run_critic, run_domain, run_synth
from app.services.ai.checks import insufficient_speech, sanitize_synth
from app.services.llm.client import LlmMeta

logger = logging.getLogger(__name__)


@dataclass
class AgentDeps:
    coach: Callable[[PipelineInput], Awaitable[tuple[CoachResult, LlmMeta | None]]] = run_coach
    domain: Callable[[PipelineInput], Awaitable[tuple[DomainOutput, LlmMeta | None]]] = run_domain
    synth: Callable[
        [PipelineInput, CoachResult, DomainOutput, list[str]],
        Awaitable[tuple[SynthOutput, LlmMeta | None, list[str]]],
    ] = run_synth
    critic: Callable[
        [PipelineInput, CoachResult, DomainOutput, SynthOutput],
        Awaitable[tuple[CriticOutput, LlmMeta | None]],
    ] = run_critic


def _usage_entry(agent: str, started_ms: int, meta: LlmMeta | None) -> dict[str, Any]:
    return {
        "agent": agent,
        "provider": meta.provider if meta else None,
        "model": meta.model if meta else None,
        "fellBack": meta.fell_back if meta else None,
        "startedAt": started_ms,
        "endedAt": int(time.time() * 1000),
        "inputTokens": meta.input_tokens if meta else None,
        "outputTokens": meta.output_tokens if meta else None,
        "failures": meta.failures if meta else None,
    }


class GraphState(TypedDict, total=False):
    input: PipelineInput
    coach: CoachResult | None
    domain: DomainOutput | None
    synth: SynthOutput | None
    synth_issues: list[str]
    critic_issues: list[str]
    critic_retries: int
    critic_skipped: bool
    accepted: bool
    usage: Annotated[list[dict[str, Any]], operator.add]


@dataclass
class UserEvaluation:
    user_id: str
    communication_score: int
    domain_score: int
    overall_score: int
    participation_weight: float
    strengths: list[str]
    improvements: list[str]
    grounded_quotes: list[GroundedQuote]
    revision_note: RevisionNoteDraft
    updated_memory: MemoryProfile


@dataclass
class PipelineResult:
    room_summary: str
    overall_feedback: str
    users: list[UserEvaluation]
    mcqs: list[McqOutput]
    critic_retries: int
    remaining_issues: list[str]
    removed_mcqs: int
    critic_skipped: bool
    usage: list[dict[str, Any]]
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class AnalyzeOutcome:
    kind: Literal["insufficient", "analyzed"]
    reason: str | None = None
    result: PipelineResult | None = None


def _build_graph(deps: AgentDeps):
    settings = get_settings()

    async def coach_node(state: GraphState) -> dict[str, Any]:
        started = int(time.time() * 1000)
        data, meta = await deps.coach(state["input"])
        return {"coach": data, "usage": [_usage_entry("coach", started, meta)]}

    async def domain_node(state: GraphState) -> dict[str, Any]:
        started = int(time.time() * 1000)
        data, meta = await deps.domain(state["input"])
        return {"domain": data, "usage": [_usage_entry("domain", started, meta)]}

    async def synth_node(state: GraphState) -> dict[str, Any]:
        started = int(time.time() * 1000)
        coach = state["coach"]
        domain = state["domain"]
        assert coach is not None and domain is not None
        prev_issues = state.get("critic_issues") or []
        data, meta, issues = await deps.synth(state["input"], coach, domain, prev_issues)
        return {
            "synth": data,
            "synth_issues": issues,
            "usage": [_usage_entry("synth", started, meta)],
        }

    async def critic_node(state: GraphState) -> dict[str, Any]:
        started = int(time.time() * 1000)
        issues = list(state.get("synth_issues") or [])
        skipped = False
        meta: LlmMeta | None = None
        retries = state.get("critic_retries") or 0

        if not issues:
            coach = state["coach"]
            domain = state["domain"]
            synth = state["synth"]
            assert coach is not None and domain is not None and synth is not None
            try:
                critic_out, meta = await deps.critic(state["input"], coach, domain, synth)
                if critic_out.verdict == "fail":
                    issues = [f"{i.area}: {i.detail}" for i in critic_out.issues]
                    if not issues:
                        issues = ["other: the reviewer rejected the material without giving details"]
            except Exception as exc:
                skipped = True
                logger.warning("critic_unavailable_accepting_code_checks", extra={"error": str(exc)})

        should_retry = bool(issues) and retries < settings.max_critic_retries
        return {
            "critic_issues": issues,
            "critic_retries": retries + 1 if should_retry else retries,
            "critic_skipped": skipped or bool(state.get("critic_skipped")),
            "accepted": not should_retry,
            "usage": [_usage_entry("critic", started, meta)],
        }

    def route_after_critic(state: GraphState) -> str:
        return END if state.get("accepted") else "synthStep"

    builder = StateGraph(GraphState)
    builder.add_node("coachStep", coach_node)
    builder.add_node("domainStep", domain_node)
    builder.add_node("synthStep", synth_node)
    builder.add_node("criticStep", critic_node)

    builder.add_edge(START, "coachStep")
    builder.add_edge(START, "domainStep")
    builder.add_edge(["coachStep", "domainStep"], "synthStep")
    builder.add_edge("synthStep", "criticStep")
    builder.add_conditional_edges("criticStep", route_after_critic, {END: END, "synthStep": "synthStep"})
    return builder.compile()


def _assemble_result(inp: PipelineInput, state: GraphState) -> PipelineResult:
    coach = state["coach"]
    domain = state["domain"]
    raw_synth = state["synth"]
    assert coach is not None and domain is not None and raw_synth is not None

    clean_synth, removed_mcqs = sanitize_synth(inp, raw_synth)
    coach_map = {s.userId: s for s in coach.speakers}
    domain_map = {s.userId: s for s in domain.speakers}
    synth_map = {u.userId: u for u in clean_synth.perUser}

    users: list[UserEvaluation] = []
    for p in inp.participants:
        c = coach_map.get(p.userId)
        d = domain_map.get(p.userId)
        u = synth_map.get(p.userId)
        if not c or not d or not u:
            raise TransientError(f"the AI result did not cover {p.displayName} completely")
        overall = round(0.5 * c.communicationScore + 0.5 * d.domainScore)
        um = u.updatedMemory
        users.append(
            UserEvaluation(
                user_id=p.userId,
                communication_score=c.communicationScore,
                domain_score=round(d.domainScore),
                overall_score=overall,
                participation_weight=c.participationWeight,
                strengths=u.strengths,
                improvements=u.improvements,
                grounded_quotes=d.groundedQuotes,
                revision_note=u.revisionNote,
                updated_memory=MemoryProfile(
                    recurringWeaknesses=um.recurringWeaknesses[:8],
                    improvedAreas=um.improvedAreas[:8],
                    masteredTopics=um.masteredTopics[:8],
                    recentFocus=[um.recentFocus] if um.recentFocus else [],
                ),
            )
        )

    return PipelineResult(
        room_summary=clean_synth.roomSummary,
        overall_feedback=clean_synth.overallFeedback,
        users=users,
        mcqs=clean_synth.mcqs,
        critic_retries=state.get("critic_retries") or 0,
        remaining_issues=state.get("critic_issues") or [],
        removed_mcqs=removed_mcqs,
        critic_skipped=bool(state.get("critic_skipped")),
        usage=state.get("usage") or [],
        raw={
            "coach": coach.model_dump(),
            "domain": domain.model_dump(),
            "synth": raw_synth.model_dump(),
        },
    )


async def run_pipeline(inp: PipelineInput, deps: AgentDeps | None = None) -> PipelineResult:
    graph = _build_graph(deps or AgentDeps())
    final_state: GraphState = await graph.ainvoke(
        {"input": inp, "critic_retries": 0, "critic_skipped": False, "usage": []},
        config={"recursion_limit": 15},
    )
    return _assemble_result(inp, final_state)


async def analyze_call(inp: PipelineInput, deps: AgentDeps | None = None) -> AnalyzeOutcome:
    is_short, reason = insufficient_speech(inp)
    if is_short:
        return AnalyzeOutcome(kind="insufficient", reason=reason or "not enough speech")
    result = await run_pipeline(inp, deps=deps)
    return AnalyzeOutcome(kind="analyzed", result=result)

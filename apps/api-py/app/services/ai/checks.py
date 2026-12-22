from __future__ import annotations

import re
from dataclasses import dataclass

from app.core.config import get_settings
from app.schemas.ai import DomainOutput, McqOutput, PipelineInput, SynthOutput

_STOP_WORDS = frozenset(
    {
        "the", "and", "for", "that", "this", "with", "are", "was", "were", "you", "your",
        "not", "but", "have", "has", "had", "from", "what", "which", "who", "how", "why",
        "when", "where", "they", "them", "their", "there", "can", "could", "would", "should",
        "will", "about", "into", "than", "then", "also", "its", "our", "his", "her",
    }
)
_NON_WORD_RE = re.compile(r"[^\w\u0900-\u097f\s]", re.UNICODE)
_DEVANAGARI_RE = re.compile(r"[\u0900-\u097f]")
_WS_RE = re.compile(r"\s+")


def normalize(text: str) -> str:
    cleaned = _NON_WORD_RE.sub(" ", text.lower())
    return _WS_RE.sub(" ", cleaned).strip()


def tokens_of(text: str) -> list[str]:
    norm = normalize(text)
    return norm.split(" ") if norm else []


def content_tokens(text: str) -> list[str]:
    return [t for t in tokens_of(text) if len(t) > 2 and t not in _STOP_WORDS]


@dataclass(frozen=True)
class SpeakingStats:
    per_user: dict[str, tuple[int, int]]  # user_id -> (segments, words)
    shares: dict[str, float]


def speaking_stats(inp: PipelineInput) -> SpeakingStats:
    counts: dict[str, list[int]] = {p.userId: [0, 0] for p in inp.participants}
    for seg in inp.segments:
        if seg.userId in counts:
            counts[seg.userId][0] += 1
            counts[seg.userId][1] += len(seg.text.split())
    total_words = sum(v[1] for v in counts.values()) or 1
    per_user = {uid: (v[0], v[1]) for uid, v in counts.items()}
    shares = {uid: round(v[1] / total_words, 2) for uid, v in counts.items()}
    return SpeakingStats(per_user=per_user, shares=shares)


def insufficient_speech(inp: PipelineInput) -> tuple[bool, str | None]:
    settings = get_settings()
    finals = [s for s in inp.segments if s.isFinal]
    if len(finals) < settings.min_total_segments:
        return (
            True,
            f"only {len(finals)} sentences were spoken (at least {settings.min_total_segments} are needed)",
        )
    stats = speaking_stats(inp)
    for p in inp.participants:
        seg_count = stats.per_user.get(p.userId, (0, 0))[0]
        if seg_count < settings.min_segments_per_person:
            verb = "did not speak" if seg_count == 0 else f"spoke only {seg_count} time(s)"
            return (
                True,
                f"{p.displayName} {verb} (at least {settings.min_segments_per_person} are needed)",
            )
    return False, None


def quote_grounded(quote: str, segment_text: str, overlap_threshold: float | None = None) -> bool:
    settings = get_settings()
    threshold = settings.quote_overlap if overlap_threshold is None else overlap_threshold
    q_tokens = tokens_of(quote)
    if not q_tokens:
        return False
    seg_set = set(tokens_of(segment_text))
    hits = sum(1 for t in q_tokens if t in seg_set)
    return (hits / len(q_tokens)) >= threshold


def mcq_grounded(mcq: McqOutput, inp: PipelineInput) -> bool:
    if mcq.groundedSegmentIndex < 0 or mcq.groundedSegmentIndex >= len(inp.segments):
        return False
    seg = inp.segments[mcq.groundedSegmentIndex]
    if mcq.userId is not None and seg.userId != mcq.userId:
        return False
    seg_words = set(content_tokens(seg.text))
    correct_opt = mcq.options[mcq.correctIndex] if 0 <= mcq.correctIndex < len(mcq.options) else ""
    mine = set(content_tokens(f"{mcq.question} {mcq.explanation} {correct_opt}"))
    shared = len(seg_words & mine)
    # Mixed Hindi/Devanagari segments may be rewritten into English inside the MCQ,
    # so require 1 matching original word/phrase instead of 2.
    if _DEVANAGARI_RE.search(seg.text):
        return shared >= 1
    return shared >= (2 if mcq.userId is None else 1)


def check_domain_quotes(inp: PipelineInput, domain: DomainOutput) -> DomainOutput:
    updated_speakers = []
    for sp in domain.speakers:
        kept_quotes = []
        for q in sp.groundedQuotes:
            if 0 <= q.segmentIndex < len(inp.segments):
                seg = inp.segments[q.segmentIndex]
                if seg.userId == sp.userId and quote_grounded(q.quote, seg.text):
                    kept_quotes.append(q)
        updated_speakers.append(sp.model_copy(update={"groundedQuotes": kept_quotes}))
    return domain.model_copy(update={"speakers": updated_speakers})


def check_synth(inp: PipelineInput, synth: SynthOutput) -> list[str]:
    settings = get_settings()
    issues: list[str] = []
    ids = [p.userId for p in inp.participants]
    id_set = set(ids)
    seen: set[str] = set()

    for u in synth.perUser:
        if u.userId not in id_set:
            issues.append(f"perUser has an unknown userId: {u.userId}")
        elif u.userId in seen:
            issues.append(f"perUser has userId twice: {u.userId}")
        seen.add(u.userId)
        if len(u.revisionNote.markdown) < 200:
            issues.append(f"the revision note for {u.userId} is too short (under 200 characters)")

    for uid in ids:
        if uid not in seen:
            issues.append(f"perUser is missing participant {uid}")

    shared_count = sum(1 for m in synth.mcqs if m.userId is None)
    if shared_count != settings.shared_mcq_count:
        issues.append(
            f"expected exactly {settings.shared_mcq_count} shared questions (userId null) but got {shared_count}"
        )
    for uid in ids:
        personal_count = sum(1 for m in synth.mcqs if m.userId == uid)
        if personal_count != settings.personal_mcq_count:
            issues.append(
                f"expected exactly {settings.personal_mcq_count} personal questions for {uid} but got {personal_count}"
            )

    for idx, m in enumerate(synth.mcqs):
        if m.userId is not None and m.userId not in id_set:
            issues.append(f"question {idx} has an unknown userId")
        if len({normalize(o) for o in m.options}) != 4:
            issues.append(f"question {idx} does not have 4 different options")
        if m.groundedSegmentIndex < 0 or m.groundedSegmentIndex >= len(inp.segments):
            issues.append(
                f"question {idx} points to segment {m.groundedSegmentIndex}, which does not exist"
            )
        elif not mcq_grounded(m, inp):
            author = inp.segments[m.groundedSegmentIndex].userId
            if m.userId is not None and author != m.userId:
                issues.append(
                    f"question {idx} is a personal question for one person but segment "
                    f"{m.groundedSegmentIndex} was spoken by someone else; use a segment spoken by that same person"
                )
            else:
                issues.append(
                    f"question {idx} does not match the content of segment {m.groundedSegmentIndex}"
                )
    return issues


def sanitize_synth(inp: PipelineInput, synth: SynthOutput) -> tuple[SynthOutput, int]:
    id_set = {p.userId for p in inp.participants}
    kept = [
        m
        for m in synth.mcqs
        if (m.userId is None or m.userId in id_set)
        and len({normalize(o) for o in m.options}) == 4
        and mcq_grounded(m, inp)
    ]
    return synth.model_copy(update={"mcqs": kept}), len(synth.mcqs) - len(kept)

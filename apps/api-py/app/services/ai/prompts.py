from __future__ import annotations

import json
import re
from typing import Any

from app.core.config import get_settings
from app.schemas.ai import PipelineInput
from app.services.ai.checks import speaking_stats

_WS_RE = re.compile(r"\s+")

COACH_SYSTEM = (
    "You are an experienced spoken-English and communication coach reviewing live practice conversations "
    "between learners (many of whom mix Hindi, Hinglish, and English). "
    "Your main goal is to help each speaker improve their SPOKEN ENGLISH fluency, grammar, sentence structure, "
    "vocabulary, clarity, and confidence — using the exact transcript as evidence. "
    "Notice filler words (uh, like, basically), awkward phrasing, grammar mistakes, rambling, "
    "and moments where a speaker switched to Hindi/Hinglish instead of expressing the thought in natural English. "
    "Keep any quoted words EXACTLY as spoken (including Hindi or Hinglish). Never translate a quote inside the quote field. "
    "Scoring from 0 to 100: 50 is average, 70 is clear and good, 85+ is fluent and natural, below 30 needs major practice. "
    "Be honest, supportive, and specific. Reply with one JSON object only."
)

DOMAIN_SYSTEM = (
    "You are an English expression and clarity reviewer evaluating live practice conversations "
    "(speakers may mix Hindi, Hinglish, and English). "
    "Audit HOW clearly and accurately each speaker expressed their ideas in English: grammar accuracy, "
    "word choice/vocabulary precision, sentence completeness, whether they stayed on topic, and natural phrasing. "
    "Quotes MUST be copied verbatim from the transcript (never translate the quoted text itself — put the improved "
    "English version in the 'note' field). "
    "Scoring from 0 to 100: 50 is average, 70 is good clarity and vocabulary, 85+ is strong fluent expression, below 30 is poor. "
    "Never invent facts or quotes. Reply with one JSON object only."
)

SYNTH_SYSTEM = (
    "You are a friendly spoken-English tutor turning two reviews of a real conversation into practical "
    "English-improvement study material: feedback, a personal revision note with real 'What you said -> Better English' "
    "corrections, and English-practice multiple choice questions. "
    "Always preserve the speaker's actual Hindi/Hinglish/English words when showing what they said, "
    "then give natural, everyday English improvements. Speak directly to each person as 'you' in their note. "
    "Reply with one JSON object only."
)

CRITIC_SYSTEM = (
    "You are a strict quality reviewer for English-improvement study material created from a conversation transcript. "
    "Check that: (1) EVERY MCQ actually tests ENGLISH improvement (grammar, natural phrasing, vocabulary, "
    "or expressing a Hindi/Hinglish/awkward sentence in clear English) — FAIL any trivia question like "
    "'what did X say', 'who mentioned Y', or 'what was their favorite...'; "
    "(2) every MCQ has exactly ONE unambiguously correct answer and 3 clear wrong options; "
    "(3) the explanation accurately explains why the English option is better; "
    "(4) revision notes and feedback match the scores and faithfully quote the real transcript. "
    "Reply with one JSON object only."
)


def _clip(text: str) -> str:
    limit = get_settings().max_segment_chars
    clean = _WS_RE.sub(" ", text).strip()
    return clean if len(clean) <= limit else clean[:limit] + "..."


def render_participants(inp: PipelineInput) -> str:
    return "\n".join(f"- {p.displayName} (userId: {p.userId})" for p in inp.participants)


def render_transcript(inp: PipelineInput) -> str:
    return "\n".join(f"[{i}] {s.displayName}: {_clip(s.text)}" for i, s in enumerate(inp.segments))


def _render_shares(inp: PipelineInput) -> str:
    stats = speaking_stats(inp)
    return "\n".join(
        f"- {p.displayName}: {round(stats.shares.get(p.userId, 0.0) * 100)}% of the words"
        for p in inp.participants
    )


def _render_memory(inp: PipelineInput) -> str:
    lines: list[str] = []
    for p in inp.participants:
        m = inp.memories.get(p.userId)
        if not m:
            lines.append(f"- {p.displayName} (userId: {p.userId}): no history yet")
        else:
            lines.append(
                f"- {p.displayName} (userId: {p.userId}): "
                f"recurring weaknesses: {json.dumps(m.recurringWeaknesses)}; "
                f"improved areas: {json.dumps(m.improvedAreas)}; "
                f"mastered topics: {json.dumps(m.masteredTopics)}; "
                f"recent focus: {json.dumps(m.recentFocus)}"
            )
    return "\n".join(lines)


def render_header(inp: PipelineInput) -> str:
    topic_label = inp.topic or "(none)"
    curated = (
        f"{inp.matchedTopic.title} [{inp.matchedTopic.category}]" if inp.matchedTopic else "(none)"
    )
    return "\n".join(
        [
            f"Mode: {inp.mode} ({'rated' if inp.isRated else 'casual'}), {inp.durationMinutes} minutes",
            f"Topic typed by the host: {topic_label}",
            f"Closest curated topic: {curated}",
            "",
            "Participants:",
            render_participants(inp),
            "",
            "Verbatim Transcript (keep exact Hindi/Hinglish/English words as spoken):",
            render_transcript(inp),
        ]
    )


def coach_prompt(inp: PipelineInput) -> str:
    return "\n".join(
        [
            render_header(inp),
            "",
            "Speaking share (counted by us, do not recount):",
            _render_shares(inp),
            "",
            "Return JSON exactly in this shape:",
            '{"speakers":[{"userId":"<userId from Participants>","communicationScore":<0-100>,"strengths":["<specific English communication strength>"],"improvements":["<specific English grammar/fluency/phrasing improvement with an example>"],"segmentRefs":[<segment indexes>]}]}',
            "Give exactly one entry for each participant. Focus on spoken English fluency, grammar, fillers, sentence flow, and Hindi-to-English expression.",
        ]
    )


def domain_prompt(inp: PipelineInput) -> str:
    return "\n".join(
        [
            render_header(inp),
            "",
            "Return JSON exactly in this shape:",
            '{"speakers":[{"userId":"<userId from Participants>","domainScore":<0-100>,"groundedQuotes":[{"segmentIndex":<int>,"quote":"<words copied EXACTLY as spoken from that segment>","note":"<English coaching note: better natural English phrasing, grammar fix, or vocabulary upgrade>"}]}],"issues":{"factualErrors":["<repeated grammar errors>"],"missedTradeoffs":["<missed vocabulary/expression opportunities>"],"offTopicDrift":["<Hindi/Hinglish phrases that should be practiced in English>"]}}',
            "Give exactly one entry for each participant, with 1 to 3 verbatim quotes each.",
            "Each quote MUST be copied verbatim from a segment spoken BY THAT PERSON (do not translate the quote itself). Put the corrected English version inside 'note'.",
        ]
    )


def synth_prompt(
    inp: PipelineInput,
    coach_obj: Any,
    domain_obj: Any,
    previous_issues: list[str] | None = None,
) -> str:
    settings = get_settings()
    lines = [
        render_header(inp),
        "",
        "What we already know about each person from earlier calls:",
        _render_memory(inp),
        "",
        "Communication review (scores are final, do not change them):",
        json.dumps(coach_obj),
        "",
        "English expression review (scores are final, do not change them):",
        json.dumps(domain_obj),
        "",
        "Return JSON exactly in this shape:",
        '{"roomSummary":"<2-3 sentences summarizing their conversation and overall English level>",'
        '"overallFeedback":"<3-4 practical sentences on how both speakers can improve their spoken English>",'
        '"perUser":[{"userId":"<userId>","strengths":["..."],"improvements":["..."],'
        '"revisionNote":{"title":"...","markdown":"...","keyTakeaways":["..."]},'
        '"updatedMemory":{"recurringWeaknesses":["..."],"improvedAreas":["..."],"masteredTopics":["..."],"recentFocus":"<one sentence>"}}],'
        '"mcqs":[{"userId":"<userId or null>","question":"...","options":["A","B","C","D"],"correctIndex":<0-3>,"explanation":"...","groundedSegmentIndex":<int>}]}',
        "",
        "Strict Rules:",
        "- Exactly one perUser entry for each participant.",
        "- strengths and improvements: 2 to 4 concrete, friendly sentences focused on spoken English (grammar, natural phrasing, vocabulary, sentence structure, fillers, reducing Hindi fallbacks).",
        '- revisionNote.markdown: 180 to 380 words, with these exact headings:\n'
        '  "## What went well"\n'
        '  "## English corrections (What you said → Better English)" (quote 3 to 5 exact sentences/phrases from this person in the transcript — including any Hindi/Hinglish — and give a natural English rewrite + brief reason)\n'
        '  "## Vocabulary & phrases to learn" (4 to 6 useful English phrases related to this conversation)\n'
        '  "## Practice for next time" (2 or 3 short speaking exercises)',
        "- keyTakeaways: 3 to 5 short, actionable English tips.",
        "- updatedMemory: track recurring English habits (e.g., tense errors, filler words, Hindi code-switching, incomplete sentences). Move fixed habits to improvedAreas.",
        f"- mcqs: EXACTLY {settings.shared_mcq_count} shared English-improvement questions (userId null) plus EXACTLY {settings.personal_mcq_count} personal English-improvement questions for EACH participant (userId set to that person).",
        "- IMPORTANT — EVERY MCQ MUST IMPROVE ENGLISH! Only ask questions like:\n"
        '  * "Which is the most natural and grammatically correct English way to say: \'<exact phrase from segment>\'?"\n'
        '  * "Which word best replaces \'<word>\' to make this sentence sound clearer and more natural?"\n'
        '  * "What is the grammar mistake in this sentence: \'<exact phrase from segment>\'?"\n'
        '  * "How can you express \'<Hindi/Hinglish phrase from segment>\' smoothly in English?"',
        '- NEVER ask trivia or memory questions like "What did X say?", "Who mentioned Y?", "What is their favorite game?", or "According to segment 3...".',
        "- Quote the exact words/phrase from groundedSegmentIndex inside the question so the grounding check passes and learners see their real sentence.",
        "- Each personal MCQ must use a groundedSegmentIndex spoken BY THAT SAME USER.",
        '- Every question has 4 distinct options with exactly one clearly correct answer; vary correctIndex across 0,1,2,3; never use "all of the above".',
    ]
    if previous_issues:
        lines.extend(["", "A reviewer rejected your previous answer for these reasons. Fix every one of them:"])
        lines.extend(f"- {issue}" for issue in previous_issues)
    return "\n".join(lines)


def critic_prompt(inp: PipelineInput, coach_obj: Any, domain_obj: Any, synth_obj: Any) -> str:
    return "\n".join(
        [
            render_header(inp),
            "",
            "Communication review:",
            json.dumps(coach_obj),
            "",
            "English expression review:",
            json.dumps(domain_obj),
            "",
            "Study material to check:",
            json.dumps(synth_obj),
            "",
            "Return JSON exactly in this shape:",
            '{"verdict":"pass" or "fail","issues":[{"area":"mcq" or "feedback" or "notes" or "scores" or "other","detail":"<what is wrong and where>"}]}',
            'Use "fail" if ANY MCQ is a trivia/recall question ("what did X say", "who likes Y") instead of an English-improvement question, if an answer is grammatically wrong or ambiguous, or if feedback contradicts the scores.',
        ]
    )

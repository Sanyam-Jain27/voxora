from __future__ import annotations

import json
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from app.core.config import get_settings
from app.core.errors import LlmCallError, PermanentError, TransientError
from app.core.metrics import LLM_CALLS_TOTAL, LLM_FALLBACKS_TOTAL, LLM_TOKENS_TOTAL
from app.services.llm.providers import (
    LlmRaw,
    LlmRequest,
    ProviderConfig,
    ProviderName,
    call_provider,
    to_call_error,
)

T = TypeVar("T", bound=BaseModel)

_FENCE_RE = re.compile(r"^```(?:json)?\s*([\s\S]*?)\s*```$", re.IGNORECASE)


@dataclass
class LlmMeta:
    provider: ProviderName
    model: str
    fell_back: bool
    calls: int
    ms: int
    input_tokens: int | None = None
    output_tokens: int | None = None
    failures: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "model": self.model,
            "fellBack": self.fell_back,
            "calls": self.calls,
            "ms": self.ms,
            "inputTokens": self.input_tokens,
            "outputTokens": self.output_tokens,
            "failures": self.failures,
        }


def provider_order() -> list[ProviderName]:
    settings = get_settings()
    return ["groq", "gemini"] if settings.llm_primary == "groq" else ["gemini", "groq"]


def provider_status() -> list[dict[str, Any]]:
    settings = get_settings()
    out: list[dict[str, Any]] = []
    for name in provider_order():
        if name == "gemini":
            out.append({"name": "gemini", "model": settings.gemini_model, "configured": bool(settings.gemini_api_key)})
        else:
            out.append({"name": "groq", "model": settings.groq_model, "configured": bool(settings.groq_api_key)})
    return out


def resolve_providers(
    only: list[ProviderName] | None = None,
    timeout_ms: int | None = None,
) -> list[ProviderConfig]:
    settings = get_settings()
    wanted = [n for n in provider_order() if (only is None or n in only)]
    configs: list[ProviderConfig] = []
    for name in wanted:
        api_key = settings.gemini_api_key if name == "gemini" else settings.groq_api_key
        if not api_key:
            continue
        configs.append(
            ProviderConfig(
                name=name,
                api_key=api_key,
                model=settings.gemini_model if name == "gemini" else settings.groq_model,
                timeout_ms=timeout_ms or settings.llm_timeout_ms,
                groq_reasoning_effort=settings.groq_reasoning_effort,
                gemini_thinking_level=settings.gemini_thinking_level,
            )
        )
    return configs


def extract_json(text: str) -> Any:
    cleaned = text.strip()
    match = _FENCE_RE.match(cleaned)
    if match:
        cleaned = match.group(1).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        return json.loads(cleaned[start : end + 1])
    raise ValueError("no JSON object found in the answer")


def try_parse(schema: type[T], text: str) -> tuple[T | None, str | None]:
    try:
        raw_obj = extract_json(text)
    except Exception as exc:
        return None, str(exc)
    try:
        return schema.model_validate(raw_obj), None
    except ValidationError as exc:
        issues = []
        for err in exc.errors()[:5]:
            loc = ".".join(str(p) for p in err.get("loc", ())) or "root"
            issues.append(f"{loc}: {err.get('msg', 'invalid')}")
        return None, "; ".join(issues)


async def generate_json(
    schema: type[T],
    req: LlmRequest,
    *,
    providers: list[ProviderConfig] | None = None,
    caller: Callable[[ProviderConfig, LlmRequest], Awaitable[LlmRaw]] = call_provider,
) -> tuple[T, LlmMeta]:
    resolved = providers if providers is not None else resolve_providers()
    if not resolved:
        raise PermanentError(
            "no AI provider is configured (set GEMINI_API_KEY and/or GROQ_API_KEY)"
        )

    failures: list[LlmCallError] = []
    started = time.monotonic()
    total_calls = 0

    for idx, p in enumerate(resolved):
        prompt_user = req.user
        if idx > 0:
            LLM_FALLBACKS_TOTAL.labels(from_provider=resolved[idx - 1].name, to_provider=p.name).inc()

        for attempt in (1, 2):
            try:
                raw = await caller(
                    p,
                    LlmRequest(
                        system=req.system,
                        user=prompt_user,
                        temperature=req.temperature,
                        max_output_tokens=req.max_output_tokens,
                    ),
                )
                total_calls += 1
            except Exception as exc:
                err = to_call_error(p.name, exc)
                failures.append(err)
                LLM_CALLS_TOTAL.labels(provider=p.name, model=p.model, status=err.kind).inc()
                break

            parsed, issue = try_parse(schema, raw.text)
            if parsed is not None:
                LLM_CALLS_TOTAL.labels(provider=p.name, model=p.model, status="ok").inc()
                if raw.input_tokens:
                    LLM_TOKENS_TOTAL.labels(provider=p.name, kind="input").inc(raw.input_tokens)
                if raw.output_tokens:
                    LLM_TOKENS_TOTAL.labels(provider=p.name, kind="output").inc(raw.output_tokens)
                return (
                    parsed,
                    LlmMeta(
                        provider=p.name,
                        model=p.model,
                        fell_back=idx > 0,
                        calls=total_calls,
                        ms=int((time.monotonic() - started) * 1000),
                        input_tokens=raw.input_tokens,
                        output_tokens=raw.output_tokens,
                        failures=[f"{f.provider}: {f.message}" for f in failures],
                    ),
                )

            if attempt == 2:
                err = LlmCallError("transient", p.name, f"the model returned invalid JSON: {issue}")
                failures.append(err)
                LLM_CALLS_TOTAL.labels(provider=p.name, model=p.model, status="invalid_json").inc()
            else:
                prompt_user = (
                    f"{req.user}\n\nYour previous answer was rejected: {issue}\n"
                    "Return ONLY the corrected JSON object, with no extra text."
                )

    summary = " | ".join(f"{f.provider}: {f.message}" for f in failures)[:600]
    all_permanent = bool(failures) and all(f.kind == "permanent" for f in failures)
    if all_permanent:
        raise PermanentError(f"AI providers failed: {summary}")
    raise TransientError(f"AI providers failed: {summary}")

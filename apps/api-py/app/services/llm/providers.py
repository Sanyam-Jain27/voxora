from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import quote

import httpx

from app.core.errors import LlmCallError

ProviderName = Literal["gemini", "groq"]


@dataclass(frozen=True)
class LlmRequest:
    system: str
    user: str
    temperature: float = 0.3
    max_output_tokens: int = 8192


@dataclass(frozen=True)
class LlmRaw:
    text: str
    input_tokens: int | None = None
    output_tokens: int | None = None


@dataclass(frozen=True)
class ProviderConfig:
    name: ProviderName
    api_key: str
    model: str
    timeout_ms: int
    groq_reasoning_effort: str = "low"
    gemini_thinking_level: str = "low"


def classify_status(status: int) -> Literal["transient", "permanent"]:
    if status in (408, 409, 425, 429) or status >= 500:
        return "transient"
    return "permanent"


def _fail_from_response(provider: ProviderName, resp: httpx.Response) -> LlmCallError:
    body: Any
    try:
        body = resp.json()
    except Exception:
        body = {"raw": resp.text[:300]}
    msg = (
        (body.get("error") or {}).get("message")
        if isinstance(body, dict) and isinstance(body.get("error"), dict)
        else (body.get("raw") if isinstance(body, dict) else None)
    )
    msg_str = str(msg or resp.reason_phrase or "request failed")[:250]
    return LlmCallError(
        kind=classify_status(resp.status_code),
        provider=provider,
        message=f"HTTP {resp.status_code}: {msg_str}",
        status=resp.status_code,
    )


def to_call_error(provider: ProviderName, exc: Exception) -> LlmCallError:
    if isinstance(exc, LlmCallError):
        return exc
    if isinstance(exc, (httpx.TimeoutException,)):
        return LlmCallError("transient", provider, "request timed out")
    return LlmCallError("transient", provider, f"network error: {str(exc)[:200]}")


async def _call_gemini(cfg: ProviderConfig, req: LlmRequest, client: httpx.AsyncClient) -> LlmRaw:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{quote(cfg.model, safe='')}:generateContent"
    gen_cfg: dict[str, Any] = {
        "temperature": req.temperature,
        "maxOutputTokens": req.max_output_tokens,
        "responseMimeType": "application/json",
    }
    if cfg.gemini_thinking_level:
        gen_cfg["thinkingConfig"] = {"thinkingLevel": cfg.gemini_thinking_level}

    resp = await client.post(
        url,
        headers={"Content-Type": "application/json", "x-goog-api-key": cfg.api_key},
        json={
            "systemInstruction": {"parts": [{"text": req.system}]},
            "contents": [{"role": "user", "parts": [{"text": req.user}]}],
            "generationConfig": gen_cfg,
        },
        timeout=cfg.timeout_ms / 1000.0,
    )
    if resp.is_error:
        raise _fail_from_response("gemini", resp)

    body = resp.json()
    block_reason = (body.get("promptFeedback") or {}).get("blockReason")
    if block_reason:
        raise LlmCallError("permanent", "gemini", f"prompt was blocked: {block_reason}")

    candidates = body.get("candidates") or []
    cand = candidates[0] if candidates else {}
    parts = ((cand.get("content") or {}).get("parts")) or []
    text = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict))
    if cand.get("finishReason") == "MAX_TOKENS":
        raise LlmCallError("transient", "gemini", "the answer was cut off (MAX_TOKENS)")
    if not text:
        raise LlmCallError(
            "permanent",
            "gemini",
            f"no text returned (finishReason={cand.get('finishReason') or 'none'})",
        )
    usage = body.get("usageMetadata") or {}
    return LlmRaw(
        text=text,
        input_tokens=usage.get("promptTokenCount"),
        output_tokens=usage.get("candidatesTokenCount"),
    )


async def _call_groq(cfg: ProviderConfig, req: LlmRequest, client: httpx.AsyncClient) -> LlmRaw:
    payload: dict[str, Any] = {
        "model": cfg.model,
        "messages": [
            {"role": "system", "content": req.system},
            {"role": "user", "content": req.user},
        ],
        "temperature": req.temperature,
        "max_completion_tokens": req.max_output_tokens,
        "response_format": {"type": "json_object"},
    }
    if cfg.groq_reasoning_effort and "gpt-oss" in cfg.model:
        payload["reasoning_effort"] = cfg.groq_reasoning_effort

    resp = await client.post(
        "https://api.groq.com/openai/v1/chat/completions",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {cfg.api_key}"},
        json=payload,
        timeout=cfg.timeout_ms / 1000.0,
    )
    if resp.is_error:
        raise _fail_from_response("groq", resp)

    body = resp.json()
    choices = body.get("choices") or []
    choice = choices[0] if choices else {}
    if choice.get("finish_reason") == "length":
        raise LlmCallError("transient", "groq", "the answer was cut off (length)")
    text = (choice.get("message") or {}).get("content")
    if not text:
        raise LlmCallError("permanent", "groq", "no text returned")
    usage = body.get("usage") or {}
    return LlmRaw(
        text=text,
        input_tokens=usage.get("prompt_tokens"),
        output_tokens=usage.get("completion_tokens"),
    )


async def call_provider(
    cfg: ProviderConfig,
    req: LlmRequest,
    client: httpx.AsyncClient | None = None,
) -> LlmRaw:
    try:
        if client is not None:
            return await (_call_gemini(cfg, req, client) if cfg.name == "gemini" else _call_groq(cfg, req, client))
        async with httpx.AsyncClient() as owned:
            return await (_call_gemini(cfg, req, owned) if cfg.name == "gemini" else _call_groq(cfg, req, owned))
    except Exception as exc:
        raise to_call_error(cfg.name, exc) from exc

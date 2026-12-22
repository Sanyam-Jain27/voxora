from __future__ import annotations

import pytest
from pydantic import BaseModel

from app.core.errors import LlmCallError, PermanentError
from app.services.llm.client import extract_json, generate_json
from app.services.llm.providers import LlmRaw, LlmRequest, ProviderConfig, classify_status


class Tiny(BaseModel):
    score: int
    note: str


def test_classify_status():
    assert classify_status(429) == "transient"
    assert classify_status(503) == "transient"
    assert classify_status(401) == "permanent"
    assert classify_status(400) == "permanent"


def test_extract_json_handles_fences_and_prose():
    assert extract_json('```json\n{"score": 80, "note": "good"}\n```') == {"score": 80, "note": "good"}
    assert extract_json('Sure! Here it is: {"score": 70, "note": "ok"} thanks.') == {"score": 70, "note": "ok"}


@pytest.mark.asyncio
async def test_generate_json_repairs_invalid_first_response():
    calls = 0

    async def fake_caller(_cfg: ProviderConfig, _req: LlmRequest) -> LlmRaw:
        nonlocal calls
        calls += 1
        if calls == 1:
            return LlmRaw(text='{"score": "not-an-int"}')
        return LlmRaw(text='{"score": 88, "note": "great"}', input_tokens=10, output_tokens=5)

    providers = [ProviderConfig(name="gemini", api_key="k1", model="m1", timeout_ms=5000)]
    data, meta = await generate_json(Tiny, LlmRequest(system="s", user="u"), providers=providers, caller=fake_caller)
    assert data == Tiny(score=88, note="great")
    assert meta.provider == "gemini"
    assert meta.fell_back is False
    assert meta.calls == 2


@pytest.mark.asyncio
async def test_generate_json_falls_back_to_secondary_provider():
    async def fake_caller(cfg: ProviderConfig, _req: LlmRequest) -> LlmRaw:
        if cfg.name == "gemini":
            raise LlmCallError("transient", "gemini", "HTTP 429: rate limit", status=429)
        return LlmRaw(text='{"score": 75, "note": "fallback ok"}')

    providers = [
        ProviderConfig(name="gemini", api_key="k1", model="gm", timeout_ms=5000),
        ProviderConfig(name="groq", api_key="k2", model="gq", timeout_ms=5000),
    ]
    data, meta = await generate_json(Tiny, LlmRequest(system="s", user="u"), providers=providers, caller=fake_caller)
    assert data.score == 75
    assert meta.provider == "groq"
    assert meta.fell_back is True


@pytest.mark.asyncio
async def test_generate_json_raises_permanent_when_all_permanent():
    async def fake_caller(cfg: ProviderConfig, _req: LlmRequest) -> LlmRaw:
        raise LlmCallError("permanent", cfg.name, "HTTP 401: invalid key", status=401)

    providers = [
        ProviderConfig(name="gemini", api_key="bad", model="gm", timeout_ms=5000),
        ProviderConfig(name="groq", api_key="bad", model="gq", timeout_ms=5000),
    ]
    with pytest.raises(PermanentError):
        await generate_json(Tiny, LlmRequest(system="s", user="u"), providers=providers, caller=fake_caller)

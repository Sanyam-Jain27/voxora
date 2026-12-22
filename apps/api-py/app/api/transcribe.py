from __future__ import annotations

import logging
import re

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.core.config import get_settings
from app.core.rate_limit import user_rate_limit
from app.core.security import AuthUser

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["transcription"])

_MAX_AUDIO_BYTES = 3 * 1024 * 1024  # 3 MB cap per chunk

_HALLUCINATION_PHRASES = frozenset(
    {
        "thank you",
        "thank you.",
        "thank you for watching",
        "thank you for watching.",
        "thanks for watching",
        "thanks for watching.",
        "you",
        "you.",
        "bye",
        "bye.",
        "goodbye",
        "subtitles by",
        "...",
        ".",
        "धन्यवाद",
        "धन्यवाद।",
    }
)

# Persistent HTTP client with keep-alive so every audio chunk avoids a fresh TLS handshake.
_http_client: httpx.AsyncClient | None = None


def _get_http_client() -> httpx.AsyncClient:
    global _http_client
    if _http_client is None or _http_client.is_closed:
        _http_client = httpx.AsyncClient(
            timeout=15.0,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
    return _http_client


def _ext_for_content_type(content_type: str) -> str:
    ct = content_type.lower().split(";")[0].strip()
    if "mp4" in ct or "m4a" in ct or "aac" in ct:
        return "mp4"
    if "ogg" in ct:
        return "ogg"
    if "wav" in ct:
        return "wav"
    if "mpeg" in ct or "mp3" in ct:
        return "mp3"
    return "webm"


def _clean_transcript(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    if not cleaned:
        return ""
    if cleaned.lower() in _HALLUCINATION_PHRASES:
        return ""
    if re.fullmatch(r"[\[\(][^\]\)]{1,40}[\]\)]", cleaned):
        return ""
    return cleaned


@router.post("/transcribe")
async def transcribe_audio_chunk(
    request: Request,
    user: AuthUser = Depends(user_rate_limit("transcribe", user_limit=180, ip_limit=360)),
):
    """Fast verbatim speech-to-text via Groq Whisper v3 Turbo.

    No language is forced so Hindi, Hinglish, and English are preserved exactly as spoken
    (never auto-translated to English). The downstream AI coach uses the real transcript to
    give targeted English-improvement feedback.
    """
    settings = get_settings()
    if not settings.groq_api_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GROQ_API_KEY is not configured for server-side transcription",
        )

    audio_bytes = await request.body()
    if len(audio_bytes) < 600:
        return {"text": ""}
    if len(audio_bytes) > _MAX_AUDIO_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Audio chunk exceeds 3 MB limit",
        )

    content_type = request.headers.get("content-type", "audio/webm")
    ext = _ext_for_content_type(content_type)
    clean_ct = content_type.split(";")[0].strip() or f"audio/{ext}"

    client = _get_http_client()
    try:
        resp = await client.post(
            "https://api.groq.com/openai/v1/audio/transcriptions",
            headers={"Authorization": f"Bearer {settings.groq_api_key}"},
            files={"file": (f"chunk.{ext}", audio_bytes, clean_ct)},
            data={
                "model": "whisper-large-v3-turbo",
                "response_format": "json",
                "temperature": "0",
            },
        )
    except httpx.TimeoutException as exc:
        logger.warning("whisper_timeout", extra={"user_id": user.id, "error": str(exc)})
        return {"text": ""}
    except Exception as exc:
        logger.error("whisper_request_error", extra={"user_id": user.id, "error": str(exc)})
        return {"text": ""}

    if resp.is_error:
        logger.warning(
            "whisper_http_error",
            extra={"user_id": user.id, "status": resp.status_code, "body": resp.text[:200]},
        )
        return {"text": ""}

    payload = resp.json()
    text = _clean_transcript(str(payload.get("text") or ""))
    return {"text": text}

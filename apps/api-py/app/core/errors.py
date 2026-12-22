from __future__ import annotations

from typing import Literal


class HttpError(Exception):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


class TransientError(Exception):
    """Temporary error — safe to retry with exponential backoff."""


class PermanentError(Exception):
    """Non-recoverable error — send directly to DEAD / DLQ."""


class LlmCallError(Exception):
    def __init__(
        self,
        kind: Literal["transient", "permanent"],
        provider: Literal["gemini", "groq"],
        message: str,
        status: int | None = None,
    ) -> None:
        super().__init__(message)
        self.kind = kind
        self.provider = provider
        self.message = message
        self.status = status

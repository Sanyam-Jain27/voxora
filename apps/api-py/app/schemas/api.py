from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict


class ApiModel(BaseModel):
    model_config = ConfigDict(populate_by_name=True)


class HealthResponse(ApiModel):
    status: str
    service: str
    env: str


class ReadinessResponse(ApiModel):
    status: str
    checks: dict[str, bool]


class ProviderStatusItem(ApiModel):
    name: str
    model: str
    configured: bool


class OutboxJobView(ApiModel):
    id: str
    roomId: str
    topic: str | None = None
    mode: str | None = None
    status: str
    attempts: int
    maxAttempts: int
    lastError: str | None = None
    lockedBy: str | None = None
    nextRunAt: str | None = None
    createdAt: str
    updatedAt: str


class PipelineOpsResponse(ApiModel):
    counts: dict[str, int]
    providers: list[ProviderStatusItem]
    kafkaTopics: dict[str, str]
    recentJobs: list[OutboxJobView]
    totals: dict[str, Any]

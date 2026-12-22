from __future__ import annotations

from fastapi import APIRouter, Response, status
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest

from app.core.config import get_settings
from app.db.pool import check_db_health
from app.db.redis import check_redis_health
from app.schemas.api import HealthResponse, ReadinessResponse
from app.services.storage import check_storage_health

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    settings = get_settings()
    return HealthResponse(status="ok", service=settings.app_name, env=settings.env)


@router.get("/ready", response_model=ReadinessResponse)
async def readiness(response: Response) -> ReadinessResponse:
    db_ok = await check_db_health()
    redis_ok = await check_redis_health()
    s3_ok = await check_storage_health()
    checks = {"postgres": db_ok, "redis": redis_ok, "storage": s3_ok}
    all_ok = all(checks.values())
    if not all_ok:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return ReadinessResponse(status="ready" if all_ok else "degraded", checks=checks)


@router.get("/metrics", include_in_schema=False)
async def metrics() -> Response:
    return Response(content=generate_latest(), media_type=CONTENT_TYPE_LATEST)

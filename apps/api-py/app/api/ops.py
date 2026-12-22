from __future__ import annotations

from fastapi import APIRouter, Depends

from app.core.rate_limit import user_rate_limit
from app.core.security import AuthUser
from app.schemas.api import PipelineOpsResponse
from app.services.reports import get_pipeline_ops_snapshot

router = APIRouter(prefix="/api/ops", tags=["ops"])


@router.get("/pipeline", response_model=PipelineOpsResponse)
async def read_pipeline_ops(
    user: AuthUser = Depends(user_rate_limit("ops_pipeline", user_limit=60, ip_limit=120)),
):
    return await get_pipeline_ops_snapshot(user.id)

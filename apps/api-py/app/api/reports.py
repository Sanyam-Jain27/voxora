from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Query

from app.core.rate_limit import user_rate_limit
from app.core.security import AuthUser
from app.services.reports import get_mcqs, get_report, retry_failed_report

router = APIRouter(prefix="/api/rooms", tags=["reports"])


@router.get("/{room_id}/report")
async def read_report(
    room_id: str,
    user: AuthUser = Depends(user_rate_limit("reports_get")),
):
    return await get_report(room_id, user.id)


@router.get("/{room_id}/mcqs")
async def read_mcqs(
    room_id: str,
    answers: Literal["true", "false"] = Query(default="true"),
    user: AuthUser = Depends(user_rate_limit("mcqs_get")),
):
    return await get_mcqs(room_id, user.id, answers == "true")


@router.post("/{room_id}/report/retry")
async def retry_report(
    room_id: str,
    user: AuthUser = Depends(user_rate_limit("reports_retry", user_limit=10, ip_limit=20)),
):
    return await retry_failed_report(room_id, user.id)

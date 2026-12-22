from __future__ import annotations

from fastapi import APIRouter

from app.api import health, me, ops, reports, transcribe

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(reports.router)
api_router.include_router(me.router)
api_router.include_router(ops.router)
api_router.include_router(transcribe.router)

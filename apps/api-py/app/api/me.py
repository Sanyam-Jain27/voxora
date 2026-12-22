from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from app.core.rate_limit import user_rate_limit
from app.core.security import AuthUser
from app.services.personal_notes import (
    create_personal_note,
    delete_personal_note,
    list_personal_notes,
    update_personal_note,
)
from app.services.reports import get_user_progress, list_call_history, list_revision_notes

router = APIRouter(prefix="/api/me", tags=["me"])


class PersonalNoteInput(BaseModel):
    title: str = Field(min_length=1, max_length=140)
    content: str = Field(min_length=1, max_length=20000)
    tags: list[str] = Field(default_factory=list, max_length=8)


@router.get("/revision-notes")
async def read_revision_notes(
    limit: int = Query(default=20, ge=1, le=50),
    cursor: str | None = Query(default=None, max_length=300),
    user: AuthUser = Depends(user_rate_limit("notes_list")),
):
    return await list_revision_notes(user.id, limit, cursor)


@router.get("/personal-notes")
async def read_personal_notes(
    user: AuthUser = Depends(user_rate_limit("personal_notes_list")),
):
    return await list_personal_notes(user.id)


@router.post("/personal-notes", status_code=201)
async def add_personal_note(
    payload: PersonalNoteInput,
    user: AuthUser = Depends(user_rate_limit("personal_notes_write", user_limit=40, ip_limit=80)),
):
    return await create_personal_note(user.id, payload.title, payload.content, payload.tags)


@router.put("/personal-notes/{note_id}")
async def edit_personal_note(
    note_id: str,
    payload: PersonalNoteInput,
    user: AuthUser = Depends(user_rate_limit("personal_notes_write", user_limit=40, ip_limit=80)),
):
    return await update_personal_note(
        user.id, note_id, payload.title, payload.content, payload.tags
    )


@router.delete("/personal-notes/{note_id}")
async def remove_personal_note(
    note_id: str,
    user: AuthUser = Depends(user_rate_limit("personal_notes_write", user_limit=40, ip_limit=80)),
):
    return await delete_personal_note(user.id, note_id)


@router.get("/history")
async def read_call_history(
    limit: int = Query(default=20, ge=1, le=100),
    user: AuthUser = Depends(user_rate_limit("history_list")),
):
    return await list_call_history(user.id, limit)


@router.get("/progress")
async def read_progress(
    user: AuthUser = Depends(user_rate_limit("progress_get")),
):
    return await get_user_progress(user.id)

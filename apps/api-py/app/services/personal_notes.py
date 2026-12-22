from __future__ import annotations

import json
from datetime import datetime
from typing import Any
from uuid import UUID

from app.core.errors import HttpError
from app.db.pool import get_pool


def _parse_tags(val: Any) -> list[str]:
    if isinstance(val, list):
        return [str(t).strip() for t in val if str(t).strip()]
    if isinstance(val, str):
        try:
            loaded = json.loads(val)
            if isinstance(loaded, list):
                return [str(t).strip() for t in loaded if str(t).strip()]
        except json.JSONDecodeError:
            return []
    return []


def _iso(val: Any) -> str:
    if isinstance(val, datetime):
        return val.isoformat()
    return str(val)


def _normalize_tags(tags: list[str] | None) -> list[str]:
    if not tags:
        return []
    seen: set[str] = set()
    cleaned: list[str] = []
    for raw in tags:
        t = raw.strip()[:28]
        if not t:
            continue
        key = t.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(t)
        if len(cleaned) >= 8:
            break
    return cleaned


def _validate_uuid(note_id: str) -> str:
    try:
        return str(UUID(note_id))
    except ValueError as exc:
        raise HttpError(400, "Invalid note id") from exc


def _row_to_view(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "content": row["content"],
        "tags": _parse_tags(row["tags_json"]),
        "createdAt": _iso(row["created_at"]),
        "updatedAt": _iso(row["updated_at"]),
    }


async def list_personal_notes(user_id: str) -> dict[str, Any]:
    pool = get_pool()
    rows = await pool.fetch(
        "SELECT id::text, title, content, tags_json, created_at, updated_at "
        "FROM user_personal_notes WHERE user_id = $1::uuid "
        "ORDER BY updated_at DESC, created_at DESC LIMIT 200",
        user_id,
    )
    return {"notes": [_row_to_view(r) for r in rows]}


async def create_personal_note(
    user_id: str,
    title: str,
    content: str,
    tags: list[str] | None = None,
) -> dict[str, Any]:
    clean_title = title.strip()
    clean_content = content.strip()
    if not clean_title:
        raise HttpError(400, "Title cannot be empty")
    if not clean_content:
        raise HttpError(400, "Note content cannot be empty")

    pool = get_pool()
    row = await pool.fetchrow(
        "INSERT INTO user_personal_notes (user_id, title, content, tags_json) "
        "VALUES ($1::uuid, $2, $3, $4::jsonb) "
        "RETURNING id::text, title, content, tags_json, created_at, updated_at",
        user_id,
        clean_title,
        clean_content,
        json.dumps(_normalize_tags(tags)),
    )
    return {"note": _row_to_view(row)}


async def update_personal_note(
    user_id: str,
    note_id: str,
    title: str,
    content: str,
    tags: list[str] | None = None,
) -> dict[str, Any]:
    nid = _validate_uuid(note_id)
    clean_title = title.strip()
    clean_content = content.strip()
    if not clean_title:
        raise HttpError(400, "Title cannot be empty")
    if not clean_content:
        raise HttpError(400, "Note content cannot be empty")

    pool = get_pool()
    row = await pool.fetchrow(
        "UPDATE user_personal_notes "
        "SET title = $3, content = $4, tags_json = $5::jsonb, updated_at = NOW() "
        "WHERE id = $1::uuid AND user_id = $2::uuid "
        "RETURNING id::text, title, content, tags_json, created_at, updated_at",
        nid,
        user_id,
        clean_title,
        clean_content,
        json.dumps(_normalize_tags(tags)),
    )
    if row is None:
        raise HttpError(404, "Note not found")
    return {"note": _row_to_view(row)}


async def delete_personal_note(user_id: str, note_id: str) -> dict[str, Any]:
    nid = _validate_uuid(note_id)
    pool = get_pool()
    deleted = await pool.fetchval(
        "DELETE FROM user_personal_notes WHERE id = $1::uuid AND user_id = $2::uuid RETURNING id::text",
        nid,
        user_id,
    )
    if not deleted:
        raise HttpError(404, "Note not found")
    return {"deleted": True, "id": deleted}

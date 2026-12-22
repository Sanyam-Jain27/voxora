from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import asyncpg

from app.core.config import get_settings

_pool: asyncpg.Pool | None = None


async def init_db_pool() -> asyncpg.Pool:
    global _pool
    if _pool is not None:
        return _pool
    settings = get_settings()
    _pool = await asyncpg.create_pool(
        dsn=settings.asyncpg_dsn,
        min_size=2,
        max_size=15,
        command_timeout=30,
    )
    async with _pool.acquire() as conn:
        await conn.execute(
            """
            CREATE TABLE IF NOT EXISTS user_personal_notes (
              id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
              user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
              title       TEXT NOT NULL,
              content     TEXT NOT NULL,
              tags_json   JSONB NOT NULL DEFAULT '[]',
              created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS user_personal_notes_user_idx
              ON user_personal_notes (user_id, updated_at DESC);
            """
        )
    return _pool


async def close_db_pool() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


def get_pool() -> asyncpg.Pool:
    if _pool is None:
        raise RuntimeError("Database pool has not been initialized")
    return _pool


@asynccontextmanager
async def transaction() -> AsyncIterator[asyncpg.Connection]:
    pool = get_pool()
    async with pool.acquire() as conn, conn.transaction():
        yield conn


async def check_db_health() -> bool:
    try:
        pool = get_pool()
        val = await pool.fetchval("SELECT 1")
        return val == 1
    except Exception:
        return False

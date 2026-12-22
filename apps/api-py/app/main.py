from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.router import api_router
from app.core.config import get_settings
from app.core.errors import HttpError
from app.core.logging import configure_logging, request_id_ctx
from app.core.metrics import HTTP_LATENCY, HTTP_REQUESTS
from app.db.pool import close_db_pool, init_db_pool
from app.db.redis import close_redis, init_redis
from app.services.kafka_bus import disconnect_producer
from app.services.outbox_relay import run_outbox_relay
from app.worker import run_outbox_polling_worker

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    configure_logging(settings.log_level)
    logger.info("service_starting", extra={"service": settings.app_name, "env": settings.env})

    await init_db_pool()
    await init_redis()

    bg_stop = asyncio.Event()
    bg_tasks: list[asyncio.Task[None]] = []
    if settings.embed_outbox_relay and settings.worker_mode.lower() == "kafka":
        bg_tasks.append(asyncio.create_task(run_outbox_relay(bg_stop)))
    if settings.embed_ai_worker and settings.worker_mode.lower() == "outbox":
        bg_tasks.append(asyncio.create_task(run_outbox_polling_worker(bg_stop)))

    yield

    logger.info("service_stopping")
    if bg_tasks:
        bg_stop.set()
        for task in bg_tasks:
            with suppress(asyncio.CancelledError):
                await task
    await disconnect_producer()
    await close_redis()
    await close_db_pool()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Voxora AI Pipeline Service",
        version="1.0.0",
        description=(
            "Production FastAPI service for Voxora Part 2: AI call reports, MCQs, "
            "revision notes, learner AI memory, and transactional outbox observability."
        ),
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def request_context_middleware(request: Request, call_next):
        req_id = request.headers.get("x-request-id") or str(uuid4())
        token = request_id_ctx.set(req_id)
        started = time.perf_counter()
        status_code = 500
        try:
            response = await call_next(request)
            status_code = response.status_code
            response.headers["X-Request-ID"] = req_id
            return response
        finally:
            elapsed = time.perf_counter() - started
            route = request.scope.get("route")
            route_path = getattr(route, "path", request.url.path)
            HTTP_REQUESTS.labels(
                method=request.method,
                route=route_path,
                status=str(status_code),
            ).inc()
            HTTP_LATENCY.labels(method=request.method, route=route_path).observe(elapsed)
            request_id_ctx.reset(token)

    @app.exception_handler(HttpError)
    async def http_error_handler(_request: Request, exc: HttpError):
        return JSONResponse(status_code=exc.status_code, content={"error": exc.message})

    @app.exception_handler(Exception)
    async def unhandled_error_handler(_request: Request, exc: Exception):
        logger.exception("unhandled_exception", extra={"error": str(exc)})
        return JSONResponse(status_code=500, content={"error": "Something went wrong"})

    app.include_router(api_router)
    return app


app = create_app()

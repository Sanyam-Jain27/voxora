# Voxora

Real-time debate and group discussion platform featuring Redis-backed matchmaking, WebRTC audio rooms, transactional outbox event dispatch over Kafka, a production **Python FastAPI + LangGraph** multi-agent AI coaching pipeline, deterministic ELO settlement, and a polished React + TypeScript web app.

## Repository Layout

| Service | Stack | Responsibility |
|---------|-------|----------------|
| [`apps/api`](./apps/api) | Node.js, Express 5, TypeScript, Socket.IO | **Part 1** — JWT auth, Redis rate limiting, rooms, matchmaking, WebRTC signaling, S3/R2 transcript finalization, transactional outbox write |
| [`apps/api-py`](./apps/api-py) | Python 3.13, FastAPI, LangGraph, aiokafka, asyncpg, Pydantic v2 | **Part 2** — Outbox relay (`SKIP LOCKED`), Kafka AI worker, 4-agent LangGraph pipeline (Coach, Domain, Synthesizer, Critic), deterministic pairwise ELO, Redis sliding-window rate limiting, Prometheus metrics, reports/notes/MCQs/analytics/ops APIs |
| [`apps/web`](./apps/web) | Vite, React 19, TypeScript, Tailwind CSS v4, Recharts | Complete web UI for Auth, Dashboard, Matchmaking Arena, Live Call Room, AI Report & Interactive MCQs, Revision Notes Library, ELO Analytics, and AI Pipeline Ops |

## Quick Start

```bash
# 1. Start infrastructure (Postgres, Redis, SeaweedFS S3, Kafka)
docker compose up -d

# 2. Part 1 API (port 4000)
cd apps/api && cp .env.example .env && npm install && npm run db:migrate && npm run db:seed && npm run dev

# 3. Part 2 FastAPI Service & AI Worker (port 8000)
cd apps/api-py && python3 -m venv .venv && source .venv/bin/activate && pip install -e ".[dev]"
uvicorn app.main:app --reload --port 8000
python -m app.worker

# 4. Frontend (port 5173)
cd apps/web && cp .env.example .env && npm install && npm run dev
```

## Verification

- **Python tests & lint**: `cd apps/api-py && .venv/bin/pytest && .venv/bin/ruff check app tests`
- **Frontend typecheck & build**: `cd apps/web && npm run typecheck && npm run build`

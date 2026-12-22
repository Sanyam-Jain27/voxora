# Voxora AI Service (Part 2 — Python FastAPI)

Production-grade **Part 2** backend for Voxora built with **FastAPI**, **asyncpg**, **aiokafka**, **LangGraph**, **Pydantic v2**, **Redis**, and **Prometheus metrics**.

It shares the exact PostgreSQL schema, S3/R2/SeaweedFS bucket, Kafka topics, and HS256 JWT secret with `apps/api` (Part 1), so both services run side-by-side without changing a single table or contract.

## Architecture

```mermaid
flowchart LR
  P1["Part 1 API (Node/Express)"] -->|Single Tx| PG[(PostgreSQL)]
  PG -->|ai_outbox: PENDING| Relay["Outbox Relay\nFOR UPDATE SKIP LOCKED"]
  Relay -->|roomId key| K1["Kafka\nvoxora.transcript.finalized"]
  K1 --> Worker["Kafka AI Worker\n(app.worker)"]
  Worker -->|Read transcript| S3[(S3 / SeaweedFS / R2)]
  Worker --> LG["LangGraph Pipeline\nCoach || Domain -> Synth -> Critic"]
  LG -->|Gemini primary / Groq fallback| LLM["LLM Providers"]
  Worker -->|Single Tx + ELO| PG
  Worker -->|Dead / Exhausted| DLQ["Kafka\nvoxora.transcript.dlq"]
  API["FastAPI Service\n(app.main)"] --> PG
  API --> Redis[(Redis Sliding Window RL)]
  Web["apps/web (React/Vite)"] --> API
```

## Key Engineering Highlights

- **Transactional Outbox Pattern** (`app/services/outbox_relay.py`): Uses `FOR UPDATE SKIP LOCKED` to publish `PENDING` rows to Kafka safely across multiple replicas.
- **Idempotent Kafka Worker** (`app/worker.py`, `app/services/outbox_state.py`): Atomic compare-and-swap claiming, exponential backoff retries, stuck-job reaper for crashed workers, and best-effort DLQ publishing.
- **LangGraph Multi-Agent Pipeline** (`app/services/ai/pipeline.py`): Runs `Communication Coach` and `Domain Reviewer` in parallel, merges via `Synthesizer` with learner AI memory, enforces deterministic code checks (quote overlap, MCQ grounding, speaker coverage), and gates with `Critic` (max 1 retry).
- **Multi-Provider LLM Client** (`app/services/llm/client.py`): Gemini primary with Groq fallback, automatic 1-shot JSON schema repair, transient vs permanent HTTP status classification, token & fallback Prometheus counters.
- **Deterministic ELO Engine** (`app/services/elo.py`): Pure pairwise ELO calculation (supports 1v1 and 3–4 player GD weighted by `1 / (n - 1)`), never delegated to an LLM.
- **Sliding Window Counter Rate Limiter** (`app/core/rate_limit.py`): Atomic O(1) Redis Lua script weighted across previous & current buckets, keyed by IP + User ID, with fail-open resilience.
- **Observability**: Structured JSON logs with `X-Request-ID`, `room_id`, and `worker_id`; `/health`, `/ready`, `/metrics` (Prometheus), and `/api/ops/pipeline`.

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Liveness probe |
| `GET` | `/ready` | Readiness probe (Postgres, Redis, S3) |
| `GET` | `/metrics` | Prometheus metrics |
| `GET` | `/api/rooms/{room_id}/report` | Call AI report, scores, ELO delta, scoreboard, MCQs |
| `GET` | `/api/rooms/{room_id}/mcqs` | Shared + personal MCQs (`?answers=true\|false`) |
| `POST` | `/api/rooms/{room_id}/report/retry` | Re-queue a `DEAD`/`FAILED` analysis job |
| `GET` | `/api/me/revision-notes` | Cursor-paginated revision notes + AI memory |
| `GET` | `/api/me/history` | User call history with scores, ELO deltas & status |
| `GET` | `/api/me/progress` | Score & ELO progression series + aggregate stats |
| `GET` | `/api/ops/pipeline` | Live outbox queue depth, recent jobs, LLM status |

## Run Locally

```bash
cd apps/api-py
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env  # or let it automatically read ../api/.env

# Terminal 1: FastAPI server
uvicorn app.main:app --reload --port 8000

# Terminal 2: Kafka AI Worker
python -m app.worker

# Terminal 3 (optional, if Part 1 relay isn't running): Outbox Relay
python -m app.relay
```

## Tests

```bash
pytest
```

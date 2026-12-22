from __future__ import annotations

from prometheus_client import Counter, Gauge, Histogram

HTTP_REQUESTS = Counter(
    "voxora_py_http_requests_total",
    "Total HTTP requests handled by the FastAPI service",
    ["method", "route", "status"],
)
HTTP_LATENCY = Histogram(
    "voxora_py_http_request_duration_seconds",
    "HTTP request duration in seconds",
    ["method", "route"],
    buckets=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0),
)

AI_JOBS_TOTAL = Counter(
    "voxora_ai_jobs_total",
    "Total AI worker jobs by outcome",
    ["outcome"],  # completed, insufficient_speech, retried, dead, skipped, invalid
)
AI_JOB_DURATION = Histogram(
    "voxora_ai_job_duration_seconds",
    "End-to-end AI job processing time in seconds",
    buckets=(0.5, 1, 2.5, 5, 10, 20, 40, 60, 120),
)
OUTBOX_PUBLISHED = Counter(
    "voxora_outbox_published_total",
    "Total outbox events published to Kafka by the relay",
)
OUTBOX_DEPTH = Gauge(
    "voxora_outbox_depth",
    "Current count of rows in ai_outbox by status",
    ["status"],
)
LLM_CALLS_TOTAL = Counter(
    "voxora_llm_calls_total",
    "LLM provider calls by provider, agent, and outcome",
    ["provider", "model", "status"],
)
LLM_FALLBACKS_TOTAL = Counter(
    "voxora_llm_fallbacks_total",
    "Total times the LLM client fell back to a secondary provider",
    ["from_provider", "to_provider"],
)
LLM_TOKENS_TOTAL = Counter(
    "voxora_llm_tokens_total",
    "Total LLM tokens consumed",
    ["provider", "kind"],  # kind: input | output
)

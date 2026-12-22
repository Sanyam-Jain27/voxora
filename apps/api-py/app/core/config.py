from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def _parse_int_list(raw: str | list[int], default: list[int]) -> list[int]:
    if isinstance(raw, list):
        return raw
    items = []
    for part in raw.split(","):
        s = part.strip()
        if not s:
            continue
        try:
            val = int(s)
            if val >= 0:
                items.append(val)
        except ValueError:
            continue
    return items or default


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(
            str(Path(__file__).resolve().parents[2] / ".env"),
            str(Path(__file__).resolve().parents[3] / "api" / ".env"),
        ),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    # Server
    app_name: str = "voxora-ai-service"
    env: str = "development"
    port: int = 8000
    log_level: str = "INFO"
    cors_origins: str = "http://localhost:3000,http://localhost:5173"
    embed_outbox_relay: bool = False
    embed_ai_worker: bool = False
    worker_mode: str = "kafka"  # "kafka" (default) or "outbox" (direct DB polling when no Kafka broker)

    # Auth
    jwt_secret: str = Field(default="dev-insecure-change-me", min_length=1)

    # Database & Redis
    database_url: str = "postgres://voxora:voxora_pass@localhost:5432/voxora_db"
    redis_url: str = "redis://localhost:6380"

    # S3 / R2 / SeaweedFS
    s3_endpoint: str = "http://localhost:8333"
    s3_region: str = "us-east-1"
    s3_bucket: str = "voxora-transcripts"
    s3_access_key_id: str = "minioadmin"
    s3_secret_access_key: str = "minioadmin"
    s3_force_path_style: bool = True

    # Kafka
    kafka_brokers: str = "localhost:9092"
    kafka_client_id: str = "voxora-ai-py"
    kafka_topic_finalized: str = "voxora.transcript.finalized"
    kafka_topic_dlq: str = "voxora.transcript.dlq"
    kafka_group_id: str = "voxora-ai-workers"
    kafka_security_protocol: str = "PLAINTEXT"  # PLAINTEXT or SASL_SSL
    kafka_sasl_mechanism: str = "PLAIN"  # PLAIN, SCRAM-SHA-256, SCRAM-SHA-512
    kafka_sasl_username: str = ""
    kafka_sasl_password: str = ""

    # LLM providers
    llm_primary: str = "gemini"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_thinking_level: str = "low"
    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-120b"
    groq_reasoning_effort: str = "low"
    llm_timeout_ms: int = 45000

    # AI pipeline tuning
    prompt_version: str = "v1"
    min_total_segments: int = 6
    min_segments_per_person: int = 2
    max_segment_chars: int = 600
    shared_mcq_count: int = 5
    personal_mcq_count: int = 2
    max_critic_retries: int = 1
    quote_overlap: float = 0.7
    max_segments: int = 300

    # ELO config (pure math, never written by AI)
    elo_k: int = 24
    elo_score_scale: int = 20
    elo_floor: int = 100

    # Outbox relay
    outbox_poll_ms: int = 1000
    outbox_batch_size: int = 20
    outbox_log_throttle_ms: int = 30000

    # Worker
    worker_backoff_seconds: str = "30,120,600,1800"
    worker_reap_every_ms: int = 60000
    worker_stuck_after_sec: int = 600
    worker_heartbeat_ms: int = 5000
    worker_dlq_publish_retries: int = 3
    ai_test_hooks: bool = False

    # Rate limits
    rate_limit_user_per_min: int = 60
    rate_limit_ip_per_min: int = 120

    @field_validator("llm_primary")
    @classmethod
    def normalize_primary(cls, v: str) -> str:
        val = v.strip().lower()
        return val if val in ("gemini", "groq") else "gemini"

    @property
    def cors_origin_list(self) -> list[str]:
        origins = [o.strip() for o in self.cors_origins.split(",") if o.strip()]
        return origins or ["*"]

    @property
    def kafka_broker_list(self) -> list[str]:
        return [b.strip() for b in self.kafka_brokers.split(",") if b.strip()]

    @property
    def backoff_schedule(self) -> list[int]:
        return _parse_int_list(self.worker_backoff_seconds, [30, 120, 600, 1800])

    @property
    def asyncpg_dsn(self) -> str:
        if self.database_url.startswith("postgresql+asyncpg://"):
            return "postgresql://" + self.database_url.split("://", 1)[1]
        if self.database_url.startswith("postgres://"):
            return "postgresql://" + self.database_url.split("://", 1)[1]
        return self.database_url


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()

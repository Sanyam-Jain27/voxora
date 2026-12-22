from __future__ import annotations

import logging
import ssl
from typing import Any

from aiokafka import AIOKafkaConsumer, AIOKafkaProducer
from aiokafka.admin import AIOKafkaAdminClient, NewTopic
from aiokafka.errors import TopicAlreadyExistsError

from app.core.config import get_settings

logger = logging.getLogger(__name__)

_producer: AIOKafkaProducer | None = None


def _kafka_auth_kwargs() -> dict[str, Any]:
    settings = get_settings()
    proto = settings.kafka_security_protocol.upper()
    if proto == "PLAINTEXT":
        return {}
    kwargs: dict[str, Any] = {
        "security_protocol": proto,
        "ssl_context": ssl.create_default_context(),
    }
    if "SASL" in proto and settings.kafka_sasl_username:
        kwargs["sasl_mechanism"] = settings.kafka_sasl_mechanism
        kwargs["sasl_plain_username"] = settings.kafka_sasl_username
        kwargs["sasl_plain_password"] = settings.kafka_sasl_password
    return kwargs


async def get_producer() -> AIOKafkaProducer:
    global _producer
    if _producer is not None:
        return _producer
    settings = get_settings()
    producer = AIOKafkaProducer(
        bootstrap_servers=settings.kafka_broker_list,
        client_id=settings.kafka_client_id,
        enable_idempotence=False,
        max_request_size=1_048_576,
        **_kafka_auth_kwargs(),
    )
    await producer.start()
    _producer = producer
    return producer


async def disconnect_producer() -> None:
    global _producer
    if _producer is not None:
        p = _producer
        _producer = None
        await p.stop()


def create_consumer(group_id: str | None = None) -> AIOKafkaConsumer:
    settings = get_settings()
    return AIOKafkaConsumer(
        settings.kafka_topic_finalized,
        bootstrap_servers=settings.kafka_broker_list,
        group_id=group_id or settings.kafka_group_id,
        client_id=f"{settings.kafka_client_id}-consumer",
        auto_offset_reset="earliest",
        enable_auto_commit=True,
        session_timeout_ms=60_000,
        heartbeat_interval_ms=3_000,
        max_poll_interval_ms=300_000,
        **_kafka_auth_kwargs(),
    )


async def ensure_topics() -> None:
    settings = get_settings()
    admin = AIOKafkaAdminClient(
        bootstrap_servers=settings.kafka_broker_list,
        client_id=f"{settings.kafka_client_id}-admin",
        **_kafka_auth_kwargs(),
    )
    await admin.start()
    try:
        existing = set(await admin.list_topics())
        wanted = []
        if settings.kafka_topic_finalized not in existing:
            wanted.append(
                NewTopic(
                    name=settings.kafka_topic_finalized,
                    num_partitions=3,
                    replication_factor=1,
                )
            )
        if settings.kafka_topic_dlq not in existing:
            wanted.append(
                NewTopic(
                    name=settings.kafka_topic_dlq,
                    num_partitions=1,
                    replication_factor=1,
                )
            )
        if wanted:
            try:
                await admin.create_topics(wanted)
                logger.info(
                    "kafka_topics_created",
                    extra={"topics": [t.name for t in wanted]},
                )
            except TopicAlreadyExistsError:
                pass
    finally:
        await admin.close()

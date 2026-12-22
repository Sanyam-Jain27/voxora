from __future__ import annotations

import asyncio
from functools import lru_cache

import boto3
from botocore.client import Config
from botocore.exceptions import ClientError

from app.core.config import get_settings


@lru_cache(maxsize=1)
def get_s3_client():
    settings = get_settings()
    return boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint,
        region_name=settings.s3_region,
        aws_access_key_id=settings.s3_access_key_id,
        aws_secret_access_key=settings.s3_secret_access_key,
        config=Config(
            s3={"addressing_style": "path" if settings.s3_force_path_style else "auto"},
            retries={"max_attempts": 2, "mode": "standard"},
            connect_timeout=5,
            read_timeout=15,
        ),
    )


def _get_text_sync(key: str) -> str:
    settings = get_settings()
    client = get_s3_client()
    obj = client.get_object(Bucket=settings.s3_bucket, Key=key)
    return obj["Body"].read().decode("utf-8")


async def get_text(key: str) -> str:
    return await asyncio.to_thread(_get_text_sync, key)


def _check_storage_sync() -> bool:
    settings = get_settings()
    client = get_s3_client()
    try:
        client.head_bucket(Bucket=settings.s3_bucket)
        return True
    except ClientError:
        return False


async def check_storage_health() -> bool:
    try:
        return await asyncio.to_thread(_check_storage_sync)
    except Exception:
        return False

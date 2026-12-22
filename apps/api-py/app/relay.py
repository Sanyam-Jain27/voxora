from __future__ import annotations

import asyncio
import signal
from contextlib import suppress

from app.core.config import get_settings
from app.core.logging import configure_logging
from app.db.pool import close_db_pool, init_db_pool
from app.services.kafka_bus import disconnect_producer
from app.services.outbox_relay import run_outbox_relay


async def main_async() -> None:
    settings = get_settings()
    configure_logging(settings.log_level)
    await init_db_pool()

    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        with suppress(NotImplementedError):
            loop.add_signal_handler(sig, stop_event.set)

    try:
        await run_outbox_relay(stop_event)
    finally:
        await disconnect_producer()
        await close_db_pool()


def main() -> None:
    asyncio.run(main_async())


if __name__ == "__main__":
    main()

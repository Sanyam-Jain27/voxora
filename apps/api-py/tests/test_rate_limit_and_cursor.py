from __future__ import annotations

import pytest

from app.core.errors import HttpError
from app.core.rate_limit import compute_sliding_window_estimate
from app.services.reports import decode_cursor, encode_cursor


def test_sliding_window_counter_weights_previous_window():
    # At exact start of window: full previous count carries over
    assert compute_sliding_window_estimate(0, 10, elapsed_ms=0, window_ms=60_000) == 10.0
    # Halfway through window: 50% of previous count + current count
    assert compute_sliding_window_estimate(4, 10, elapsed_ms=30_000, window_ms=60_000) == 9.0
    # At end of window: previous count decays to 0
    assert compute_sliding_window_estimate(7, 10, elapsed_ms=60_000, window_ms=60_000) == 7.0


def test_cursor_round_trip():
    ts = "2026-12-20T12:00:00+00:00"
    row_id = "11111111-1111-1111-1111-111111111111"
    encoded = encode_cursor(ts, row_id)
    assert decode_cursor(encoded) == (ts, row_id)


def test_cursor_invalid_raises_400():
    with pytest.raises(HttpError) as exc:
        decode_cursor("not-a-valid-cursor")
    assert exc.value.status_code == 400

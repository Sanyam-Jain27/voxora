from __future__ import annotations

import pytest

from app.core.errors import HttpError
from app.services.personal_notes import _normalize_tags, _parse_tags, _validate_uuid


def test_normalize_tags_deduplicates_and_caps():
    tags = _normalize_tags(["Pacing", "  pacing ", "Debate", "", "t1", "t2", "t3", "t4", "t5", "t6", "t7"])
    assert tags[0] == "Pacing"
    assert "Debate" in tags
    assert len(tags) == 8
    assert len({t.lower() for t in tags}) == 8


def test_parse_tags_handles_json_string_and_list():
    assert _parse_tags('["vocab", " clarity "]') == ["vocab", "clarity"]
    assert _parse_tags(["a", " ", "b"]) == ["a", "b"]
    assert _parse_tags("not-json") == []
    assert _parse_tags(None) == []


def test_validate_uuid_rejects_bad_id():
    valid = "11111111-1111-1111-1111-111111111111"
    assert _validate_uuid(valid) == valid
    with pytest.raises(HttpError) as exc:
        _validate_uuid("bad-id")
    assert exc.value.status_code == 400

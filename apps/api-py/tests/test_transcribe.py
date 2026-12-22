from __future__ import annotations

from app.api.transcribe import _clean_transcript, _ext_for_content_type


def test_ext_for_content_type():
    assert _ext_for_content_type("audio/webm;codecs=opus") == "webm"
    assert _ext_for_content_type("audio/mp4") == "mp4"
    assert _ext_for_content_type("audio/ogg;codecs=opus") == "ogg"
    assert _ext_for_content_type("audio/wav") == "wav"


def test_clean_transcript_filters_hallucinations():
    assert _clean_transcript("Thank you.") == ""
    assert _clean_transcript("  [BLANK_AUDIO]  ") == ""
    assert _clean_transcript("   ") == ""
    assert _clean_transcript("  I think   gaming helps strategy. ") == "I think gaming helps strategy."

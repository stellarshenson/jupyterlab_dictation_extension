"""Every row of the text corpus runs through the documented text pass (ACC-TEXT-208/209, ACC-VOICE-203/205/207, DEF-VOICE-43)."""

import json
from pathlib import Path

import pytest

from jupyterlab_dictation_extension.transcriber import normalized
from jupyterlab_dictation_extension.voice.onnx.text import _expand_cardinals, _rewrite_math

CASES = [
    json.loads(line)
    for line in (Path(__file__).parent / "data" / "text-cases.jsonl").read_text(encoding="utf-8").splitlines()
]


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_a_text_case(case):
    """Dictation rows assert normalized; tts rows assert the math rewrite then the cardinal pass."""
    if case["kind"] == "dictation":
        assert normalized(case["input"]) == case["expect"]
    else:
        assert _expand_cardinals(_rewrite_math(case["input"])) == case["expect"]

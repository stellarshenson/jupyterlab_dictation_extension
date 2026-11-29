import tomllib
import zipfile
from pathlib import Path

import pytest

PYPROJECT = Path(__file__).parents[2] / "pyproject.toml"
SPOKEN_PUNCTUATION = (
    "jupyterlab_dictation_extension/data/spoken_punctuation/spoken-punctuation-hex.tsv",
    "jupyterlab_dictation_extension/data/spoken_punctuation/SpokenPunctuation-en-extra.tsv",
    "jupyterlab_dictation_extension/data/spoken_punctuation/LICENSE-hex.txt",
    "jupyterlab_dictation_extension/data/spoken_punctuation/ATTRIBUTION.md",
)
REMOVED = (
    "jupyterlab_dictation_extension/data/spoken_punctuation/SpokenPunctuation-en_us.tsv",
    "jupyterlab_dictation_extension/data/spoken_punctuation/SpokenPunctuation-en_gb.tsv",
    "jupyterlab_dictation_extension/data/spoken_punctuation/LICENSE",
)


def test_depends_on_audio_extension_acc_deps_23_audio():
    dependencies = tomllib.loads(PYPROJECT.read_text())["project"]["dependencies"]

    assert "jupyterlab_audio_extension>=1.0.53,<2" in dependencies


def test_runs_on_onnxruntime_without_torch_acc_model_54_onnx():
    dependencies = tomllib.loads(PYPROJECT.read_text())["project"]["dependencies"]

    assert "onnxruntime>=1.32,<2" in dependencies
    assert not [d for d in dependencies if d.startswith(("torch", "faster-whisper", "ctranslate2"))]


def test_the_wheel_carries_the_vendored_spoken_punctuation_acc_text_85_punctwords():
    wheels = sorted((PYPROJECT.parent / "dist").glob("*.whl"))
    if not wheels:
        pytest.skip("no wheel in dist - run make install")
    with zipfile.ZipFile(wheels[-1]) as archive:
        names = archive.namelist()
        missing = [name for name in SPOKEN_PUNCTUATION if name not in names]
        stale = [name for name in REMOVED if name in names]
    assert not missing, f"{wheels[-1].name} lacks {missing}"
    assert not stale, f"{wheels[-1].name} still carries the loretoparisi files {stale}"

"""The voice generation model, its presets and the files of its runtime.

The extension speaks through the published VelvetVoice small ONNX package. Its files download
from Hugging Face at a pinned revision, never a branch, so the files stay those released under
the licence named here. The core files are the model; the enhancer is the optional LavaSR v2
bandwidth extension from 24 kHz to 48 kHz; the reference enhancer is the optional VoiceFixer model
that cleans a clone voice's reference clip before cloning.
"""

import os
from pathlib import Path

import jupyter_core.paths

# The layout under the data directory. JUPYTERLAB_DICTATION_VOICE_DIR overrides the directory.
CLIPS = "clips"
STATE = "state.json"
DEFAULTS = "defaults.json"
PROFILES = "profiles.json"
LOG = "worker.log"


def data_dir():
    """The voice data directory; JUPYTERLAB_DICTATION_VOICE_DIR points it at a temporary directory for tests."""
    override = os.environ.get("JUPYTERLAB_DICTATION_VOICE_DIR")
    if override:
        return Path(override)
    return Path(jupyter_core.paths.jupyter_data_dir()) / "jupyterlab_dictation_extension" / "voice"


# The server user's cache: each model's files at their revision, shared with the transcription models.
CACHE = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "jupyterlab_dictation_extension"

# The 27 voices of presets.npz at the pinned revision: the six described ones first, in the form
# name - gender - description, then the other 21 by name alone.
PRESETS = [
    {"name": "anna", "gender": "female", "description": "the voice tried first"},
    {"name": "alba", "gender": "female", "description": "default preset"},
    {"name": "bill_boerst", "gender": "male", "description": "deep narrator"},
    {"name": "caro_davy", "gender": "female", "description": "warm narrator"},
    {"name": "peter_yearsley", "gender": "male", "description": "measured narrator"},
    {"name": "stuart_bell", "gender": "male", "description": "gravelly narrator"},
] + [{"name": name} for name in (
    "azelma", "charles", "cosette", "daan", "eponine", "estelle", "eve", "fantine", "george", "giovanni", "jane",
    "javert", "jean", "juergen", "lola", "marius", "mary", "michael", "paul", "rafael", "vera",
)]
DEFAULT_PRESET = "anna"

# The published package: its code and its weights come under different licences. files maps each
# file to its size in bytes; size is their sum, the download size.
CORE = {
    "id": "velvet-voice-small-onnx",
    "name": "VelvetVoice small",
    "author": "Yatharth Sharma, converted to ONNX by Stellars",
    "code_licence": "Apache-2.0",
    "weights_licence": "CC-BY-4.0",
    "repo": "stellars/velvet-voice-small-onnx",
    "revision": "635d4434a3602f9b65bfabc54b924c4a2a4a898d",
    "files": {
        "flow_lm_step.onnx": 80620931,
        "mimi_decoder.onnx": 137156326,
        "mimi_encoder.onnx": 39088730,
        "presets.npz": 102336562,
        "tokenizer.model": 59339,
        "granite_embedding.onnx": 192267737,
        "tokenizer.json": 3583228,
        "tokenizer_config.json": 20836,
        "special_tokens_map.json": 694,
        "library.npz": 56726442,
        "library.json": 3142718,
    },
}
ENHANCER = {
    "id": "lavasr-enhancer",
    "name": "LavaSR enhancer",
    "author": "Yatharth Sharma (LavaSR v2), converted to ONNX by Stellars",
    "code_licence": "Apache-2.0",
    "weights_licence": "CC-BY-4.0",
    "repo": "stellars/velvet-voice-small-onnx",
    "revision": "635d4434a3602f9b65bfabc54b924c4a2a4a898d",
    "files": {
        "enhancer.onnx": 56533356,
    },
}
# VoiceFixer by Haohe Liu: weights from Zenodo record 5600188 under CC-BY-4.0, code under MIT. Its
# licensor differs from VelvetVoice's, so its licence is accepted apart.
REFENHANCER = {
    "id": "voicefixer-onnx",
    "name": "VoiceFixer reference enhancer",
    "author": "Haohe Liu (VoiceFixer), converted to ONNX by Stellars",
    "code_licence": "MIT",
    "weights_licence": "CC-BY-4.0",
    "repo": "stellars/voicefixer-onnx",
    "revision": "f4418fa90b1228e9173fd874f3b0eb386dcd3b38",
    "files": {
        "analysis.onnx": 282233071,
        "vocoder.onnx": 132724845,
        "mel_fb.npy": 524928,
    },
}
MODELS = [CORE, ENHANCER, REFENHANCER]
GROUPS = {"core": CORE, "enhancer": ENHANCER, "refenhancer": REFENHANCER}

for _model in MODELS:
    _model["size"] = sum(_model["files"].values())

"""The speech models dictation offers; the user picks one by its id in the dictation settings.

Each model downloads from its Hugging Face repository at the pinned revision, never a branch,
so the files stay those released under the licence named here. files maps each file to its
size in bytes; size is their sum, the download size. languages holds the codes of the languages
the model transcribes, its first language first; the optional detects is True for a model that
detects the spoken one without a hint.
"""

MODELS = [
    {
        "id": "bark-3.0-clean",
        "name": "Underdog Bark 3.0 Clean (ONNX)",
        "author": "Conway Research, converted to ONNX by codingSalafi",
        "languages": ["en"],
        "licence": "CC BY 4.0",
        "licence_url": "https://huggingface.co/codingSalafi/akoway-bark-3.0-clean-onnx/blob/4be3a531cc981843978fbb4ba20bf85de60091f3/LICENSE-NOTICE.txt",
        # The last revision of the original released under CC BY 4.0
        "source_url": "https://huggingface.co/ConwayResearch/Underdog-Bark-3.0-Clean/tree/6d34ed8639b2b9a33e764acf06748519bbb950cf",
        "repo": "codingSalafi/akoway-bark-3.0-clean-onnx",
        "revision": "4be3a531cc981843978fbb4ba20bf85de60091f3",
        "files": {
            "fast/LICENSE-NOTICE.txt": 897,
            "fast/preprocessor.onnx.br": 217903,
            "fast/encoder.int8.onnx.br": 223934948,
            "fast/decoder.onnx.br": 11408295,
            "fast/joiner.onnx.br": 7617892,
            "fast/tokens.txt.br": 35787,
        },
    },
    {
        "id": "nemotron-streaming-en-0.6b",
        "name": "NVIDIA Nemotron Speech Streaming EN 0.6B (int8 ONNX, 560 ms)",
        "author": "NVIDIA, ONNX export by Fangjun Kuang (sherpa-onnx)",
        "languages": ["en"],
        "licence": "NVIDIA Open Model License",
        "licence_url": "https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/",
        "licence_notice": "Licensed by NVIDIA Corporation under the NVIDIA Open Model License",
        "source_url": "https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b",
        "repo": "csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25",
        "revision": "52056fdc070914a48dcd68b31b44d6a6f5b85902",
        "kind": "streaming",
        "files": {
            "encoder.int8.onnx": 652916849,
            "decoder.int8.onnx": 7257753,
            "joiner.int8.onnx": 1735862,
            "tokens.txt": 8952,
        },
    },
]

for _model in MODELS:
    _model["size"] = sum(_model["files"].values())


def choices(entry):
    """The values the language setting takes with the model; auto gives the model no language.

    A switch to a model that does not take the saved language takes the first one.
    """
    auto = ["auto"] if entry.get("detects") and len(entry["languages"]) > 1 else []
    return auto + entry["languages"]

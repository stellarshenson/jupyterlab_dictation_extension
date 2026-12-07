"""Flow state tensors, preset expansion and decoder state allocation."""
import json
from pathlib import Path

import numpy as np


def load_state_spec():
    path = Path(__file__).with_name("state_spec.json")
    return json.loads(path.read_text(encoding="utf-8"))


def zero_state(spec):
    """A fresh, zeroed flow state keyed by graph input name."""
    state = {}
    for item in spec["state"]:
        dtype = np.int64 if item["dtype"] == "int64" else np.float32
        state[item["input"]] = np.zeros(item["shape"], dtype=dtype)
    return state


def preset_state(presets, spec, name):
    """The named bundle voice, expanded to the graph's KV capacity."""
    first = f"{name}_00_transformer_layers_0_self_attn__cache"
    if first not in presets:
        raise ValueError(f"unknown preset voice: {name!r}")
    state = zero_state(spec)
    for position, item in enumerate(spec["state"]):
        key = f"{name}_{position:02d}_{item['module'].replace('.', '_')}__{item['key']}"
        source = presets[key]
        if item["key"] == "cache":
            target = state[item["input"]]
            frames = source.shape[2]
            if frames > target.shape[2]:
                raise ValueError(f"preset {name!r} exceeds the flow capacity")
            target[:, :, :frames] = np.nan_to_num(source)
        else:
            dtype = np.int64 if item["dtype"] == "int64" else np.float32
            state[item["input"]] = source.astype(dtype)
    return state


def first_offset(spec, state):
    for item in spec["state"]:
        if item["key"] == "offset":
            return int(np.asarray(state[item["input"]]).ravel()[0])
    raise ValueError("state has no offset entry")

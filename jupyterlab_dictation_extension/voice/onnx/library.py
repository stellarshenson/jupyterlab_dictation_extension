"""Described-voice lookup and its precomputed mimi latents, torch-free.

library.npz holds one normalized 384-dimensional Granite vector per entry, the
ragged mimi latents of the entry's decoded reference audio, and the entry
offsets. library.json holds the voice_id, description and source_gender in the
same order. The query embedding uses granite_embedding.onnx and the
tokenizer.json beside it; the session returns the normalized vector.
"""
import json
from pathlib import Path

import numpy as np
import tokenizers

from .sessions import open_session


class VoiceLibrary:
    """Search the described-voice library and slice its stored latents."""

    def __init__(self, models_dir):
        self.dir = Path(models_dir)
        meta = json.loads((self.dir / "library.json").read_text(encoding="utf-8"))
        with np.load(self.dir / "library.npz", allow_pickle=False) as data:
            self.vectors = data["vectors"]
            self.latents = data["latents"]
            self.offsets = data["offsets"]
        self.entries = meta["entries"]
        if not (
            self.vectors.shape[0] == len(self.entries) == self.offsets.size - 1
            and self.latents.shape[1] == meta["latent_dim"]
        ):
            raise ValueError("library.npz and library.json do not agree")
        self._session = None
        self._tokenizer = None

    def embed(self, description):
        """The normalized Granite embedding of a voice description."""
        if not isinstance(description, str) or not description.strip():
            raise ValueError("Give a nonempty voice description")
        if self._session is None:
            self._session = open_session(self.dir / "granite_embedding.onnx")
            self._tokenizer = tokenizers.Tokenizer.from_file(
                str(self.dir / "tokenizer.json"))
        ids = np.asarray([self._tokenizer.encode(description).ids], dtype=np.int64)
        inputs = [value.name for value in self._session.get_inputs()]
        vector = self._session.run(
            None, {inputs[0]: ids, inputs[1]: np.ones_like(ids)})[0][0]
        return vector.astype(np.float32)

    def match(self, description):
        """The top entry for a description: (index, entry, score)."""
        scores = self.vectors @ self.embed(description)
        index = int(np.argmax(scores))
        return index, self.entries[index], float(scores[index])

    def latents_for(self, index):
        """The stored mimi latents of one entry, shape (frames, 32)."""
        return self.latents[self.offsets[index]:self.offsets[index + 1]]

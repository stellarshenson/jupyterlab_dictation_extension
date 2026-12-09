"""Torch-free VelvetVoice engine: preset, clone and text to 24 or 48 kHz."""
from pathlib import Path

import numpy as np

from . import config
from .clone import MAX_REFERENCE_SECONDS, conditioning
from .enhance import enhance
from .library import VoiceLibrary
from .noise import TorchNormal
from .sessions import open_session
from .state import first_offset, load_state_spec, preset_state, zero_state
from .text import estimate_max_gen_len, prepare_text_prompt, split_text
from .tokenizer import Tokenizer


class Engine:
    """The published ONNX package loaded once, then used for any voice."""

    def __init__(self, models_dir, enhancer_path=None):
        self.dir = Path(models_dir)
        # The enhancer downloads into its own cache folder, apart from the core files.
        self.enhancer_path = Path(enhancer_path) if enhancer_path else self.dir / "enhancer.onnx"
        self.spec = load_state_spec()
        self.tokenizer = Tokenizer(self.dir / "tokenizer.model")
        self.presets = np.load(self.dir / "presets.npz", allow_pickle=False)
        self.flow = open_session(self.dir / "flow_lm_step.onnx")
        self.decoder = open_session(self.dir / "mimi_decoder.onnx")
        self._flow_outputs = [value.name for value in self.flow.get_outputs()]
        self._decoder_inputs = [value.name for value in self.decoder.get_inputs()]
        self._decoder_outputs = [value.name for value in self.decoder.get_outputs()]
        self._encoder = None
        self._enhancer = None
        self._library = None
        self._speaker = self.presets["speaker_proj_weight"]
        self._bos = self.presets["bos_before_voice"]
        self._emb_std = self.presets["emb_std"]
        self._emb_mean = self.presets["emb_mean"]

    def generate(self, text, preset="anna", seed=101, enhance=True):
        """Generate text with a bundle voice; returns float32 mono at 48 or 24 kHz."""
        state = preset_state(self.presets, self.spec, preset)
        waveform, _ = self._generate_from_state(state, text, seed, enhance)
        return waveform

    def clone(self, text, reference, seed=101, enhance=True):
        """Generate text with a voice cloned from a WAV file, its reference cut to the flow's limit."""
        state = self._clone_state(reference)
        waveform, _ = self._generate_from_state(state, text, seed, enhance)
        return waveform

    def match(self, description):
        """The described-voice library entry closest to a description: (voice_id, score)."""
        _, entry, score = self._voice_library().match(description)
        return entry["voice_id"], score

    def describe(self, text, description, seed=101, enhance=True):
        """Generate text with the library voice that matches a description."""
        library = self._voice_library()
        index, _, _ = library.match(description)
        waveform, _ = self._generate_from_state(
            self._latent_state(library.latents_for(index)), text, seed, enhance)
        return waveform

    def load(self, clone=False, enhance=False, description=None):
        """Open now the sessions a first clone, enhanced output or described voice would open, so it opens none."""
        if clone and self._encoder is None:
            self._encoder = open_session(self.dir / "mimi_encoder.onnx")
        if enhance and self._enhancer is None:
            self._enhancer = open_session(self.enhancer_path)
        if description:
            self.match(description)

    def _voice_library(self):
        if self._library is None:
            self._library = VoiceLibrary(self.dir)
        return self._library

    def _latent_state(self, latents):
        """The clone flow state built from stored mimi latents instead of audio."""
        audio = np.concatenate(
            [self._bos, (latents @ self._speaker.T)[None]], axis=1).astype(np.float32)
        return self._state_from_audio(audio)

    def _clone_state(self, reference):
        if self._encoder is None:
            self._encoder = open_session(self.dir / "mimi_encoder.onnx")
        return self._state_from_audio(
            conditioning(self._encoder, reference, self._speaker, self._bos, MAX_REFERENCE_SECONDS))

    def _state_from_audio(self, audio):
        return self._flow_step(
            zero_state(self.spec),
            np.full((1, 0, config.FLOW_LDIM), np.nan, dtype=np.float32),
            np.zeros((1, config.FLOW_LDIM), dtype=np.float32),
            np.zeros((1, 0), dtype=np.int64),
            audio,
            audio.shape[1],
        )[2]

    def _flow_step(self, state, previous, noise, tokens, audio, increment):
        feed = {
            "previous": previous,
            "noise": noise,
            "tokens": tokens,
            "audio": audio,
            "increment": np.array([increment], dtype=np.int64),
        }
        feed.update(state)
        values = dict(zip(self._flow_outputs, self.flow.run(None, feed)))
        next_state = {item["input"]: values[item["output"]] for item in self.spec["state"]}
        return values["latent"], values["eos"], next_state

    def _generate_from_state(self, state, text, seed, enhance_output):
        voice_end = first_offset(self.spec, state)
        audio24_parts = []
        audio48_parts = []
        for number, chunk in enumerate(split_text(self.tokenizer, text)):
            prepared, guess = prepare_text_prompt(chunk)
            delay = guess + 2
            tokens = np.array([self.tokenizer.encode(prepared)], dtype=np.int64)
            token_count = tokens.shape[1]
            limit = estimate_max_gen_len(token_count)
            if voice_end + token_count + limit + 1 > config.FLOW_CAPACITY:
                raise ValueError("Text chunk or voice prompt exceeds the flow KV capacity")
            rng = TorchNormal(seed + number)
            rng.draw()  # the torch prefill consumes one unused normal draw
            current = {name: value.copy() for name, value in state.items()}
            latent, eos, current = self._flow_step(
                current,
                np.full((1, 1, config.FLOW_LDIM), np.nan, dtype=np.float32),
                rng.draw(),
                tokens,
                np.zeros((1, 0, config.FLOW_DIM), dtype=np.float32),
                token_count + 1,
            )
            blocks = [latent[0]]
            flag = bool(np.asarray(eos).ravel()[0])
            end = None
            done = False
            length = 0
            step = 0
            while True:
                if flag and end is None and step >= config.MIN_FRAMES_BEFORE_EOS:
                    end = step
                if end is not None and step >= end + delay:
                    done = True
                else:
                    length += 1
                step += 1
                if done:
                    break
                if step >= limit:
                    raise RuntimeError("Generation reached its frame limit before EOS")
                latent, eos, current = self._flow_step(
                    current,
                    blocks[-1][None, None],
                    rng.draw(),
                    np.zeros((1, 0), dtype=np.int64),
                    np.zeros((1, 0, config.FLOW_DIM), dtype=np.float32),
                    1,
                )
                blocks.append(latent[0])
                flag = bool(np.asarray(eos).ravel()[0])
            encoded = np.stack(blocks)[:length]
            encoded = encoded * self._emb_std + self._emb_mean
            audio24 = self._decode(encoded)
            audio24_parts.append(audio24)
            if enhance_output:
                if self._enhancer is None:
                    self._enhancer = open_session(self.enhancer_path)
                audio48 = enhance(audio24, self._enhancer)
                audio48_parts.append(audio48[: length * config.SAMPLES_PER_LATENT_48K])
        if not audio24_parts:
            empty = np.zeros(0, dtype=np.float32)
            return (empty, empty) if enhance_output else (empty, None)
        audio24 = np.concatenate(audio24_parts)
        if not enhance_output:
            return audio24, None
        return np.concatenate(audio48_parts), audio24

    def _decoder_state(self):
        """A zeroed decoder state keyed by graph input name."""
        state = {}
        for value in self.decoder.get_inputs()[1:]:
            dtype = np.float32 if value.type == "tensor(float)" else (
                np.int64 if value.type == "tensor(int64)" else np.bool_)
            state[value.name] = np.zeros([int(dim) for dim in value.shape], dtype=dtype)
        return state

    def _decoder_step(self, state, block, count):
        """One decoder block: its 24 kHz samples and the next state."""
        latent = np.zeros((1, config.DECODER_FRAMES, block.shape[1]), dtype=np.float32)
        latent[0, :count] = block[:count]
        feed = {"latent": latent}
        feed.update(state)
        values = dict(zip(self._decoder_outputs, self.decoder.run(None, feed)))
        next_state = {}
        for name in self._decoder_inputs[1:]:
            value = np.asarray(values["next" + name[5:]])
            if name.endswith("__offset"):
                value = value + count * config.RATIO
            next_state[name] = value
        return values["audio"][0, 0, : count * config.SAMPLES_PER_LATENT_24K], next_state

    def _decoder_offset(self, state):
        """The decoder transformer's next write position."""
        return int(np.asarray(next(
            value for name, value in state.items() if name.endswith("__offset"))).ravel()[0])

    def _decoder_capacity(self, state):
        """The decoder transformer cache length in positions."""
        return int(next(value.shape[2] for name, value in state.items()
                        if name.endswith("__cache")))

    def _decoder_rebuild(self, encoded, start):
        """A fresh decoder state rebuilt from the frames just before start.

        The decoder transformer is a linear cache of 2048 positions with a 50-position
        context. Past 128 latent frames its writes land outside the cache and its
        context window runs off the end, so an all-masked softmax row turns the audio
        to NaN. Replaying the last frames rebuilds the window the cache held without
        crossing it, and the audio matches one decoded with an unbounded cache.
        """
        state = self._decoder_state()
        position = max(0, start - config.DECODER_REPLAY_FRAMES)
        while position < start:
            count = min(config.DECODER_FRAMES, start - position)
            _, state = self._decoder_step(state, encoded[position:position + count], count)
            position += count
        return state

    def _decode(self, encoded):
        state = self._decoder_state()
        parts = []
        start = 0
        frames = encoded.shape[0]
        while start < frames:
            count = min(config.DECODER_FRAMES, frames - start)
            if self._decoder_offset(state) + count * config.RATIO > self._decoder_capacity(state):
                state = self._decoder_rebuild(encoded, start)
            audio, state = self._decoder_step(state, encoded[start:start + count], count)
            parts.append(audio)
            start += count
        audio = np.concatenate(parts).astype(np.float32)
        if not np.isfinite(audio).all():
            raise ValueError("the voice model returned non-finite audio for this reference")
        fade = min(config.MIMI_SAMPLE_RATE // 200, audio.size)
        audio[:fade] *= np.linspace(0.0, 1.0, config.MIMI_SAMPLE_RATE // 200,
                                    dtype=np.float32)[:fade]
        return audio

"""The voice API: status, configure, speak, defaults, profiles and the clip upload, against a pytest-jupyter server."""

import asyncio
import base64
import importlib
import io
import json
import os
import subprocess
import sys
import threading
import time
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import tornado.httpclient

from jupyterlab_dictation_extension import routes
from jupyterlab_dictation_extension.models import MODELS
from jupyterlab_dictation_extension.voice import GROUPS, PRESETS, runtime
from jupyterlab_dictation_extension.voice.manager import VoiceManager

from .test_voice_segments import pcm, quiet, tone

API = ("jupyterlab-dictation-extension",)


@pytest.fixture
def voice_data(tmp_path, monkeypatch):
    """A temporary voice data directory and model cache, selected before the test server starts."""
    monkeypatch.setenv("JUPYTERLAB_DICTATION_VOICE_DIR", str(tmp_path / "voice"))
    monkeypatch.setattr(runtime, "CACHE", tmp_path / "cache")
    monkeypatch.setattr(runtime, "_jobs", {name: {"state": "idle", "done": 0, "error": None} for name in GROUPS})
    return tmp_path


@pytest.fixture
def ready(voice_data):
    """Every file of both voice groups on disk, with the licence accepted."""
    for model in GROUPS.values():
        folder = runtime.CACHE / model["id"] / model["revision"]
        folder.mkdir(parents=True, exist_ok=True)
        for name in model["files"]:
            (folder / name).write_text("")
    runtime.accept_licence()
    return voice_data


@pytest.fixture
def download(voice_data, monkeypatch):
    """Stand in for the download: write every file of the group at once."""
    def fetch(model, progress):
        folder = runtime.CACHE / model["id"] / model["revision"]
        folder.mkdir(parents=True, exist_ok=True)
        for name in model["files"]:
            (folder / name).write_text("")
        progress(model["size"])

    monkeypatch.setattr(runtime, "_download", fetch)


class Player:
    """The audio extension's player, recording what would play."""

    def __init__(self):
        self.played = []

    def play(self, path, mode="queue"):
        self.played.append((path, mode))

    def play_bytes(self, data, mode="queue"):
        self.played.append((data, mode))


@pytest.fixture
def player(ready, jp_serverapp):
    """The audio extension's player in the test server's settings."""
    player = Player()
    jp_serverapp.web_app.settings["audio_capture_player"] = player
    return player


@pytest.fixture
def speaker(ready, monkeypatch):
    """Stand in for the worker: record each speak request and answer with the WAV bytes the default streaming
    speak asks for; the preparation requests a save starts are answered and not recorded."""
    requests = []
    data = wav_file(pcm(quiet(0.5), tone(1.0), quiet(0.5)))

    def run(self, request):
        if request["action"] == "speak":
            requests.append(request)
        return {"id": request["id"], "ok": True, "wav": base64.b64encode(data).decode("ascii"), "seconds": 1.5}

    monkeypatch.setattr(VoiceManager, "_run_worker", run)
    return requests


async def voice_status(jp_fetch):
    return json.loads((await jp_fetch(*API, "voice", "status")).body)["voice"]


async def ready_group(jp_fetch, group):
    """The voice status once the group's files are all on disk."""
    for _ in range(100):
        voice = await voice_status(jp_fetch)
        if voice[group]["usable"]:
            return voice
        await asyncio.sleep(0.05)
    raise AssertionError(f"{group} did not become usable")


def wav_file(audio, rate=48000):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(audio)
    return buffer.getvalue()


async def test_status_reports_both_sides_acc_voice_115_status(voice_data, jp_fetch):
    answer = json.loads((await jp_fetch(*API, "voice", "status")).body)

    assert set(answer) == {"voice", "transcription"}
    voice = answer["voice"]
    assert (voice["core"]["state"], voice["core"]["files"], voice["core"]["count"]) == ("absent", 0, 11)
    assert voice["core"]["total"] == GROUPS["core"]["size"]
    assert (voice["enhancer"]["state"], voice["enhancer"]["count"]) == ("absent", 1)
    assert (voice["refenhancer"]["state"], voice["refenhancer"]["count"]) == ("absent", 3)
    assert voice["refenhancer"]["total"] == GROUPS["refenhancer"]["size"]
    assert (voice["licence_accepted"], voice["enhance"], voice["usable"]) == (False, True, False)
    assert (voice["refenhancer_licence_accepted"], voice["refenhancer_accepted_at"]) == (False, None)
    assert voice["normalise"] is True
    assert voice["onnxruntime"]
    entries = {entry["id"]: entry for entry in answer["transcription"]}
    assert set(entries) == {entry["id"] for entry in MODELS}
    assert all({"downloaded", "initialised", "usable", "running"} <= set(entry) for entry in entries.values())


async def test_configure_refuses_without_acceptance_and_starts_no_job_acc_voice_109_licence(
    voice_data, download, jp_fetch
):
    for body in (
        {"model": "core"},
        {"model": "core", "accept_licence": False},
        {"model": "core", "accept_licence": "yes"},
        {"model": "core", "accept_licence": 1},
    ):
        with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
            await jp_fetch(*API, "voice", "configure", method="POST", body=json.dumps(body))
        assert refused.value.code == 400, body

    voice = await voice_status(jp_fetch)
    assert (voice["licence_accepted"], voice["core"]["state"], voice["core"]["files"]) == (False, "absent", 0)


async def test_configure_accepts_both_groups_after_explicit_acceptance_acc_voice_116_configure(
    voice_data, download, jp_fetch
):
    response = await jp_fetch(
        *API, "voice", "configure", method="POST", body=json.dumps({"model": "core", "accept_licence": True})
    )
    assert response.code == 202
    assert json.loads(response.body)["licence_accepted"] is True
    assert (await ready_group(jp_fetch, "core"))["core"]["usable"] is True

    # The stored acceptance stands: the enhancer downloads without the flag.
    response = await jp_fetch(*API, "voice", "configure", method="POST", body=json.dumps({"model": "enhancer"}))
    assert response.code == 202
    voice = await ready_group(jp_fetch, "enhancer")
    assert (voice["enhancer"]["usable"], voice["usable"]) == (True, True)

    # The VelvetVoice acceptance does not cover the VoiceFixer reference enhancer: it asks for its own.
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "configure", method="POST", body=json.dumps({"model": "refenhancer"}))
    assert refused.value.code == 400
    assert "VoiceFixer reference enhancer" in json.loads(refused.value.response.body)["message"]
    assert (await voice_status(jp_fetch))["refenhancer"]["files"] == 0

    response = await jp_fetch(
        *API, "voice", "configure", method="POST", body=json.dumps({"model": "refenhancer", "accept_licence": True})
    )
    assert response.code == 202
    voice = await ready_group(jp_fetch, "refenhancer")
    assert (voice["refenhancer"]["usable"], voice["refenhancer_licence_accepted"]) == (True, True)


async def test_configure_refuses_an_unknown_group_acc_voice_116_configure(voice_data, jp_fetch):
    runtime.accept_licence()
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "configure", method="POST", body=json.dumps({"model": "voice"}))

    assert refused.value.code == 400
    assert "unknown voice model 'voice'" in json.loads(refused.value.response.body)["message"]
    assert (await voice_status(jp_fetch))["core"]["files"] == 0


async def test_status_shows_the_running_step_and_progress_acc_voice_116_configure(voice_data, monkeypatch, jp_fetch):
    held, release = threading.Event(), threading.Event()
    half = GROUPS["core"]["size"] // 2

    def fetch(model, progress):
        progress(half)
        held.set()
        release.wait(5)  # the download stays mid-way while the test reads the status

    monkeypatch.setattr(runtime, "_download", fetch)
    runtime.accept_licence()
    await jp_fetch(*API, "voice", "configure", method="POST", body=json.dumps({"model": "core"}))
    assert await asyncio.to_thread(held.wait, 5)
    try:
        voice = await voice_status(jp_fetch)
    finally:
        release.set()

    assert (voice["core"]["state"], voice["core"]["done"], voice["core"]["total"]) == (
        "running",
        half,
        GROUPS["core"]["size"],
    )
    assert voice["enhancer"]["state"] == "absent"
    for _ in range(100):  # the job ends before the next test resets it
        if (await voice_status(jp_fetch))["core"]["state"] != "running":
            break
        await asyncio.sleep(0.05)


async def test_speak_plays_the_generated_wav_through_the_audio_player_acc_voice_111_playback(
    voice_data, speaker, player, jp_fetch
):
    response = await jp_fetch(
        *API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "preset": "alba", "speed": 1.5})
    )

    answer = json.loads(response.body)
    assert (answer["seconds"], answer["style"]) == (1.5, "neutral")
    assert answer["path"].startswith("<stream wav 48000 Hz 1 ch 16 bit ")
    assert len(player.played) == 1
    streamed, mode = player.played[0]
    assert mode == "queue" and streamed == wav_file(pcm(quiet(0.5), tone(1.0), quiet(0.5)))
    assert (speaker[0]["action"], speaker[0]["text"]) == ("speak", "Hello")
    assert speaker[0]["voice"] == {"type": "preset", "name": "alba"}
    assert (speaker[0]["speed"], speaker[0]["enhance"]) == (1.5, True)
    assert "style" not in speaker[0]


async def test_a_status_request_is_served_while_a_speak_runs_acc_voice_111_playback(
    ready, player, monkeypatch, jp_fetch
):
    """Speak waits in a worker thread, so the server answers a status request while it generates."""
    entered = threading.Event()
    finished = []

    def slow_speak(self, payload, audio):
        entered.set()
        time.sleep(0.5)
        finished.append(True)
        return {"path": str(ready / "voice.wav"), "seconds": 1.5}

    monkeypatch.setattr(VoiceManager, "speak", slow_speak)
    request = asyncio.ensure_future(
        jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello"}))
    )
    assert await asyncio.to_thread(entered.wait, 5), "the speak request never reached the manager"

    voice = await voice_status(jp_fetch)
    assert finished == []  # the status answered while the speak still generated
    assert not request.done()
    assert voice["usable"] is True

    answer = json.loads((await request).body)
    assert answer == {"path": str(ready / "voice.wav"), "seconds": 1.5}


async def test_speak_takes_the_enhancer_flag_and_refuses_an_unknown_profile_acc_voice_122_enhancer(
    voice_data, speaker, player, jp_fetch
):
    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "enhance": False}))
    assert speaker[0]["enhance"] is False

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(
            *API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "profile": "missing"})
        )
    assert refused.value.code == 400
    assert "unknown voice profile 'missing'" in json.loads(refused.value.response.body)["message"]


async def test_speak_without_the_audio_extension_answers_503(ready, jp_fetch):
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello"}))

    assert refused.value.code == 503
    assert "audio extension" in json.loads(refused.value.response.body)["message"]


async def test_defaults_round_trip_and_a_speak_without_a_voice_uses_them_acc_voice_113_defaults(
    voice_data, speaker, player, jp_fetch
):
    assert json.loads((await jp_fetch(*API, "voice", "defaults")).body) == {
        "source": "predefined", "preset": "anna", "speed": 1.0, "pitch": 1.0, "enhance": True, "normalise": True,
    }

    saved = {
        "source": "predefined", "preset": "caro_davy", "speed": 1.1, "pitch": 1.0, "enhance": False, "normalise": False,
    }
    response = await jp_fetch(*API, "voice", "defaults", method="PUT", body=json.dumps(saved))
    assert json.loads(response.body) == saved
    assert json.loads((await jp_fetch(*API, "voice", "defaults")).body) == saved

    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello"}))
    assert speaker[0]["voice"] == {"type": "preset", "name": "caro_davy"}
    assert (speaker[0]["speed"], speaker[0]["enhance"], speaker[0]["normalise"]) == (1.1, False, False)


async def test_profiles_round_trip_and_an_inline_voice_changes_neither_acc_voice_114_profiles(
    voice_data, speaker, player, jp_fetch
):
    profile = {
        "source": "predefined", "preset": "stuart_bell", "speed": 0.9, "pitch": 1.0, "enhance": False, "normalise": False,
    }
    response = await jp_fetch(
        *API, "voice", "profiles", method="POST", body=json.dumps({"name": "war", **profile})
    )
    assert json.loads(response.body) == {"name": "war", **profile, "status": "ready"}
    assert json.loads((await jp_fetch(*API, "voice", "profiles")).body) == {"war": {**profile, "status": "ready"}}

    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "profile": "war"}))
    assert speaker[0]["voice"] == {"type": "preset", "name": "stuart_bell"}
    assert (speaker[0]["speed"], speaker[0]["enhance"], speaker[0]["normalise"]) == (0.9, False, False)

    inline = {
        "text": "Hello", "profile": "war", "preset": "caro_davy", "speed": 1.5, "enhance": True, "normalise": True,
    }
    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps(inline))
    assert speaker[1]["voice"] == {"type": "preset", "name": "caro_davy"}
    assert (speaker[1]["speed"], speaker[1]["enhance"], speaker[1]["normalise"]) == (1.5, True, True)
    # The inline voice changed neither the profile nor the default.
    assert json.loads((await jp_fetch(*API, "voice", "profiles")).body) == {"war": {**profile, "status": "ready"}}
    assert json.loads((await jp_fetch(*API, "voice", "defaults")).body)["preset"] == "anna"

    response = await jp_fetch(*API, "voice", "profiles", "war", method="DELETE")
    assert response.code == 204
    assert json.loads((await jp_fetch(*API, "voice", "profiles")).body) == {}
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "profiles", "war", method="DELETE")
    assert refused.value.code == 404


async def test_every_preset_of_the_model_saves_and_speaks_acc_voice_161_all_presets(
    voice_data, speaker, player, jp_fetch
):
    profile = await save_profile(jp_fetch, "vera", preset="vera")
    assert (profile["preset"], profile["status"]) == ("vera", "ready")

    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "profile": "vera"}))
    assert speaker[0]["voice"] == {"type": "preset", "name": "vera"}

    names = [preset["name"] for preset in PRESETS]
    assert len(names) == 27
    for name in names:
        await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "preset": name}))
    assert [request["voice"]["name"] for request in speaker[1:]] == names


async def test_a_profile_re_saved_under_its_name_replaces_its_settings_acc_voice_126_profile_edit(
    voice_data, jp_fetch
):
    first = {
        "source": "predefined", "preset": "stuart_bell", "speed": 0.9, "enhance": False, "normalise": False,
    }
    await jp_fetch(*API, "voice", "profiles", method="POST", body=json.dumps({"name": "war", **first}))

    edited = {
        "source": "predefined", "preset": "caro_davy", "speed": 1.4, "pitch": 1.0, "enhance": True, "normalise": True,
    }
    response = await jp_fetch(*API, "voice", "profiles", method="POST", body=json.dumps({"name": "war", **edited}))
    assert json.loads(response.body) == {"name": "war", **edited, "status": "ready"}
    assert json.loads((await jp_fetch(*API, "voice", "profiles")).body) == {"war": {**edited, "status": "ready"}}


async def test_a_profile_saved_with_a_style_hint_returns_it_and_101_words_is_refused_acc_voice_195_style_profile(
    voice_data, jp_fetch
):
    saved = await save_profile(jp_fetch, "narrator", preset="anna", style="  warm, measured and slow  ")
    assert saved["style"] == "warm, measured and slow"
    listed = json.loads((await jp_fetch(*API, "voice", "profiles")).body)
    assert listed["narrator"]["style"] == "warm, measured and slow"

    # An empty hint means no style: the save stores no style field.
    await save_profile(jp_fetch, "neutral", preset="alba", style="   ")
    listed = json.loads((await jp_fetch(*API, "voice", "profiles")).body)
    assert "style" not in listed["neutral"]

    # Exactly the cap is accepted; one word more is refused with the cap named and nothing saved.
    exact = await save_profile(jp_fetch, "exact", preset="anna", style=" ".join(["word"] * 100))
    assert exact["style"] == " ".join(["word"] * 100)
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await save_profile(jp_fetch, "long", preset="anna", style=" ".join(["word"] * 101))
    assert refused.value.code == 400
    message = json.loads(refused.value.response.body)["message"]
    assert "at most 100 words" in message and "101" in message
    listed = json.loads((await jp_fetch(*API, "voice", "profiles")).body)
    assert "long" not in listed


async def test_a_speak_names_the_style_that_applies_acc_voice_196_style_speak(voice_data, speaker, player, jp_fetch):
    # No profile and no hint: neutral. A request hint alone applies as given, trimmed.
    response = await jp_fetch(
        *API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "preset": "alba"})
    )
    assert json.loads(response.body)["style"] == "neutral"
    response = await jp_fetch(
        *API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "preset": "alba", "style": " bright "})
    )
    assert json.loads(response.body)["style"] == "bright"

    await save_profile(jp_fetch, "narrator", preset="anna", style="warm and slow")
    # The profile's stored hint applies; the request's hint overrides it.
    response = await jp_fetch(
        *API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "profile": "narrator"})
    )
    assert json.loads(response.body)["style"] == "warm and slow"
    response = await jp_fetch(
        *API, "voice", "speak", method="POST",
        body=json.dumps({"text": "Hello", "profile": "narrator", "style": "urgent"}),
    )
    assert json.loads(response.body)["style"] == "urgent"

    # The worker speaks the text as sent: no speak request carries the style.
    assert all("style" not in request for request in speaker)


async def test_a_speak_without_a_profile_uses_the_default_profile_acc_voice_125_default_profile(
    voice_data, speaker, player, jp_fetch
):
    for name, preset, speed in (("setrakian", "stuart_bell", 0.9), ("dijkstra", "caro_davy", 1.1)):
        body = {"name": name, "source": "predefined", "preset": preset, "speed": speed}
        await jp_fetch(*API, "voice", "profiles", method="POST", body=json.dumps(body))

    saved = {"source": "predefined", "preset": "alba", "speed": 1.2, "default_profile": "setrakian"}
    response = await jp_fetch(*API, "voice", "defaults", method="PUT", body=json.dumps(saved))
    assert json.loads(response.body)["default_profile"] == "setrakian"

    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello"}))
    assert speaker[0]["voice"] == {"type": "preset", "name": "stuart_bell"}
    assert speaker[0]["speed"] == 0.9

    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "profile": "dijkstra"}))
    assert speaker[1]["voice"] == {"type": "preset", "name": "caro_davy"}

    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "preset": "anna"}))
    assert speaker[2]["voice"] == {"type": "preset", "name": "anna"}

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(
            *API, "voice", "defaults", method="PUT",
            body=json.dumps({**saved, "default_profile": "missing"}),
        )
    assert refused.value.code == 400


async def two_part_clip(jp_fetch):
    """The id of an uploaded clip with two candidates."""
    response = await jp_fetch(
        *API, "voice", "clips", method="POST",
        body=wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5), tone(5.0), quiet(0.5))),
        headers={"Content-Type": "audio/wav"},
    )
    return json.loads(response.body)["clip_id"]


async def save_profile(jp_fetch, name, **fields):
    response = await jp_fetch(*API, "voice", "profiles", method="POST", body=json.dumps({"name": name, **fields}))
    return json.loads(response.body)


async def test_a_profile_is_ready_only_when_its_voice_is_complete_acc_voice_150_profile_status(voice_data, jp_fetch):
    clip = await two_part_clip(jp_fetch)
    assert (await save_profile(jp_fetch, "bare"))["status"] == "unconfigured"
    assert (await save_profile(jp_fetch, "part", clip=clip))["status"] == "unconfigured"
    await save_profile(jp_fetch, "second", clip=clip, candidate=2)
    await save_profile(jp_fetch, "whole", clip=clip, full=True)
    await save_profile(jp_fetch, "preset", preset="anna")
    await save_profile(jp_fetch, "described", description="a warm narrator")

    listed = json.loads((await jp_fetch(*API, "voice", "profiles")).body)

    assert {name: config["status"] for name, config in listed.items()} == {
        "bare": "unconfigured", "part": "unconfigured",
        "second": "ready", "whole": "ready", "preset": "ready", "described": "ready",
    }
    assert "source" not in listed["bare"]
    assert "candidate" not in listed["part"] and "full" not in listed["part"]
    stored = json.loads((voice_data / "voice" / "profiles.json").read_text())
    assert all("status" not in config for config in stored.values())  # computed on read, never stored


async def test_speak_with_an_unconfigured_profile_answers_409_and_speaks_nothing_acc_voice_151_unconfigured_refused(
    voice_data, speaker, player, jp_fetch
):
    clip = await two_part_clip(jp_fetch)
    await save_profile(jp_fetch, "narrator", preset="anna")  # the first, so the default profile
    await save_profile(jp_fetch, "bare")
    await save_profile(jp_fetch, "part", clip=clip)

    for name, lacks in (("bare", "no voice"), ("part", "no candidate or full reference of its clip")):
        with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
            await jp_fetch(
                *API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "profile": name})
            )
        assert refused.value.code == 409
        message = json.loads(refused.value.response.body)["message"]
        assert f"voice profile '{name}' is unconfigured: it has {lacks}" in message
    # Neither the default profile nor the saved default voice spoke in its place.
    assert speaker == [] and player.played == []


async def test_there_is_always_one_default_profile_acc_voice_166_always_default(voice_data, jp_fetch):
    async def default():
        return json.loads((await jp_fetch(*API, "voice", "defaults")).body).get("default_profile")

    voice = {"source": "predefined", "preset": "anna", "speed": 1.0}
    await save_profile(jp_fetch, "alpha", preset="anna")
    await save_profile(jp_fetch, "beta", preset="alba")
    await save_profile(jp_fetch, "gamma")  # unconfigured
    assert await default() == "alpha"  # the first profile saved
    await jp_fetch(*API, "voice", "defaults", method="PUT", body=json.dumps({**voice, "default_profile": "beta"}))

    # The next profile in the list takes over, unconfigured or not.
    await jp_fetch(*API, "voice", "profiles", "beta", method="DELETE")
    assert await default() == "gamma"
    # The default listed last passes to the previous one.
    await jp_fetch(*API, "voice", "profiles", "gamma", method="DELETE")
    assert await default() == "alpha"

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "defaults", method="PUT", body=json.dumps({**voice, "default_profile": None}))
    assert refused.value.code == 400
    assert await default() == "alpha"

    # Profiles stored with no default read the first one as the default.
    folder = voice_data / "voice"
    (folder / "profiles.json").write_text(json.dumps({"delta": voice, "alpha": voice}))
    (folder / "defaults.json").write_text(json.dumps({**voice, "default_profile": None}))
    assert await default() == "delta"


async def test_a_clip_upload_returns_its_numbered_candidates_acc_voice_105_clone(voice_data, jp_fetch):
    response = await jp_fetch(
        *API, "voice", "clips", method="POST",
        body=wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5))),
        headers={"Content-Type": "audio/wav"},
    )

    answer = json.loads(response.body)
    assert answer["duration"] == 6.0
    assert [candidate["index"] for candidate in answer["candidates"]] == [1]
    candidate = answer["candidates"][0]
    assert 4 <= candidate["end"] - candidate["start"] <= 10


async def test_an_upload_keeps_the_received_file_acc_voice_135_seed_keep(voice_data, jp_fetch):
    body = wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5)))
    response = await jp_fetch(
        *API, "voice", "clips", method="POST", body=body, params={"name": "seed.wav"},
        headers={"Content-Type": "audio/wav"},
    )

    folder = voice_data / "voice" / "clips" / json.loads(response.body)["clip_id"]
    assert (folder / "received.wav").read_bytes() == body
    assert (folder / "full.m4a").is_file()


async def test_a_stored_clip_answers_the_candidates_of_its_upload_acc_voice_137_candidate_squares(
    voice_data, jp_fetch
):
    response = await jp_fetch(
        *API, "voice", "clips", method="POST",
        body=wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5), tone(5.0), quiet(0.5))),
        headers={"Content-Type": "audio/wav"},
    )
    uploaded = json.loads(response.body)
    assert [candidate["index"] for candidate in uploaded["candidates"]] == [1, 2]

    answer = json.loads((await jp_fetch(*API, "voice", "clips", uploaded["clip_id"])).body)

    assert answer == uploaded


async def test_a_clip_stored_before_the_candidates_were_kept_lists_its_candidate_files_acc_voice_137_candidate_squares(
    voice_data, jp_fetch
):
    folder = voice_data / "voice" / "clips" / ("c" * 32)
    folder.mkdir(parents=True)
    (folder / "full.wav").write_bytes(wav_file(pcm(quiet(12.0))))
    for name in ("candidate-2.wav", "candidate-1.wav", "candidate-1.enhanced.wav", "received.wav"):
        (folder / name).write_text("")

    answer = json.loads((await jp_fetch(*API, "voice", "clips", "c" * 32)).body)

    assert answer == {
        "clip_id": "c" * 32, "duration": 12.0, "candidates": [{"index": 1}, {"index": 2}],
        "path": str(folder / "received.wav"),
    }


async def test_the_upload_and_clip_answers_carry_the_path_of_the_received_file_acc_voice_168_clip_path(
    voice_data, jp_fetch
):
    body = wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5)))
    response = await jp_fetch(
        *API, "voice", "clips", method="POST", body=body, params={"name": "talk.mp3"},
        headers={"Content-Type": "audio/wav"},
    )
    uploaded = json.loads(response.body)
    folder = voice_data / "voice" / "clips" / uploaded["clip_id"]

    # The absolute server path of the file as uploaded, named by the client's extension.
    assert uploaded["path"] == str(folder / "received.mp3")
    assert Path(uploaded["path"]).is_absolute() and Path(uploaded["path"]).read_bytes() == body
    stored = json.loads((await jp_fetch(*API, "voice", "clips", uploaded["clip_id"])).body)
    assert stored["path"] == uploaded["path"]

    # A folder with no received file, kept before the server kept it, names its decoded copy.
    (folder / "received.mp3").unlink()
    stored = json.loads((await jp_fetch(*API, "voice", "clips", uploaded["clip_id"])).body)
    assert stored["path"] == str(folder / "full.m4a")


async def test_a_clip_read_refuses_a_bad_id_and_answers_404_for_a_missing_clip_acc_voice_137_candidate_squares(
    voice_data, jp_fetch
):
    for clip in ("setrakian-clip", "A" * 32, "a" * 31, "a" * 33, "g" * 32):
        with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
            await jp_fetch(*API, "voice", "clips", clip)
        assert refused.value.code == 400, clip

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "clips", "f" * 32)
    assert refused.value.code == 404


async def test_the_clip_audio_route_answers_the_received_bytes_acc_voice_199_profile_export(voice_data, jp_fetch):
    body = wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5)))
    response = await jp_fetch(
        *API, "voice", "clips", method="POST", body=body, params={"name": "talk.mp3"},
        headers={"Content-Type": "audio/wav"},
    )
    clip_id = json.loads(response.body)["clip_id"]

    answer = await jp_fetch(*API, "voice", "clips", clip_id, "audio")

    assert answer.code == 200
    assert answer.body == body
    assert answer.headers["Content-Type"] == "application/octet-stream"


async def test_the_clip_audio_route_refuses_a_bad_id_and_answers_404_for_a_missing_clip_acc_voice_199_profile_export(
    voice_data, jp_fetch
):
    for clip in ("setrakian-clip", "A" * 32, "a" * 31, "a" * 33, "g" * 32):
        with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
            await jp_fetch(*API, "voice", "clips", clip, "audio")
        assert refused.value.code == 400, clip

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "clips", "f" * 32, "audio")
    assert refused.value.code == 404


@pytest.mark.parametrize("route", [(), ("audio",)])
async def test_the_server_answers_while_a_clip_read_decodes_def_voice_73_clip_loop(
    voice_data, jp_fetch, monkeypatch, route
):
    folder = voice_data / "voice" / "clips" / ("c" * 32)
    folder.mkdir(parents=True)
    (folder / "full.wav").write_bytes(b"")
    decoding, release = threading.Event(), threading.Event()
    released = []

    def decode(path):
        decoding.set()
        released.append(release.wait(10))
        return b""

    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.decode", decode)
    read = asyncio.ensure_future(jp_fetch(*API, "voice", "clips", "c" * 32, *route))
    assert await asyncio.to_thread(decoding.wait, 10)

    await voice_status(jp_fetch)  # answered while the decode waits
    release.set()

    assert (await read).code == 200
    assert released == [True]


@pytest.fixture
def stored_clips(voice_data, monkeypatch):
    """A saved clip and an upload never saved, both two hours old, on disk before the server starts; send2trash
    records its calls."""
    trashed = []
    monkeypatch.setattr("jupyterlab_dictation_extension.voice.manager.send2trash", trashed.append)
    clips = voice_data / "voice" / "clips"
    then = time.time() - 2 * 3600
    for clip in ("a" * 32, "b" * 32):
        (clips / clip).mkdir(parents=True)
        (clips / clip / "full.wav").write_text("")
        for path in (clips / clip / "full.wav", clips / clip):
            os.utime(path, (then, then))
    profiles = {"war": {"source": "clone", "clip": "a" * 32, "full": True}}
    (voice_data / "voice" / "profiles.json").write_text(json.dumps(profiles))
    return clips, trashed


async def test_the_server_start_trashes_an_unsaved_upload_acc_voice_136_clip_cleanup(stored_clips, jp_fetch):
    clips, trashed = stored_clips
    assert "war" in json.loads((await jp_fetch(*API, "voice", "profiles")).body)  # the server has started

    assert trashed == [str(clips / ("b" * 32))]


@pytest.fixture
def trash_off(jp_server_config):
    """The server's contents manager deletes instead of trashing; requested before the server starts."""
    jp_server_config["FileContentsManager"] = {"delete_to_trash": False}


async def test_with_delete_to_trash_off_the_server_start_deletes_an_unsaved_upload_acc_voice_136_clip_cleanup(
    trash_off, stored_clips, jp_fetch
):
    clips, trashed = stored_clips
    assert "war" in json.loads((await jp_fetch(*API, "voice", "profiles")).body)  # the server has started

    assert trashed == []
    assert not (clips / ("b" * 32)).exists() and (clips / ("a" * 32)).is_dir()


async def test_a_full_clip_speak_resolves_the_whole_clip_acc_voice_106_refmode(
    voice_data, speaker, player, jp_fetch
):
    clip = json.loads(
        (
            await jp_fetch(
                *API, "voice", "clips", method="POST",
                body=wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5))),
                headers={"Content-Type": "audio/wav"},
            )
        ).body
    )

    await jp_fetch(
        *API, "voice", "speak", method="POST",
        body=json.dumps({"text": "Hello", "clip": clip["clip_id"], "full": True}),
    )

    path = speaker[0]["voice"]["path"]
    assert path.endswith("full.m4a") and clip["clip_id"] in path


async def test_a_ref_enhance_speak_without_the_refenhancer_licence_answers_409_acc_voice_130_refenhance_gate(
    voice_data, speaker, player, jp_fetch
):
    clip = json.loads(
        (
            await jp_fetch(
                *API, "voice", "clips", method="POST",
                body=wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5))),
                headers={"Content-Type": "audio/wav"},
            )
        ).body
    )

    # The files are on disk and the VelvetVoice licence is accepted; the VoiceFixer licence is not.
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(
            *API, "voice", "speak", method="POST",
            body=json.dumps({"text": "Hello", "clip": clip["clip_id"], "ref_enhance": True}),
        )
    assert refused.value.code == 409
    message = json.loads(refused.value.response.body)["message"]
    assert "VoiceFixer reference enhancer" in message and "accept its licence" in message
    assert speaker == [] and player.played == []

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "ref_enhance": "yes"}))
    assert refused.value.code == 400


async def test_a_model_reset_deletes_the_group_files_and_keeps_the_acceptance_acc_voice_140_row_reset(ready, jp_fetch):
    core = runtime.CACHE / GROUPS["core"]["id"] / GROUPS["core"]["revision"]
    (core / "flow_lm_step.onnx.part").write_text("")  # a partial file goes too
    accepted_at = (await voice_status(jp_fetch))["accepted_at"]

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "models", "core", method="DELETE", headers={"Authorization": ""})
    assert refused.value.code == 403
    assert (await voice_status(jp_fetch))["core"]["usable"] is True

    response = await jp_fetch(*API, "voice", "models", "core", method="DELETE")
    assert response.code == 204
    voice = await voice_status(jp_fetch)
    assert (voice["core"]["files"], voice["core"]["state"], voice["core"]["usable"]) == (0, "absent", False)
    assert not core.exists()
    # The enhancer shares the core's repository and revision, not its folder.
    assert (voice["enhancer"]["usable"], voice["refenhancer"]["usable"]) == (True, True)
    assert (voice["licence_accepted"], voice["accepted_at"]) == (True, accepted_at)

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "models", "voice", method="DELETE")
    assert refused.value.code == 400
    assert "unknown voice model 'voice'" in json.loads(refused.value.response.body)["message"]


async def test_a_model_reset_answers_409_while_a_download_or_a_speech_runs_acc_voice_140_row_reset(
    ready, player, monkeypatch, jp_fetch
):
    runtime._jobs["enhancer"].update(state="running")
    for group in ("core", "enhancer"):
        with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
            await jp_fetch(*API, "voice", "models", group, method="DELETE")
        assert refused.value.code == 409, group
    runtime._jobs["enhancer"].update(state="idle")

    entered, release = threading.Event(), threading.Event()

    class Worker:
        """The worker process: it takes the speak request and answers once the test releases it."""

        def __init__(self):
            self.stdin = self.stdout = self

        def write(self, line):
            self.id = json.loads(line)["id"]
            entered.set()

        def flush(self):
            pass

        def readline(self):
            release.wait(5)
            return json.dumps({
                "id": self.id, "ok": True,
                "wav": base64.b64encode(wav_file(pcm(quiet(1.0)))).decode("ascii"), "seconds": 1.0,
            }) + "\n"

    monkeypatch.setattr(VoiceManager, "_start_worker", lambda self: Worker())
    request = asyncio.ensure_future(
        jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello"}))
    )
    assert await asyncio.to_thread(entered.wait, 5), "the speak request never reached the worker"
    try:
        with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
            await jp_fetch(*API, "voice", "models", "core", method="DELETE")
    finally:
        release.set()
    assert refused.value.code == 409
    assert (await request).code == 200

    voice = await voice_status(jp_fetch)
    assert all(voice[group]["usable"] for group in GROUPS)


async def test_a_reload_ends_the_old_voice_worker_after_its_speech_def_model_71_reload_memory(
    ready, player, monkeypatch, jp_fetch, jp_serverapp
):
    # The worker process: it answers a request once the test writes the answer file, and ends with its input.
    code = (
        "import json, pathlib, sys, time\n"
        "for line in sys.stdin:\n"
        "    pathlib.Path(sys.argv[1], 'asked').touch()\n"
        "    while not (answer := pathlib.Path(sys.argv[1], 'answer')).exists(): time.sleep(0.05)\n"
        "    print(json.dumps({'id': json.loads(line)['id'], **json.loads(answer.read_text())}), flush=True)\n"
    )
    workers = []

    def start(self):
        self._worker = subprocess.Popen(
            [sys.executable, "-c", code, str(ready)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
        )
        workers.append(self._worker)
        return self._worker

    monkeypatch.setattr(VoiceManager, "_start_worker", start)
    speech = asyncio.ensure_future(
        jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello"}))
    )
    for _ in range(200):
        if (ready / "asked").exists():
            break
        await asyncio.sleep(0.05)

    # The second load of a reload; the old routes stay in the router, as they stay in the reload tool.
    jp_serverapp.event_logger.schemas.remove(routes.EVENT)
    routes.setup_route_handlers(jp_serverapp.web_app)

    wav = base64.b64encode(wav_file(pcm(quiet(1.0)))).decode("ascii")
    (ready / "part").write_text(json.dumps({"ok": True, "wav": wav, "seconds": 1.0}))
    (ready / "part").rename(ready / "answer")
    assert (await speech).code == 200
    assert len(player.played) == 1
    assert await asyncio.to_thread(workers[0].wait, 5) == 0
    assert len(workers) == 1


@pytest.fixture
def worker(ready, monkeypatch):
    """The worker module in this process behind the manager's own pipe protocol, over a stand-in engine and
    VoiceFixer that record their work: the engine's load waits for loaded, a cleaning for cleaned, and a cleaning
    raises fail when the test sets it. Both licences are accepted."""
    outputs = ready / "outputs"
    outputs.mkdir()
    for name in ("VOICE_CORE_DIR", "VOICE_ENHANCER_DIR", "VOICE_OUTPUT_DIR"):
        monkeypatch.setenv(name, str(outputs))
    monkeypatch.setenv("VOICE_REFENHANCER_DIR", str(ready / "refenhancer"))
    monkeypatch.delitem(sys.modules, "jupyterlab_dictation_extension.voice.worker", raising=False)
    module = importlib.import_module("jupyterlab_dictation_extension.voice.worker")
    work = SimpleNamespace(
        engines=0, loads=[], cleans=0, clones=[], loaded=threading.Event(), cleaned=threading.Event(), fail=None
    )

    class Engine:
        def __init__(self, models_dir, enhancer_path=None):
            work.engines += 1

        def load(self, clone=False, enhance=False, description=None):
            work.loads.append((clone, enhance, description))
            work.loaded.wait(5)

        def clone(self, text, reference, enhance=True):
            work.clones.append(reference)
            return np.zeros(2400, dtype=np.float32)

    class Enhancer:
        def __init__(self, model_dir):
            work.cleans += 1

        def enhance_file(self, path):
            work.cleaned.wait(5)
            if work.fail:
                raise RuntimeError(work.fail)
            return np.zeros(4410, dtype=np.float32)

    class Process:
        """The worker process: each line written is answered through the worker's own actions."""

        def __init__(self):
            self.stdin = self.stdout = self

        def write(self, line):
            request = json.loads(line)
            try:
                self.answer = {"id": request["id"], "ok": True, **module.ACTIONS[request["action"]](request)}
            except Exception as error:
                self.answer = {"id": request["id"], "ok": False, "error": str(error)}

        def flush(self):
            pass

        def readline(self):
            return json.dumps(self.answer) + "\n"

    monkeypatch.setattr(module, "Engine", Engine)
    monkeypatch.setattr(module, "Enhancer", Enhancer)
    monkeypatch.setattr(VoiceManager, "_start_worker", lambda self: Process())
    runtime.accept_licence("refenhancer")
    return work


async def preparation(jp_fetch, name, done):
    """The profile's preparation entry in the voice status once done(entry) holds."""
    entry = None
    for _ in range(100):
        entry = (await voice_status(jp_fetch))["preparation"].get(name)
        if entry and done(entry):
            return entry
        await asyncio.sleep(0.05)
    raise AssertionError(f"the preparation of {name} never reached the awaited state: {entry}")


async def test_a_saved_clone_profile_with_ref_enhance_is_prepared_and_its_next_speak_prepares_nothing_acc_voice_173_save_prepare(
    voice_data, worker, player, jp_fetch
):
    clip = await two_part_clip(jp_fetch)

    saved = await save_profile(jp_fetch, "narrator", clip=clip, candidate=1, ref_enhance=True)

    # The save answered while the models still load.
    assert saved["status"] == "ready"
    loading = await preparation(jp_fetch, "narrator", lambda entry: True)
    assert loading == {"state": "preparing", "step": "Loading the voice models", "error": None}
    worker.loaded.set()
    cleaning = await preparation(jp_fetch, "narrator", lambda entry: entry["step"] != "Loading the voice models")
    assert cleaning == {"state": "preparing", "step": "Cleaning the reference clip", "error": None}
    worker.cleaned.set()
    assert await preparation(jp_fetch, "narrator", lambda entry: entry["state"] != "preparing") == {
        "state": "ready", "step": None, "error": None,
    }
    cleaned = voice_data / "voice" / "clips" / clip / "candidate-1.enhanced.m4a"
    assert cleaned.is_file()
    # The engine with the clip encoder and the enhancer loaded once, and VoiceFixer ran once.
    assert (worker.engines, worker.loads, worker.cleans) == (1, [(True, True, None)], 1)

    await jp_fetch(*API, "voice", "speak", method="POST", body=json.dumps({"text": "Hello", "profile": "narrator"}))

    # The speak cloned from the cleaned clip and neither loaded nor cleaned anything again.
    assert len(player.played) == 1 and worker.clones == [str(cleaned)]
    assert (worker.engines, len(worker.loads), worker.cleans) == (1, 1, 1)


async def test_a_failing_preparation_reports_failed_with_its_error_acc_voice_173_save_prepare(
    worker, player, jp_fetch
):
    clip = await two_part_clip(jp_fetch)
    worker.loaded.set()
    worker.cleaned.set()
    worker.fail = "the clip cannot be cleaned"

    await save_profile(jp_fetch, "narrator", clip=clip, candidate=1, ref_enhance=True)

    assert await preparation(jp_fetch, "narrator", lambda entry: entry["state"] != "preparing") == {
        "state": "failed", "step": None, "error": "the clip cannot be cleaned",
    }


async def test_a_newer_save_supersedes_a_preparation_and_an_unconfigured_profile_gets_none_acc_voice_173_save_prepare(
    worker, player, jp_fetch
):
    clip = await two_part_clip(jp_fetch)
    await save_profile(jp_fetch, "narrator", clip=clip, candidate=1, ref_enhance=True)
    for _ in range(100):
        if worker.loads:  # the clip voice's models are loading
            break
        await asyncio.sleep(0.05)

    # Saved again as a preset while its clip voice loads: the clip is never cleaned.
    await save_profile(jp_fetch, "narrator", preset="anna")
    worker.loaded.set()
    assert await preparation(jp_fetch, "narrator", lambda entry: entry["state"] != "preparing") == {
        "state": "ready", "step": None, "error": None,
    }
    assert worker.cleans == 0 and worker.loads == [(True, True, None), (False, True, None)]

    # A profile with no voice is not prepared, and a delete drops the entry.
    await save_profile(jp_fetch, "bare")
    await jp_fetch(*API, "voice", "profiles", "narrator", method="DELETE")
    assert (await voice_status(jp_fetch))["preparation"] == {}


async def test_renaming_a_clip_profile_keeps_its_settings_clip_and_default_and_refuses_an_existing_name_acc_voice_219_rename(
    voice_data, worker, jp_fetch
):
    clip = await two_part_clip(jp_fetch)
    saved = await save_profile(jp_fetch, "narrator", clip=clip, candidate=1, ref_enhance=True)
    await save_profile(jp_fetch, "other", preset="alba")

    response = await jp_fetch(
        *API, "voice", "profiles", "narrator", method="PUT", body=json.dumps({"name": "speaker"})
    )
    assert response.code == 200
    assert json.loads(response.body) == {**saved, "name": "speaker"}

    # The renamed profile keeps every setting and its place; the old name is gone.
    listed = json.loads((await jp_fetch(*API, "voice", "profiles")).body)
    assert "narrator" not in listed
    assert listed["speaker"] == {key: value for key, value in saved.items() if key != "name"}
    assert listed["speaker"]["status"] == "ready"

    # The first profile's implicit default follows the rename.
    defaults = json.loads((await jp_fetch(*API, "voice", "defaults")).body)
    assert defaults["default_profile"] == "speaker"

    # The clip stays on disk, and the preparation entry moves with the name.
    folder = voice_data / "voice" / "clips" / clip
    assert folder.is_dir() and (folder / "candidate-1.m4a").is_file()
    voice = await voice_status(jp_fetch)
    assert voice["preparation"].get("speaker") == {
        "state": "preparing", "step": "Loading the voice models", "error": None,
    }
    assert "narrator" not in voice["preparation"]

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(
            *API, "voice", "profiles", "speaker", method="PUT", body=json.dumps({"name": "other"})
        )
    assert refused.value.code == 400
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(
            *API, "voice", "profiles", "missing", method="PUT", body=json.dumps({"name": "fresh"})
        )
    assert refused.value.code == 404

    # The moved preparation thread runs on: its next step is the clip's cleaning.
    worker.loaded.set()
    assert await preparation(jp_fetch, "speaker", lambda entry: entry["step"] != "Loading the voice models") == {
        "state": "preparing", "step": "Cleaning the reference clip", "error": None,
    }
    worker.cleaned.set()
    assert await preparation(jp_fetch, "speaker", lambda entry: entry["state"] != "preparing") == {
        "state": "ready", "step": None, "error": None,
    }

    # An explicit default on a profile that is not first follows the rename too.
    await jp_fetch(
        *API, "voice", "defaults", method="PUT",
        body=json.dumps({"source": "predefined", "preset": "alba", "default_profile": "other"}),
    )
    response = await jp_fetch(
        *API, "voice", "profiles", "other", method="PUT", body=json.dumps({"name": "other2"})
    )
    assert response.code == 200
    defaults = json.loads((await jp_fetch(*API, "voice", "defaults")).body)
    assert defaults["default_profile"] == "other2"


async def test_the_voice_routes_require_authentication(voice_data, jp_fetch):
    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "status", headers={"Authorization": ""})

    assert refused.value.code == 403

    with pytest.raises(tornado.httpclient.HTTPClientError) as refused:
        await jp_fetch(*API, "voice", "clips", "a" * 32, headers={"Authorization": ""})

    assert refused.value.code == 403

"""jupyterlab-dictation (cli.py): the server it picks, and init, config, reset, start, stop and --help against a
pytest-jupyter server. A fake `jupyter` first on PATH lists the servers; each command runs in a thread, since the
test server answers on the test's own event loop."""

import asyncio
import base64
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import tomllib
import zipfile
from pathlib import Path

import pytest

from jupyterlab_dictation_extension import cli, routes, transcriber
from jupyterlab_dictation_extension.models import MODELS
from jupyterlab_dictation_extension.transcriber import REFERENCE, SAMPLE, Model, folder, words
from jupyterlab_dictation_extension.voice import GROUPS, PRESETS, runtime
from jupyterlab_dictation_extension.voice.manager import VoiceManager

from .test_routes import (  # noqa: F401 - heard, parecs and standins are fixtures
    ROUTE,
    START,
    files,
    frame,
    heard,
    listed,
    parecs,
    put_on_disk,
    standins,
    stop_after_speech,
    written,
)
from .test_voice_routes import wav_file
from .test_voice_segments import pcm, quiet, tone

PROJECT = Path(__file__).parents[2]
EVENTS = ("api", "events", "subscribe")
SETTINGS = ("lab", "api", "settings", "@stellarshenson/jupyterlab-dictation-extension:plugin")
# The environment that names a lab and its token; the test process must not inherit the workstation's
VARIABLES = (
    "JUPYTERHUB_API_TOKEN",
    "JPY_API_TOKEN",
    "JUPYTER_TOKEN",
    "JUPYTER_PORT",
    "JUPYTER_SERVER_URL",
    "JUPYTER_SERVER_ROOT",
    "JUPYTERHUB_SERVICE_PREFIX",
    "JUPYTERHUB_SERVICE_URL",
)
# A dead server listed first: a CLI that takes the first record fails
DECOY = {"port": 9, "base_url": "/", "token": "decoy", "root_dir": "/nowhere", "secure": False}


@pytest.fixture
def jp_server_config(jp_server_config, tmp_path):
    """The lab's settings API too, which every command but stop reads, with the settings schema of this source tree:
    the test environment hides the installed extensions. The test saves settings in a directory of its own; the
    default one is shared by all tests of a run."""
    schemas = tmp_path / "labextensions" / "@stellarshenson" / "jupyterlab-dictation-extension" / "schemas"
    (schemas / "@stellarshenson" / "jupyterlab-dictation-extension").mkdir(parents=True)
    shutil.copy(PROJECT / "schema" / "plugin.json", schemas / "@stellarshenson" / "jupyterlab-dictation-extension")
    jp_server_config["ServerApp"]["jpserver_extensions"]["jupyterlab"] = True
    jp_server_config["LabApp"] = {
        "extra_labextensions_path": [str(tmp_path / "labextensions")],
        "user_settings_dir": str(tmp_path / "user-settings"),
    }
    return jp_server_config


@pytest.fixture
def servers(tmp_path, monkeypatch):
    """Sets the records the fake `jupyter server list --json` prints."""
    for name in VARIABLES:
        monkeypatch.delenv(name, raising=False)
    records = tmp_path / "records.jsonl"
    records.write_text("")
    bin = tmp_path / "bin"
    bin.mkdir()
    (bin / "jupyter").write_text(f"#!/bin/sh\ncat {records}\n")
    (bin / "jupyter").chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin}{os.pathsep}{os.environ['PATH']}")
    cli._server.cache_clear()
    yield lambda *listed: records.write_text("".join(json.dumps(record) + "\n" for record in listed))
    cli._server.cache_clear()


@pytest.fixture
def lab(servers, jp_serverapp, http_server, jp_http_port, jp_base_url, monkeypatch):
    """The test server, listening, as the lab: listed after the decoy, named by JUPYTERHUB_SERVICE_PREFIX."""
    token = jp_serverapp.identity_provider.token
    servers(DECOY, {"port": jp_http_port, "base_url": jp_base_url, "token": token, "root_dir": jp_serverapp.root_dir})
    monkeypatch.setenv("JUPYTERHUB_SERVICE_PREFIX", jp_base_url)
    assert cli._server() == (f"http://127.0.0.1:{jp_http_port}{jp_base_url.rstrip('/')}", token)
    return token


@pytest.fixture
def listed_standins(jp_server_config, standins, tmp_path):
    """The stand-ins of test_routes.py in the lab, and in its settings schema as a release listing them would have."""
    path = next((tmp_path / "labextensions").rglob("plugin.json"))
    schema = json.loads(path.read_text())
    schema["properties"]["model"]["oneOf"] = [{"const": entry["id"]} for entry in routes.MODELS]
    schema["properties"]["language"]["oneOf"] = [{"const": code} for code in ["en", "pl", "auto", "de"]]
    path.write_text(json.dumps(schema))


async def save(jp_fetch, **settings):
    """Saves the dictation settings of the lab."""
    await jp_fetch(*SETTINGS, method="PUT", body=json.dumps({"raw": json.dumps(settings)}))


async def saved(jp_fetch):
    """The saved dictation settings of the lab."""
    return json.loads((await jp_fetch(*SETTINGS)).body)["settings"]


async def run(capsys, *argv):
    """(exit code, stdout, stderr) of one command."""
    code = await asyncio.to_thread(cli.main, list(argv))
    out = capsys.readouterr()
    return code, out.out, out.err


async def event(socket, timeout=10):
    return json.loads(await asyncio.wait_for(socket.read_message(), timeout))


async def listening(jp_ws_fetch):
    """A socket whose dictation listens, as the tab that runs dictation holds it."""
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(START)
    assert await frame(ws) == {"type": "status", "state": "loading"}
    assert await frame(ws) == {"type": "status", "state": "listening"}
    return ws


# ---- ACC-CLI-75-SERVER ----

LAB = {"port": 8888, "base_url": "/user/kj/", "token": "secret", "root_dir": "/home/lab/workspace", "secure": False}
GALATA = {"port": 8889, "base_url": "/", "token": "", "root_dir": "/tmp/galata-test-1", "secure": False}


def test_each_variable_names_the_lab_acc_cli_75_server(servers, monkeypatch):
    servers(DECOY, GALATA, LAB)
    for variable, value in [
        ("JUPYTER_SERVER_URL", "http://127.0.0.1:8888/user/kj"),
        ("JUPYTERHUB_SERVICE_PREFIX", "/user/kj"),
        ("JUPYTER_PORT", "8888"),
    ]:
        monkeypatch.setenv(variable, value)
        cli._server.cache_clear()
        assert cli._server() == ("http://127.0.0.1:8888/user/kj", "secret"), variable
        monkeypatch.delenv(variable)

    # With no variable set, the one record with a token
    servers({**DECOY, "token": ""}, GALATA, LAB)
    cli._server.cache_clear()
    assert cli._server() == ("http://127.0.0.1:8888/user/kj", "secret")


def test_none_or_several_matches_are_refused_with_the_list_acc_cli_75_server(servers, monkeypatch):
    servers(DECOY, LAB)
    with pytest.raises(cli.Fail, match=r"cannot tell which .* Running: 9/, 8888/user/kj/"):
        cli._server()

    monkeypatch.setenv("JUPYTERHUB_SERVICE_PREFIX", "/user/other/")
    with pytest.raises(cli.Fail, match="no running Jupyter server matches JUPYTERHUB_SERVICE_PREFIX=/user/other/"):
        cli._server()


def test_a_tokenless_galata_server_on_the_labs_port_is_refused_acc_cli_75_server(servers, monkeypatch):
    # The lab found 8888 taken by a test server and moved; its terminals still say 8888
    servers({"port": 8888, "base_url": "/", "token": "", "root_dir": "/tmp/galata-test-abc", "secure": False})
    monkeypatch.setenv("JUPYTER_SERVER_URL", "http://127.0.0.1:8888/")
    monkeypatch.setenv("JUPYTER_SERVER_ROOT", "/home/lab/workspace")
    with pytest.raises(cli.Fail, match=r"no running Jupyter server matches .* Running: 8888/ \(no token\)"):
        cli._server()


def test_with_no_record_the_variables_build_the_address_acc_cli_75_server(servers, monkeypatch):
    with pytest.raises(cli.Fail, match="no running Jupyter server found"):
        cli._server()

    monkeypatch.setenv("JUPYTER_PORT", "8890")
    monkeypatch.setenv("JUPYTER_TOKEN", "ambient")
    cli._server.cache_clear()
    assert cli._server() == ("http://127.0.0.1:8890", "ambient")


def test_a_server_list_of_a_loaded_lab_is_waited_for_def_cli_69_server_wait(servers, monkeypatch):
    servers(LAB)
    takes = 29  # seconds the listing would run; none pass in the test
    listing = subprocess.run

    def slow(command, **kwargs):
        if takes > kwargs["timeout"]:
            raise subprocess.TimeoutExpired(command, kwargs["timeout"])
        return listing(command, **kwargs)

    monkeypatch.setattr(subprocess, "run", slow)
    assert cli._server_list() == [LAB]

    takes = 31  # a command that hangs still ends
    assert cli._server_list() == []


async def test_the_token_goes_in_the_header_only_acc_cli_75_server(lab, capsys):
    code, out, err = await run(capsys, "config")

    assert code == 0, err
    assert lab not in out + err and lab not in cli._server()[0]


async def test_an_unreachable_or_failing_server_names_the_next_step_acc_cli_75_server(lab, servers, monkeypatch):
    with pytest.raises(cli.Fail, match=r"HTTP 404.* jupyter server extension list"):
        await asyncio.to_thread(cli._call, "GET", "jupyterlab-dictation-extension/nothing")

    servers(DECOY)
    monkeypatch.setenv("JUPYTERHUB_SERVICE_PREFIX", "/")
    cli._server.cache_clear()
    with pytest.raises(cli.Fail, match=r"cannot reach the Jupyter server at http://127.0.0.1:9.* is JupyterLab running"):
        await asyncio.to_thread(cli._call, "GET", "jupyterlab-dictation-extension/models")


async def test_a_late_answer_is_waited_for_and_never_called_a_stopped_lab_def_cli_70_call_wait(
    lab, capsys, monkeypatch, tmp_path, transcribing
):
    takes = 29  # seconds the answer would take; none pass in the test
    answer = cli._LOOPBACK.open

    def slow(request, timeout):
        if takes + (cli.WAIT if "/dictation/" in request.full_url else 0) > timeout:  # its route itself waits WAIT s
            raise TimeoutError("timed out")
        return answer(request, timeout=timeout)

    monkeypatch.setattr(cli._LOOPBACK, "open", slow)
    code, out, err = await run(capsys, "models")
    assert code == 0, err

    monkeypatch.setattr(routes, "initialised", lambda entry: True)
    monkeypatch.setattr(routes, "WAIT", 0.5)
    code, out, err = await run(capsys, "start")
    assert code == 1 and "no JupyterLab tab started dictation" in err
    code, out, err = await run(capsys, "stop")
    assert code == 0, err

    takes = 31
    code, out, err = await run(capsys, "models")
    assert code == 1 and "did not answer within 30 s" in err and "running" not in err

    code, out, err = await run(capsys, "transcribe", str(copied_clip(tmp_path)))
    assert code == 1 and "--model takes one of" in err and "running" not in err


async def test_one_late_poll_does_not_end_voice_configure_def_cli_70_call_wait(
    voice_data, voice_download, lab, capsys, monkeypatch
):
    late = threading.Event()
    answer, fetch, asked = cli._LOOPBACK.open, runtime._download, []

    def slow(request, timeout):
        if request.full_url.endswith("/voice/status"):
            asked.append(request)
            if len(asked) == 2:  # the first poll; the download ends only after it
                late.set()
                raise TimeoutError("timed out")
        return answer(request, timeout=timeout)

    monkeypatch.setattr(cli._LOOPBACK, "open", slow)
    monkeypatch.setattr(runtime, "_download", lambda *args: late.wait(10) and fetch(*args))

    code, out, err = await run(capsys, "voice", "configure", "--model", "core", "--accept-licence")

    assert late.is_set()
    assert code == 0, err
    assert "is configured and usable" in out


async def test_init_names_a_late_and_a_stopped_server_def_cli_70_call_wait(servers, capsys, monkeypatch):
    monkeypatch.setattr(cli, "_model", lambda model_id: MODELS[0])
    monkeypatch.setenv("JUPYTERHUB_SERVICE_PREFIX", "/")
    assert cli.LIMIT == 30
    monkeypatch.setattr(cli, "LIMIT", 0.5)
    with socket.create_server(("127.0.0.1", 0)) as silent:  # takes the connection and never answers
        servers({**DECOY, "port": silent.getsockname()[1]})
        code, out, err = await run(capsys, "init", "--accept-licence")
    assert code == 1 and "did not answer within 0.5 s" in err and "running" not in err

    cli._server.cache_clear()
    servers(DECOY)
    code, out, err = await run(capsys, "init", "--accept-licence")
    assert code == 1 and "cannot reach the Jupyter server" in err and "is JupyterLab running?" in err


# ---- ACC-CLI-76-INIT ----


async def test_init_without_the_licence_flag_downloads_nothing_acc_cli_76_init(lab, capsys, monkeypatch, jp_fetch):
    downloads = []
    monkeypatch.setattr(Model, "_download", lambda self, progress: downloads.append(self.entry["id"]))

    code, out, err = await run(capsys, "init")

    assert code == 1
    assert "Underdog Bark 3.0 Clean (ONNX)" in out and "Conway Research" in out and "CC BY 4.0" in out
    assert "nothing downloaded" in err and "init --model bark-3.0-clean --accept-licence" in err
    assert downloads == [] and not folder(MODELS[0]).exists()
    assert (await listed(jp_fetch))["bark-3.0-clean"] == (False, False)


async def test_init_with_the_licence_flag_passes_the_self_test_in_the_lab_acc_cli_76_init(
    lab, capsys, monkeypatch, jp_fetch
):
    def download(self, progress):  # a stand-in: every file at once
        for file in files(self.entry):
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(b"onnx")
        progress(self.entry["size"])

    monkeypatch.setattr(Model, "_download", download)
    monkeypatch.setattr(Model, "_load", lambda self: ())
    monkeypatch.setattr(Model, "_decode", lambda self, audio: [("▁" + word, 0) for word in REFERENCE.split()])

    code, out, err = await run(capsys, "init", "--accept-licence")

    assert code == 0, err
    assert "download 100%" in out and f"selftest done: {REFERENCE}" in out and "initialised" in out
    assert (folder(MODELS[0]) / "passed").read_text() == REFERENCE
    assert (await listed(jp_fetch))["bark-3.0-clean"] == (True, True)  # the lab sees it, without a restart


async def test_a_failed_or_ended_init_exits_non_zero_acc_cli_76_init(lab, capsys, monkeypatch):
    def download(self, progress):
        raise OSError("network down")

    monkeypatch.setattr(Model, "_download", download)
    code, out, err = await run(capsys, "init", "--accept-licence")
    assert code == 1
    assert "download failed: network down" in out and "init failed at the download step" in err

    async def closing(self, message):  # the server goes away during the init
        self.close()

    monkeypatch.setattr(routes.StreamHandler, "_initialise", closing)
    code, out, err = await run(capsys, "init", "--accept-licence")
    assert code == 1 and "closed the connection during init" in err


# ---- ACC-CLI-77-CONFIG ----


async def test_config_prints_the_settings_acc_cli_77_config(lab, capsys):
    code, out, err = await run(capsys, "config")

    assert code == 0, err
    assert out.splitlines() == [
        "statusButton: true",
        'model: "bark-3.0-clean"',
        'language: "en"',
        "punctuation: true",
        "stopPlayback: true",
        "retainWavs: false",
        "retainHours: 72",
        "terminalFinishPhrases: []",
        'terminalFinishPhrase: ""',
        'terminalFinishKey: "enter"',
        "terminalFinishEnabled: true",
        "terminalFinishContinue: true",
    ]


async def test_config_refuses_what_the_schema_does_not_allow_and_saves_the_rest_acc_cli_77_config(
    lab, capsys, jp_fetch
):
    for argv, said in [
        (("model", "whisper"), "'whisper' is not valid under any of the given schemas"),
        (("language", "de"), "'de' is not one of ['en']"),
        (("statusButton", "maybe"), "'maybe' is not of type 'boolean'"),
        (("colour", "red"), "Additional properties are not allowed ('colour' was unexpected)"),
    ]:
        code, out, err = await run(capsys, "config", *argv)
        assert code == 1 and said in err and "config --help" in err, argv
    assert json.loads((await jp_fetch(*SETTINGS)).body)["settings"] == {}

    code, out, err = await run(capsys, "config", "statusButton", "false")
    assert code == 0, err
    assert out == "statusButton: false saved; open JupyterLab tabs take it after a reload of the page\n"
    assert json.loads((await jp_fetch(*SETTINGS)).body)["settings"] == {"statusButton": False}
    assert (await run(capsys, "config"))[1].splitlines()[0] == "statusButton: false"

    with pytest.raises(SystemExit) as refused:
        cli.main(["config", "model"])
    assert refused.value.code == 2 and "config takes KEY VALUE, or nothing" in capsys.readouterr().err


async def test_config_sets_the_terminal_finishing_phrase_and_reads_it_back_acc_text_237_finish_set(
    lab, capsys, jp_fetch
):
    code, out, err = await run(capsys, "config")
    assert code == 0, err
    assert 'terminalFinishPhrase: ""' in out.splitlines()

    code, out, err = await run(capsys, "config", "terminalFinishPhrase", "please execute command")
    assert code == 0, err
    assert out == (
        'terminalFinishPhrase: "please execute command" saved; '
        "open JupyterLab tabs take it after a reload of the page\n"
    )
    assert (await saved(jp_fetch)).get("terminalFinishPhrase") == "please execute command"
    assert 'terminalFinishPhrase: "please execute command"' in (await run(capsys, "config"))[1].splitlines()


PHRASES = '["please execute command", "run it"]'


async def test_config_sets_the_terminal_finishing_phrases_from_a_json_list_and_reads_them_back_acc_text_248_finish_multi(
    lab, capsys, jp_fetch
):
    code, out, err = await run(capsys, "config")
    assert code == 0, err
    assert "terminalFinishPhrases: []" in out.splitlines()

    code, out, err = await run(capsys, "config", "terminalFinishPhrases", PHRASES)
    assert code == 0, err
    assert out == (
        f"terminalFinishPhrases: {PHRASES} saved; open JupyterLab tabs take it after a reload of the page\n"
    )
    assert (await saved(jp_fetch)).get("terminalFinishPhrases") == ["please execute command", "run it"]
    assert f"terminalFinishPhrases: {PHRASES}" in (await run(capsys, "config"))[1].splitlines()

    code, out, err = await run(capsys, "config", "terminalFinishPhrases", "run it")
    assert code == 1 and "'run it' is not of type 'array'" in err and "config --help" in err
    assert (await saved(jp_fetch)).get("terminalFinishPhrases") == ["please execute command", "run it"]


def test_config_help_names_the_phrase_list_with_a_json_example_and_the_single_phrase_replaced_acc_text_248_finish_multi(
    capsys,
):
    with pytest.raises(SystemExit):
        cli.main(["config", "--help"])
    lines = capsys.readouterr().out.splitlines()
    phrases = next(line for line in lines if line.startswith("  terminalFinishPhrases "))
    assert "JSON list" in phrases and f"'{PHRASES}'" in phrases
    single = next(line for line in lines if line.startswith("  terminalFinishPhrase "))
    assert "replaced by terminalFinishPhrases" in single
    assert f"  jupyterlab-dictation config terminalFinishPhrases '{PHRASES}'" in lines


async def test_config_takes_a_recorded_finishing_key_combination_acc_text_251_key_record(lab, capsys, jp_fetch):
    code, out, err = await run(capsys, "config", "terminalFinishKey", "ctrl+j")
    assert code == 0, err
    assert out == 'terminalFinishKey: "ctrl+j" saved; open JupyterLab tabs take it after a reload of the page\n'
    assert (await saved(jp_fetch)).get("terminalFinishKey") == "ctrl+j"
    assert 'terminalFinishKey: "ctrl+j"' in (await run(capsys, "config"))[1].splitlines()

    code, out, err = await run(capsys, "config", "terminalFinishKey", "ctrl+")
    assert code == 1 and "'ctrl+' is not valid under any of the given schemas" in err and "config --help" in err
    assert (await saved(jp_fetch)).get("terminalFinishKey") == "ctrl+j"

    # A capital letter is refused: the key is sent only by its lowercase name.
    code, out, err = await run(capsys, "config", "terminalFinishKey", "Enter")
    assert code == 1 and "'Enter' is not valid under any of the given schemas" in err
    assert (await saved(jp_fetch)).get("terminalFinishKey") == "ctrl+j"


def test_config_help_and_the_skill_name_a_recorded_finishing_key_acc_text_251_key_record(capsys):
    with pytest.raises(SystemExit):
        cli.main(["config", "--help"])
    lines = capsys.readouterr().out.splitlines()
    key = next(line for line in lines if line.startswith("  terminalFinishKey "))
    assert "enter, shift+enter, ctrl+enter, cmd+enter, or a recorded key combination such as ctrl+j" in key
    skill = (PROJECT / ".agents" / "skills" / "jupyterlab-dictation-extension" / "SKILL.md").read_text()
    assert "jupyterlab-dictation config terminalFinishKey ctrl+j" in skill


async def test_config_refuses_a_keep_time_above_72_hours_acc_voice_230_retain_hours(lab, capsys, jp_fetch):
    code, out, err = await run(capsys, "config", "retainHours", "73")

    assert code == 1
    assert "73 is greater than the maximum of 72" in err and "config --help" in err
    assert "retainHours" not in json.loads((await jp_fetch(*SETTINGS)).body)["settings"]

    code, out, err = await run(capsys, "config", "retainHours", "72")
    assert code == 0, err
    assert (await saved(jp_fetch))["retainHours"] == 72


async def test_config_takes_only_the_languages_of_the_chosen_model_acc_model_89_langfit(
    lab, capsys, jp_fetch, listed_standins
):
    await save(jp_fetch, model="one")
    code, out, err = await run(capsys, "config", "language", "pl")
    assert code == 1 and "'pl' is not one of ['en']" in err and "config --help" in err
    assert await saved(jp_fetch) == {"model": "one"}

    await save(jp_fetch, model="hint")
    code, out, err = await run(capsys, "config", "language", "pl")
    assert code == 0, err
    assert await saved(jp_fetch) == {"model": "hint", "language": "pl"}


async def test_config_takes_auto_only_for_a_model_that_detects_the_language_acc_model_90_autolang(
    lab, capsys, jp_fetch, listed_standins
):
    await save(jp_fetch, model="hint")
    code, out, err = await run(capsys, "config", "language", "auto")
    assert code == 1 and "'auto' is not one of ['en', 'pl']" in err
    assert await saved(jp_fetch) == {"model": "hint"}

    await save(jp_fetch, model="detect", language="de")
    code, out, err = await run(capsys, "config", "language", "auto")
    assert code == 0, err
    assert await saved(jp_fetch) == {"model": "detect", "language": "auto"}


async def test_config_model_changes_a_language_the_model_does_not_have_acc_model_91_langswitch(
    lab, capsys, jp_fetch, listed_standins, monkeypatch
):
    puts = []
    call = cli._call

    def record(method, path, body=None, *args, **kwargs):
        if method == "PUT":
            puts.append(json.loads(body["raw"]))
        return call(method, path, body, *args, **kwargs)

    monkeypatch.setattr(cli, "_call", record)
    for before, model, after, printed in [
        ({"model": "hint", "language": "pl"}, "one", {"model": "one", "language": "en"}, ["model", "language"]),
        ({"model": "hint", "language": "en"}, "detect", {"model": "detect", "language": "auto"}, ["model", "language"]),
        ({"model": "hint", "language": "pl"}, "detect", {"model": "detect", "language": "pl"}, ["model"]),
        # Nothing saved: the default language, en, is the one that does not fit
        ({"model": "hint"}, "detect", {"model": "detect", "language": "auto"}, ["model", "language"]),
    ]:
        await save(jp_fetch, **before)
        puts.clear()

        code, out, err = await run(capsys, "config", "model", model)

        assert code == 0, err
        assert puts == [after] and await saved(jp_fetch) == after  # both in one write
        assert [line.split(":")[0] for line in out.splitlines()] == printed
        assert out.count(" saved; open JupyterLab tabs take it after a reload of the page\n") == len(printed)


# ---- ACC-CLI-78-RESET ----


async def test_reset_deletes_the_files_and_the_self_test_result_through_the_lab_acc_cli_78_reset(
    lab, capsys, jp_fetch
):
    put_on_disk(MODELS[0])
    said = "reset Underdog Bark 3.0 Clean (ONNX) (bark-3.0-clean): no model files and no self-test result remain\n"

    code, out, err = await run(capsys, "reset")

    assert code == 0, err
    assert out == said
    assert not folder(MODELS[0]).exists()
    assert (await listed(jp_fetch))["bark-3.0-clean"] == (False, False)

    code, out, err = await run(capsys, "reset")  # nothing left on disk: the sentence holds again

    assert code == 0, err
    assert out == said


async def test_reset_is_refused_while_a_dictation_runs_with_the_model_acc_cli_78_reset(
    lab, capsys, jp_ws_fetch, parecs
):
    put_on_disk(MODELS[0])
    ws = await listening(jp_ws_fetch)

    code, out, err = await run(capsys, "reset")

    assert code == 1 and "dictation runs with Underdog Bark 3.0 Clean (ONNX) - run jupyterlab-dictation stop" in err
    assert all(file.exists() for file in files(MODELS[0]))
    ws.close()
    await asyncio.wait_for(parecs[0].wait(), 10)


# ---- ACC-CLI-79-START ----


async def test_start_tells_the_tabs_and_waits_until_the_stream_listens_acc_cli_79_start(
    lab, capsys, jp_ws_fetch, parecs
):
    events = await jp_ws_fetch(*EVENTS)
    started = asyncio.ensure_future(run(capsys, "start"))

    told = await event(events)
    assert (told["schema_id"], told["action"]) == (routes.EVENT, "start")
    assert not started.done()
    ws = await jp_ws_fetch(*ROUTE)  # the tab with the focus starts
    await ws.write_message(START)
    code, out, err = await started
    assert code == 0, err
    assert out.startswith("listening: dictation runs in the JupyterLab tab that has the focus")

    # While it runs a second start is refused and tells no tab
    code, out, err = await run(capsys, "start")
    assert code == 1 and "dictation already runs - run jupyterlab-dictation stop first" in err
    with pytest.raises(TimeoutError):
        await event(events, 0.5)
    ws.close()
    await asyncio.wait_for(parecs[0].wait(), 10)


async def test_start_is_refused_for_a_model_without_a_self_test_pass_acc_cli_79_start(lab, capsys, jp_ws_fetch):
    events = await jp_ws_fetch(*EVENTS)

    code, out, err = await run(capsys, "start")

    assert code == 1 and "has not passed its self-test" in err and "init --accept-licence" in err
    with pytest.raises(TimeoutError):
        await event(events, 0.5)


async def test_a_start_no_tab_takes_names_the_next_step_acc_cli_79_start(lab, capsys, heard, monkeypatch):
    monkeypatch.setattr(routes, "WAIT", 0.5)

    code, out, err = await run(capsys, "start")

    assert code == 1 and "no JupyterLab tab started dictation" in err and "click into the JupyterLab tab" in err


async def test_a_start_that_stops_before_it_listens_says_why_acc_cli_79_start(lab, capsys, jp_ws_fetch, heard):
    events = await jp_ws_fetch(*EVENTS)
    started = asyncio.ensure_future(run(capsys, "start"))
    await event(events)
    ws = await jp_ws_fetch(*ROUTE)
    await ws.write_message(json.dumps({"type": "start", "model": "bark-3.0-clean", "language": "de"}))

    code, out, err = await started

    assert code == 1 and "dictation did not start: Unsupported language 'de'; Underdog Bark" in err
    ws.close()


# ---- ACC-CLI-80-STOP ----


async def test_stop_waits_until_the_remaining_text_is_sent_acc_cli_80_stop(
    lab, capsys, jp_ws_fetch, parecs, tmp_path
):
    ws = await listening(jp_ws_fetch)
    events = await jp_ws_fetch(*EVENTS)
    stopped = asyncio.ensure_future(run(capsys, "stop"))

    told = await event(events)
    assert (told["schema_id"], told["action"]) == (routes.EVENT, "stop")
    await stop_after_speech(ws, tmp_path)  # the tab that runs dictation stops it
    assert await written(ws) == {"type": "text", "text": "16000 samples."}
    assert await written(ws) == {"type": "status", "state": "stopped"}
    code, out, err = await stopped
    assert code == 0, err
    assert out == "stopped: everything spoken before the stop is written\n"
    ws.close()


async def test_stop_without_dictation_says_so_and_still_tells_the_tabs_acc_cli_80_stop(lab, capsys, jp_ws_fetch):
    events = await jp_ws_fetch(*EVENTS)

    code, out, err = await run(capsys, "stop")

    assert code == 0 and out == "no dictation runs\n"
    assert (await event(events))["action"] == "stop"  # a tab whose start has not reached the server stops it


async def test_a_stop_no_tab_takes_names_the_next_step_acc_cli_80_stop(
    lab, capsys, jp_ws_fetch, parecs, monkeypatch
):
    ws = await listening(jp_ws_fetch)
    monkeypatch.setattr(routes, "WAIT", 0.5)

    code, out, err = await run(capsys, "stop")

    assert code == 1 and "dictation did not stop" in err and "press any key in the tab" in err
    ws.close()
    await asyncio.wait_for(parecs[0].wait(), 10)


# ---- ACC-CLI-81-SKILL ----


def test_every_help_names_its_flags_and_an_example_acc_cli_81_skill(capsys):
    with pytest.raises(SystemExit):
        cli.main(["--help"])
    top = capsys.readouterr().out
    assert all(command in top for command in ("init", "config", "reset", "start", "stop"))
    assert "JUPYTER_SERVER_URL" in top and "exit codes" in top

    for command, flags in [
        ("init", ["--model", "--accept-licence"]),
        ("config", ["KEY", "VALUE"]),
        ("reset", ["--model"]),
        ("start", []),
        ("stop", []),
    ]:
        with pytest.raises(SystemExit) as done:
            cli.main([command, "--help"])
        text = capsys.readouterr().out
        assert done.value.code == 0
        assert all(flag in text for flag in flags), command
        assert re.search(rf"^example.*:\n  jupyterlab-dictation {command}", text, re.MULTILINE), command
        if command == "config":  # every setting of the schema, so a new one cannot be left out of the keys list
            schema = json.loads((PROJECT / "schema" / "plugin.json").read_text())
            missing = [key for key in schema["properties"] if not re.search(rf"^  {key} ", text, re.MULTILINE)]
            assert not missing, missing


def test_the_skill_points_at_the_help_and_ships_in_the_wheel_acc_cli_81_skill():
    skill = (PROJECT / ".agents" / "skills" / "jupyterlab-dictation-extension" / "SKILL.md").read_text()
    project = tomllib.loads((PROJECT / "pyproject.toml").read_text())
    shared = project["tool"]["hatch"]["build"]["targets"]["wheel"]["shared-data"]

    assert project["project"]["scripts"] == {"jupyterlab-dictation": "jupyterlab_dictation_extension.cli:main"}
    assert shared[".agents/skills/jupyterlab-dictation-extension"] == (
        "share/jupyter/agents/skills/jupyterlab-dictation-extension"
    )
    assert re.search(r"^name: jupyterlab-dictation-extension$", skill, re.MULTILINE)
    assert "`jupyterlab-dictation --help`" in skill and "`jupyterlab-dictation <command> --help`" in skill
    body = [line for line in skill.splitlines() if not line.startswith("<!-- improved")]
    assert len(body) < 30


# ---- ACC-CLI-98-TRANSCRIBE ----


def copied_clip(tmp_path):
    """The shipped self-test clip in the test's own folder, where the default output file lands too."""
    clip = tmp_path / "librispeech.wav"
    shutil.copyfile(SAMPLE, clip)
    return clip


@pytest.fixture
def transcribing(monkeypatch):
    """The models count as installed; the decode is a stand-in that records (model id, language) and hears two words."""
    calls = []

    async def transcribe(self, pcm, language):
        calls.append((self.entry["id"], language))
        return [("▁Mister", 0), ("▁Quilter", 0)]

    monkeypatch.setattr(transcriber, "downloaded", lambda entry: True)
    monkeypatch.setattr(transcriber, "initialised", lambda entry: True)
    monkeypatch.setattr(cli, "downloaded", lambda entry: True, raising=False)
    monkeypatch.setattr(cli, "initialised", lambda entry: True, raising=False)
    monkeypatch.setattr(Model, "_load", lambda self: ())
    monkeypatch.setattr(Model, "transcribe", transcribe)
    return calls


async def test_transcribes_a_file_to_a_text_file(bark_cache, tmp_path, capsys):
    clip = copied_clip(tmp_path)

    code, out, err = await run(capsys, "transcribe", str(clip), "--model", "bark-3.0-clean", "--language", "en")

    assert code == 0, err
    output = tmp_path / "librispeech.txt"
    assert words(output.read_text()) == words(REFERENCE)
    assert out.strip() == str(output)


async def test_a_missing_input_file_is_refused_acc_cli_98_transcribe(tmp_path, capsys, transcribing):
    missing = tmp_path / "gone.mp3"

    code, out, err = await run(capsys, "transcribe", str(missing), "--model", "bark-3.0-clean", "--language", "en")

    assert code == 1
    assert str(missing) in err
    assert not (tmp_path / "gone.txt").exists()


async def test_an_unknown_model_is_refused_with_the_models_listed_acc_cli_98_transcribe(
    tmp_path, capsys, transcribing
):
    clip = copied_clip(tmp_path)

    code, out, err = await run(capsys, "transcribe", str(clip), "--model", "whisper", "--language", "en")

    assert code == 1
    assert "whisper" in err
    assert "bark-3.0-clean" in err and "nemotron-streaming-en-0.6b" in err
    assert not (tmp_path / "librispeech.txt").exists()


async def test_an_existing_output_file_needs_force_acc_cli_98_transcribe(tmp_path, capsys, transcribing):
    clip = copied_clip(tmp_path)
    output = tmp_path / "librispeech.txt"
    output.write_text("kept\n")

    code, out, err = await run(capsys, "transcribe", str(clip), "--model", "bark-3.0-clean", "--language", "en")

    assert code == 1
    assert str(output) in err and "--force" in err
    assert output.read_text() == "kept\n"

    code, out, err = await run(
        capsys, "transcribe", str(clip), "--model", "bark-3.0-clean", "--language", "en", "--force"
    )

    assert code == 0, err
    assert words(output.read_text())[:2] == ["mister", "quilter"] and out.strip() == str(output)


async def test_a_model_that_is_not_installed_names_init_acc_cli_98_transcribe(tmp_path, capsys, monkeypatch):
    clip = copied_clip(tmp_path)
    decodes = []
    monkeypatch.setattr(Model, "transcribe", lambda self, pcm, language: decodes.append(language))

    for downloaded, initialised in [(False, False), (True, False)]:
        monkeypatch.setattr(transcriber, "downloaded", lambda entry, value=downloaded: value)
        monkeypatch.setattr(transcriber, "initialised", lambda entry, value=initialised: value)
        monkeypatch.setattr(cli, "downloaded", lambda entry, value=downloaded: value, raising=False)
        monkeypatch.setattr(cli, "initialised", lambda entry, value=initialised: value, raising=False)

        code, out, err = await run(
            capsys, "transcribe", str(clip), "--model", "bark-3.0-clean", "--language", "en"
        )

        assert code == 1, (downloaded, initialised)
        assert "bark-3.0-clean" in err and "init --model bark-3.0-clean --accept-licence" in err
        assert not (tmp_path / "librispeech.txt").exists() and decodes == []


async def test_with_no_lab_and_no_model_flag_the_installed_models_are_listed_acc_cli_98_transcribe(
    servers, tmp_path, capsys, transcribing
):
    clip = copied_clip(tmp_path)
    servers()

    code, out, err = await run(capsys, "transcribe", str(clip))

    assert code == 1
    assert "--model" in err
    assert "bark-3.0-clean" in err and "nemotron-streaming-en-0.6b" in err
    assert not (tmp_path / "librispeech.txt").exists()


async def test_the_output_path_is_printed_and_defaults_beside_the_input_acc_cli_98_transcribe(
    tmp_path, capsys, transcribing
):
    clip = copied_clip(tmp_path)
    default = tmp_path / "librispeech.txt"

    code, out, err = await run(capsys, "transcribe", str(clip), "--model", "bark-3.0-clean", "--language", "en")

    assert code == 0, err
    assert out.strip() == str(default) and words(default.read_text())[:2] == ["mister", "quilter"]

    chosen = tmp_path / "chosen.txt"
    code, out, err = await run(
        capsys, "transcribe", str(clip), "--model", "bark-3.0-clean", "--language", "en", "--output", str(chosen)
    )

    assert code == 0, err
    assert out.strip() == str(chosen) and words(chosen.read_text())[:2] == ["mister", "quilter"]


async def test_the_language_reaches_the_model_acc_cli_98_transcribe(tmp_path, capsys, transcribing):
    clip = copied_clip(tmp_path)

    code, out, err = await run(capsys, "transcribe", str(clip), "--model", "bark-3.0-clean", "--language", "en")

    assert code == 0, err
    assert transcribing and {language for _, language in transcribing} == {"en"}


# ---- ACC-CLI-101-STDIN ----


class Stdin:
    """Standard input as the command sees it: a pipe carrying bytes, or a terminal it must never read."""

    def __init__(self, data=b"", terminal=False):
        self.data = data
        self.terminal = terminal

    @property
    def buffer(self):
        if self.terminal:
            raise AssertionError("standard input was read from a terminal")
        return io.BytesIO(self.data)

    def isatty(self):
        return self.terminal


async def test_standard_input_is_transcribed_and_printed_acc_cli_101_stdin(
    bark_cache, servers, tmp_path, capsys, monkeypatch
):
    servers()
    monkeypatch.chdir(tmp_path)  # a text file a path-less input could produce would land here
    monkeypatch.setattr(sys, "stdin", Stdin(SAMPLE.read_bytes()))

    code, out, err = await run(capsys, "transcribe", "-", "--model", "bark-3.0-clean", "--language", "en")

    assert code == 0, err
    assert words(out) == words(REFERENCE)
    assert not list(tmp_path.glob("*.txt"))  # no transcript file beside the pipe


async def test_standard_input_with_output_writes_the_file_acc_cli_101_stdin(
    transcribing, servers, tmp_path, capsys, monkeypatch
):
    servers()
    output = tmp_path / "notes.txt"
    monkeypatch.setattr(sys, "stdin", Stdin(SAMPLE.read_bytes()))

    code, out, err = await run(
        capsys, "transcribe", "-", "--model", "bark-3.0-clean", "--language", "en", "--output", str(output)
    )

    assert code == 0, err
    assert words(output.read_text()) == ["mister", "quilter"]
    assert out.strip() == str(output)


async def test_empty_standard_input_is_refused_acc_cli_101_stdin(transcribing, servers, capsys, monkeypatch):
    servers()
    recipe = "rec -q -t wav - trim 0 10 | jupyterlab-dictation transcribe -"

    for standin in (Stdin(), Stdin(terminal=True)):
        monkeypatch.setattr(sys, "stdin", standin)

        code, out, err = await run(capsys, "transcribe", "-", "--model", "bark-3.0-clean", "--language", "en")

        assert code == 1
        assert "standard input" in err and recipe in err, err


async def test_non_audio_standard_input_is_refused_with_the_recipe_acc_cli_101_stdin(
    transcribing, servers, capsys, monkeypatch
):
    servers()
    recipe = "rec -q -t wav - trim 0 10 | jupyterlab-dictation transcribe -"
    monkeypatch.setattr(sys, "stdin", Stdin(b"not audio\n"))

    code, out, err = await run(capsys, "transcribe", "-", "--model", "bark-3.0-clean", "--language", "en")

    assert code == 1
    assert "standard input" in err and recipe in err, err


class UnreadStdin:
    """Standard input that fails the test when read: its buffer raises."""

    def __init__(self):
        self.reads = 0

    @property
    def buffer(self):
        self.reads += 1
        raise AssertionError("standard input was read")

    def isatty(self):
        return False


async def test_an_existing_output_is_refused_before_standard_input_is_read_acc_cli_101_stdin(
    transcribing, servers, tmp_path, capsys, monkeypatch
):
    servers()
    output = tmp_path / "notes.txt"
    output.write_text("kept\n")
    pipe = UnreadStdin()
    monkeypatch.setattr(sys, "stdin", pipe)

    code, out, err = await run(
        capsys, "transcribe", "-", "--output", str(output), "--model", "bark-3.0-clean", "--language", "en"
    )

    assert code == 1
    assert "exists" in err and pipe.reads == 0, err


# ---- ACC-VOICE-117-CLI ----


@pytest.fixture
def voice_data(tmp_path, monkeypatch):
    """A temporary voice data directory and model cache; it must run before the test server starts."""
    monkeypatch.setenv("JUPYTERLAB_DICTATION_VOICE_DIR", str(tmp_path / "voice"))
    monkeypatch.setattr(runtime, "CACHE", tmp_path / "cache")
    monkeypatch.setattr(runtime, "_jobs", {name: {"state": "idle", "done": 0, "error": None} for name in GROUPS})
    return tmp_path


@pytest.fixture
def voice_ready(voice_data):
    """Every file of both voice groups on disk, with the licence accepted."""
    for model in GROUPS.values():
        folder = runtime.CACHE / model["id"] / model["revision"]
        folder.mkdir(parents=True, exist_ok=True)
        for name in model["files"]:
            (folder / name).write_text("")
    runtime.accept_licence()
    return voice_data


@pytest.fixture
def voice_download(voice_data, monkeypatch):
    """Stand in for the download: write every file of the group at once."""
    def fetch(model, progress):
        folder = runtime.CACHE / model["id"] / model["revision"]
        folder.mkdir(parents=True, exist_ok=True)
        for name in model["files"]:
            (folder / name).write_text("")
        progress(model["size"])

    monkeypatch.setattr(runtime, "_download", fetch)


@pytest.fixture
def voice_runner(voice_ready, monkeypatch):
    """Stand in for the worker: record each speak request and answer with the WAV bytes the default streaming
    speak asks for, the preparation requests a save starts unrecorded; patched before the server starts."""
    requests = []
    data = wav_file(pcm(quiet(0.5), tone(1.0), quiet(0.5)))

    def run(self, request):
        if request["action"] == "speak":
            requests.append(request)
        return {"id": request["id"], "ok": True, "wav": base64.b64encode(data).decode("ascii"), "seconds": 1.0}

    monkeypatch.setattr(VoiceManager, "_run_worker", run)
    return requests


@pytest.fixture
def voice_player(voice_ready, jp_serverapp):
    """The audio extension's player in the test server's settings."""
    class Player:
        def __init__(self):
            self.played = []
            self.streamed = []

        def play(self, path, mode="queue"):
            self.played.append((path, mode))

        def play_bytes(self, data, mode="queue"):
            self.streamed.append((data, mode))

    player = Player()
    jp_serverapp.web_app.settings["audio_capture_player"] = player
    return player


async def test_models_prints_both_sides_and_their_json_acc_voice_117_cli(voice_data, lab, capsys):
    code, out, err = await run(capsys, "models")

    assert code == 0, err
    assert out.startswith("speech models:\n") and "voice models:\n" in out
    assert "Underdog Bark 3.0 Clean (ONNX) (bark-3.0-clean): downloaded no, initialised no, usable no" in out
    assert "VelvetVoice small" in out and "LavaSR enhancer" in out and "onnxruntime:" in out

    code, out, err = await run(capsys, "models", "--json")

    assert code == 0, err
    answer = json.loads(out)
    assert set(answer) == {"voice", "transcription"}
    assert answer["voice"]["core"]["count"] == 11 and answer["voice"]["enhancer"]["count"] == 1
    assert {entry["id"] for entry in answer["transcription"]} == {entry["id"] for entry in MODELS}


async def test_voice_status_prints_the_voice_section_acc_voice_117_cli(voice_data, lab, capsys):
    code, out, err = await run(capsys, "voice", "status")

    assert code == 0, err
    assert "licence: not accepted (code Apache-2.0, weights CC-BY-4.0)" in out
    assert "enhancer flag: on" in out
    assert "core: VelvetVoice small - absent, 0 of 11 files, 0.0 of 615.0 MB, not usable" in out
    assert "enhancer: LavaSR enhancer - absent, 0 of 1 files, 0.0 of 56.5 MB, not usable" in out
    assert "refenhancer licence: not accepted (code MIT, weights CC-BY-4.0)" in out
    assert "refenhancer: VoiceFixer reference enhancer - absent, 0 of 3 files, 0.0 of 415.5 MB, not usable" in out

    code, out, err = await run(capsys, "voice", "status", "--json")

    assert code == 0, err
    voice = json.loads(out)
    assert (voice["core"]["files"], voice["enhancer"]["files"]) == (0, 0)
    assert voice["licence_accepted"] is False and voice["usable"] is False
    assert "transcription" not in voice


async def test_voice_configure_refuses_without_the_flag_and_downloads_with_it_acc_voice_117_cli(
    voice_data, voice_download, lab, capsys
):
    code, out, err = await run(capsys, "voice", "configure", "--model", "core")

    assert code == 1
    assert "VelvetVoice small (core)" in out and "CC-BY-4.0" in out and "Apache-2.0" in out
    assert "nothing downloaded" in err and "voice configure --model core --accept-licence" in err
    assert runtime.status()["licence_accepted"] is False and runtime.status()["core"]["files"] == 0

    code, out, err = await run(capsys, "voice", "configure", "--model", "core", "--accept-licence")

    assert code == 0, err
    assert "ready: VelvetVoice small (core) is configured and usable" in out
    status = runtime.status()
    assert status["licence_accepted"] is True and status["core"]["usable"] is True

    # The VelvetVoice acceptance does not cover the reference enhancer, whose licence is its own.
    code, out, err = await run(capsys, "voice", "configure", "--model", "refenhancer")

    assert code == 1
    assert "VoiceFixer reference enhancer (refenhancer)" in out and "MIT" in out and "Haohe Liu" in out
    assert "nothing downloaded" in err and "voice configure --model refenhancer --accept-licence" in err
    assert runtime.status()["refenhancer_licence_accepted"] is False and runtime.status()["refenhancer"]["files"] == 0

    code, out, err = await run(capsys, "voice", "configure", "--model", "refenhancer", "--accept-licence")

    assert code == 0, err
    assert "ready: VoiceFixer reference enhancer (refenhancer) is configured and usable" in out
    assert runtime.status()["refenhancer_licence_accepted"] is True


async def test_voice_speak_uses_the_profile_and_the_flag_overrides_acc_voice_117_cli(
    voice_ready, voice_runner, voice_player, lab, capsys
):
    code, out, err = await run(capsys, "voice", "profile", "add", "chat-42", "--voice", "alba", "--speed", "1.2", "--no-enhancer")

    assert code == 0, err
    assert 'voice profile chat-42:' in out and '"preset": "alba"' in out and '"enhance": false' in out

    code, out, err = await run(capsys, "voice", "speak", "--profile", "chat-42", "--text", "Hello", "--json")

    assert code == 0, err
    answer = json.loads(out)
    assert (answer["seconds"], answer["style"]) == (1.0, "neutral")
    assert answer["path"].startswith("<stream wav 48000 Hz 1 ch 16 bit ")
    assert len(voice_player.streamed) == 1
    assert voice_runner[0]["voice"] == {"type": "preset", "name": "alba"}
    assert (voice_runner[0]["speed"], voice_runner[0]["enhance"]) == (1.2, False)

    code, out, err = await run(
        capsys, "voice", "speak", "--profile", "chat-42", "--text", "Hello",
        "--voice", "caro_davy", "--speed", "1.5", "--enhancer",
    )

    assert code == 0, err
    assert voice_runner[1]["voice"] == {"type": "preset", "name": "caro_davy"}
    assert (voice_runner[1]["speed"], voice_runner[1]["enhance"]) == (1.5, True)
    code, out, err = await run(capsys, "voice", "profile", "list", "--json")
    assert json.loads(out)["chat-42"]["preset"] == "alba"


async def test_the_cli_accepts_every_preset_of_the_model_and_its_help_lists_them_acc_voice_161_all_presets(
    voice_ready, voice_runner, voice_player, lab, capsys
):
    names = [preset["name"] for preset in PRESETS]
    assert len(names) == 27
    for name in names:
        code, out, err = await run(capsys, "voice", "speak", "--text", "Hello", "--voice", name)
        assert code == 0, err
    assert [request["voice"]["name"] for request in voice_runner] == names

    code, out, err = await run(capsys, "voice", "profile", "add", "chat-7", "--voice", "vera")
    assert code == 0 and '"preset": "vera"' in out, err
    code, out, err = await run(capsys, "voice", "profile", "set", "chat-7", "--voice", "caro_davy")
    assert code == 0 and '"preset": "caro_davy"' in out, err

    for argv in (["voice", "speak", "--help"], ["voice", "profile", "add", "--help"], ["voice", "profile", "set", "--help"]):
        with pytest.raises(SystemExit):
            cli.main(argv)
        text = capsys.readouterr().out
        assert all(name in text for name in names), argv


async def test_voice_profile_voices_are_a_preset_a_description_or_a_clip_acc_voice_114_profiles(
    capsys, monkeypatch, tmp_path
):
    calls = []

    def record(method, path, body=None, timeout=10, refusals=(), raw=None):
        calls.append((method, path, body, raw))
        if path == f"{cli.API}/voice/clips?name=voice.wav":
            return 200, {"clip_id": "uploaded-1", "duration": 3.0, "candidates": [{"index": 1}, {"index": 2}]}
        if path == f"{cli.API}/voice/speak":
            return 200, {"path": "voice.wav", "seconds": 1.0, "style": "neutral"}
        if method == "GET":
            return 200, {}  # voice speak reads the default profile first: none here
        return 200, {**body, "status": "ready"}

    monkeypatch.setattr(cli, "_call", record)

    code, out, err = await run(capsys, "voice", "profile", "add", "chat-1", "--describe", "a warm narrator")
    assert code == 0, err
    assert calls[-1] == (
        "POST", f"{cli.API}/voice/profiles", {"name": "chat-1", "description": "a warm narrator"}, None
    )

    clip = tmp_path / "voice.wav"
    clip.write_bytes(b"RIFF audio")
    code, out, err = await run(capsys, "voice", "profile", "add", "chat-2", "--clip", str(clip), "--candidate", "2")
    assert code == 0, err
    assert calls[-2:] == [
        ("POST", f"{cli.API}/voice/clips?name=voice.wav", None, b"RIFF audio"),
        ("POST", f"{cli.API}/voice/profiles", {"name": "chat-2", "clip": "uploaded-1", "candidate": 2}, None),
    ]

    code, out, err = await run(capsys, "voice", "speak", "--text", "Hello", "--clip", str(clip), "--full")
    assert code == 0, err
    assert calls[-2:] == [
        ("POST", f"{cli.API}/voice/clips?name=voice.wav", None, b"RIFF audio"),
        ("POST", f"{cli.API}/voice/speak", {"text": "Hello", "clip": "uploaded-1", "full": True}, None),
    ]

    code, out, err = await run(capsys, "voice", "speak", "--text", "Hello", "--describe", "a warm narrator")
    assert code == 0, err
    assert calls[-1] == ("POST", f"{cli.API}/voice/speak", {"text": "Hello", "describe": "a warm narrator"}, None)

    sent = len(calls)
    code, out, err = await run(capsys, "voice", "profile", "add", "chat-3", "--candidate", "2")
    assert code == 1 and "--clip" in err and len(calls) == sent


async def test_voice_normalise_flags_are_sent_on_speak_and_profile_add_acc_voice_127_profile_audio(
    capsys, monkeypatch
):
    calls = []

    def record(method, path, body=None, timeout=10, refusals=(), raw=None):
        calls.append((method, path, body))
        if path == f"{cli.API}/voice/speak":
            return 200, {"path": "voice.wav", "seconds": 1.0, "style": "neutral"}
        return 200, {"path": "voice.wav", "seconds": 1.0, "status": "unconfigured"}  # a profile answer

    monkeypatch.setattr(cli, "_call", record)

    for argv, sent in [
        (("voice", "speak", "--text", "Hello", "--no-normalise"), {"text": "Hello", "normalise": False}),
        (("voice", "speak", "--text", "Hello", "--normalise"), {"text": "Hello", "normalise": True}),
        (("voice", "profile", "add", "chat-9", "--no-normalise"), {"name": "chat-9", "normalise": False}),
        (("voice", "profile", "add", "chat-9", "--normalise"), {"name": "chat-9", "normalise": True}),
    ]:
        code, out, err = await run(capsys, *argv)

        assert code == 0, err
        assert calls[-1][2] == sent, argv


async def test_voice_ref_enhance_flags_are_sent_on_speak_and_profile_add_acc_voice_128_refenhance(
    capsys, monkeypatch
):
    calls = []

    def record(method, path, body=None, timeout=10, refusals=(), raw=None):
        calls.append((method, path, body))
        if path == f"{cli.API}/voice/speak":
            return 200, {"path": "voice.wav", "seconds": 1.0, "style": "neutral"}
        return 200, {"path": "voice.wav", "seconds": 1.0, "status": "unconfigured"}  # a profile answer

    monkeypatch.setattr(cli, "_call", record)

    for argv, sent in [
        (("voice", "speak", "--text", "Hello", "--ref-enhance"), {"text": "Hello", "ref_enhance": True}),
        (("voice", "speak", "--text", "Hello", "--no-ref-enhance"), {"text": "Hello", "ref_enhance": False}),
        (("voice", "profile", "add", "chat-9", "--ref-enhance"), {"name": "chat-9", "ref_enhance": True}),
        (("voice", "profile", "add", "chat-9", "--no-ref-enhance"), {"name": "chat-9", "ref_enhance": False}),
    ]:
        code, out, err = await run(capsys, *argv)

        assert code == 0, err
        assert calls[-1][2] == sent, argv


async def test_voice_speak_without_a_profile_sends_none_acc_voice_125_default_profile(capsys, monkeypatch):
    sent = []

    def record(method, path, body=None, timeout=10, refusals=(), raw=None):
        sent.append(body)
        return 200, {"path": "voice.wav", "seconds": 1.0, "style": "neutral"}

    monkeypatch.setattr(cli, "_call", record)

    code, out, err = await run(capsys, "voice", "speak", "--text", "Hello")

    assert code == 0, err
    assert sent[-1] == {"text": "Hello"}  # the speak request; before it, the read of the default profile


def test_voice_speak_help_names_the_default_profile_fallback_acc_voice_125_default_profile(capsys):
    with pytest.raises(SystemExit):
        cli.main(["voice", "speak", "--help"])

    text = capsys.readouterr().out
    assert "Without --profile the server uses the default profile when one is set, else the saved defaults." in text


async def test_voice_profile_list_and_delete_acc_voice_117_cli(voice_data, lab, capsys):
    code, out, err = await run(capsys, "voice", "profile", "list")

    assert code == 0 and out == "no voice profiles\n"

    await run(capsys, "voice", "profile", "add", "chat-7")
    code, out, err = await run(capsys, "voice", "profile", "list")
    assert code == 0 and out.startswith("chat-7: unconfigured, default - ")
    assert json.loads(out.split(" - ", 1)[1]) == {"speed": 1.0, "pitch": 1.0, "enhance": True, "normalise": True}

    code, out, err = await run(capsys, "voice", "profile", "delete", "chat-7")
    assert code == 0 and out == "voice profile chat-7 deleted\n"
    assert (await run(capsys, "voice", "profile", "list"))[1] == "no voice profiles\n"

    code, out, err = await run(capsys, "voice", "profile", "delete", "chat-7")
    assert code == 1 and "there is no voice profile 'chat-7'" in err


async def test_a_cli_clip_upload_keeps_the_received_file_acc_voice_135_seed_keep(voice_data, lab, capsys):
    clip = voice_data / "seed.wav"
    clip.write_bytes(wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5))))

    code, out, err = await run(capsys, "voice", "profile", "add", "chat-1", "--clip", str(clip), "--full")
    assert code == 0, err
    clip_id = json.loads((voice_data / "voice" / "profiles.json").read_text())["chat-1"]["clip"]
    assert (voice_data / "voice" / "clips" / clip_id / "received.wav").read_bytes() == clip.read_bytes()


# ---- ACC-VOICE-150 to ACC-VOICE-159: the profile status and the profile and clip commands ----


def two_part_wav(folder):
    """A WAV of two 5 s tones between pauses: a clip with candidates 1 and 2."""
    path = folder / "two.wav"
    path.write_bytes(wav_file(pcm(quiet(0.5), tone(5.0), quiet(0.5), tone(5.0), quiet(0.5))))
    return path


async def upload(capsys, path):
    code, out, err = await run(capsys, "voice", "clip", "upload", str(path), "--json")
    assert code == 0, err
    return json.loads(out)


async def profile_list(capsys):
    code, out, err = await run(capsys, "voice", "profile", "list", "--json")
    assert code == 0, err
    return json.loads(out)


async def test_voice_profile_list_prints_each_status_acc_voice_150_profile_status(voice_data, lab, capsys):
    await run(capsys, "voice", "profile", "add", "narrator", "--voice", "anna")
    await run(capsys, "voice", "profile", "add", "bare")

    code, out, err = await run(capsys, "voice", "profile", "list")

    assert code == 0, err
    lines = [line.split(" - ", 1) for line in out.splitlines()]
    assert [head for head, _ in lines] == ["narrator: ready, default", "bare: unconfigured"]
    assert json.loads(lines[1][1]) == {"speed": 1.0, "pitch": 1.0, "enhance": True, "normalise": True}
    profiles = await profile_list(capsys)
    assert {name: profile["status"] for name, profile in profiles.items()} == {
        "narrator": "ready", "bare": "unconfigured",
    }


async def test_speak_refuses_an_unconfigured_profile_acc_voice_151_unconfigured_refused(
    voice_ready, voice_runner, voice_player, lab, capsys
):
    await run(capsys, "voice", "profile", "add", "narrator", "--voice", "anna")
    await run(capsys, "voice", "profile", "add", "bare")

    code, out, err = await run(capsys, "voice", "speak", "--profile", "bare", "--text", "Hello")

    assert code == 1
    assert "voice profile 'bare' is unconfigured: it has no voice" in err
    assert voice_runner == [] and voice_player.played == []


async def test_profile_add_creates_a_profile_in_one_step_acc_voice_153_cli_add(voice_data, lab, capsys):
    code, out, err = await run(capsys, "voice", "profile", "add", "bare")
    assert code == 0, err
    assert out.startswith("voice profile bare: unconfigured - ")

    code, out, err = await run(capsys, "voice", "profile", "add", "narrator", "--voice", "anna")
    assert code == 0, err
    assert out.startswith("voice profile narrator: ready - ")

    profiles = await profile_list(capsys)
    assert (profiles["bare"]["status"], profiles["narrator"]["status"]) == ("unconfigured", "ready")
    assert "source" not in profiles["bare"] and profiles["narrator"]["preset"] == "anna"


async def test_profile_set_changes_only_the_options_given_acc_voice_154_cli_set(voice_data, lab, capsys):
    clip = await upload(capsys, two_part_wav(voice_data))
    code, out, err = await run(
        capsys, "voice", "profile", "add", "clone", "--clip-id", clip["clip_id"], "--candidate", "2",
        "--no-enhancer", "--no-normalise", "--ref-enhance",
    )
    assert code == 0, err
    before = (await profile_list(capsys))["clone"]

    code, out, err = await run(capsys, "voice", "profile", "set", "clone", "--speed", "1.2")

    assert code == 0, err
    after = (await profile_list(capsys))["clone"]
    assert after == {**before, "speed": 1.2}
    assert (after["clip"], after["candidate"], after["enhance"], after["normalise"], after["ref_enhance"]) == (
        clip["clip_id"], 2, False, False, True,
    )

    # A voice option replaces the voice and keeps the speed and the flags.
    code, out, err = await run(capsys, "voice", "profile", "set", "clone", "--voice", "alba")
    assert code == 0, err
    after = (await profile_list(capsys))["clone"]
    assert (after["source"], after["preset"], after["speed"], after["enhance"]) == ("predefined", "alba", 1.2, False)
    assert "clip" not in after and "candidate" not in after

    code, out, err = await run(capsys, "voice", "profile", "set", "missing", "--speed", "1.2")
    assert code == 1
    assert "there is no voice profile 'missing' - the profiles are: clone" in err


async def test_pitch_on_profile_add_set_list_and_speak_acc_voice_171_cli_pitch(
    voice_ready, voice_runner, voice_player, lab, capsys
):
    code, out, err = await run(capsys, "voice", "profile", "add", "narrator", "--voice", "alba", "--speed", "1.2")
    assert code == 0, err
    before = (await profile_list(capsys))["narrator"]
    assert before["pitch"] == 1.0

    code, out, err = await run(capsys, "voice", "profile", "set", "narrator", "--pitch", "0.85")

    assert code == 0, err
    assert (await profile_list(capsys))["narrator"] == {**before, "pitch": 0.85}
    code, out, err = await run(capsys, "voice", "profile", "list")
    assert code == 0, err
    assert json.loads(out.split(" - ", 1)[1])["pitch"] == 0.85

    code, out, err = await run(capsys, "voice", "speak", "--profile", "narrator", "--text", "Hello")
    assert code == 0, err
    code, out, err = await run(capsys, "voice", "speak", "--profile", "narrator", "--text", "Hello", "--pitch", "0.9")
    assert code == 0, err
    assert [request["pitch"] for request in voice_runner] == [0.85, 0.9]
    assert (await profile_list(capsys))["narrator"]["pitch"] == 0.85

    for argv in (
        ("profile", "set", "narrator", "--pitch", "0"),
        ("profile", "add", "zero", "--voice", "anna", "--pitch", "0"),
        ("speak", "--profile", "narrator", "--text", "Hello", "--pitch", "0"),
    ):
        code, out, err = await run(capsys, "voice", *argv)
        assert code == 1 and "pitch must be a positive number" in err, argv
    assert len(voice_runner) == 2 and "zero" not in await profile_list(capsys)


def test_the_help_and_the_skill_name_pitch_with_an_example_acc_voice_171_cli_pitch(capsys):
    texts = {}
    for argv in (["voice", "speak", "--help"], ["voice", "profile", "add", "--help"], ["voice", "profile", "set", "--help"]):
        with pytest.raises(SystemExit) as done:
            cli.main(argv)
        assert done.value.code == 0
        texts[" ".join(argv[:-1])] = capsys.readouterr().out
    skill = (PROJECT / ".agents" / "skills" / "jupyterlab-dictation-extension" / "SKILL.md").read_text()

    # FORCE_COLOR colours the option names, never the examples.
    assert all("--pitch" in text and "FACTOR" in text for text in texts.values()), texts
    assert 'jupyterlab-dictation voice speak --profile chat-42 --text "Hello" --pitch 0.9' in texts["voice speak"]
    assert "jupyterlab-dictation voice profile set chat-42 --pitch 0.85" in texts["voice profile set"]
    assert "voice profile set NAME --pitch 0.85" in skill and "`--pitch`" in skill


async def test_profile_default_marks_the_default_profile_acc_voice_155_cli_default(voice_data, lab, capsys):
    for argv in (("first", "--voice", "anna"), ("second", "--voice", "alba"), ("bare",)):
        assert (await run(capsys, "voice", "profile", "add", *argv))[0] == 0

    code, out, err = await run(capsys, "voice", "profile", "default", "second")

    assert code == 0, err
    assert out == "voice profile second is the default\n"
    code, out, err = await run(capsys, "voice", "profile", "list")
    assert [line.split(" - ")[0] for line in out.splitlines()] == [
        "first: ready", "second: ready, default", "bare: unconfigured",
    ]
    for name, refusal in (
        ("bare", "voice profile 'bare' is unconfigured: it has no voice"),
        ("missing", "unknown voice profile 'missing'"),
    ):
        code, out, err = await run(capsys, "voice", "profile", "default", name)
        assert code == 1 and refusal in err, err
    assert {name: profile["default"] for name, profile in (await profile_list(capsys)).items()} == {
        "first": False, "second": True, "bare": False,
    }


async def test_a_profile_takes_an_uploaded_clip_and_a_candidate_acc_voice_156_cli_subclip(voice_data, lab, capsys):
    clip = await upload(capsys, two_part_wav(voice_data))
    assert [candidate["index"] for candidate in clip["candidates"]] == [1, 2]
    await run(capsys, "voice", "profile", "add", "clone")

    code, out, err = await run(capsys, "voice", "profile", "set", "clone", "--clip-id", clip["clip_id"], "--candidate", "2")

    assert code == 0, err
    profile = (await profile_list(capsys))["clone"]
    assert (profile["clip"], profile["candidate"], profile["status"]) == (clip["clip_id"], 2, "ready")
    code, out, err = await run(capsys, "voice", "profile", "add", "other", "--clip-id", clip["clip_id"], "--candidate", "1")
    assert code == 0, err
    assert (await profile_list(capsys))["other"]["candidate"] == 1

    code, out, err = await run(capsys, "voice", "profile", "set", "clone", "--candidate", "9")
    assert code == 1 and f"clip {clip['clip_id']} has candidates 1, 2" in err
    unknown = "f" * 32
    code, out, err = await run(capsys, "voice", "profile", "add", "third", "--clip-id", unknown, "--candidate", "1")
    assert code == 1 and f"there is no uploaded clip '{unknown}'" in err
    profiles = await profile_list(capsys)
    assert set(profiles) == {"clone", "other"} and profiles["clone"]["candidate"] == 2


def test_the_help_and_the_skill_show_the_profile_flow_acc_voice_157_cli_help(capsys):
    texts = {}
    for argv in (["voice", "profile", "--help"], ["voice", "clip", "--help"]):
        with pytest.raises(SystemExit) as done:
            cli.main(argv)
        assert done.value.code == 0
        texts[argv[1]] = capsys.readouterr().out
    texts["skill"] = (PROJECT / ".agents" / "skills" / "jupyterlab-dictation-extension" / "SKILL.md").read_text()
    flow = [
        "voice profile add", "voice clip upload", "voice profile set", "--clip-id", "--candidate", "--full-ref",
        "voice profile default", "voice profile delete", "ready", "unconfigured",
    ]
    clip_flow = ["voice clip upload", "voice profile set", "--clip-id", "--candidate", "--full-ref", "ready", "unconfigured"]

    for name, terms in (("profile", flow), ("clip", clip_flow), ("skill", flow)):
        missing = [term for term in terms if term not in texts[name]]
        assert not missing, (name, missing)


async def test_clip_upload_prints_the_id_and_the_candidates_acc_voice_158_clip_upload(voice_data, lab, capsys, jp_fetch):
    path = two_part_wav(voice_data)

    code, out, err = await run(capsys, "voice", "clip", "upload", str(path))

    assert code == 0, err
    lines = out.splitlines()
    clip_id = re.fullmatch(r"clip ([0-9a-f]{32}): 11.5 s", lines[0])[1]
    stored = json.loads((await jp_fetch(cli.API, "voice", "clips", clip_id)).body)
    assert [candidate["index"] for candidate in stored["candidates"]] == [1, 2]
    assert lines[1:3] == [
        f"  candidate {candidate['index']}: {candidate['start']}-{candidate['end']} s" for candidate in stored["candidates"]
    ]

    code, out, err = await run(capsys, "voice", "clip", "upload", str(path), "--json")

    assert code == 0, err
    printed = json.loads(out)
    assert re.fullmatch(r"[0-9a-f]{32}", printed["clip_id"]) and printed["clip_id"] != clip_id
    assert (printed["duration"], printed["candidates"]) == (stored["duration"], stored["candidates"])


async def test_requests_that_decode_a_whole_clip_wait_600_s_def_voice_68_upload_wait(
    voice_data, lab, capsys, monkeypatch
):
    waits = []
    call = cli._call

    def record(method, path, *args, **kwargs):
        if path.startswith(f"{cli.API}/voice/clips"):
            waits.append((method, kwargs.get("timeout")))
        return call(method, path, *args, **kwargs)

    monkeypatch.setattr(cli, "_call", record)
    clip_id = (await upload(capsys, two_part_wav(voice_data)))["clip_id"]
    archive = str(voice_data / "clone.zip")
    for argv in [
        ("add", "clone", "--clip-id", clip_id, "--candidate", "1"),
        ("export", "clone", "--output", archive),
        ("import", archive, "--force"),
    ]:
        code, out, err = await run(capsys, "voice", "profile", *argv)
        assert code == 0, err

    # The upload, the candidates of the clip, its audio for the export, and the upload of the import
    assert waits == [("POST", 600), ("GET", 600), ("GET", 600), ("POST", 600)]


async def test_full_ref_uses_the_whole_clip_acc_voice_159_full_ref(voice_data, lab, capsys):
    clip = await upload(capsys, two_part_wav(voice_data))
    await run(capsys, "voice", "profile", "add", "clone", "--clip-id", clip["clip_id"], "--candidate", "1")

    code, out, err = await run(capsys, "voice", "profile", "set", "clone", "--clip-id", clip["clip_id"], "--full-ref")

    assert code == 0, err
    profile = (await profile_list(capsys))["clone"]
    assert (profile["full"], profile["status"]) == (True, "ready") and "candidate" not in profile

    with pytest.raises(SystemExit) as refused:
        cli.main(["voice", "profile", "set", "clone", "--full-ref", "--candidate", "1"])
    assert refused.value.code == 2 and "not allowed with argument" in capsys.readouterr().err

    # --full stays the same flag.
    code, out, err = await run(capsys, "voice", "profile", "add", "other", "--clip-id", clip["clip_id"], "--full")
    assert code == 0, err
    assert (await profile_list(capsys))["other"]["full"] is True


def test_the_new_help_texts_name_their_flags(capsys):
    for argv, flags in [
        (["models", "--help"], ["--json"]),
        (["voice", "status", "--help"], ["--json"]),
        (["voice", "configure", "--help"], ["--model", "--accept-licence", "--json", "refenhancer"]),
        (["voice", "speak", "--help"], ["--text", "--profile", "--voice", "--describe", "--clip", "--candidate",
                                        "--full", "--speed", "--enhancer", "--no-enhancer", "--normalise",
                                        "--no-normalise", "--ref-enhance", "--no-ref-enhance"]),
        (["voice", "profile", "--help"], ["add", "list", "delete"]),
        (["voice", "profile", "add", "--help"], ["--voice", "--describe", "--clip", "--candidate", "--full",
                                                  "--normalise", "--no-normalise", "--ref-enhance",
                                                  "--no-ref-enhance"]),
    ]:
        with pytest.raises(SystemExit) as done:
            cli.main(argv)
        text = capsys.readouterr().out
        assert done.value.code == 0
        assert all(flag in text for flag in flags), argv


# ---- ACC-VOICE-197-STYLE-CLI ----


async def test_voice_style_is_sent_on_speak_and_profile_add_and_set_acc_voice_197_style_cli(capsys, monkeypatch):
    calls = []

    def record(method, path, body=None, timeout=10, refusals=(), raw=None):
        calls.append((method, path, body))
        if method == "GET":
            return 200, {"chat-9": {}}  # voice profile set reads the saved profile first
        return 200, {"path": "voice.wav", "seconds": 1.0, "style": "warm", "status": "ready"}

    monkeypatch.setattr(cli, "_call", record)

    for argv, sent in [
        (("voice", "speak", "--text", "Hello", "--style", " warm "), {"text": "Hello", "style": "warm"}),
        (("voice", "profile", "add", "chat-9", "--style", "warm"), {"name": "chat-9", "style": "warm"}),
        (("voice", "profile", "set", "chat-9", "--style", "warm"), {"name": "chat-9", "style": "warm"}),
    ]:
        code, out, err = await run(capsys, *argv)
        assert code == 0, (argv, err)
        assert calls[-1][2] == sent, argv

    # The effective style is printed in the answer line and carried by --json; the flags are in each help.
    code, out, err = await run(capsys, "voice", "speak", "--text", "Hello", "--style", "warm")
    assert code == 0 and "style: warm" in out, err
    code, out, err = await run(capsys, "voice", "speak", "--text", "Hello", "--json")
    assert code == 0 and json.loads(out)["style"] == "warm", err
    for argv in (["voice", "speak", "--help"], ["voice", "profile", "add", "--help"], ["voice", "profile", "set", "--help"]):
        with pytest.raises(SystemExit):
            cli.main(argv)
        text = capsys.readouterr().out
        assert "--style" in text and "at most 100 words" in text, argv

    # Exactly the cap is accepted; one word more is refused before any request, on all three commands.
    cap = " ".join(["word"] * 100)
    assert (await run(capsys, "voice", "speak", "--text", "Hello", "--style", cap))[0] == 0
    sent = len(calls)
    for argv in (
        ("voice", "speak", "--text", "Hello", "--style", cap + " word"),
        ("voice", "profile", "add", "chat-9", "--style", cap + " word"),
        ("voice", "profile", "set", "chat-9", "--style", cap + " word"),
    ):
        code, out, err = await run(capsys, *argv)
        assert code == 1 and "at most 100 words" in err and "101" in err, argv
    assert len(calls) == sent


async def test_voice_style_is_stored_and_names_the_speech_style_acc_voice_197_style_cli(
    voice_ready, voice_runner, voice_player, lab, capsys
):
    code, out, err = await run(capsys, "voice", "profile", "add", "chat-42", "--voice", "anna", "--style", "warm and slow")
    assert code == 0 and '"style": "warm and slow"' in out, err

    # A bare speak in the styled profile is stopped (ACC-VOICE-220); with --keep-text the profile's stored hint
    # applies, the request's hint overrides it, and the worker never hears either.
    code, out, err = await run(capsys, "voice", "speak", "--profile", "chat-42", "--text", "Hello")
    assert code == 1 and "warm and slow" in err and voice_runner == []
    code, out, err = await run(capsys, "voice", "speak", "--profile", "chat-42", "--text", "Hello", "--keep-text")
    assert code == 0 and "style: warm and slow" in out, err
    code, out, err = await run(capsys, "voice", "speak", "--profile", "chat-42", "--text", "Hello", "--style", "urgent")
    assert code == 0 and "style: urgent" in out, err
    code, out, err = await run(
        capsys, "voice", "speak", "--profile", "chat-42", "--text", "Hello", "--keep-text", "--json"
    )
    assert code == 0 and json.loads(out)["style"] == "warm and slow", err
    assert all("style" not in request for request in voice_runner)


# ---- ACC-VOICE-220-STYLE-GATE ----


async def test_a_styled_profile_speak_asks_for_the_rephrased_text_acc_voice_220_style_gate(capsys, monkeypatch):
    calls = []
    defaults = {"default_profile": "warm"}
    profiles = {"warm": {"preset": "anna", "style": "warm and slow"}, "plain": {"preset": "anna"}}

    def record(method, path, body=None, timeout=10, refusals=(), raw=None):
        calls.append((method, path, body))
        if path == f"{cli.API}/voice/defaults":
            return 200, defaults
        if path == f"{cli.API}/voice/profiles":
            return 200, profiles
        return 200, {"path": "voice.wav", "seconds": 1.0, "style": "warm and slow"}

    monkeypatch.setattr(cli, "_call", record)

    def posts():
        return [body for method, _, body in calls if method == "POST"]

    # A styled profile, named or the default, with neither flag: no speak request; the refusal names both choices.
    for argv in (("--profile", "warm"), ()):
        code, out, err = await run(capsys, "voice", "speak", "--text", "Hello", *argv)
        assert code == 1 and posts() == [], argv
        assert "'warm and slow'" in err and '--style "warm and slow"' in err and "--keep-text" in err, argv

    # Either flag speaks, --keep-text never reaches the server; a profile without a style, or none, speaks at once.
    for argv, sent in [
        (("--profile", "warm", "--style", "urgent"), {"text": "Hello", "profile": "warm", "style": "urgent"}),
        (("--profile", "warm", "--keep-text"), {"text": "Hello", "profile": "warm"}),
        (("--keep-text",), {"text": "Hello"}),
        (("--profile", "plain"), {"text": "Hello", "profile": "plain"}),
    ]:
        code, out, err = await run(capsys, "voice", "speak", "--text", "Hello", *argv)
        assert code == 0, (argv, err)
        assert posts()[-1] == sent, argv
    defaults.clear()
    code, out, err = await run(capsys, "voice", "speak", "--text", "Hello")
    assert code == 0 and posts()[-1] == {"text": "Hello"}, err

    with pytest.raises(SystemExit):
        cli.main(["voice", "speak", "--help"])
    text = capsys.readouterr().out
    assert "--keep-text" in text and "speaks nothing" in text


# ---- ACC-VOICE-199-PROFILE-EXPORT ----


async def test_export_writes_the_profile_and_its_clip_as_a_zip_acc_voice_199_profile_export(voice_data, lab, capsys):
    source = two_part_wav(voice_data)
    clip = await upload(capsys, source)
    code, out, err = await run(
        capsys, "voice", "profile", "add", "chat-42", "--clip-id", clip["clip_id"], "--candidate", "2",
        "--speed", "1.2", "--pitch", "0.9", "--no-enhancer", "--no-normalise", "--ref-enhance",
        "--style", "warm and slow",
    )
    assert code == 0, err
    output = voice_data / "chat-42.zip"

    code, out, err = await run(capsys, "voice", "profile", "export", "chat-42", "--output", str(output))

    assert code == 0, err
    with zipfile.ZipFile(output) as archive:
        assert sorted(archive.namelist()) == ["clip", "profile.json"]
        assert json.loads(archive.read("profile.json")) == {
            "name": "chat-42", "source": "clone", "speed": 1.2, "pitch": 0.9, "enhance": False,
            "normalise": False, "ref_enhance": True, "candidate": 2, "style": "warm and slow",
        }
        assert archive.read("clip") == source.read_bytes()
    assert f"voice profile chat-42 exported to {output}" in out


async def test_a_preset_profile_exports_without_a_clip_acc_voice_199_profile_export(voice_data, lab, capsys):
    code, out, err = await run(capsys, "voice", "profile", "add", "narrator", "--voice", "anna")
    assert code == 0, err
    output = voice_data / "narrator.zip"

    code, out, err = await run(capsys, "voice", "profile", "export", "narrator", "--output", str(output))

    assert code == 0, err
    with zipfile.ZipFile(output) as archive:
        assert archive.namelist() == ["profile.json"]
        assert json.loads(archive.read("profile.json")) == {
            "name": "narrator", "source": "predefined", "preset": "anna", "speed": 1.0, "pitch": 1.0,
            "enhance": True, "normalise": True,
        }


async def test_export_refuses_an_unknown_profile_acc_voice_199_profile_export(voice_data, lab, capsys):
    output = voice_data / "missing.zip"

    code, out, err = await run(capsys, "voice", "profile", "export", "missing", "--output", str(output))

    assert code == 1
    assert "there is no voice profile 'missing'" in err
    assert not output.exists()


# ---- ACC-VOICE-200-PROFILE-IMPORT ----


async def test_import_creates_the_profile_and_uploads_its_clip_again_acc_voice_200_profile_import(
    voice_data, lab, capsys, jp_fetch
):
    source = two_part_wav(voice_data)
    clip = await upload(capsys, source)
    code, out, err = await run(
        capsys, "voice", "profile", "add", "chat-42", "--clip-id", clip["clip_id"], "--candidate", "2",
        "--speed", "1.2", "--pitch", "0.9", "--no-enhancer", "--no-normalise", "--ref-enhance",
        "--style", "warm and slow",
    )
    assert code == 0, err
    archive = voice_data / "chat-42.zip"
    assert (await run(capsys, "voice", "profile", "export", "chat-42", "--output", str(archive)))[0] == 0
    assert (await run(capsys, "voice", "profile", "delete", "chat-42"))[0] == 0

    code, out, err = await run(capsys, "voice", "profile", "import", str(archive))

    assert code == 0, err
    assert out.startswith("voice profile chat-42: ready - ")
    profile = (await profile_list(capsys))["chat-42"]
    assert re.fullmatch(r"[0-9a-f]{32}", profile["clip"]) and profile["clip"] != clip["clip_id"]
    assert {key: profile[key] for key in (
        "source", "speed", "pitch", "enhance", "normalise", "ref_enhance", "candidate", "style", "status",
    )} == {
        "source": "clone", "speed": 1.2, "pitch": 0.9, "enhance": False, "normalise": False,
        "ref_enhance": True, "candidate": 2, "style": "warm and slow", "status": "ready",
    }
    answer = await jp_fetch(cli.API, "voice", "clips", profile["clip"], "audio")
    assert answer.body == source.read_bytes()


async def test_import_refuses_an_existing_name_and_force_replaces_it_acc_voice_200_profile_import(
    voice_data, lab, capsys
):
    await run(capsys, "voice", "profile", "add", "chat-42", "--voice", "anna")
    archive = voice_data / "chat-42.zip"
    with zipfile.ZipFile(archive, "w") as zipped:
        zipped.writestr(
            "profile.json",
            json.dumps({"name": "chat-42", "source": "predefined", "preset": "alba", "speed": 1.3}),
        )

    code, out, err = await run(capsys, "voice", "profile", "import", str(archive))

    assert code == 1 and "there is already a voice profile 'chat-42'" in err and "--force" in err
    assert (await profile_list(capsys))["chat-42"]["preset"] == "anna"

    code, out, err = await run(capsys, "voice", "profile", "import", str(archive), "--force", "--json")

    assert code == 0, err
    created = json.loads(out)
    assert (created["name"], created["preset"], created["speed"], created["status"]) == (
        "chat-42", "alba", 1.3, "ready",
    )
    assert (await profile_list(capsys))["chat-42"]["preset"] == "alba"


async def test_a_malformed_zip_is_refused_before_any_request_acc_voice_200_profile_import(
    capsys, tmp_path, monkeypatch
):
    calls = []

    def record(*args, **kwargs):
        calls.append(args)
        raise AssertionError("a malformed zip sent a request")

    monkeypatch.setattr(cli, "_call", record)
    not_zip = tmp_path / "notes.zip"
    not_zip.write_text("not a zip")
    without_profile = tmp_path / "other.zip"
    with zipfile.ZipFile(without_profile, "w") as archive:
        archive.writestr("other", b"x")
    bad_json = tmp_path / "bad.zip"
    with zipfile.ZipFile(bad_json, "w") as archive:
        archive.writestr("profile.json", "{")
    without_name = tmp_path / "nameless.zip"
    with zipfile.ZipFile(without_name, "w") as archive:
        archive.writestr("profile.json", json.dumps({"source": "predefined"}))
    clone_without_clip = tmp_path / "clone.zip"
    with zipfile.ZipFile(clone_without_clip, "w") as archive:
        archive.writestr("profile.json", json.dumps({"name": "clone", "source": "clone", "candidate": 1}))

    for path, refusal in [
        (not_zip, "not a voice profile zip"),
        (without_profile, "holds no profile.json"),
        (bad_json, "not JSON"),
        (without_name, "no name"),
        (clone_without_clip, "no clip entry"),
    ]:
        code, out, err = await run(capsys, "voice", "profile", "import", str(path))
        assert code == 1 and refusal in err, (path, err)
    assert calls == []


# ---- ACC-VOICE-202-PORTABILITY-DOCS ----


def test_profile_export_help_names_the_flags_and_an_example_acc_voice_202_portability_docs(capsys):
    with pytest.raises(SystemExit) as done:
        cli.main(["voice", "profile", "export", "--help"])

    text = capsys.readouterr().out
    assert done.value.code == 0
    for term in ("NAME", "--output", "backup", "example", "voice profile export chat-42 --output chat-42.zip"):
        assert term in text, term


def test_profile_import_help_names_the_flags_the_force_meaning_and_an_example(capsys):
    with pytest.raises(SystemExit) as done:
        cli.main(["voice", "profile", "import", "--help"])

    text = capsys.readouterr().out
    assert done.value.code == 0
    for term in ("FILE.zip", "--force", "--json", "replace", "example", "voice profile import chat-42.zip --force",
                 "voice profile import chat-42.zip --json"):
        assert term in text, term


# ---- ACC-VOICE-201-PROFILE-ROUNDTRIP ----


def second_lab(store):
    """A second live Jupyter server over a voice store of its own, with its log.

    The pytest-jupyter fixtures start one server, so the round trip's store without the profile is a second
    server: JUPYTERLAB_DICTATION_VOICE_DIR points it at that store, and the CLI names it in its own environment
    with JUPYTER_PORT. Never the live voice data directory."""
    root = store / "root"
    root.mkdir(parents=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    token = os.urandom(16).hex()
    env = {key: value for key, value in os.environ.items() if key not in VARIABLES}
    env.update(
        JUPYTERLAB_DICTATION_VOICE_DIR=str(store / "voice"),
        JUPYTER_CONFIG_DIR=str(store / "config"),
        JUPYTER_RUNTIME_DIR=str(store / "runtime"),
        # the working tree's extension plus the parent's import paths, for the vendored declared-but-uninstalled libraries
        PYTHONPATH=os.pathsep.join(filter(None, (env.get("PYTHONPATH"), str(PROJECT)))),
    )
    log = (store / "server.log").open("wb")
    server = subprocess.Popen(
        [sys.executable, "-m", "jupyter", "server", "--no-browser", f"--ServerApp.port={port}",
         "--ServerApp.port_retries=0", f"--ServerApp.token={token}", f"--ServerApp.root_dir={root}",
         "--ServerApp.password="],
        cwd=str(PROJECT), env=env, stdout=log, stderr=subprocess.STDOUT,
    )
    return server, log, {"port": port, "base_url": "/", "token": token, "root_dir": str(root)}


def wait_for_store(record, log, deadline=60):
    """The second store's profiles once its server answers, else the last failure and the log path; the CLI
    environment must already name that server."""
    end = time.time() + deadline
    error = None
    while time.time() < end:
        try:
            return cli._call("GET", f"{cli.API}/voice/profiles")[1]
        except cli.Fail as failure:
            error = failure
            time.sleep(0.2)
    raise AssertionError(f"the second server did not answer in {deadline} s: {error}; its log is {log.name}")


async def test_an_exported_clone_imports_into_a_second_store_unchanged_acc_voice_201_profile_roundtrip(
    voice_data, lab, servers, jp_fetch, capsys, monkeypatch
):
    source = two_part_wav(voice_data)
    clip = await upload(capsys, source)
    code, out, err = await run(
        capsys, "voice", "profile", "add", "chat-42", "--clip-id", clip["clip_id"], "--candidate", "2",
        "--speed", "1.2", "--pitch", "0.9", "--no-enhancer", "--no-normalise", "--ref-enhance",
        "--style", "warm and slow",
    )
    assert code == 0, err
    code, out, err = await run(
        capsys, "voice", "profile", "add", "chat-whole", "--clip-id", clip["clip_id"], "--full-ref",
        "--speed", "0.8", "--pitch", "1.1", "--style", "brisk",
    )
    assert code == 0, err
    archives = {}
    for name in ("chat-42", "chat-whole"):
        archives[name] = voice_data / f"{name}.zip"
        code, out, err = await run(capsys, "voice", "profile", "export", name, "--output", str(archives[name]))
        assert code == 0, err
    audio_a = (await jp_fetch(cli.API, "voice", "clips", clip["clip_id"], "audio")).body
    assert audio_a == source.read_bytes()

    server, log, record = second_lab(voice_data / "second")
    try:
        records = [json.loads(line) for line in (voice_data / "records.jsonl").read_text().splitlines()]
        servers(*records, record)
        monkeypatch.delenv("JUPYTERHUB_SERVICE_PREFIX")
        monkeypatch.setenv("JUPYTER_PORT", str(record["port"]))
        cli._server.cache_clear()  # the CLI cached the first server; name the second
        assert await asyncio.to_thread(wait_for_store, record, log) == {}

        for name, archive in archives.items():
            code, out, err = await run(capsys, "voice", "profile", "import", str(archive))
            assert code == 0, err
            assert out.startswith(f"voice profile {name}: ready - "), out

        status, profiles = await asyncio.to_thread(cli._call, "GET", f"{cli.API}/voice/profiles")
        assert status == 200 and set(profiles) == set(archives)
        part, whole = profiles["chat-42"], profiles["chat-whole"]
        assert {key: part[key] for key in (
            "source", "speed", "pitch", "enhance", "normalise", "ref_enhance", "candidate", "style", "status",
        )} == {
            "source": "clone", "speed": 1.2, "pitch": 0.9, "enhance": False, "normalise": False,
            "ref_enhance": True, "candidate": 2, "style": "warm and slow", "status": "ready",
        }
        assert "full" not in part
        assert {key: whole[key] for key in ("source", "speed", "pitch", "full", "style", "status")} == {
            "source": "clone", "speed": 0.8, "pitch": 1.1, "full": True, "style": "brisk", "status": "ready",
        }
        assert "candidate" not in whole
        for profile in (part, whole):
            assert re.fullmatch(r"[0-9a-f]{32}", profile["clip"]) and profile["clip"] != clip["clip_id"]
            status, audio_b = await asyncio.to_thread(
                cli._call, "GET", f"{cli.API}/voice/clips/{profile['clip']}/audio", binary=True
            )
            assert (status, audio_b) == (200, audio_a)
    finally:
        server.terminate()
        server.wait(timeout=30)
        log.close()


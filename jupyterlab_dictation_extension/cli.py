"""jupyterlab-dictation: initialise, configure, reset, start, stop and transcribe dictation, and check, configure
and use the voice models.

Every command but transcribe talks to the lab's own Jupyter server, chosen by the rule of the
jupyterlab-extension skill (references/reaching-a-running-lab.md): _server_list, _pick_server, _base_url
and _token follow jupyterlab_passkey_extension/cli.py. The token goes in the Authorization header only.
transcribe runs locally: it decodes the file, or standard input, with PyAV and runs the model in this process.
"""

import argparse
import asyncio
import functools
import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

import av
from tornado.httpclient import HTTPRequest
from tornado.simple_httpclient import HTTPTimeoutError
from tornado.websocket import websocket_connect

from .models import MODELS, choices
from .routes import WAIT
from .transcriber import initialised, listen, model_for
from .voice import GROUPS, PRESETS
from .voice.manager import STYLE_WORDS

API = "jupyterlab-dictation-extension"
SETTINGS = "lab/api/settings/@stellarshenson/jupyterlab-dictation-extension:plugin"

# Requests to the local server bypass any proxy: urlopen follows http_proxy even for 127.0.0.1, and would hand
# the proxy the token.
_LOOPBACK = urllib.request.build_opener(urllib.request.ProxyHandler({}))
LIMIT = 30  # seconds a busy lab gets to answer; one that does not run refuses the connection at once


class Fail(Exception):
    """A refusal: main prints the message, which names the next step, on stderr and exits 1."""


class Late(Fail):
    """The server took the connection or the request, but did not answer in time."""


def _server_list():
    """Every running server's record; `jupyter server list` walks a folder, so the order means nothing."""
    try:
        out = subprocess.run(["jupyter", "server", "list", "--json"], capture_output=True, text=True, timeout=30)
    except (subprocess.TimeoutExpired, OSError):
        return []
    records = []
    for line in out.stdout.splitlines():
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(record, dict):
            records.append(record)
    return records


def _pick_server(records):
    """The lab's record: the one the environment names, else the one record with a token; {} with no record.

    JUPYTER_SERVER_URL (with JUPYTER_SERVER_ROOT), JUPYTERHUB_SERVICE_PREFIX or JUPYTER_PORT, the first that is
    set, names the lab, and only a record matching it is used. A Galata test server asks for no token and can
    hold the lab's port, so with nothing set a guess could send the command into it: the CLI refuses instead.
    """
    if not records:
        return {}

    def path(value):
        return str(value).rstrip("/") or "/"

    running = ", ".join(
        f"{r.get('port')}{r.get('base_url', '/')}" + ("" if r.get("token") else " (no token)") for r in records
    )
    named = None
    url = os.environ.get("JUPYTER_SERVER_URL", "")
    if url:
        try:
            parsed = urllib.parse.urlsplit(url)
            port = parsed.port
        except ValueError:
            port = None
        if port is not None:
            named = (
                f"JUPYTER_SERVER_URL={url}",
                [r for r in records if r.get("port") == port and path(r.get("base_url", "")) == path(parsed.path)],
            )
            # The URL keeps the port the lab was set to, not the one it bound; the root tells the lab apart
            root = os.environ.get("JUPYTER_SERVER_ROOT", "")
            if root:
                named = (
                    f"{named[0]} with JUPYTER_SERVER_ROOT={root}",
                    [r for r in named[1] if os.path.abspath(str(r.get("root_dir", ""))) == os.path.abspath(root)],
                )
    prefix = os.environ.get("JUPYTERHUB_SERVICE_PREFIX", "")
    if named is None and prefix:
        named = (
            f"JUPYTERHUB_SERVICE_PREFIX={prefix}",
            [r for r in records if path(r.get("base_url", "")) == path(prefix)],
        )
    port = os.environ.get("JUPYTER_PORT", "")
    if named is None and port:
        named = (f"JUPYTER_PORT={port}", [r for r in records if str(r.get("port")) == port.strip()])
    if named is not None:
        variable, matches = named
        if matches:
            return next((r for r in matches if r.get("token")), matches[0])
        raise Fail(f"no running Jupyter server matches {variable}. Running: {running}")
    with_token = [r for r in records if r.get("token")]
    if len(with_token) == 1:
        return with_token[0]
    raise Fail(
        "cannot tell which running Jupyter server is the lab - run in a JupyterLab terminal, or set JUPYTER_PORT "
        f"or JUPYTERHUB_SERVICE_PREFIX. Running: {running}"
    )


def _base_url(info):
    """Where the server answers, on loopback."""
    if info:
        scheme = "https" if info.get("secure") else "http"
        return f"{scheme}://127.0.0.1:{info.get('port', 8888)}{info.get('base_url', '/').rstrip('/')}"
    port = os.environ.get("JUPYTER_PORT", "")
    prefix = os.environ.get("JUPYTERHUB_SERVICE_PREFIX", "")
    if not port and not prefix:  # nothing names the lab, and 8888 can be a test server's port
        raise Fail(
            "no running Jupyter server found - start JupyterLab, or set JUPYTER_PORT or JUPYTERHUB_SERVICE_PREFIX"
        )
    return f"http://127.0.0.1:{port or 8888}{prefix.rstrip('/')}"


def _token(info):
    """The hub's token wins (the server's own is refused under JupyterHub); then the record's, then JUPYTER_TOKEN."""
    hub = os.environ.get("JUPYTERHUB_API_TOKEN") or os.environ.get("JPY_API_TOKEN")
    if hub:
        return hub
    if "token" in info:  # "" is a server that wants none, not a missing record
        return info["token"] or None
    return os.environ.get("JUPYTER_TOKEN") or None


@functools.cache
def _server():
    """(base URL, token) of the lab's server, found once per command."""
    info = _pick_server(_server_list())
    return _base_url(info), _token(info)


def _unanswered(base, reason, timeout):
    """The refusal for a request that got no answer: Late past its limit, else Fail."""
    if isinstance(reason, (TimeoutError, HTTPTimeoutError)):
        return Late(
            f"the Jupyter server at {base} did not answer within {timeout} s - it may be busy and still complete "
            "the request; try again later"
        )
    return Fail(f"cannot reach the Jupyter server at {base}: {reason} - is JupyterLab running?")


def _call(method, path, body=None, timeout=LIMIT, refusals=(), raw=None, binary=False):
    """(HTTP status, parsed answer) of one request to the lab's server; a refusal in refusals answers
    {"message": ...}, any other error answer fails. raw is sent as the body instead of the JSON body;
    binary answers the response bytes unparsed."""
    base, token = _server()
    data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
    request = urllib.request.Request(f"{base}/{path}", method=method, data=data)
    if raw is not None:  # urllib would label it a form, which tornado parses and refuses past 1000 fields
        request.add_header("Content-Type", "application/octet-stream")
    if token:
        request.add_header("Authorization", f"token {token}")
    try:
        with _LOOPBACK.open(request, timeout=timeout) as response:
            data = response.read()
            if binary:
                return response.status, data
            return response.status, json.loads(data) if data else None
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read()).get("message") or error.reason
        except ValueError:
            message = error.reason
        if error.code in refusals:
            return error.code, {"message": message}
        raise Fail(
            f"{method} {base}/{path} failed (HTTP {error.code}): {message} - check that JupyterLab with "
            "jupyterlab_dictation_extension runs there: jupyter server extension list"
        ) from None
    except (urllib.error.URLError, OSError) as error:
        raise _unanswered(base, getattr(error, "reason", error), timeout) from None


def _settings():
    """The settings API's answer for the dictation settings of the running lab, and their effective values."""
    answer = _call("GET", SETTINGS)[1]
    properties = answer["schema"]["properties"]
    return answer, {key: answer["settings"].get(key, value.get("default")) for key, value in properties.items()}


def _model(model_id):
    """The lab's list entry of model_id, else of the model of the dictation settings."""
    model_id = model_id or _settings()[1]["model"]
    listed = _call("GET", f"{API}/models")[1]
    return next(entry for entry in listed if entry["id"] == model_id)


def cmd_init(a):
    entry = _model(a.model)
    print(f"{entry['name']} ({entry['id']})")
    print(f"  author:   {entry['author']}")
    print(f"  licence:  {entry['licence']} - {entry['licence_url']}")
    print(f"  download: {entry['size'] / 1e6:.1f} MB")
    if not a.accept_licence:
        raise Fail(
            "nothing downloaded: the model downloads only after the user accepts its licence - show the user the "
            "licence above, and once they accept it run: jupyterlab-dictation init "
            f"--model {entry['id']} --accept-licence"
        )
    asyncio.run(_initialise(entry))
    print(f"initialised: {entry['name']} passed its self-test; jupyterlab-dictation start uses it")
    return 0


async def _initialise(entry):
    """Runs the init of the initialisation dialog on the lab's server and prints its steps."""
    base, token = _server()
    request = HTTPRequest(
        base.replace("http", "ws", 1) + f"/{API}/stream",
        headers={"Authorization": f"token {token}"} if token else {},
        connect_timeout=LIMIT,
        request_timeout=LIMIT,  # the handshake; the init itself has no limit
    )
    try:
        socket = await websocket_connect(request)
    except (HTTPTimeoutError, OSError) as error:
        raise _unanswered(base, error, LIMIT) from None
    try:
        await socket.write_message(json.dumps({"type": "init", "model": entry["id"]}))
        shown = -1
        while (message := await socket.read_message()) is not None:
            frame = json.loads(message)
            if frame["type"] == "progress":
                tenth = frame["done"] * 10 // frame["total"]
                if tenth != shown:  # every 10 %
                    shown = tenth
                    print(f"download {tenth * 10}%", flush=True)
            else:
                detail = frame.get("reason") or frame.get("text")
                print(f"{frame['step']} {frame['state']}" + (f": {detail}" if detail else ""), flush=True)
                if frame["state"] == "failed":
                    raise Fail(f"init failed at the {frame['step']} step: {frame['reason']} - run init again")
                if frame["step"] == "selftest" and frame["state"] == "done":
                    return
        raise Fail("the Jupyter server closed the connection during init - run init again")
    finally:
        socket.close()


def cmd_config(a):
    answer, values = _settings()
    if a.key is None:
        for key, value in values.items():
            print(f"{key}: {json.dumps(value)}")
        return 0
    try:
        value = json.loads(a.value)
    except ValueError:
        value = a.value  # a word that is not JSON is a string
    changed = {a.key: value}
    if a.key in ("model", "language"):
        chosen = {**values, **changed}
        listed = _call("GET", f"{API}/models")[1]
        languages = next((entry["languages"] for entry in listed if entry["id"] == chosen["model"]), None)
        if languages and chosen["language"] not in languages:  # None: the schema refuses the model
            if a.key == "language":
                raise Fail(
                    f"{value!r} is not one of {languages}, the languages of {chosen['model']} - "
                    "jupyterlab-dictation config --help lists them"
                )
            changed["language"] = languages[0]
    raw = json.dumps({**answer["settings"], **changed}, indent=2)
    status, answer = _call("PUT", SETTINGS, {"raw": raw}, refusals=(400,))
    if status == 400:
        raise Fail(
            f"{answer['message'].splitlines()[0]} - jupyterlab-dictation config lists the keys, "
            "and jupyterlab-dictation config --help their values"
        )
    for key, value in changed.items():
        print(f"{key}: {json.dumps(value)} saved; open JupyterLab tabs take it after a reload of the page")
    return 0


def cmd_reset(a):
    entry = _model(a.model)
    if entry["running"]:
        raise Fail(f"dictation runs with {entry['name']} - run jupyterlab-dictation stop first")
    _call("DELETE", f"{API}/models/{entry['id']}")
    print(f"reset {entry['name']} ({entry['id']}): no model files and no self-test result remain")
    return 0


def cmd_start(a):
    entry = _model(None)
    if not entry["initialised"]:
        raise Fail(
            f"{entry['name']} has not passed its self-test - ask the user to accept its licence "
            f"({entry['licence']}), then run: jupyterlab-dictation init --accept-licence"
        )
    status, answer = _call("POST", f"{API}/dictation/start", {}, WAIT + LIMIT, refusals=(409, 500, 504))
    if status == 409:
        raise Fail("dictation already runs - run jupyterlab-dictation stop first")
    if status == 504:
        raise Fail(
            f"no JupyterLab tab started dictation within {WAIT} s - ask the user to click into the JupyterLab tab "
            "where the text should go, then run jupyterlab-dictation start again"
        )
    if status == 500:  # the error of a dictation that stopped before it listened, which the tab shows too
        raise Fail(f"dictation did not start: {answer['message']}")
    print("listening: dictation runs in the JupyterLab tab that has the focus and writes at its caret")
    return 0


def cmd_stop(a):
    status = _call("POST", f"{API}/dictation/stop", {}, WAIT + LIMIT, refusals=(409, 504))[0]
    if status == 409:
        print("no dictation runs")
        return 0
    if status == 504:
        raise Fail(f"dictation did not stop within {WAIT} s - ask the user to press any key in the tab that runs it")
    print("stopped: everything spoken before the stop is written")
    return 0


def _entry(model_id):
    """The MODELS entry of model_id; Fail lists the ids when there is none."""
    entry = next((entry for entry in MODELS if entry["id"] == model_id), None)
    if entry is None:
        listed = ", ".join(entry["id"] for entry in MODELS)
        raise Fail(f"there is no model {model_id!r} - --model takes one of: {listed}")
    return entry


def _lab_settings():
    """The dictation settings of the running lab; None when no lab is reachable."""
    try:
        return _settings()[1]
    except Fail:
        return None


class _Pcm:
    """The decoded PCM served as listen()'s stream: read(n) returns the next n bytes, then b""."""

    def __init__(self, pcm):
        self.pcm = pcm
        self.at = 0

    async def read(self, size):
        data = self.pcm[self.at : self.at + size]
        self.at += len(data)
        return data


def _spaced(before, text):
    """text with one space first when the text before it ends a word and text attaches to nothing.

    The rule of src/text.ts spaced, so the joined deltas read as the browser writes them.
    """
    attaches = bool(re.match(r"[\s.,?!:;)\]]", text) or re.match(r'"(?:[\s.,?!:;)\]]|$)', text))
    joins = bool(before) and (
        (not before[-1].isspace() and before[-1] not in "([{\"'") or re.search(r'\w"$', before)
    )
    return f" {text}" if joins and not attaches else text


def _decode(path, data=None):
    """The file's audio as 16 kHz mono s16le PCM, or data, the bytes of standard input; PyAV's wheels bundle
    FFmpeg, and no ffmpeg binary is needed."""
    piped = data is not None
    name = "standard input" if piped else path
    pcm = bytearray()
    try:
        with av.open(io.BytesIO(data) if piped else str(path)) as container:
            stream = next(iter(container.streams.audio), None)
            if stream is None:
                tail = f"pipe the audio in: {RECIPE}" if piped else "pass a file with sound, such as mp3, mp4, m4a or ogg"
                raise Fail(f"{name} holds no audio track - {tail}")
            resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
            for frame in container.decode(stream):
                for piece in resampler.resample(frame):
                    pcm += piece.to_ndarray().tobytes()
            for piece in resampler.resample(None):
                pcm += piece.to_ndarray().tobytes()
    except av.error.FFmpegError as error:
        tail = f"pipe the audio in: {RECIPE}" if piped else "pass a file ffmpeg reads, such as mp3, mp4, m4a or ogg"
        raise Fail(f"cannot decode {name}: {error} - {tail}") from None
    return bytes(pcm)


async def _transcribe_file(source, output, entry, language, punctuation, data=None):
    """Decode source - a file, or the data of standard input - run the model over the whole audio, and write
    the joined final text to output; with output None it goes to standard output."""
    pcm = _decode(source, data)
    model = model_for(entry)
    await model.load()
    deltas = []
    await listen(_Pcm(pcm), model, deltas.append, lambda text: None, language, punctuation=punctuation)
    text = ""
    for delta in deltas:
        text += _spaced(text, delta)
    text = text.rstrip("\n") + "\n"
    if output is None:
        sys.stdout.write(text)
    else:
        output.write_text(text, encoding="utf-8")


# The documented pipe: sox writes a WAV header a pipe can carry only with -t wav, and trim ends rec by itself,
# which closes the pipe; Ctrl+C would signal the CLI too.
RECIPE = "rec -q -t wav - trim 0 10 | jupyterlab-dictation transcribe -"


def cmd_transcribe(a):
    data = None
    if a.file == "-":
        if sys.stdin.isatty():
            raise Fail(f"standard input is a terminal - pipe the audio in: {RECIPE}")
        source = None
        output = Path(a.output) if a.output else None
    else:
        source = Path(a.file)
        if not source.is_file():
            raise Fail(f"{source} is not a file - pass the audio or video file to transcribe")
        output = Path(a.output) if a.output else source.with_suffix(".txt")
    if output is not None and output.exists() and not a.force:
        raise Fail(f"{output} exists - pass --force to overwrite it")
    settings = _lab_settings()
    model_id = a.model or (settings or {}).get("model")
    if model_id is None:
        listed = ", ".join(entry["id"] for entry in MODELS)
        raise Fail(
            "no --model given and no JupyterLab answered with the chosen model - "
            f"--model takes one of: {listed}"
        )
    entry = _entry(model_id)
    if not initialised(entry):
        raise Fail(
            f"{entry['name']} ({entry['id']}) has not passed its self-test - run: "
            f"jupyterlab-dictation init --model {entry['id']} --accept-licence"
        )
    language = a.language or (settings or {}).get("language") or entry["languages"][0]
    punctuation = True if settings is None else bool(settings.get("punctuation", True))
    if a.file == "-":
        data = sys.stdin.buffer.read()
        if not data:
            raise Fail(f"standard input is empty - pipe the audio in: {RECIPE}")
    asyncio.run(_transcribe_file(source, output, entry, language, punctuation, data))
    if output is not None:
        print(output)
    return 0


def _status():
    """The status of both sides: the transcription models and the voice groups."""
    return _call("GET", f"{API}/voice/status")[1]


def _mb(size):
    return f"{size / 1e6:.1f}"


def _voice_lines(voice):
    """The voice status as the lines the commands print."""
    licence = f"accepted {voice['accepted_at']}" if voice["licence_accepted"] else "not accepted"
    refenhancer = (
        f"accepted {voice['refenhancer_accepted_at']}" if voice["refenhancer_licence_accepted"] else "not accepted"
    )
    lines = [
        f"onnxruntime: {voice['onnxruntime']}",
        f"licence: {licence} (code Apache-2.0, weights CC-BY-4.0)",
        f"refenhancer licence: {refenhancer} (code MIT, weights CC-BY-4.0)",
        f"enhancer flag: {'on' if voice['enhance'] else 'off'}",
    ]
    for group, model in GROUPS.items():
        state = voice[group]
        lines.append(
            f"{group}: {model['name']} - {state['state']}, {state['files']} of {state['count']} files, "
            f"{_mb(state['bytes'])} of {_mb(state['total'])} MB, {'usable' if state['usable'] else 'not usable'}"
        )
        if state["state"] == "running":
            lines.append(f"  downloading: {state['done']} of {state['total']} bytes")
        elif state["state"] == "failed":
            lines.append(f"  download failed: {state['error']}")
    return lines


def cmd_models(a):
    answer = _status()
    if a.json:
        print(json.dumps(answer))
        return 0
    print("speech models:")
    for entry in answer["transcription"]:
        print(
            f"  {entry['name']} ({entry['id']}): downloaded {'yes' if entry['downloaded'] else 'no'}, "
            f"initialised {'yes' if entry['initialised'] else 'no'}, "
            f"usable {'yes' if entry['usable'] else 'no'}, {_mb(entry['size'])} MB"
        )
    print("voice models:")
    for line in _voice_lines(answer["voice"]):
        print(f"  {line}")
    return 0


def cmd_voice_status(a):
    voice = _status()["voice"]
    if a.json:
        print(json.dumps(voice))
        return 0
    for line in _voice_lines(voice):
        print(line)
    return 0


def cmd_voice_configure(a):
    voice = _status()["voice"]
    group = GROUPS[a.model]
    state = voice[a.model]
    if not a.json:
        print(f"{group['name']} ({a.model})")
        print(f"  author:   {group['author']}")
        print(f"  code:     {group['code_licence']}")
        print(f"  weights:  {group['weights_licence']}")
        print(f"  download: {_mb(group['size'])} MB, state {state['state']}")
    accepted = voice["refenhancer_licence_accepted" if a.model == "refenhancer" else "licence_accepted"]
    if not accepted and not a.accept_licence:
        raise Fail(
            f"nothing downloaded: the {group['name']} weights are {group['weights_licence']} and the code "
            f"{group['code_licence']} - show the user the licence above, and once they accept it run: "
            f"jupyterlab-dictation voice configure --model {a.model} --accept-licence"
        )
    body = {"model": a.model}
    if a.accept_licence:
        body["accept_licence"] = True
    status, answer = _call("POST", f"{API}/voice/configure", body, refusals=(400, 409))
    if status == 400:
        raise Fail(f"{answer['message']} - run: jupyterlab-dictation voice configure --model {a.model} --accept-licence")
    if status == 409:
        raise Fail(answer["message"])
    shown = -1
    while (job := answer[a.model])["state"] == "running":
        tenth = job["done"] * 10 // job["total"] if job["total"] else 10
        if tenth != shown and not a.json:
            shown = tenth
            print(f"download {tenth * 10}% ({_mb(job['done'])} of {_mb(job['total'])} MB)", flush=True)
        time.sleep(0.5)
        try:
            answer = _status()["voice"]
        except Late:  # the download runs on in the server: ask again
            pass
    if job["state"] == "failed":
        raise Fail(f"the {a.model} download failed: {job['error']} - run voice configure again")
    if not answer[a.model]["usable"]:
        raise Fail(f"the {a.model} files are not all on disk - run: jupyterlab-dictation voice configure --model {a.model}")
    if a.json:
        print(json.dumps(answer))
    else:
        print(f"ready: {group['name']} ({a.model}) is configured and usable")
    return 0


def _upload_clip(path):
    """The answer of voice/clips for an uploaded audio file: its clip id, duration and numbered candidates."""
    file = Path(path)
    if not file.is_file():
        raise Fail(f"{file} is not a file - pass an audio clip such as mp3 or wav")
    name = urllib.parse.urlencode({"name": file.name})  # the kept file takes its extension
    status, answer = _call("POST", f"{API}/voice/clips?{name}", raw=file.read_bytes(), timeout=600, refusals=(400,))
    if status == 400:
        raise Fail(f"cannot use {file} as a clip: {answer['message']}")
    return answer


def _candidates(clip_id):
    """The candidate numbers of an uploaded clip; Fail when the server holds no clip of that id."""
    path = f"{API}/voice/clips/{urllib.parse.quote(clip_id, safe='')}"
    status, answer = _call("GET", path, timeout=600, refusals=(400, 404))  # the server decodes the clip to measure it
    if status != 200:
        raise Fail(
            f"there is no uploaded clip {clip_id!r} - jupyterlab-dictation voice clip upload PATH uploads one "
            "and prints its id"
        )
    return [candidate["index"] for candidate in answer["candidates"]]


def _style(hint):
    """The style hint trimmed; a hint over STYLE_WORDS words is refused with its word count."""
    text = hint.strip()
    words = len(text.split())
    if words > STYLE_WORDS:
        raise Fail(f"a style hint holds at most {STYLE_WORDS} words; this one has {words}")
    return text


def _profile_body(a, saved):
    """The saved profile with the options given: a voice option replaces the saved voice, --candidate or
    --full-ref the part of the saved clip; every other field keeps its saved value."""
    body = {key: value for key, value in saved.items() if key != "status"}
    known = None  # the candidate numbers of the clip, once read
    if a.voice or a.describe or a.clip or a.clip_id:
        for key in ("source", "preset", "description", "clip", "candidate", "full"):
            body.pop(key, None)  # the server takes the source from the field given
        if a.voice:
            body["preset"] = a.voice
        elif a.describe:
            body["description"] = a.describe
        elif a.clip:
            answer = _upload_clip(a.clip)
            body["clip"] = answer["clip_id"]
            known = [candidate["index"] for candidate in answer["candidates"]]
        else:
            known = _candidates(a.clip_id)
            body["clip"] = a.clip_id
    if a.full or a.candidate is not None:
        if "clip" not in body:
            raise Fail(
                "--candidate and --full-ref name a part of a clip - pass --clip-id ID, which voice clip upload "
                "prints, or --clip PATH"
            )
        body.pop("candidate", None)
        body.pop("full", None)
        if a.full:
            body["full"] = True
        else:
            known = _candidates(body["clip"]) if known is None else known
            if a.candidate not in known:
                listed = ", ".join(map(str, known)) or "none"
                raise Fail(
                    f"clip {body['clip']} has candidates {listed} - --candidate takes one of them, or pass "
                    "--full-ref for the whole clip"
                )
            body["candidate"] = a.candidate
    for key, value in (
        ("speed", a.speed), ("pitch", a.pitch), ("enhance", a.enhancer), ("normalise", a.normalise),
        ("ref_enhance", a.ref_enhance),
    ):
        if value is not None:
            body[key] = value
    if a.style is not None:
        body["style"] = a.style
    return body


def _profile_line(config, default=False):
    """STATUS, default when it is the default profile, then the fields as JSON."""
    fields = {key: value for key, value in config.items() if key not in ("name", "status")}
    return f"{config['status']}{', default' if default else ''} - {json.dumps(fields)}"


def cmd_voice_speak(a):
    if a.style is None and not a.keep_text:
        name = a.profile or _call("GET", f"{API}/voice/defaults")[1].get("default_profile")
        style = name and _call("GET", f"{API}/voice/profiles")[1].get(name, {}).get("style")
        if style:
            raise Fail(
                f"nothing spoken: voice profile {name!r} carries the style {style!r} - rephrase the text in that "
                f'style and run again with --style "{style}", or run again with --keep-text to speak the text unchanged'
            )
    payload = {"text": a.text}
    if a.profile:
        payload["profile"] = a.profile
    if a.voice:
        payload["preset"] = a.voice
    if a.describe:
        payload["describe"] = a.describe
    if a.clip:
        payload["clip"] = _upload_clip(a.clip)["clip_id"]
    if a.full:
        payload["full"] = True
    elif a.candidate is not None:
        payload["candidate"] = a.candidate
    if a.speed is not None:
        payload["speed"] = a.speed
    if a.pitch is not None:
        payload["pitch"] = a.pitch
    if a.enhancer is not None:
        payload["enhance"] = a.enhancer
    if a.normalise is not None:
        payload["normalise"] = a.normalise
    if a.ref_enhance is not None:
        payload["ref_enhance"] = a.ref_enhance
    if a.style is not None:
        payload["style"] = a.style
    status, answer = _call("POST", f"{API}/voice/speak", payload, timeout=600, refusals=(400, 409, 503))
    if status in (400, 409, 503):
        raise Fail(answer["message"])
    if a.json:
        print(json.dumps(answer))
    else:
        print(f"playing {answer['path']} ({answer['seconds']} s) through the audio extension player, style: {answer['style']}")
    return 0


def _save_profile(a, body):
    status, answer = _call("POST", f"{API}/voice/profiles", body, refusals=(400,))
    if status == 400:
        raise Fail(
            f"{answer['message']} - jupyterlab-dictation voice profile {a.profile_command} --help lists the options"
        )
    if a.json:
        print(json.dumps(answer))
    else:
        print(f"voice profile {a.name}: {_profile_line(answer)}")
    return 0


def cmd_voice_profile_add(a):
    return _save_profile(a, {"name": a.name, **_profile_body(a, {})})


def cmd_voice_profile_set(a):
    profiles = _call("GET", f"{API}/voice/profiles")[1]
    if a.name not in profiles:
        raise Fail(
            f"there is no voice profile {a.name!r} - the profiles are: {', '.join(profiles) or 'none'}; "
            "jupyterlab-dictation voice profile add NAME creates one"
        )
    return _save_profile(a, {"name": a.name, **_profile_body(a, profiles[a.name])})


def cmd_voice_profile_default(a):
    saved = _call("GET", f"{API}/voice/defaults")[1]
    body = {**saved, "default_profile": a.name}
    status, answer = _call("PUT", f"{API}/voice/defaults", body, refusals=(400, 409))
    if status == 400:
        raise Fail(f"{answer['message']} - jupyterlab-dictation voice profile list shows the profiles")
    if status == 409:
        raise Fail(f"{answer['message']} - give it a voice first: jupyterlab-dictation voice profile set --help")
    if a.json:
        print(json.dumps({"default_profile": a.name}))
    else:
        print(f"voice profile {a.name} is the default")
    return 0


def cmd_voice_profile_list(a):
    profiles = _call("GET", f"{API}/voice/profiles")[1]
    default = _call("GET", f"{API}/voice/defaults")[1].get("default_profile")
    if a.json:
        print(json.dumps({name: {**config, "default": name == default} for name, config in profiles.items()}))
    elif not profiles:
        print("no voice profiles")
    else:
        for name, config in profiles.items():
            print(f"{name}: {_profile_line(config, name == default)}")
    return 0


def cmd_voice_clip_upload(a):
    answer = _upload_clip(a.path)
    if a.json:
        print(json.dumps(answer))
        return 0
    print(f"clip {answer['clip_id']}: {answer['duration']} s")
    for candidate in answer["candidates"]:
        print(f"  candidate {candidate['index']}: {candidate['start']}-{candidate['end']} s")
    if not answer["candidates"]:
        print("  no candidate: no part of 4 to 10 s lies between pauses; use the whole clip with --full-ref")
    print(f"next: jupyterlab-dictation voice profile set NAME --clip-id {answer['clip_id']} --candidate N, or --full-ref")
    return 0


def cmd_voice_profile_delete(a):
    path = f"{API}/voice/profiles/{urllib.parse.quote(a.name, safe='')}"
    status = _call("DELETE", path, refusals=(404,))[0]
    if status == 404:
        raise Fail(f"there is no voice profile {a.name!r} - jupyterlab-dictation voice profile list shows them")
    if a.json:
        print(json.dumps({"deleted": a.name}))
    else:
        print(f"voice profile {a.name} deleted")
    return 0


def cmd_voice_profile_export(a):
    profiles = _call("GET", f"{API}/voice/profiles")[1]
    if a.name not in profiles:
        raise Fail(
            f"there is no voice profile {a.name!r} - the profiles are: {', '.join(profiles) or 'none'}; "
            "jupyterlab-dictation voice profile add NAME creates one"
        )
    config = {key: value for key, value in profiles[a.name].items() if key not in ("clip", "status")}
    clip = None
    if config.get("source") == "clone":
        status, clip = _call(
            "GET", f"{API}/voice/clips/{profiles[a.name]['clip']}/audio", timeout=600, refusals=(400, 404), binary=True
        )
        if status != 200:
            raise Fail(
                f"the clip of voice profile {a.name!r} is missing from the server - upload it again with "
                "jupyterlab-dictation voice clip upload PATH, then save the profile with its new clip id"
            )
    with zipfile.ZipFile(a.output, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("profile.json", json.dumps({"name": a.name, **config}, indent=2))
        if clip is not None:
            archive.writestr("clip", clip)
    print(f"voice profile {a.name} exported to {a.output}")
    return 0


def cmd_voice_profile_import(a):
    """Create the profile a zip carries: check the whole zip, upload its clip again, then save the profile with the
    new clip id; --force replaces a profile of the same name."""
    path = Path(a.path)
    if not path.is_file():
        raise Fail(f"{path} is not a file - pass the zip jupyterlab-dictation voice profile export wrote")
    hint = "write one with: jupyterlab-dictation voice profile export NAME --output FILE.zip"
    try:
        with zipfile.ZipFile(path) as archive:
            try:
                data = archive.read("profile.json")
            except KeyError:
                raise Fail(
                    f"{path} holds no profile.json at its root, so it is not a voice profile zip - {hint}"
                ) from None
            clip = archive.read("clip") if "clip" in archive.namelist() else None
    except (zipfile.BadZipFile, OSError):
        raise Fail(f"{path} is not a voice profile zip - {hint}") from None
    try:
        profile = json.loads(data)
    except ValueError:
        raise Fail(f"{path} has a profile.json that is not JSON, so it is not a voice profile zip - {hint}") from None
    if not isinstance(profile, dict) or not isinstance(profile.get("name"), str) or not profile["name"].strip():
        raise Fail(f"{path} has a profile.json with no name, so no profile can be created - {hint}")
    name = profile["name"]
    if profile.get("source") == "clone" and clip is None:
        raise Fail(f"{path} carries a cloned voice but no clip entry, so its voice cannot be recreated - {hint}")
    profiles = _call("GET", f"{API}/voice/profiles")[1]
    if name in profiles and not a.force:
        raise Fail(f"there is already a voice profile {name!r} - pass --force to replace it")
    body = dict(profile)
    if clip is not None:
        status, answer = _call("POST", f"{API}/voice/clips?name=clip", raw=clip, timeout=600, refusals=(400,))
        if status == 400:
            raise Fail(f"cannot use the clip of {path} as a voice clip: {answer['message']}")
        body["clip"] = answer["clip_id"]
    status, answer = _call("POST", f"{API}/voice/profiles", body, refusals=(400,))
    if status == 400:
        raise Fail(f"{answer['message']} - jupyterlab-dictation voice profile import --help lists the options")
    if a.json:
        print(json.dumps(answer))
    else:
        print(f"voice profile {name}: {_profile_line(answer)}")
    return 0


def _sub(sub, name, help_, description, epilog):
    return sub.add_parser(
        name, help=help_, description=description, epilog=epilog, formatter_class=argparse.RawDescriptionHelpFormatter
    )


def _parser():
    ids = [entry["id"] for entry in MODELS]
    languages = "; ".join(f"{', '.join(choices(entry))} with {entry['id']}" for entry in MODELS)
    parser = argparse.ArgumentParser(
        prog="jupyterlab-dictation",
        description="Dictation of the running JupyterLab from the command line: speech to text in the browser tab "
        "the user works in. Every command but transcribe talks to the lab's own Jupyter server; transcribe "
        "decodes a file, or standard input, and runs the model in this process.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=f"""environment:
  JUPYTER_SERVER_URL, JUPYTER_SERVER_ROOT  name the lab; every JupyterLab terminal sets both
  JUPYTERHUB_SERVICE_PREFIX, JUPYTER_PORT  name the lab when JUPYTER_SERVER_URL is not set
  With none set the CLI uses the one running server with a token, and refuses when there is
  none or more than one, listing them.
  JUPYTERHUB_API_TOKEN, JPY_API_TOKEN  the token under JupyterHub; else the server's own
  token, else JUPYTER_TOKEN. The token goes in a request header and is never printed

exit codes:
  0  done   1  refused or failed, with the next step on stderr   2  wrong arguments

examples:
  jupyterlab-dictation init                  # model, author, licence; downloads nothing
  jupyterlab-dictation init --accept-licence # after the user accepted the licence
  jupyterlab-dictation start
  jupyterlab-dictation stop
  jupyterlab-dictation transcribe talk.mp3   # writes talk.txt; no lab needed
  {RECIPE}   # standard input: prints the transcript""",
    )
    sub = parser.add_subparsers(dest="command", required=True, metavar="COMMAND")

    init = _sub(
        sub,
        "init",
        "print a model's licence; with --accept-licence download and self-test it",
        "Prints the model's name, author, licence and download size. Without --accept-licence it downloads "
        "nothing and exits 1. With it the lab's server downloads the model at its pinned revision - the size "
        "printed, which takes minutes; files already on disk are not fetched again - then loads it and "
        "transcribes a shipped sample. It prints a line per step and every 10 % of the download, then the "
        "self-test transcript. The lab uses the model from then on, without a restart. The licence is the "
        "user's to accept: ask the user before passing --accept-licence. Ctrl+C during the download stops it "
        "and deletes the files downloaded so far.",
        "examples:\n  jupyterlab-dictation init\n  jupyterlab-dictation init --accept-licence\n"
        f"  jupyterlab-dictation init --model {ids[0]} --accept-licence",
    )
    init.add_argument("--model", choices=ids, help="the model id; default: the model of the dictation settings")
    init.add_argument("--accept-licence", action="store_true", help="the user has accepted the model's licence")
    init.set_defaults(run=cmd_init)

    config = _sub(
        sub,
        "config",
        "print the dictation settings, or set one",
        "Without arguments prints each dictation setting of the running lab as KEY: VALUE, the value in JSON. "
        "With KEY VALUE it saves one through the lab's settings API, which refuses a key or a value the "
        "settings schema does not allow. A language the chosen model does not have is refused, and setting a "
        "model without the saved language also sets the language to the first one of that model. VALUE is read "
        "as JSON when it parses, else as a string. Open JupyterLab tabs take a new value after a reload of the "
        "page.\n\n"
        "keys:\n"
        f"  model         speech model id: {', '.join(ids)}\n"
        f"  language      the language spoken: {languages}\n"
        "  statusButton  true or false: the dictation button in the audio status section\n"
        "  punctuation   true or false: write the punctuation marks the model recognises in the speech\n"
        "  stopPlayback  true or false: stop all audio playback when dictation starts\n"
        "  retainWavs    true or false: keep generated speech WAVs under the lab contents root\n"
        "  retainHours   1 to 72: hours a kept speech WAV stays before the sweep deletes it\n"
        "  terminalFinishPhrases  a JSON list of the phrases that send the finishing key at the end of terminal "
        "dictation, such as '[\"please execute command\", \"run it\"]'; [] for none\n"
        "  terminalFinishPhrase  replaced by terminalFinishPhrases: a phrase saved here is moved into that list once "
        "and this key is left empty\n"
        "  terminalFinishKey      enter, shift+enter, ctrl+enter, cmd+enter, or a recorded key combination such as "
        "ctrl+j (the modifiers ctrl, alt, shift, cmd in that order, then the key, joined by +): the key sent after the "
        "finishing phrase; ctrl+c is refused because it stops the running command\n"
        "  terminalFinishEnabled  true or false: when off, the phrase is dictated as ordinary text\n"
        "  terminalFinishContinue  true or false: when on, dictation continues after the finishing phrase runs the command",
        "examples:\n  jupyterlab-dictation config\n  jupyterlab-dictation config statusButton false\n"
        f"  jupyterlab-dictation config model {ids[0]}\n"
        "  jupyterlab-dictation config terminalFinishPhrases '[\"please execute command\", \"run it\"]'",
    )
    config.add_argument("key", nargs="?", metavar="KEY", help="the setting to save")
    config.add_argument("value", nargs="?", metavar="VALUE", help="its new value")
    config.set_defaults(run=cmd_config)

    reset = _sub(
        sub,
        "reset",
        "delete a model's downloaded files and its self-test result",
        "Deletes the model's downloaded files and its self-test result on the lab's server, as Reset on the "
        "Transcription card does, and prints that no model files and no self-test result remain. Refused while a "
        "dictation runs with the model. Undone only by init, which downloads the model again: ask the user first.",
        f"examples:\n  jupyterlab-dictation reset\n  jupyterlab-dictation reset --model {ids[0]}",
    )
    reset.add_argument("--model", choices=ids, help="the model id; default: the model of the dictation settings")
    reset.set_defaults(run=cmd_reset)

    start = _sub(
        sub,
        "start",
        "start dictation in the JupyterLab tab that has the focus",
        "Makes the JupyterLab browser tab that has the focus start dictation, as its dictation button does: "
        "the text goes where that tab's focus is - a notebook cell, an editor, a terminal or a text field. A "
        "start typed in a JupyterLab terminal dictates into that terminal. Waits until the server listens and "
        f"prints listening, at most {WAIT} s; a tab that asks the user for microphone permission waits for the "
        "user. Exits 1 when no tab started dictation in that time, when the model has not passed its self-test "
        "(run init) or when dictation already runs.",
        "example:\n  jupyterlab-dictation start",
    )
    start.set_defaults(run=cmd_start)

    stop = _sub(
        sub,
        "stop",
        "stop the running dictation",
        "Stops the running dictation as a key press in its tab does: everything spoken before the stop is "
        f"written. Waits until the dictation has stopped and prints stopped, at most {WAIT} s. With no "
        "dictation running it prints no dictation runs and exits 0.",
        "example:\n  jupyterlab-dictation stop",
    )
    stop.set_defaults(run=cmd_stop)

    transcribe = _sub(
        sub,
        "transcribe",
        "write the transcript of an audio or video file, or of standard input, to text",
        "Decodes FILE with the chosen model in this process, no running lab needed. FILE - reads the audio "
        "or video from standard input: the transcript goes to standard output unless --output names a file. "
        "Any audio or video file ffmpeg reads works - mp3, mp4, m4a, ogg and the rest - resampled to the "
        "model's 16 kHz mono. A file writes its transcript as UTF-8 to a text file: the input path with .txt "
        "in place of its suffix, or --output. --model and --language override the dictation settings of a "
        "reachable lab; with no lab and no --model the command lists the models. The model must have passed "
        "its self-test (init), and an existing output file is refused without --force. Prints the written "
        "path, and nothing but the transcript on standard output for -.",
        f"examples:\n  jupyterlab-dictation transcribe talk.mp3\n"
        f"  {RECIPE}   # 10 s of microphone to the transcript on standard output\n"
        f"  jupyterlab-dictation transcribe talk.mp4 --model {ids[1]} --output talk.txt --force",
    )
    transcribe.add_argument("file", metavar="FILE", help="the audio or video file to transcribe, or - for standard input")
    transcribe.add_argument("--model", metavar="ID", help="a model id; default: the dictation settings")
    transcribe.add_argument("--language", metavar="CODE", help="the language spoken; default: the dictation settings")
    transcribe.add_argument(
        "--output", metavar="PATH", help="the text file to write; default: FILE with .txt, or standard output for -"
    )
    transcribe.add_argument("--force", action="store_true", help="overwrite PATH when it exists")
    transcribe.set_defaults(run=cmd_transcribe)

    models = _sub(
        sub,
        "models",
        "print the transcription and voice models and their state",
        "Prints each transcription model with downloaded, initialised and usable, then each voice group - "
        "VelvetVoice small (core), the LavaSR enhancer (enhancer) and the VoiceFixer reference enhancer "
        "(refenhancer) - with its files, state, size and usable, plus the onnxruntime version, the licence "
        "acceptance of each licensor and the enhancer flag. --json prints the answer of the status API as JSON.",
        "example:\n  jupyterlab-dictation models --json",
    )
    models.add_argument("--json", action="store_true", help="print the answer as JSON")
    models.set_defaults(run=cmd_models)

    voice = _sub(
        sub,
        "voice",
        "check, configure and use the voice generation models",
        "Checks the voice groups, downloads one after the user accepts its licence, speaks text through the "
        "audio extension's player, keeps named voice profiles and uploads the clips a cloned voice takes. Every "
        "command talks to the lab's server; --json prints machine-readable output.",
        "examples:\n  jupyterlab-dictation voice status --json\n"
        "  jupyterlab-dictation voice configure --model core --accept-licence\n"
        '  jupyterlab-dictation voice speak --profile chat-42 --text "Hello"',
    )
    voice_sub = voice.add_subparsers(dest="voice_command", required=True, metavar="COMMAND")

    voice_status = _sub(
        voice_sub,
        "status",
        "print the voice groups, the licences and the enhancer flag",
        "Prints the onnxruntime version, the VelvetVoice licence acceptance with the Apache-2.0 code licence "
        "and the CC-BY-4.0 weights licence, the VoiceFixer reference enhancer's own acceptance with the MIT "
        "code licence and the CC-BY-4.0 weights licence, the enhancer flag and each voice group's files, bytes, "
        "state and usable flag, with the downloaded bytes of a running download or the error of a failed one; "
        "the groups download at the same time. --json prints the voice section of the status API.",
        "example:\n  jupyterlab-dictation voice status --json",
    )
    voice_status.add_argument("--json", action="store_true", help="print the voice section as JSON")
    voice_status.set_defaults(run=cmd_voice_status)

    voice_configure = _sub(
        voice_sub,
        "configure",
        "download one voice model group after the user accepts its licence",
        "Prints the group's name, author, code licence, weights licence and download size. Without "
        "--accept-licence it downloads nothing while the licence is not accepted and exits 1. With it the "
        "lab's server downloads the group at its pinned revision, prints every 10 % and waits until its files "
        "are usable. Another group may download at the same time; a group already downloading is refused with "
        "exit 1. The enhancer is optional: Play needs it only while the enhancer flag is on. The reference "
        "enhancer (refenhancer) is optional too: a clip voice needs it only while --ref-enhance is on. Its "
        "licence - MIT code, CC-BY-4.0 weights, by Haohe Liu - is accepted apart from the VelvetVoice licence "
        "of core and enhancer.",
        "examples:\n  jupyterlab-dictation voice configure --model core\n"
        "  jupyterlab-dictation voice configure --model enhancer --accept-licence\n"
        "  jupyterlab-dictation voice configure --model refenhancer --accept-licence",
    )
    voice_configure.add_argument("--model", choices=list(GROUPS), required=True, help="the voice model group to download")
    voice_configure.add_argument(
        "--accept-licence", action="store_true", help="the user has accepted the group's CC-BY-4.0 weights licence"
    )
    voice_configure.add_argument("--json", action="store_true", help="print the final status as JSON")
    voice_configure.set_defaults(run=cmd_voice_configure)

    voice_speak = _sub(
        voice_sub,
        "speak",
        "speak text through the audio extension's player",
        "Generates the text in the named profile's voice and puts the WAV on the audio extension's player queue. "
        "Without --profile the server uses the default profile when one is set, else the saved "
        "defaults. An unconfigured profile is refused, naming what it lacks, and no other voice speaks in its "
        "place. --voice, --describe and --clip override the voice for this call only, as --speed, "
        "--pitch, --enhancer/--no-enhancer, --normalise/--no-normalise and --ref-enhance/--no-ref-enhance do, and "
        "change neither the profile nor the default; --clip uploads the audio file first. --style names the "
        "style the text is rephrased in: the hint given here, else the profile's stored hint, else neutral, at "
        "most 100 words; the style is metadata and never reaches the model, and the text spoken is whatever "
        "--text carries. A speak whose profile carries a style, given neither --style nor --keep-text, speaks "
        "nothing: it prints the style and asks for the text rephrased in it with --style, or --keep-text to speak "
        "the text unchanged. The core model must be configured, the enhancer too while the effective enhancer flag "
        "is on, and the reference enhancer with its licence accepted while a clip voice has --ref-enhance on.",
        'examples:\n  jupyterlab-dictation voice speak --profile chat-42 --text "Hello" --speed 1.1\n'
        '  jupyterlab-dictation voice speak --profile chat-42 --text "Hello" --pitch 0.9\n'
        '  jupyterlab-dictation voice speak --profile chat-42 --text "Hello" --style "warm and slow"',
    )
    voice_speak.add_argument("--text", required=True, metavar="TEXT", help="the text to speak")
    voice_speak.add_argument("--profile", metavar="NAME", help="the saved voice profile to speak in")
    spoken = voice_speak.add_mutually_exclusive_group()
    spoken.add_argument(
        "--voice",
        metavar="PRESET",
        choices=[preset["name"] for preset in PRESETS],
        help="a predefined voice, overriding the profile: %(choices)s",
    )
    spoken.add_argument("--describe", metavar="TEXT", help="a description of the voice, overriding the profile")
    spoken.add_argument("--clip", metavar="PATH", help="an audio file to clone the voice from; its bytes upload first")
    voice_speak.add_argument("--candidate", type=int, metavar="N", help="the numbered part of the clip; default 1")
    voice_speak.add_argument("--full", action="store_true", help="use the whole clip, slower")
    voice_speak.add_argument("--speed", type=float, metavar="FACTOR", help="speed factor, overriding the profile")
    voice_speak.add_argument(
        "--pitch", type=float, metavar="FACTOR", help="pitch factor, a frequency ratio, overriding the profile"
    )
    voice_speak.add_argument(
        "--enhancer",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="use the LavaSR enhancer at 48 kHz, or not at 24 kHz; overrides the profile",
    )
    voice_speak.add_argument(
        "--normalise",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="bring the speech to a consistent level, or not; overrides the profile",
    )
    voice_speak.add_argument(
        "--ref-enhance",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="clean a clip voice's reference with VoiceFixer before cloning, or not; overrides the profile",
    )
    voice_speak.add_argument(
        "--style", metavar="TEXT",
        help="the style the text is rephrased in, overriding the profile's stored hint; at most 100 words",
    )
    voice_speak.add_argument(
        "--keep-text", action="store_true", help="speak the text unchanged, not rephrased in the profile's style"
    )
    voice_speak.add_argument("--json", action="store_true", help="print the path, the length and the style as JSON")
    voice_speak.set_defaults(run=cmd_voice_speak)

    flow = (
        "flow:\n"
        "  jupyterlab-dictation voice profile add chat-42           # unconfigured: no voice yet\n"
        "  jupyterlab-dictation voice clip upload talk.mp3          # prints the clip id and its candidates\n"
        "  jupyterlab-dictation voice profile set chat-42 --clip-id ID --candidate 2   # ready\n"
        "  jupyterlab-dictation voice profile set chat-42 --full-ref   # the whole clip instead of a part\n"
        "  jupyterlab-dictation voice profile default chat-42\n"
        "  jupyterlab-dictation voice profile list                  # each ready or unconfigured, and the default\n"
        "  jupyterlab-dictation voice profile delete chat-42\n"
        "  jupyterlab-dictation voice profile add chat-7 --voice anna   # ready in one step"
    )
    profile = _sub(
        voice_sub,
        "profile",
        "add, set, mark the default of, list or delete a named voice profile",
        "A profile is a named voice saved on the server - a preset, a description, or an uploaded clip with "
        "one numbered candidate part or the whole clip (--full-ref) - with a speed, a pitch and the enhancer, "
        "normalisation and reference enhancement flags, and an optional style hint (--style, at most 100 "
        "words): the style the agent rephrases its speech in. A profile whose voice is complete is ready; one with no "
        "voice, or a clip with no part, is unconfigured: it cannot speak and cannot be made the default until "
        "set completes it. While any profile exists one is the default: the first one added, and after the "
        "default is deleted the next one in the list. Speak with --profile names a profile; different chats may "
        "use different profiles.",
        flow,
    )
    profile_sub = profile.add_subparsers(dest="profile_command", required=True, metavar="COMMAND")

    profile_add = _sub(
        profile_sub,
        "add",
        "create a named voice profile in one step",
        "Creates the named profile; a profile of the same name is replaced. With no voice option it is "
        "unconfigured: it cannot speak or be the default until voice profile set gives it a voice. --voice or "
        "--describe makes it ready; a clip - --clip-id ID of a clip voice clip upload printed, or --clip PATH, "
        "which uploads the file first - makes it ready with --candidate N or --full-ref. --ref-enhance cleans "
        "the clip with VoiceFixer before cloning. --style TEXT stores the style the agent rephrases the speech "
        "in, at most 100 words; voice speak uses the request's hint, else the profile's hint. A new profile takes "
        "speed 1.0 and pitch 1.0 with the enhancer and normalisation on. Prints the profile with its status, "
        "ready or unconfigured.",
        "examples:\n  jupyterlab-dictation voice profile add chat-42 --voice anna --no-enhancer\n"
        "  jupyterlab-dictation voice profile add chat-43 --clip-id ID --candidate 2",
    )
    profile_set = _sub(
        profile_sub,
        "set",
        "change the options given of a named voice profile and keep the rest",
        "Reads the saved profile, changes only the options given and saves it; every other field keeps its "
        "saved value. A voice option - --voice, --describe, --clip-id or --clip - replaces the saved voice; "
        "--candidate N or --full-ref replaces the part of the saved clip. --style TEXT replaces the saved style "
        "hint, at most 100 words; an empty TEXT clears it. A candidate the clip does not list, an "
        "unknown clip id and an unknown NAME are refused; the refusal of a NAME lists the profile names. Prints "
        "the profile with its status, ready or unconfigured.",
        "examples:\n  jupyterlab-dictation voice profile set chat-42 --clip-id ID --candidate 2\n"
        "  jupyterlab-dictation voice profile set chat-42 --full-ref\n"
        "  jupyterlab-dictation voice profile set chat-42 --speed 1.2 --no-enhancer\n"
        "  jupyterlab-dictation voice profile set chat-42 --pitch 0.85   # a lower voice, the same length",
    )
    for command in (profile_add, profile_set):
        command.add_argument("name", metavar="NAME", help="the profile name, such as a chat id")
        kind = command.add_mutually_exclusive_group()
        kind.add_argument(
            "--voice",
            metavar="PRESET",
            choices=[preset["name"] for preset in PRESETS],
            help="a predefined voice: %(choices)s",
        )
        kind.add_argument("--describe", metavar="TEXT", help="a description of the voice to match")
        kind.add_argument("--clip-id", metavar="ID", help="the id of a clip, as voice clip upload prints it")
        kind.add_argument("--clip", metavar="PATH", help="an audio file to clone the voice from; it uploads first")
        part = command.add_mutually_exclusive_group()
        part.add_argument(
            "--candidate", type=int, metavar="N", help="the numbered part of the clip, as voice clip upload lists them"
        )
        part.add_argument(
            "--full-ref", "--full", dest="full", action="store_true",
            help="use the whole clip as the reference, with no candidate part; slower",
        )
        command.add_argument("--speed", type=float, metavar="FACTOR", help="speed factor; a new profile takes 1.0")
        command.add_argument(
            "--pitch", type=float, metavar="FACTOR",
            help="pitch factor, the frequency ratio of the voice with its length kept; a new profile takes 1.0, "
            "which changes nothing",
        )
        command.add_argument(
            "--enhancer",
            action=argparse.BooleanOptionalAction,
            default=None,
            help="use the LavaSR enhancer; a new profile has it on",
        )
        command.add_argument(
            "--normalise",
            action=argparse.BooleanOptionalAction,
            default=None,
            help="bring the speech to a consistent level; a new profile has it on",
        )
        command.add_argument(
            "--ref-enhance",
            action=argparse.BooleanOptionalAction,
            default=None,
            help="clean a clip voice's reference with VoiceFixer before cloning; a new profile has it off",
        )
        command.add_argument(
            "--style", metavar="TEXT",
            help="the style the agent rephrases the speech in; at most 100 words; a new profile has none",
        )
        command.add_argument("--json", action="store_true", help="print the saved profile with its status as JSON")
    profile_add.set_defaults(run=cmd_voice_profile_add)
    profile_set.set_defaults(run=cmd_voice_profile_set)

    profile_default = _sub(
        profile_sub,
        "default",
        "make a named voice profile the default",
        "Makes NAME the default profile: voice speak without --profile uses it, and the Voice generation card "
        "marks its row. An unknown NAME and an unconfigured one are refused. While any profile exists one is "
        "the default, so the default can be moved but not cleared.",
        "example:\n  jupyterlab-dictation voice profile default chat-42",
    )
    profile_default.add_argument("name", metavar="NAME", help="the profile to make the default")
    profile_default.add_argument("--json", action="store_true", help='print {"default_profile": NAME} as JSON')
    profile_default.set_defaults(run=cmd_voice_profile_default)

    profile_list = _sub(
        profile_sub,
        "list",
        "print the named voice profiles with their status and the default",
        "Prints each named profile as NAME: STATUS - JSON, where STATUS is ready or unconfigured and the "
        "default profile carries default after its status; no voice profiles when there are none. --json prints "
        "the map of names to profiles, each with its status and default true or false.",
        "example:\n  jupyterlab-dictation voice profile list --json",
    )
    profile_list.add_argument("--json", action="store_true", help="print the profiles as JSON")
    profile_list.set_defaults(run=cmd_voice_profile_list)

    profile_delete = _sub(
        profile_sub,
        "delete",
        "delete a named voice profile",
        "Deletes the named profile; a name the server does not hold is refused with the next step. Deleting the "
        "default makes the next profile in the list the default, or the previous one when it was last. A speak "
        "already running is not affected.",
        "example:\n  jupyterlab-dictation voice profile delete chat-42",
    )
    profile_delete.add_argument("name", metavar="NAME", help="the profile name to delete")
    profile_delete.add_argument("--json", action="store_true", help='print {"deleted": NAME} as JSON')
    profile_delete.set_defaults(run=cmd_voice_profile_delete)

    profile_export = _sub(
        profile_sub,
        "export",
        "export a named voice profile as a zip",
        "Writes FILE - one zip - holding the profile's saved settings as profile.json and, for a cloned "
        "voice, its original clip bytes as clip; a preset or described profile exports without a clip. Keep "
        "the zip as a backup or move it to another machine. An unknown NAME is refused.",
        "example:\n  jupyterlab-dictation voice profile export chat-42 --output chat-42.zip",
    )
    profile_export.add_argument("name", metavar="NAME", help="the profile name to export")
    profile_export.add_argument("--output", required=True, metavar="FILE", help="the zip file to write")
    profile_export.set_defaults(run=cmd_voice_profile_export)

    profile_import = _sub(
        profile_sub,
        "import",
        "create a named voice profile from a zip",
        "Creates the profile the zip carries, as voice profile export wrote it: profile.json holds the name and "
        "the saved settings, and a cloned voice's original clip bytes travel in an entry named clip, which the "
        "import uploads again so the profile points at the new clip; a preset or described profile needs "
        "profile.json alone. An existing name is refused unless --force replaces it. A file that is not a zip, a "
        "zip without profile.json, a profile.json that is not JSON or holds no name, and a cloned voice with no "
        "clip entry are all refused before any request.",
        "examples:\n  jupyterlab-dictation voice profile import chat-42.zip --force\n"
        "  jupyterlab-dictation voice profile import chat-42.zip --json",
    )
    profile_import.add_argument("path", metavar="FILE.zip", help="the zip voice profile export wrote")
    profile_import.add_argument(
        "--force", action="store_true", help="replace a profile the server already holds under the same name"
    )
    profile_import.add_argument("--json", action="store_true", help="print the created profile with its status as JSON")
    profile_import.set_defaults(run=cmd_voice_profile_import)

    clip = _sub(
        voice_sub,
        "clip",
        "upload an audio clip for a cloned voice",
        "Uploads an audio clip to the lab's server for a cloned voice. upload prints the clip id and its "
        "numbered candidates - the parts of 4 to 10 s between pauses - with their start and end seconds. A "
        "profile takes the clip with voice profile set NAME --clip-id ID and one part with --candidate N, or the "
        "whole clip with --full-ref; until then it is unconfigured, and then ready.",
        "examples:\n  jupyterlab-dictation voice clip upload talk.mp3\n"
        "  jupyterlab-dictation voice profile set chat-42 --clip-id ID --candidate 2\n"
        "  jupyterlab-dictation voice profile set chat-42 --clip-id ID --full-ref",
    )
    clip_sub = clip.add_subparsers(dest="clip_command", required=True, metavar="COMMAND")
    clip_upload = _sub(
        clip_sub,
        "upload",
        "upload an audio file and print its clip id and candidates",
        "Uploads PATH - any audio file ffmpeg reads, such as mp3, m4a or wav - and prints the clip id, its "
        "length and each numbered candidate with its start and end seconds. The server keeps the clip while a "
        "profile names it; an upload no profile takes is removed at a server start an hour or more later. "
        "--json prints the "
        "same as JSON.",
        "example:\n  jupyterlab-dictation voice clip upload talk.mp3 --json",
    )
    clip_upload.add_argument("path", metavar="PATH", help="the audio file to upload")
    clip_upload.add_argument("--json", action="store_true", help="print the clip id, duration and candidates as JSON")
    clip_upload.set_defaults(run=cmd_voice_clip_upload)
    return parser


def main(argv=None):
    parser = _parser()
    a = parser.parse_args(argv)
    if a.command == "config" and a.key is not None and a.value is None:
        parser.error("config takes KEY VALUE, or nothing")
    try:
        if getattr(a, "style", None) is not None:
            a.style = _style(a.style)
        return a.run(a)
    except Fail as error:
        sys.stdout.flush()  # what the command printed comes before the refusal
        print(f"jupyterlab-dictation: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

"""jupyterlab-dictation: initialise, configure, reset, start, stop and transcribe dictation.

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
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import av
from tornado.httpclient import HTTPRequest
from tornado.websocket import websocket_connect

from .models import MODELS, choices
from .routes import WAIT
from .transcriber import initialised, listen, model_for

API = "jupyterlab-dictation-extension"
SETTINGS = "lab/api/settings/@stellarshenson/jupyterlab-dictation-extension:plugin"

# Requests to the local server bypass any proxy: urlopen follows http_proxy even for 127.0.0.1, and would hand
# the proxy the token.
_LOOPBACK = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class Fail(Exception):
    """A refusal: main prints the message, which names the next step, on stderr and exits 1."""


def _server_list():
    """Every running server's record; `jupyter server list` walks a folder, so the order means nothing."""
    try:
        out = subprocess.run(["jupyter", "server", "list", "--json"], capture_output=True, text=True, timeout=5)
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


def _call(method, path, body=None, timeout=10, refusals=()):
    """(HTTP status, parsed answer) of one request to the lab's server; a refusal in refusals answers
    {"message": ...}, any other error answer fails."""
    base, token = _server()
    request = urllib.request.Request(
        f"{base}/{path}", method=method, data=None if body is None else json.dumps(body).encode()
    )
    if token:
        request.add_header("Authorization", f"token {token}")
    try:
        with _LOOPBACK.open(request, timeout=timeout) as response:
            data = response.read()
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
        reason = getattr(error, "reason", error)
        raise Fail(f"cannot reach the Jupyter server at {base}: {reason} - is JupyterLab running?") from None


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
    )
    socket = await websocket_connect(request)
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
    status, answer = _call("POST", f"{API}/dictation/start", {}, WAIT + 10, refusals=(409, 500, 504))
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
    status = _call("POST", f"{API}/dictation/stop", {}, WAIT + 10, refusals=(409, 504))[0]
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
            "no --model given and no running JupyterLab to read the chosen model from - "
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
        "  statusButton  true or false: the dictation button in the audio status section",
        "examples:\n  jupyterlab-dictation config\n  jupyterlab-dictation config statusButton false\n"
        f"  jupyterlab-dictation config model {ids[0]}",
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
    return parser


def main(argv=None):
    parser = _parser()
    a = parser.parse_args(argv)
    if a.command == "config" and a.key is not None and a.value is None:
        parser.error("config takes KEY VALUE, or nothing")
    try:
        return a.run(a)
    except Fail as error:
        sys.stdout.flush()  # what the command printed comes before the refusal
        print(f"jupyterlab-dictation: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

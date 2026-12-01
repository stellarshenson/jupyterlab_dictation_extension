"""The dictation server API under <base_url>jupyterlab-dictation-extension/.

GET models answers with the model list of models.py, each entry with "initialised": true once
the model has passed its self-test, "downloaded": true while every file of it is on disk and
"running": true while a dictation runs with it. Its "languages" are the values the language
setting takes with the model (choices() in models.py).

DELETE models/<id> deletes the downloaded files and the self-test pass of that model of the list
and answers 204; an id the list does not hold gets 404.

POST dictation/start and dictation/stop, which the command line sends (cli.py), tell the open
browser tabs through the server's event bus (EVENT): the tab whose document has the focus starts
dictation, the tab that runs it stops it. A start answers {"state": "listening"} once a dictation
listens; 409 while one runs, 504 when none listens within WAIT seconds, 500 with the error of a
dictation that stopped first. A stop answers {"state": "stopped"} once the dictation stopped, its
remaining text sent; 409 when none runs, which still reaches a tab whose start has not reached the
server yet, 504 when it has not stopped within WAIT seconds.

The websocket at stream takes four messages from the browser:
- {"type": "start", "model": id, "language": code, "punctuation": bool} starts dictation with a model
  of the list and one of its languages, which include auto when the model detects the language;
  punctuation false drops the marks the model wrote, not the spoken ones, and is true when absent
- {"type": "stop"} stops it
- {"type": "init", "model": id} downloads, loads and self-tests the model;
  the browser sends it only after the user accepted the model's licence
- {"type": "cancel"} stops the download of the running init and deletes the files of that
  model revision downloaded so far; a socket that closes while its init runs cancels it the same way

The server answers a start with {"type": "status", "state": "loading" | "listening" |
"stopped"}, {"type": "text", "text": ...}, {"type": "draft", "text": ...}, {"type": "level",
"level": ...} and {"type": "error", "message": ...}. A text frame holds final text, which the
browser writes. A draft frame holds every word after the last final text; the browser shows it in
grey in place of the draft before it and never writes it, and an empty text removes it. A level
frame comes with each 100 ms of audio read: the voice level from 0, at the speech gate (-40 dBFS)
and under it, to 1 at full scale, on a decibel scale. A start for a
model that has not passed initialisation gets an error with "code": "uninitialised". Every start
ends with status stopped; after a stop the server sends the remaining text first.

It answers an init with {"type": "step", "step": "download" | "load" | "selftest", "state":
"running" | "done" | "failed"}, with "reason" when failed and the self-test transcript as "text"
when the self-test is done, and {"type": "progress", "done": bytes, "total": bytes} while the
files download. A failed step ends the init; a cancel fails the download step with reason
"cancelled". An init naming a model the server does not list gets an error. A start or init
while another runs on the socket is ignored.
"""

import asyncio
import json
import math
import threading
from asyncio.subprocess import PIPE

import tornado
from jupyter_server.auth.decorator import ws_authenticated
from jupyter_server.base.handlers import APIHandler, JupyterHandler
from jupyter_server.base.websocket import WebSocketMixin
from jupyter_server.utils import url_path_join
from tornado.websocket import WebSocketClosedError, WebSocketHandler

from .models import MODELS, choices
from .transcriber import GATE, PAREC, downloaded, initialised, listen, model_for, reset

# The event that tells the open tabs to start or stop dictation; src/index.ts names it too.
EVENT = "https://github.com/stellarshenson/jupyterlab_dictation_extension/events/dictation"
SCHEMA = {
    "$id": EVENT,
    "version": "1",
    "title": "Dictation start or stop",
    "description": "A start or a stop from the command line for the open JupyterLab tabs",
    "type": "object",
    "properties": {"action": {"title": "action", "enum": ["start", "stop"]}},
    "required": ["action"],
}
# Seconds a start waits for a dictation to listen, and a stop for it to stop: the tab asks for the
# model list, turns on the microphone and opens the socket, and the server loads the model
WAIT = 30


class ModelsHandler(APIHandler):
    """The model list, with each model's initialisation, whether its files are on disk and whether a dictation runs
    with it."""

    def initialize(self, running):
        self._running = running

    @tornado.web.authenticated
    def get(self):
        self.finish(json.dumps([
            {
                **entry,
                "languages": choices(entry),
                "initialised": initialised(entry),
                "downloaded": downloaded(entry),
                "running": entry["id"] in self._running.values(),
            }
            for entry in MODELS
        ]))


class ModelHandler(APIHandler):
    """One model of the list, named by its id."""

    def initialize(self, models):
        self._models = models  # model id to Model, the sockets' own

    @tornado.web.authenticated
    def delete(self, model):
        entry = next((entry for entry in MODELS if entry["id"] == model), None)
        if entry is None:  # the id only ever selects a list entry; it is never part of a path
            raise tornado.web.HTTPError(404, f"Unknown speech model {model!r}")
        self._models.pop(model, None)  # the loaded model goes too, so the next init loads it again
        reset(entry)
        self.set_status(204)
        self.finish()


class DictationHandler(APIHandler):
    """Starts or stops dictation in the browser for the command line; the module docstring has the answers."""

    def initialize(self, running, waits):
        self._running = running
        self._waits = waits

    @tornado.web.authenticated
    async def post(self, action):
        if action == "start" and self._running:
            raise tornado.web.HTTPError(409, "Dictation already runs")
        frames = asyncio.Queue()  # every frame the sockets send from now
        self._waits.add(frames)
        try:
            self.event_logger.emit(schema_id=EVENT, data={"action": action})
            if action == "stop" and not self._running:
                raise tornado.web.HTTPError(409, "No dictation runs")
            ends = ("listening", "stopped") if action == "start" else ("stopped",)
            error = None
            async with asyncio.timeout(WAIT):
                while (frame := await frames.get()).get("state") not in ends:
                    error = frame.get("message", error)
        except TimeoutError:
            done = "listened" if action == "start" else "stopped"
            raise tornado.web.HTTPError(504, f"No dictation {done} within {WAIT} s") from None
        finally:
            self._waits.discard(frames)
        if frame["state"] != ends[0]:
            raise tornado.web.HTTPError(500, error or "Dictation stopped before it listened")
        self.finish(json.dumps({"state": frame["state"]}))


class StreamHandler(WebSocketMixin, WebSocketHandler, JupyterHandler):
    """Runs parec while dictation runs and sends the text of what it hears."""

    def initialize(self, models, running, waits):
        self._models = models  # model id to Model, shared by every socket
        self._running = running  # socket to the id of the model its dictation runs with, shared
        self._waits = waits  # the frame queues of the waiting DictationHandler requests, shared
        self._session = None  # the task of the running dictation or init
        self._cancel = threading.Event()  # set by a cancel; each start or init gets a new one
        self._parec = None
        self._stopping = False

    def set_default_headers(self):
        """Undo JupyterHandler's default headers, which are meaningless for websockets."""

    @ws_authenticated
    async def get(self, *args, **kwargs):
        return await super().get(*args, **kwargs)

    def on_message(self, message):
        message = json.loads(message)
        kind = message.get("type")
        if kind in ("start", "init") and self._session is None:
            self._stopping = False
            self._cancel = threading.Event()
            work = self._dictate if kind == "start" else self._initialise
            self._session = asyncio.ensure_future(work(message))
        elif kind == "stop":
            self._stop()
        elif kind == "cancel":
            self._cancel.set()

    def on_close(self):
        self._stop()
        self._cancel.set()  # nobody reads the init: its download stops and releases the model's lock

    def _stop(self):
        self._stopping = True
        if self._parec is not None and self._parec.returncode is None:
            self._parec.terminate()  # its output ends, so listen transcribes the rest and returns

    def _model(self, message):
        """The model the browser names; it must be one the server lists."""
        entry = next((entry for entry in MODELS if entry["id"] == message.get("model")), None)
        if entry is None:
            raise ValueError(f"Unknown speech model {message.get('model')!r}")
        if entry["id"] not in self._models:
            self._models[entry["id"]] = model_for(entry)
        return self._models[entry["id"]]

    async def _initialise(self, message):
        try:
            await self._model(message).initialise(self._send, self._cancel)
        except ValueError as error:
            self._send({"type": "error", "message": str(error)})
        finally:
            self._session = None

    async def _dictate(self, message):
        try:
            model = self._model(message)
            language = message.get("language")
            if language not in choices(model.entry):
                takes = ", ".join(choices(model.entry))
                raise ValueError(f"Unsupported language {language!r}; {model.entry['name']} takes {takes}")
            self._running[self] = model.entry["id"]
            if not initialised(model.entry):
                self._send({
                    "type": "error",
                    "code": "uninitialised",
                    "message": f"{model.entry['name']} has not passed initialisation",
                })
                return
            if model.sessions is None:
                self._status("loading")
            await model.load()
            if self._stopping:  # stopped while the model loaded
                return
            self._parec = await asyncio.create_subprocess_exec(*PAREC, stdout=PIPE, stderr=PIPE)
            if self._stopping:  # stopped while parec started
                self._parec.terminate()
            self._status("listening")
            language = None if language == "auto" else language  # auto gives the model no language
            punctuation = message.get("punctuation", True)
            await listen(self._parec.stdout, model, self._text, self._draft, language, self._level, punctuation)
            if await self._parec.wait() and not self._stopping:
                error = (await self._parec.stderr.read()).decode().strip()
                raise RuntimeError(error or f"parec ended with code {self._parec.returncode}")
        except Exception as error:
            self._send({"type": "error", "message": str(error)})
        finally:
            if self._parec is not None:
                if self._parec.returncode is None:
                    self._parec.terminate()
                await self._parec.wait()
            self._parec = self._session = None
            self._running.pop(self, None)
            self._status("stopped")

    def _status(self, state):
        self._send({"type": "status", "state": state})

    def _text(self, text):
        self._send({"type": "text", "text": text})

    def _draft(self, text):
        """Sends the words after the last final text; an empty text removes the draft shown."""
        self._send({"type": "draft", "text": text})

    def _level(self, rms):
        """Sends the voice level of a chunk: 0 at the speech gate and under it, 1 at full scale."""
        self._send({"type": "level", "level": round(math.log(max(rms, GATE) / GATE) / math.log(1 / GATE), 2)})

    def _send(self, frame):
        for frames in self._waits:
            frames.put_nowait(frame)
        try:
            self.write_message(json.dumps(frame))
        except WebSocketClosedError:
            pass  # the browser has gone; nobody reads the frame


def setup_route_handlers(web_app):
    base = url_path_join(web_app.settings["base_url"], "jupyterlab-dictation-extension")
    web_app.settings["event_logger"].register_event_schema(SCHEMA)
    models = {}
    running = {}
    waits = set()
    web_app.add_handlers(".*$", [
        (url_path_join(base, "stream"), StreamHandler, {"models": models, "running": running, "waits": waits}),
        (url_path_join(base, "models"), ModelsHandler, {"running": running}),
        (url_path_join(base, "models", "([^/]+)"), ModelHandler, {"models": models}),
        (url_path_join(base, "dictation", "(start|stop)"), DictationHandler, {"running": running, "waits": waits}),
    ])

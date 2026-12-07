"""The voice runtime: the published ONNX package's files in the user's cache.

A download runs in a background thread, so the API answers at once and the card polls status().
No download starts before the user accepts the licence, and the acceptance is stored with the
time it was given. Each file downloads to a .part file and is size-checked before it is renamed.
"""

import json
import shutil
import threading
import urllib.request
from datetime import datetime, timezone

import onnxruntime

from . import CACHE, DEFAULTS, GROUPS, STATE, data_dir


class LicenceNotAccepted(Exception):
    """The weights licence is not accepted, so no download starts."""


class AlreadyRunning(Exception):
    """A configure job runs already."""


_lock = threading.RLock()
_job = {"state": "idle", "model": None, "step": "", "done": 0, "total": 0, "error": None}


def _state_path():
    return data_dir() / STATE


def _state():
    try:
        return json.loads(_state_path().read_text("utf-8"))
    except FileNotFoundError:
        return {}


def _write_state(state):
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    part.write_text(json.dumps(state, indent=2), "utf-8")
    part.replace(path)


def _keys(model):
    """The state keys of a group's acceptance: core and enhancer share VelvetVoice's, the refenhancer has its own."""
    prefix = "refenhancer_" if model == "refenhancer" else ""
    return f"{prefix}licence_accepted", f"{prefix}accepted_at"


def accept_licence(model="core"):
    """Record that the user accepted the group's licence, with the time they did."""
    flag, when = _keys(model)
    state = _state()
    if not state.get(flag):
        state[flag] = True
        state[when] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        _write_state(state)
    return state


def _folder(model):
    """The cache folder of one model at its pinned revision."""
    return CACHE / model["id"] / model["revision"]


def _bytes(model):
    """The model's bytes already on disk."""
    folder = _folder(model)
    return sum(size for name, size in model["files"].items() if (folder / name).is_file())


def _group_status(name, model):
    """One model's files, bytes and state; only a complete set is usable."""
    folder = _folder(model)
    ready = sum(1 for file in model["files"] if (folder / file).is_file())
    count = len(model["files"])
    with _lock:
        job_state = _job["state"] if _job["model"] == name else "idle"
    if job_state == "running":
        state = "running"
    elif job_state == "failed":
        state = "failed"
    elif ready == count:
        state = "ready"
    elif ready:
        state = "partial"
    else:
        state = "absent"
    return {
        "files": ready,
        "count": count,
        "bytes": _bytes(model),
        "total": model["size"],
        "state": state,
        "usable": ready == count,
    }


def _flag_default(name):
    """A saved voice flag; an unsaved or unreadable defaults file means on."""
    try:
        return bool(json.loads((data_dir() / DEFAULTS).read_text("utf-8")).get(name, True))
    except (FileNotFoundError, ValueError):
        return True


def status():
    """The download job and the model groups, with the runtime and each licensor's acceptance reported separately."""
    state = _state()
    with _lock:
        job = dict(_job)
    groups = {name: _group_status(name, model) for name, model in GROUPS.items()}
    return {
        **job,
        **groups,
        "onnxruntime": onnxruntime.__version__,
        "licence_accepted": bool(state.get("licence_accepted")),
        "accepted_at": state.get("accepted_at"),
        "refenhancer_licence_accepted": bool(state.get("refenhancer_licence_accepted")),
        "refenhancer_accepted_at": state.get("refenhancer_accepted_at"),
        "enhance": _flag_default("enhance"),
        "normalise": _flag_default("normalise"),
        "usable": groups["core"]["usable"],
    }


def _update(**fields):
    with _lock:
        _job.update(fields)


def configure(model, accept=False):
    """Download one model group after the caller states acceptance.

    Accepting is explicit: accept must be exactly True, never a truthy value, while an
    acceptance stored by an earlier call stands. The refenhancer's acceptance is its own: it never
    accepts the VelvetVoice licence, nor the reverse. Raises LicenceNotAccepted before acceptance,
    ValueError for an unknown model, and AlreadyRunning while a job runs.
    """
    with _lock:
        if model not in GROUPS:
            raise ValueError(f"unknown voice model {model!r}")
        entry = GROUPS[model]
        if accept is True:
            accept_licence(model)
        if not _state().get(_keys(model)[0]):
            raise LicenceNotAccepted(f"accept the {entry['weights_licence']} weights licence of {entry['name']} first")
        if _job["state"] == "running":
            raise AlreadyRunning("a voice configure job runs already")
        if _group_status(model, entry)["usable"]:
            return status()
        _job.update(
            state="running",
            model=model,
            step=model,
            done=_bytes(entry),
            total=entry["size"],
            error=None,
        )
    threading.Thread(target=_install, args=(model,), daemon=True).start()
    return status()


def reset(model):
    """Delete one group's downloaded files, partial ones too; its licence acceptance stays.

    Raises ValueError for an unknown model and AlreadyRunning while a download runs.
    """
    with _lock:
        if model not in GROUPS:
            raise ValueError(f"unknown voice model {model!r}")
        if _job["state"] == "running":
            raise AlreadyRunning("a voice download runs; reset the model after it ends")
        shutil.rmtree(_folder(GROUPS[model]), ignore_errors=True)


def _install(model):
    """The thread: download one group's files; any error fails the job."""
    entry = GROUPS[model]
    try:
        _update(step=model, done=_bytes(entry), total=entry["size"])
        _download(entry, lambda done: _update(done=done, total=entry["size"]))
        _update(state="idle", model=None, step="", done=entry["size"], total=entry["size"], error=None)
    except Exception as error:  # the thread has no caller to raise to; status reports the error
        _update(state="failed", error=str(error))


def _download(model, progress):
    """Fetch each file at the pinned revision into the cache folder, a .part file until it is whole."""
    folder = _folder(model)
    done = _bytes(model)
    for name, size in model["files"].items():
        target = folder / name
        if target.is_file():
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(target.name + ".part")
        url = f"https://huggingface.co/{model['repo']}/resolve/{model['revision']}/{name}"
        start = done
        with urllib.request.urlopen(url, timeout=60) as response, open(part, "wb") as out:
            while chunk := response.read(1 << 20):
                out.write(chunk)
                done += len(chunk)
                progress(done)
        if done - start != size:
            raise OSError(f"{name}: {done - start} of {size} bytes arrived")
        part.replace(target)

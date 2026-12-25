"""Server configuration for integration tests.

!! Never use this configuration in production because it
opens the server to the world and provide access to JupyterLab
JavaScript objects through the global window variable.
"""
import os
import re
import time
from pathlib import Path
from tempfile import mkdtemp

from jupyterlab.galata import configure_jupyter_server

from jupyterlab_dictation_extension import routes, transcriber

configure_jupyter_server(c)

# A deleted path is removed, not sent to the platform trash. The server root is under /tmp
# on this machine's overlay filesystem, where send2trash targets /.Trash-1000, which the
# lab user cannot create: galata's per-test folder then survives every test.
c.FileContentsManager.delete_to_trash = False

# configure_jupyter_server moves the workspaces and the server root, not the user settings;
# without this a settings write to the test server lands in ~/.jupyter/lab/user-settings
c.LabApp.user_settings_dir = mkdtemp(prefix="galata-settings-")

# The dictation server extension removes, at start, every voice clip no profile names; without
# this the test server reads ~/.local/share/jupyter and removes the developer's own unsaved clips
os.environ["JUPYTERLAB_DICTATION_VOICE_DIR"] = mkdtemp(prefix="galata-voice-")

# `or`, not a get() default: JavaScript's `||` reads "" as absent and falls back, so an
# exported-but-empty JUPYTER_TEST_PORT must fall back here too (playwright.config.js)
c.ServerApp.port = int(os.environ.get("JUPYTER_TEST_PORT") or "8888")

# The GalaxaHub message-of-the-day extension, where installed, opens its own tab at lab
# start. Galata waits for the Launcher tab to be active, so every test would time out in
# page.goto(). Ignored where the extension is not installed.
c.GalaxaHubMotd.open_on_start = False

# The specs stub the microphone commands of jupyterlab_audio_extension (tests/fixtures.ts), so
# its frontend plugin stays off where it is installed; where it is not, this changes nothing.
# statusbar.spec.ts needs that plugin's real status pill: it names in the cookie galata-disabled
# the one extension to turn off instead, or none with an empty value.
def _disabled_extensions(handler, page_config):
    disabled = handler.get_cookie("galata-disabled", "@stellarshenson/jupyterlab-audio-extension")
    if disabled:
        page_config["disabledExtensions"] = [*page_config.get("disabledExtensions", []), disabled]
    return page_config


c.ServerApp.tornado_settings = {"page_config_hook": _disabled_extensions}

# Its server half stays off too: at load it opens the live FIFOs in /run/voice, and a second
# reader on speaker.fifo would take audio from the developer's own lab during the run.
c.ServerApp.jpserver_extensions = {"jupyterlab_audio_extension": False}

# load.spec.ts alone reaches the dictation socket of this server (tests/fixtures.ts answers it in the page for every
# other spec). There the real Model loads and renews with stand-ins below it, since CI has neither the model files nor
# a microphone: parec is 3 s of noise, and a model counts as unused after 10 s (IDLE in load.spec.ts).
transcriber.IDLE = 10
routes.PAREC = ["sh", "-c", "head -c 96000 /dev/urandom; exec sleep 60"]


def _resident():
    """The memory of this process in RAM, in MB."""
    return int(re.search(r"VmRSS:\s+(\d+)", Path("/proc/self/status").read_text())[1]) // 1024


class _Model(transcriber.Model):
    """Holds 200 MB while loaded; its words tell whether the load found the memory of the load before given back."""

    full = 0  # the memory of the process after the load before

    def __init__(self, entry):
        # an absolute revision takes the place of the cache folder, where the developer's own models are
        super().__init__({**entry, "revision": mkdtemp(prefix="galata-model-")})
        (transcriber.folder(self.entry) / "passed").touch()

    def _load(self):
        words = "memory returned" if self.full - _resident() > 100 else "nothing returned"
        time.sleep(2)  # as long as a real load, so that its notification shows
        blocks = [os.urandom(2000) for _ in range(100_000)]
        self.used = os.urandom(2000)  # above the blocks, so that freeing them alone gives nothing back
        self.full = _resident()
        return words, blocks

    def _decode(self, audio):
        return [(f"▁{word}", 0) for word in self.sessions[0].split()]


routes.model_for = _Model

# Uncomment to set server log level to debug level
# c.ServerApp.log_level = "DEBUG"

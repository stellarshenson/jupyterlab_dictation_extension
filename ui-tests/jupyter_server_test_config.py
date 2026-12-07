"""Server configuration for integration tests.

!! Never use this configuration in production because it
opens the server to the world and provide access to JupyterLab
JavaScript objects through the global window variable.
"""
import os
from tempfile import mkdtemp

from jupyterlab.galata import configure_jupyter_server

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

# Uncomment to set server log level to debug level
# c.ServerApp.log_level = "DEBUG"

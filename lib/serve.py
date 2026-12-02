"""Run the audited checkout locally so the web and a11y steps can test it.

A target with `web.serve` in targets.json (and no `web.urls`) is started from
a copy of its checkout, tested at http://127.0.0.1:<port>, and stopped when the
audit ends. Kinds:

- `wordpress`: WordPress Playground CLI (pinned in tools/playground) with the
  plugin, theme or wp-content folder at `dir` auto-mounted and activated. No
  database or Docker; WordPress runs on SQLite in PHP.wasm.
- `php`: PHP's built-in server on the web root at `dir`.
- `command`: any command that serves the app, with `{port}` in it, e.g.
  `npm run preview -- --port {port} --strictPort`.

`setup` (optional) is a shell command run in the copy first, e.g.
`npm ci && npm run build`. It runs the target's own build scripts, so it's
only run when a target asks for it. The copy keeps whatever it builds or
installs away from the checkout every other step reads.
"""

import os
import shlex
import shutil
import signal
import socket
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLAYGROUND = ROOT / "tools" / "playground" / "node_modules" / ".bin" / "wp-playground-cli"
KINDS = ("wordpress", "php", "command")


class ServeError(RuntimeError):
    pass


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class LocalApp:
    """One running copy of a target. start() once, stop() always."""

    def __init__(self, serve, src, workdir, raw, slug):
        kind = serve.get("kind")
        if kind not in KINDS:
            raise ServeError(f"web.serve.kind must be one of {', '.join(KINDS)}, not {kind!r}")
        self.serve, self.kind, self.raw = serve, kind, raw
        # Playground mounts a plugin or theme under its folder's name, which WordPress uses as its slug
        # (a child theme's Template: names its parent's), so the copy keeps the repository's name.
        self.src, self.serve_dir = src, workdir / "serve"
        self.copy = self.serve_dir / (serve.get("slug") or slug)
        self.port = int(serve.get("port") or free_port())
        self.base = f"http://127.0.0.1:{self.port}"
        self.paths = serve.get("paths") or ["/"]
        self.proc = None
        self.log = None

    @property
    def urls(self):
        return [self.base + (p if p.startswith("/") else "/" + p) for p in self.paths]

    @property
    def describe(self):
        return {"wordpress": f"WordPress Playground (WordPress {self.serve.get('wp', 'latest')}, "
                             f"PHP {self.serve.get('php', '8.3')})",
                "php": "PHP's built-in server",
                "command": f"`{self.serve.get('run')}`"}[self.kind]

    def _command(self, root):
        s = self.serve
        if self.kind == "wordpress":
            if not PLAYGROUND.exists():
                raise ServeError("Playground CLI not installed: cd tools/playground && npm install")
            cmd = [PLAYGROUND, "server", f"--auto-mount={root}", f"--port={self.port}",
                   f"--php={s.get('php', '8.3')}", f"--wp={s.get('wp', 'latest')}", "--verbosity=normal"]
            if s.get("blueprint"):
                bp = (ROOT / s["blueprint"]).resolve()
                if not bp.is_file():
                    raise ServeError(f"web.serve.blueprint not found: {s['blueprint']}")
                cmd += [f"--blueprint={bp}", "--blueprint-may-read-adjacent-files"]
            return cmd
        if self.kind == "php":
            return ["php", "-S", f"127.0.0.1:{self.port}", "-t", root]
        if not s.get("run"):
            raise ServeError("web.serve.kind command needs web.serve.run")
        return shlex.split(s["run"].replace("{port}", str(self.port)))

    def start(self):
        # Copy so setup's node_modules/build output never reach the checkout the static steps read.
        shutil.rmtree(self.serve_dir, ignore_errors=True)
        shutil.copytree(self.src, self.copy, symlinks=True)
        dir_ = self.serve.get("dir", ".")
        root = (self.copy / dir_).resolve()
        if not root.is_dir() or not root.is_relative_to(self.copy.resolve()):
            raise ServeError(f"web.serve.dir is not a folder in the checkout: {dir_}")
        if self.serve.get("setup"):
            proc = subprocess.run(self.serve["setup"], shell=True, cwd=self.copy, capture_output=True,
                                  timeout=int(self.serve.get("setup_timeout", 900)))
            (self.raw / "serve-setup.log").write_bytes(
                f"$ {self.serve['setup']}\n# exit {proc.returncode}\n\n".encode() + proc.stdout + b"\n--- stderr\n" + proc.stderr)
            if proc.returncode:
                raise ServeError(f"setup exited {proc.returncode}; see raw/serve-setup.log")
        cmd = self._command(root)
        self.log = open(self.raw / "serve.log", "wb")
        self.log.write(f"$ {' '.join(map(str, cmd))}\n\n".encode())
        self.log.flush()
        self.proc = subprocess.Popen([str(c) for c in cmd], cwd=root if self.kind != "command" else self.copy,
                                     stdout=self.log, stderr=subprocess.STDOUT, start_new_session=True,
                                     env={**os.environ, "PORT": str(self.port)})
        self._wait_ready(int(self.serve.get("timeout", 300)))

    def _wait_ready(self, timeout):
        deadline, last = time.monotonic() + timeout, "no response"
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                raise ServeError(f"server exited {self.proc.returncode} before it was ready; see raw/serve.log")
            try:
                with urllib.request.urlopen(self.urls[0], timeout=10) as r:
                    if r.status < 500:
                        return
                    last = f"HTTP {r.status}"
            except urllib.error.HTTPError as exc:
                if exc.code < 500:
                    return
                last = f"HTTP {exc.code}"
            except (urllib.error.URLError, OSError) as exc:
                last = str(exc)
            time.sleep(2)
        raise ServeError(f"not ready at {self.urls[0]} after {timeout}s ({last}); see raw/serve.log")

    def stop(self):
        if self.proc and self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
                self.proc.wait(10)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                try:
                    os.killpg(self.proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        if self.log:
            self.log.close()
        self.proc = self.log = None
        shutil.rmtree(self.serve_dir, ignore_errors=True)

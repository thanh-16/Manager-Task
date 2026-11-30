"""Process lifecycle manager for TeamDesk API and Web servers (Windows & POSIX safe)."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import IO

from e2e_config import ROOT_DIR


def _tail_file(path: Path, max_lines: int = 30) -> str:
    if not path.exists():
        return "<log file not created>"
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        return "\n".join(lines[-max_lines:])
    except Exception as exc:
        return f"<unable to read log: {exc}>"


def kill_process_tree(proc: subprocess.Popen[bytes] | subprocess.Popen[str] | None) -> None:
    """Terminate a process and all its descendants cleanly on Windows and POSIX."""
    if proc is None:
        return
    if proc.poll() is not None:
        return
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                check=False,
                capture_output=True,
                text=True,
                timeout=10,
            )
        else:
            try:
                pgid = os.getpgid(proc.pid)
                os.killpg(pgid, signal.SIGTERM)
            except ProcessLookupError:
                return
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            if sys.platform != "win32":
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                except ProcessLookupError:
                    pass
            proc.kill()
            proc.wait(timeout=3)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def wait_for_http_ready(
    url: str,
    timeout_s: float = 30.0,
    proc: subprocess.Popen[str] | None = None,
    log_path: Path | None = None,
    expect_health_json: bool = False,
) -> None:
    """Poll an HTTP endpoint while also checking child process liveness."""
    deadline = time.monotonic() + timeout_s
    last_err: str | None = None

    while time.monotonic() < deadline:
        if proc is not None:
            rc = proc.poll()
            if rc is not None:
                tail = _tail_file(log_path) if log_path else ""
                raise RuntimeError(
                    f"Spawned process exited prematurely (exit_code={rc}) before {url} became ready.\nLog tail:\n{tail}"
                )
        try:
            with urllib.request.urlopen(url, timeout=2.5) as resp:
                body = resp.read().decode("utf-8", errors="replace")
                if resp.status < 400:
                    if expect_health_json:
                        payload = json.loads(body)
                        if payload.get("status") == "ok" and payload.get("db") == "connected":
                            return
                        last_err = f"Unexpected /health payload: {payload}"
                    else:
                        return
                else:
                    last_err = f"HTTP {resp.status}"
        except urllib.error.HTTPError as exc:
            last_err = f"HTTP {exc.code}"
        except Exception as exc:
            last_err = str(exc)
        time.sleep(0.35)

    tail = _tail_file(log_path) if log_path else ""
    detail = f"\nLog tail ({log_path}):\n{tail}" if tail else ""
    raise RuntimeError(f"Service at {url} did not become ready within {timeout_s}s: {last_err}{detail}")


class ManagedServers:
    """Spawns API & Web dev servers with log redirection and tree teardown, or validates external ones."""

    def __init__(
        self,
        api_url: str,
        web_url: str,
        log_dir: Path,
        no_spawn: bool = False,
        database_url: str | None = None,
    ) -> None:
        self.api_url = api_url.rstrip("/")
        self.web_url = web_url.rstrip("/")
        self.log_dir = log_dir
        self.no_spawn = no_spawn
        self.database_url = database_url

        self.api_proc: subprocess.Popen[str] | None = None
        self.web_proc: subprocess.Popen[str] | None = None
        self._api_log_fh: IO[str] | None = None
        self._web_log_fh: IO[str] | None = None

    @staticmethod
    def _parse_port(url: str, fallback: int) -> int:
        parsed = urllib.parse.urlparse(url)
        if parsed.port:
            return parsed.port
        return 443 if parsed.scheme == "https" else 80 if parsed.scheme == "http" else fallback

    @staticmethod
    def _parse_host(url: str, fallback: str = "127.0.0.1") -> str:
        parsed = urllib.parse.urlparse(url)
        return parsed.hostname or fallback

    def __enter__(self) -> "ManagedServers":
        if self.no_spawn:
            wait_for_http_ready(f"{self.api_url}/health", timeout_s=10.0, expect_health_json=True)
            wait_for_http_ready(self.web_url, timeout_s=10.0, expect_health_json=False)
            return self

        self.log_dir.mkdir(parents=True, exist_ok=True)
        api_log_path = self.log_dir / "api.log"
        web_log_path = self.log_dir / "web.log"

        api_port = self._parse_port(self.api_url, 4000)
        web_port = self._parse_port(self.web_url, 5173)
        web_host = self._parse_host(self.web_url, "127.0.0.1")

        is_win = sys.platform == "win32"
        npm_cmd = "npm.cmd" if is_win else "npm"
        popen_kwargs: dict[str, object] = {}
        if is_win:
            popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
        else:
            popen_kwargs["start_new_session"] = True

        api_env = os.environ.copy()
        api_env["API_PORT"] = str(api_port)
        cors_origins = {
            self.web_url,
            f"http://127.0.0.1:{web_port}",
            f"http://localhost:{web_port}",
        }
        existing_cors = api_env.get("CORS_ORIGIN", "")
        if existing_cors:
            for item in existing_cors.split(","):
                item = item.strip()
                if item:
                    cors_origins.add(item)
        api_env["CORS_ORIGIN"] = ",".join(sorted(cors_origins))
        if self.database_url:
            api_env["DATABASE_URL"] = self.database_url

        web_env = os.environ.copy()
        web_env["VITE_PROXY_TARGET"] = self.api_url

        dist_server = ROOT_DIR / "apps" / "api" / "dist" / "server.js"
        if not dist_server.exists():
            raise FileNotFoundError(
                f"API build artifact missing: {dist_server}. Run 'npm run build' before running E2E without --no-spawn."
            )

        self._api_log_fh = open(api_log_path, "w", encoding="utf-8", errors="replace")
        self._web_log_fh = open(web_log_path, "w", encoding="utf-8", errors="replace")

        try:
            self.api_proc = subprocess.Popen(
                ["node", str(dist_server)],
                cwd=str(ROOT_DIR),
                env=api_env,
                stdin=subprocess.DEVNULL,
                stdout=self._api_log_fh,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                **popen_kwargs,  # type: ignore[arg-type]
            )
            self.web_proc = subprocess.Popen(
                [npm_cmd, "run", "dev", "-w", "apps/web", "--", "--port", str(web_port), "--host", web_host],
                cwd=str(ROOT_DIR),
                env=web_env,
                stdin=subprocess.DEVNULL,
                stdout=self._web_log_fh,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                **popen_kwargs,  # type: ignore[arg-type]
            )

            wait_for_http_ready(
                f"{self.api_url}/health",
                timeout_s=25.0,
                proc=self.api_proc,
                log_path=api_log_path,
                expect_health_json=True,
            )
            wait_for_http_ready(
                self.web_url,
                timeout_s=30.0,
                proc=self.web_proc,
                log_path=web_log_path,
                expect_health_json=False,
            )
        except Exception:
            self.__exit__(None, None, None)
            raise

        return self

    def __exit__(self, exc_type: object, exc_val: object, exc_tb: object) -> None:
        kill_process_tree(self.web_proc)
        kill_process_tree(self.api_proc)
        self.web_proc = None
        self.api_proc = None
        for fh in (self._web_log_fh, self._api_log_fh):
            if fh is not None:
                try:
                    fh.close()
                except Exception:
                    pass
        self._web_log_fh = None
        self._api_log_fh = None

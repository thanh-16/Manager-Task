"""Pure-stdlib + Playwright helpers: ScopedAuditor, ApiClient, WsClient (RFC 6455), CleanupRegistry, and UI actions."""

from __future__ import annotations

import base64
import contextlib
import hashlib
import http.cookiejar
import json
import os
import re
import socket
import ssl
import struct
import time
import urllib.error
import urllib.parse
import urllib.request
import weakref
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterator
from uuid import uuid4

from playwright.sync_api import Browser, BrowserContext, ConsoleMessage, Locator, Page, Response

from e2e_config import (
    ACCOUNTS_BY_ROLE,
    ADMIN_ACCOUNT,
    DEFAULT_TIMEOUT_MS,
    MOBILE_TOUCH_MIN_PX,
    SeedAccount,
    Selectors,
)


# ==============================================================================
# 1. Scoped Browser Console / PageError / Network Auditor
# ==============================================================================


@dataclass
class AllowHttpRule:
    statuses: set[int]
    url_contains: str | None = None


@dataclass
class AuditSnapshot:
    console_idx: int
    pageerror_idx: int
    http_idx: int


class ScopedAuditor:
    """Monitors all Playwright pages for console.error, pageerror, HTTP >= 500, and unexpected 4xx."""

    _CHROMIUM_NET_ERR_RE = re.compile(r"the server responded with a status of (\d{3})")

    def __init__(self) -> None:
        self.console_errors: list[str] = []
        self.page_errors: list[str] = []
        self.unexpected_http: list[str] = []
        self._allow_rules: list[AllowHttpRule] = []
        self._attached_pages: weakref.WeakSet[Page] = weakref.WeakSet()

    @contextlib.contextmanager
    def allow_http_statuses(
        self, statuses: set[int] | list[int] | tuple[int, ...], url_contains: str | None = None
    ) -> Iterator[None]:
        rule = AllowHttpRule(statuses=set(statuses), url_contains=url_contains)
        self._allow_rules.append(rule)
        try:
            yield
        finally:
            if rule in self._allow_rules:
                self._allow_rules.remove(rule)

    def _is_status_allowed(self, status: int, url: str) -> bool:
        if status >= 500:
            return False
        for rule in self._allow_rules:
            if status in rule.statuses:
                if rule.url_contains is None or rule.url_contains in url:
                    return True
        return False

    def _is_expected_console_network_error(self, text: str) -> bool:
        if not self._allow_rules:
            return False
        match = self._CHROMIUM_NET_ERR_RE.search(text)
        if not match:
            return False
        status = int(match.group(1))
        if status >= 500:
            return False
        return any(status in rule.statuses for rule in self._allow_rules)

    def attach_page(self, page: Page) -> None:
        if page in self._attached_pages:
            return
        self._attached_pages.add(page)

        def on_console(msg: ConsoleMessage) -> None:
            if msg.type == "error":
                txt = msg.text
                if not self._is_expected_console_network_error(txt):
                    self.console_errors.append(txt)

        def on_pageerror(err: Any) -> None:
            self.page_errors.append(str(err))

        def on_response(resp: Response) -> None:
            status = resp.status
            if status >= 400 and not self._is_status_allowed(status, resp.url):
                self.unexpected_http.append(f"{status} {resp.request.method} {resp.url}")

        page.on("console", on_console)
        page.on("pageerror", on_pageerror)
        page.on("response", on_response)

    def attach_context(self, context: BrowserContext) -> None:
        for existing in context.pages:
            self.attach_page(existing)
        context.on("page", self.attach_page)

    def snapshot(self) -> AuditSnapshot:
        return AuditSnapshot(
            console_idx=len(self.console_errors),
            pageerror_idx=len(self.page_errors),
            http_idx=len(self.unexpected_http),
        )

    def diff_since(self, snap: AuditSnapshot) -> dict[str, list[str]]:
        return {
            "console_errors": self.console_errors[snap.console_idx :],
            "page_errors": self.page_errors[snap.pageerror_idx :],
            "unexpected_http": self.unexpected_http[snap.http_idx :],
        }

    def assert_clean_since(self, snap: AuditSnapshot, label: str = "test") -> None:
        diff = self.diff_since(snap)
        problems: list[str] = []
        if diff["console_errors"]:
            problems.append(f"console.error={diff['console_errors']}")
        if diff["page_errors"]:
            problems.append(f"pageerror={diff['page_errors']}")
        if diff["unexpected_http"]:
            problems.append(f"unexpected_http={diff['unexpected_http']}")
        assert not problems, f"Runtime audit failures during {label}: {'; '.join(problems)}"


# ==============================================================================
# 2. Pure-Stdlib HTTP API Client
# ==============================================================================


@dataclass
class ApiResponse:
    status: int
    headers: dict[str, str]
    text: str
    json_data: Any

    def header(self, name: str, default: str | None = None) -> str | None:
        target = name.lower()
        for k, v in self.headers.items():
            if k.lower() == target:
                return v
        return default

    @property
    def error_code(self) -> str | None:
        if isinstance(self.json_data, dict):
            return self.json_data.get("errorCode")
        return None


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> Any:
        return None


class ApiClient:
    """HTTP client built on urllib.request + CookieJar (no third-party dependencies)."""

    def __init__(self, base_url: str, default_headers: dict[str, str] | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self.cookie_jar = http.cookiejar.CookieJar()
        self._opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.cookie_jar),
            _NoRedirectHandler(),
        )
        self.bearer_token: str | None = None
        self.default_headers: dict[str, str] = dict(default_headers or {})
        self.session_data: dict[str, Any] | None = None

    def get_cookie_value(self, name: str = "teamdesk_token") -> str | None:
        for cookie in self.cookie_jar:
            if cookie.name == name:
                return cookie.value
        return None

    def clear_auth(self) -> None:
        self.bearer_token = None
        self.session_data = None
        self.cookie_jar.clear()

    def request(
        self,
        method: str,
        path: str,
        json_body: Any = None,
        raw_body: bytes | str | None = None,
        headers: dict[str, str] | None = None,
        use_bearer: bool = True,
        timeout: float = 15.0,
    ) -> ApiResponse:
        url = path if path.startswith("http") else f"{self.base_url}{path}"
        req_headers: dict[str, str] = dict(self.default_headers)
        if use_bearer and self.bearer_token and "Authorization" not in (headers or {}):
            req_headers["Authorization"] = f"Bearer {self.bearer_token}"
        if headers:
            req_headers.update(headers)

        data_bytes: bytes | None = None
        if raw_body is not None:
            data_bytes = raw_body.encode("utf-8") if isinstance(raw_body, str) else raw_body
            if "Content-Type" not in {k.title(): v for k, v in req_headers.items()}:
                req_headers["Content-Type"] = "application/json"
        elif json_body is not None:
            data_bytes = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
            if "Content-Type" not in {k.title(): v for k, v in req_headers.items()}:
                req_headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url=url, data=data_bytes, headers=req_headers, method=method.upper())
        try:
            with self._opener.open(req, timeout=timeout) as resp:
                raw_out = resp.read()
                resp_headers = dict(resp.headers.items())
                status = resp.status
        except urllib.error.HTTPError as err:
            raw_out = err.read()
            resp_headers = dict(err.headers.items()) if err.headers else {}
            status = err.code

        text = raw_out.decode("utf-8", errors="replace")
        parsed: Any = None
        if text:
            try:
                parsed = json.loads(text)
            except Exception:
                parsed = None
        return ApiResponse(status=status, headers=resp_headers, text=text, json_data=parsed)

    def get(self, path: str, **kwargs: Any) -> ApiResponse:
        return self.request("GET", path, **kwargs)

    def post(self, path: str, json_body: Any = None, **kwargs: Any) -> ApiResponse:
        return self.request("POST", path, json_body=json_body, **kwargs)

    def patch(self, path: str, json_body: Any = None, **kwargs: Any) -> ApiResponse:
        return self.request("PATCH", path, json_body=json_body, **kwargs)

    def delete(self, path: str, **kwargs: Any) -> ApiResponse:
        return self.request("DELETE", path, **kwargs)

    def login(self, email: str, password: str, workspace_slug: str | None = None) -> ApiResponse:
        payload: dict[str, Any] = {"email": email, "password": password}
        if workspace_slug:
            payload["workspaceSlug"] = workspace_slug
        resp = self.post("/api/v1/auth/login", json_body=payload, use_bearer=False)
        if resp.status == 200 and isinstance(resp.json_data, dict):
            self.bearer_token = resp.json_data.get("token")
            self.session_data = resp.json_data
        return resp

    def login_or_raise(self, email: str, password: str, workspace_slug: str | None = None) -> dict[str, Any]:
        resp = self.login(email, password, workspace_slug=workspace_slug)
        assert resp.status == 200, f"Login failed for {email}: status={resp.status} body={resp.text}"
        return resp.json_data  # type: ignore[return-value]


def assert_status(resp: ApiResponse, expected: int | tuple[int, ...], error_code: str | None = None) -> ApiResponse:
    allowed = (expected,) if isinstance(expected, int) else expected
    assert resp.status in allowed, (
        f"Expected HTTP {allowed}, got {resp.status} (errorCode={resp.error_code}): {resp.text}"
    )
    if error_code is not None:
        assert resp.error_code == error_code, (
            f"Expected errorCode={error_code!r}, got {resp.error_code!r}: {resp.text}"
        )
    return resp


# ==============================================================================
# 3. Pure-Stdlib RFC 6455 WebSocket Client
# ==============================================================================


class WsHandshakeError(Exception):
    def __init__(self, status: int, status_line: str, headers: dict[str, str]) -> None:
        super().__init__(f"WebSocket handshake failed: {status} ({status_line})")
        self.status = status
        self.status_line = status_line
        self.headers = headers


class WsClosedError(Exception):
    def __init__(self, code: int | None, reason: str = "") -> None:
        super().__init__(f"WebSocket closed (code={code}, reason={reason!r})")
        self.code = code
        self.reason = reason


class WsClient:
    """Minimal RFC 6455 WebSocket client using Python stdlib sockets."""

    def __init__(
        self,
        url: str,
        headers: dict[str, str] | None = None,
        timeout: float = 5.0,
    ) -> None:
        self.url = url
        self.timeout = timeout
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("ws", "wss", "http", "https"):
            raise ValueError(f"Unsupported WS URL scheme: {url}")
        use_tls = parsed.scheme in ("wss", "https")
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or (443 if use_tls else 80)
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        raw_sock = socket.create_connection((host, port), timeout=timeout)
        if use_tls:
            ctx = ssl.create_default_context()
            self.sock: socket.socket = ctx.wrap_socket(raw_sock, server_hostname=host)
        else:
            self.sock = raw_sock
        self.sock.settimeout(timeout)

        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        host_hdr = f"{host}:{port}" if parsed.port else host
        req_lines = [
            f"GET {path} HTTP/1.1",
            f"Host: {host_hdr}",
            "Upgrade: websocket",
            "Connection: Upgrade",
            f"Sec-WebSocket-Key: {ws_key}",
            "Sec-WebSocket-Version: 13",
        ]
        if headers:
            for k, v in headers.items():
                req_lines.append(f"{k}: {v}")
        req_lines.extend(["", ""])
        self.sock.sendall("\r\n".join(req_lines).encode("utf-8"))

        # Read HTTP response headers cleanly, preserving any trailing WS frame bytes
        buf = bytearray()
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                break
            buf.extend(chunk)
            if len(buf) > 65536:
                break

        sep = buf.find(b"\r\n\r\n")
        if sep == -1:
            raw_head = bytes(buf).decode("latin1", errors="replace")
            self.sock.close()
            status_code = 0
            first_line = raw_head.splitlines()[0] if raw_head else ""
            m = re.match(r"HTTP/\d\.\d\s+(\d{3})", first_line)
            if m:
                status_code = int(m.group(1))
            raise WsHandshakeError(status_code, first_line, {})

        head_bytes = bytes(buf[:sep])
        self._rx_buffer = bytearray(buf[sep + 4 :])
        head_lines = head_bytes.decode("latin1", errors="replace").split("\r\n")
        status_line = head_lines[0] if head_lines else ""
        m = re.match(r"HTTP/\d\.\d\s+(\d{3})", status_line)
        status_code = int(m.group(1)) if m else 0
        resp_headers: dict[str, str] = {}
        for line in head_lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                resp_headers[k.strip().lower()] = v.strip()

        if status_code != 101:
            self.sock.close()
            raise WsHandshakeError(status_code, status_line, resp_headers)

        expected_accept = base64.b64encode(
            hashlib.sha1((ws_key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        if resp_headers.get("sec-websocket-accept") != expected_accept:
            self.sock.close()
            raise WsHandshakeError(status_code, "Invalid Sec-WebSocket-Accept", resp_headers)
        self._closed = False

    def _recv_exact(self, n: int) -> bytes:
        while len(self._rx_buffer) < n:
            chunk = self.sock.recv(max(4096, n - len(self._rx_buffer)))
            if not chunk:
                raise EOFError("WebSocket socket closed by peer")
            self._rx_buffer.extend(chunk)
        out = bytes(self._rx_buffer[:n])
        del self._rx_buffer[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes, fin: bool = True) -> None:
        first_byte = (0x80 if fin else 0x00) | (opcode & 0x0F)
        length = len(payload)
        mask_bit = 0x80
        header = bytearray([first_byte])
        if length < 126:
            header.append(mask_bit | length)
        elif length < 65536:
            header.append(mask_bit | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(mask_bit | 127)
            header.extend(struct.pack("!Q", length))

        mask_key = os.urandom(4)
        header.extend(mask_key)
        masked = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(header) + masked)

    def send_text(self, text: str) -> None:
        self._send_frame(0x1, text.encode("utf-8"))

    def send_json(self, obj: Any) -> None:
        self.send_text(json.dumps(obj, ensure_ascii=False))

    def send_ping(self, data: bytes = b"") -> None:
        self._send_frame(0x9, data)

    def recv_frame(self, timeout: float | None = None) -> tuple[int, bytes]:
        old_timeout = self.sock.gettimeout()
        if timeout is not None:
            self.sock.settimeout(timeout)
        try:
            assembled = bytearray()
            msg_opcode: int | None = None
            while True:
                b1, b2 = self._recv_exact(2)
                fin = bool(b1 & 0x80)
                opcode = b1 & 0x0F
                masked = bool(b2 & 0x80)
                length = b2 & 0x7F
                if length == 126:
                    (length,) = struct.unpack("!H", self._recv_exact(2))
                elif length == 127:
                    (length,) = struct.unpack("!Q", self._recv_exact(8))
                mask_key = self._recv_exact(4) if masked else b""
                payload = self._recv_exact(length) if length > 0 else b""
                if masked:
                    payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))

                if opcode == 0x8:  # Close
                    code = struct.unpack("!H", payload[:2])[0] if len(payload) >= 2 else None
                    reason = payload[2:].decode("utf-8", errors="replace") if len(payload) > 2 else ""
                    self._closed = True
                    raise WsClosedError(code, reason)
                if opcode == 0x9:  # Ping -> auto Pong
                    self._send_frame(0xA, payload)
                    continue
                if opcode == 0xA:  # Pong
                    continue

                if opcode != 0x0:
                    msg_opcode = opcode
                assembled.extend(payload)
                if fin:
                    return (msg_opcode or 0x1, bytes(assembled))
        finally:
            self.sock.settimeout(old_timeout)

    def recv_json(self, timeout: float = 5.0) -> dict[str, Any]:
        _, payload = self.recv_frame(timeout=timeout)
        return json.loads(payload.decode("utf-8"))

    def wait_for_event(self, predicate: Callable[[dict[str, Any]], bool], timeout: float = 6.0) -> dict[str, Any]:
        ev, _ = self.drain_until_event(predicate, timeout=timeout)
        return ev

    def drain_until_event(
        self,
        predicate: Callable[[dict[str, Any]], bool],
        timeout: float = 6.0,
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """Collect all frames received before and including the matching event."""
        deadline = time.monotonic() + timeout
        prior: list[dict[str, Any]] = []
        while True:
            rem = deadline - time.monotonic()
            if rem <= 0:
                raise TimeoutError(
                    f"Timed out waiting for matching WebSocket event (collected {len(prior)} prior frames)"
                )
            ev = self.recv_json(timeout=rem)
            if predicate(ev):
                return ev, prior
            prior.append(ev)

    def close(self) -> None:
        if not self._closed:
            try:
                self._send_frame(0x8, struct.pack("!H", 1000))
            except Exception:
                pass
            self._closed = True
        try:
            self.sock.close()
        except Exception:
            pass

    def __enter__(self) -> "WsClient":
        return self

    def __exit__(self, *args: object) -> None:
        self.close()


def http_to_ws_url(http_url: str, path: str = "/ws") -> str:
    parsed = urllib.parse.urlparse(http_url.rstrip("/"))
    scheme = "wss" if parsed.scheme == "https" else "ws"
    return f"{scheme}://{parsed.netloc}{path}"


# ==============================================================================
# 4. LIFO CleanupRegistry
# ==============================================================================


class CleanupRegistry:
    """Deterministic LIFO teardown for test resources created during E2E runs."""

    def __init__(self, admin_client: ApiClient) -> None:
        self.admin = admin_client
        self._actions: list[tuple[str, Callable[[], None]]] = []
        self.warnings: list[str] = []
        self.tracked_page_ids: list[str] = []
        self.tracked_space_ids: list[str] = []
        self.tracked_database_ids: list[str] = []
        self.tracked_api_key_ids: list[str] = []

    def register(self, label: str, fn: Callable[[], None]) -> None:
        self._actions.append((label, fn))

    def _record_if_error(self, label: str, resp: Any) -> None:
        status = getattr(resp, "status", None)
        if isinstance(status, int) and status >= 400 and status != 404:
            self.warnings.append(f"{label}: HTTP {status}")

    def track_page(self, page_id: str) -> None:
        self.tracked_page_ids.append(page_id)

        def _cleanup() -> None:
            # Unlock if locked -> soft-delete if active -> permanent delete
            self._record_if_error(
                f"page:{page_id}:unlock",
                self.admin.post(f"/api/v1/pages/{page_id}/lock", json_body={"isLocked": False}),
            )
            self._record_if_error(
                f"page:{page_id}:delete",
                self.admin.delete(f"/api/v1/pages/{page_id}"),
            )
            self._record_if_error(
                f"page:{page_id}:permanent",
                self.admin.delete(f"/api/v1/pages/{page_id}/permanent"),
            )

        self.register(f"page:{page_id}", _cleanup)

    def track_item(self, database_id: str, item_id: str, page_id: str | None = None) -> None:
        def _cleanup() -> None:
            pid = page_id
            if pid is None:
                r = self.admin.get(f"/api/v1/databases/{database_id}/items/{item_id}")
                self._record_if_error(f"item:{item_id}:get", r)
                if r.status == 200 and isinstance(r.json_data, dict):
                    pid = (r.json_data.get("item") or {}).get("pageId")
            if pid:
                self._record_if_error(
                    f"item:{item_id}:unlock",
                    self.admin.post(f"/api/v1/pages/{pid}/lock", json_body={"isLocked": False}),
                )
            self._record_if_error(
                f"item:{item_id}:delete",
                self.admin.delete(f"/api/v1/databases/{database_id}/items/{item_id}"),
            )
            if pid:
                self._record_if_error(
                    f"item:{item_id}:permanent",
                    self.admin.delete(f"/api/v1/pages/{pid}/permanent"),
                )

        self.register(f"item:{item_id}", _cleanup)

    def track_database(self, database_id: str) -> None:
        self.tracked_database_ids.append(database_id)

        def _cleanup() -> None:
            self._record_if_error(
                f"database:{database_id}:delete",
                self.admin.delete(f"/api/v1/databases/{database_id}"),
            )

        self.register(f"database:{database_id}", _cleanup)

    def track_space(self, space_id: str) -> None:
        self.tracked_space_ids.append(space_id)

        def _cleanup() -> None:
            self._record_if_error(
                f"space:{space_id}:delete",
                self.admin.delete(f"/api/v1/spaces/{space_id}"),
            )

        self.register(f"space:{space_id}", _cleanup)

    def track_api_key(self, key_id: str) -> None:
        self.tracked_api_key_ids.append(key_id)

        def _cleanup() -> None:
            self._record_if_error(
                f"api_key:{key_id}:delete",
                self.admin.delete(f"/api/v1/integrations/api-keys/{key_id}"),
            )

        self.register(f"api_key:{key_id}", _cleanup)

    def track_member_restore(self, user_id: str, role: str = "member", is_active: bool = True) -> None:
        def _cleanup() -> None:
            self._record_if_error(
                f"member_restore:{user_id}:role",
                self.admin.patch(f"/api/v1/members/{user_id}/role", json_body={"role": role}),
            )
            self._record_if_error(
                f"member_restore:{user_id}:active",
                self.admin.patch(f"/api/v1/members/{user_id}", json_body={"isActive": is_active}),
            )

        self.register(f"member_restore:{user_id}", _cleanup)

    def track_workspace_name(self, original_name: str) -> None:
        def _cleanup() -> None:
            self._record_if_error(
                f"workspace_name:{original_name}",
                self.admin.patch("/api/v1/workspace", json_body={"name": original_name}),
            )

        self.register(f"workspace_name:{original_name}", _cleanup)

    def cleanup_all(self) -> list[str]:
        """Run all registered cleanup actions in LIFO order."""
        while self._actions:
            label, fn = self._actions.pop()
            try:
                fn()
            except Exception as exc:
                self.warnings.append(f"{label}: {exc}")
        return list(self.warnings)


# ==============================================================================
# 5. Playwright UI & Discovery Helpers
# ==============================================================================


def visible_sidebar(page: Page) -> Locator:
    """Return the currently visible <aside> (Desktop fixed sidebar vs Mobile drawer)."""
    return page.locator("aside:visible")


def trash_row_for_title(page: Page, title: str) -> Locator:
    """Return the exact TrashPage item row matching title inside <main> without outer container ambiguity."""
    return page.locator("main div.divide-y > div").filter(has=page.get_by_text(title, exact=True))


def open_page_actions_menu(page: Page) -> Locator:
    """Open the unified Top Bar Page ••• menu and return its menu locator."""
    menu = page.get_by_role("menu", name=Selectors.PAGE_ACTIONS_MENU)
    if not menu.is_visible():
        page.get_by_role("button", name=Selectors.PAGE_ACTIONS_MENU).click()
        menu.wait_for(timeout=DEFAULT_TIMEOUT_MS)
    return menu


def assert_page_version(page: Page, expected_version: int) -> None:
    """Verify Phiên bản v{expected_version} inside the Page ••• menu and close the menu cleanly."""
    menu = open_page_actions_menu(page)
    menu.get_by_text(f"Phiên bản v{expected_version}").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    page.keyboard.press("Escape")
    menu.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)


def select_property_option(
    container: Page | Locator,
    trigger_label: str,
    option_label: str,
) -> None:
    """Open a Notion-style Popover Picker trigger button and click the matching option."""
    container.get_by_label(trigger_label).click()
    page = container if isinstance(container, Page) else container.page
    listbox = page.get_by_role("listbox")
    listbox.wait_for(timeout=DEFAULT_TIMEOUT_MS)
    listbox.get_by_role("option", name=option_label, exact=True).click()


def fill_property_date(
    container: Page | Locator,
    trigger_label: str,
    iso_date: str,
) -> None:
    """Open a Notion-style Date Popover trigger button and fill the date input."""
    container.get_by_label(trigger_label).click()
    page = container if isinstance(container, Page) else container.page
    popover = page.locator('[data-testid="date-property-popover"]')
    popover.wait_for(timeout=DEFAULT_TIMEOUT_MS)
    date_input = popover.get_by_label("Chọn ngày")
    date_input.fill(iso_date)


def add_database_filter_rule(
    page: Page,
    property_key: str,
    value: str,
    operator: str = "eq",
) -> None:
    """Open the M3b Filter Builder popover, add a rule, fill property/operator/value, and close."""
    popover = page.locator('[data-testid="filter-builder-popover"]')
    if not popover.is_visible():
        page.locator('[data-testid="toolbar-filter-btn"]').click()
        popover.wait_for(timeout=DEFAULT_TIMEOUT_MS)
    popover.get_by_role("button", name="Thêm bộ lọc").click()
    idx = popover.locator('[data-testid^="filter-rule-row-"]').count()
    popover.get_by_label(f"Thuộc tính lọc {idx}").select_option(property_key)
    if operator != "eq":
        popover.get_by_label(f"Toán tử lọc {idx}").select_option(operator)
    val_el = popover.get_by_label(f"Giá trị lọc {idx}")
    tag = val_el.evaluate("el => el.tagName.toLowerCase()")
    if tag == "select":
        val_el.select_option(value)
    else:
        val_el.fill(value)
    page.keyboard.press("Escape")
    popover.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)


def clear_database_filters(page: Page) -> None:
    """Open the M3b Filter Builder popover, clear all filter rules, and close."""
    popover = page.locator('[data-testid="filter-builder-popover"]')
    if not popover.is_visible():
        page.locator('[data-testid="toolbar-filter-btn"]').click()
        popover.wait_for(timeout=DEFAULT_TIMEOUT_MS)
    popover.get_by_role("button", name="Xóa lọc").click()
    page.keyboard.press("Escape")
    popover.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)


def set_database_sort(
    page: Page,
    property_key: str,
    direction: str = "asc",
) -> None:
    """Open the M3b Multi-Sort Builder popover, configure primary sort rule, and close."""
    popover = page.locator('[data-testid="sort-builder-popover"]')
    if not popover.is_visible():
        page.locator('[data-testid="toolbar-sort-btn"]').click()
        popover.wait_for(timeout=DEFAULT_TIMEOUT_MS)
    if popover.locator('[data-testid^="sort-rule-row-"]').count() == 0:
        popover.get_by_role("button", name="Thêm sắp xếp").click()
    popover.get_by_label("Thuộc tính sắp xếp 1").select_option(property_key)
    popover.get_by_label("Chiều sắp xếp 1").select_option(direction)
    page.keyboard.press("Escape")
    popover.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)


def assert_no_horizontal_overflow(page: Page, label: str, tolerance_px: int = 2) -> None:
    metrics = page.evaluate(
        "() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })"
    )
    assert metrics["scrollW"] <= metrics["innerW"] + tolerance_px, (
        f"Horizontal overflow on {label}: scrollWidth={metrics['scrollW']} > innerWidth={metrics['innerW']} + {tolerance_px}"
    )


def assert_touch_target_size(locator: Locator, label: str, min_px: int = MOBILE_TOUCH_MIN_PX) -> None:
    box = locator.bounding_box()
    assert box is not None, f"Element {label} has no bounding box"
    assert box["height"] >= min_px, (
        f"Touch target {label} height {box['height']:.1f}px < minimum {min_px}px"
    )


def advance_login_to_password_step(page: Page, email: str) -> None:
    """Notion 2-step login Step 1: fill #login-email, click "Tiếp tục", await the Step 2 password form."""
    email_input = page.locator(Selectors.LOGIN_EMAIL_INPUT)
    email_input.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    email_input.fill(email)
    page.get_by_role("button", name=Selectors.LOGIN_CONTINUE_BTN, exact=True).click()
    page.locator(Selectors.LOGIN_PASSWORD_INPUT).wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    readonly_email = page.locator(Selectors.LOGIN_EMAIL_INPUT)
    assert readonly_email.input_value() == email.strip(), (
        f"Login Step 2 must carry Step 1 email {email!r}, got {readonly_email.input_value()!r}"
    )


def fill_login_credentials(page: Page, email: str, password: str) -> None:
    """Complete Notion 2-step login Steps 1-2 up to (but excluding) the final submit click."""
    advance_login_to_password_step(page, email)
    page.locator(Selectors.LOGIN_PASSWORD_INPUT).fill(password)


def login_via_ui(page: Page, account: SeedAccount, web_url: str, use_quick_fill: bool = False) -> None:
    page.goto(f"{web_url}/login", wait_until="networkidle")
    if use_quick_fill:
        # DEV quick-fill pre-populates credentials and jumps straight to Step 2 (password form)
        page.get_by_role("button", name=account.quick_fill_label, exact=True).click()
        page.locator(Selectors.LOGIN_PASSWORD_INPUT).wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    else:
        fill_login_credentials(page, account.email, account.password)
    page.get_by_role("button", name=Selectors.LOGIN_SUBMIT_BTN).click()
    page.wait_for_url(lambda u: "/login" not in u, timeout=DEFAULT_TIMEOUT_MS)
    page.wait_for_selector("text=Bảng công việc", timeout=DEFAULT_TIMEOUT_MS)


def drag_kanban_card_to_column(page: Page, item_id: str, target_status_key: str) -> None:
    """Drag a Kanban card via its @dnd-kit grip handle and await move commit + DB refetch."""
    card = page.locator(f'[data-testid="kanban-card-{item_id}"]')
    handle = card.locator('button[aria-label^="Kéo thẻ "]')
    target_col = page.locator(f'[data-testid="kanban-col-{target_status_key}"]')
    handle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    handle.scroll_into_view_if_needed()

    handle_box = handle.bounding_box()
    assert handle_box is not None, "Missing bounding box for Kanban drag handle"
    start_x = handle_box["x"] + handle_box["width"] / 2
    start_y = handle_box["y"] + handle_box["height"] / 2

    page.mouse.move(start_x, start_y)
    page.mouse.down()

    # Move >6px first so @dnd-kit PointerSensor activates on initial coordinates
    # before horizontal container scrolling shifts the card underneath.
    activate_dx = -8.0 if start_x > 100.0 else 8.0
    page.mouse.move(start_x + activate_dx, start_y + 4.0, steps=6)

    target_col.scroll_into_view_if_needed()
    col_box = target_col.bounding_box()
    assert col_box is not None, "Missing bounding box for Kanban target column"

    end_x = col_box["x"] + col_box["width"] / 2
    end_y = col_box["y"] + min(120.0, col_box["height"] / 2)

    page.mouse.move(end_x, end_y, steps=16)
    with page.expect_response(
        lambda r: "/api/v1/databases/" in r.url
        and "/items/" not in r.url
        and r.request.method == "GET"
        and r.status == 200,
        timeout=DEFAULT_TIMEOUT_MS,
    ):
        with page.expect_response(
            lambda r: f"/api/v1/items/{item_id}/move" in r.url
            and r.request.method == "POST"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.mouse.up()


# ==============================================================================
# 6. Shared Test Context & TestCase Registry
# ==============================================================================


@dataclass
class E2EContext:
    run_id: str
    api_url: str
    web_url: str
    screenshot_dir: Path
    browser: Browser
    auditor: ScopedAuditor
    cleanup: CleanupRegistry
    _api_clients: dict[str, ApiClient] = field(default_factory=dict)
    _seed_cache: dict[str, Any] = field(default_factory=dict)

    def tag(self, label: str) -> str:
        return f"[E2E-{self.run_id}] {label}"

    def api_client(self, role: str = "admin", fresh: bool = False) -> ApiClient:
        if not fresh and role in self._api_clients:
            return self._api_clients[role]
        account = ACCOUNTS_BY_ROLE[role]
        client = ApiClient(self.api_url)
        client.login_or_raise(account.email, account.password)
        if not fresh:
            self._api_clients[role] = client
        return client

    def new_api_client(self, email: str | None = None, password: str | None = None) -> ApiClient:
        client = ApiClient(self.api_url)
        if email and password:
            client.login_or_raise(email, password)
        return client

    def new_browser_context(
        self,
        role: str | None = "admin",
        viewport: dict[str, int] | None = None,
        extra_http_headers: dict[str, str] | None = None,
    ) -> BrowserContext:
        vp = viewport or {"width": 1440, "height": 900}
        ctx = self.browser.new_context(viewport=vp, extra_http_headers=extra_http_headers)
        self.auditor.attach_context(ctx)

        if role is not None:
            client = self.api_client(role)
            token = client.get_cookie_value("teamdesk_token") or client.bearer_token
            if token:
                parsed_web = urllib.parse.urlparse(self.web_url)
                parsed_api = urllib.parse.urlparse(self.api_url)
                hosts = {parsed_web.hostname or "127.0.0.1", parsed_api.hostname or "127.0.0.1"}
                cookies = [
                    {
                        "name": "teamdesk_token",
                        "value": token,
                        "domain": h,
                        "path": "/",
                        "httpOnly": True,
                        "sameSite": "Lax",
                    }
                    for h in hosts
                ]
                ctx.add_cookies(cookies)  # type: ignore[arg-type]
        return ctx

    def discover_seed_baseline(self) -> dict[str, Any]:
        """Discover seeded workspace, Engineering space, Sprint Tasks DB, and welcome page."""
        if self._seed_cache:
            return self._seed_cache
        admin = self.api_client("admin")
        me = assert_status(admin.get("/api/v1/auth/me"), 200).json_data
        spaces_res = assert_status(admin.get("/api/v1/spaces"), 200).json_data
        spaces = spaces_res.get("items", [])
        eng_space = next((s for s in spaces if s.get("slug") == "engineering"), spaces[0])
        tree = assert_status(admin.get(f"/api/v1/spaces/{eng_space['id']}/tree"), 200).json_data
        dbs = tree.get("databases", [])
        sprint_db = next((d for d in dbs if d.get("name") == "Sprint Tasks"), dbs[0])
        pages_list = tree.get("pages", [])
        welcome_page = next((p for p in pages_list if "TeamDesk" in p.get("title", "")), pages_list[0])
        members = assert_status(admin.get("/api/v1/members"), 200).json_data.get("items", [])

        self._seed_cache = {
            "workspace": me["workspace"],
            "admin_user": me["user"],
            "space": eng_space,
            "database": sprint_db,
            "welcome_page": welcome_page,
            "members": members,
        }
        return self._seed_cache

    def create_ephemeral_space(self, name_suffix: str, is_private: bool = False, member_user_ids: list[str] | None = None) -> dict[str, Any]:
        admin = self.api_client("admin")
        payload: dict[str, Any] = {"name": self.tag(name_suffix)[:78]}
        if is_private:
            payload["isPrivate"] = True
        if member_user_ids is not None:
            payload["memberUserIds"] = member_user_ids
        resp = assert_status(admin.post("/api/v1/spaces", json_body=payload), 201)
        space = resp.json_data["space"]
        self.cleanup.track_space(space["id"])
        return space

    def create_ephemeral_page(
        self,
        title_suffix: str,
        space_id: str | None = None,
        parent_page_id: str | None = None,
        markdown: str | None = None,
        content_json: dict[str, Any] | None = None,
        client: ApiClient | None = None,
    ) -> dict[str, Any]:
        api = client or self.api_client("admin")
        sid = space_id or self.discover_seed_baseline()["space"]["id"]
        payload: dict[str, Any] = {"spaceId": sid, "title": self.tag(title_suffix)}
        if parent_page_id is not None:
            payload["parentPageId"] = parent_page_id
        if markdown is not None:
            payload["markdown"] = markdown
        if content_json is not None:
            payload["contentJson"] = content_json
        resp = assert_status(api.post("/api/v1/pages", json_body=payload), 201)
        page = resp.json_data["page"]
        self.cleanup.track_page(page["id"])
        return page

    def create_ephemeral_database(self, name_suffix: str, space_id: str | None = None, host_page_id: str | None = None) -> dict[str, Any]:
        admin = self.api_client("admin")
        sid = space_id or self.discover_seed_baseline()["space"]["id"]
        payload: dict[str, Any] = {"spaceId": sid, "name": self.tag(name_suffix)}
        if host_page_id:
            payload["hostPageId"] = host_page_id
        resp = assert_status(admin.post("/api/v1/databases", json_body=payload), 201)
        db = resp.json_data["database"]
        self.cleanup.track_database(db["id"])
        return resp.json_data

    def create_ephemeral_task(
        self,
        title_suffix: str,
        database_id: str | None = None,
        status_key: str = "todo",
        priority_key: str = "medium",
        assignee_id: str | None = None,
        markdown: str | None = None,
        client: ApiClient | None = None,
    ) -> dict[str, Any]:
        api = client or self.api_client("admin")
        db_id = database_id or self.discover_seed_baseline()["database"]["id"]
        payload: dict[str, Any] = {
            "title": self.tag(title_suffix),
            "statusKey": status_key,
            "priorityKey": priority_key,
        }
        if assignee_id:
            payload["assigneeId"] = assignee_id
        if markdown:
            payload["markdown"] = markdown
        resp = assert_status(api.post(f"/api/v1/databases/{db_id}/items", json_body=payload), 201)
        item = resp.json_data["item"]
        self.cleanup.track_item(db_id, item["id"], item.get("pageId"))
        return item

    def create_ephemeral_api_key(
        self,
        name_suffix: str,
        scopes: list[str] | None = None,
        expires_in_days: int | None = None,
    ) -> tuple[dict[str, Any], str]:
        admin = self.api_client("admin")
        payload: dict[str, Any] = {
            "name": self.tag(name_suffix),
            "scopes": scopes or ["tasks:read", "tasks:write", "pages:read", "pages:write", "comments:write"],
        }
        if expires_in_days is not None:
            payload["expiresInDays"] = expires_in_days
        resp = assert_status(admin.post("/api/v1/integrations/api-keys", json_body=payload), 201)
        key_meta = resp.json_data["apiKey"]
        plain_key = resp.json_data["plainKey"]
        self.cleanup.track_api_key(key_meta["id"])
        return key_meta, plain_key

    def create_ephemeral_member(self, role: str = "member", prefix: str = "e2e") -> tuple[dict[str, Any], str, str]:
        admin = self.api_client("admin")
        uid = uuid4().hex[:8]
        email = f"{prefix}-{self.run_id}-{uid}@teamdesk.local"
        password = f"Pass!{uid}99"
        resp = assert_status(
            admin.post(
                "/api/v1/members",
                json_body={
                    "email": email,
                    "password": password,
                    "displayName": self.tag(f"User {uid}"),
                    "role": role,
                },
            ),
            201,
        )
        member = resp.json_data["member"]
        # Deactivate on cleanup so synthetic user cannot pollute active sessions
        self.cleanup.register(
            f"deactivate_user:{member['userId']}",
            lambda mid=member["userId"]: self.api_client("admin").patch(
                f"/api/v1/members/{mid}", json_body={"isActive": False}
            ),
        )
        return member, email, password


@dataclass(frozen=True)
class TestCase:
    test_id: str
    tier: int
    area: int
    title: str
    fn: Callable[[E2EContext], None]

"""Shared opaque-box helpers, selectors, payload factories, and cleanup utilities for TeamDesk Notion Parity E2E."""

from __future__ import annotations

import base64
import datetime
import json
import re
import struct
import urllib.error
import urllib.parse
import urllib.request
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

from playwright.sync_api import Locator, Page

from e2e_config import (
    ADMIN_ACCOUNT,
    DEFAULT_TIMEOUT_MS,
    DESKTOP_VIEWPORT,
    MEMBER_ACCOUNT,
    MOBILE_TOUCH_MIN_PX,
    MOBILE_VIEWPORT,
    SHORT_TIMEOUT_MS,
    Selectors,
    VIEWER_ACCOUNT,
)
from e2e_helpers import (
    ApiClient,
    ApiResponse,
    E2EContext,
    TestCase,
    WsClient,
    WsClosedError,
    assert_no_horizontal_overflow,
    assert_status,
    assert_touch_target_size,
    http_to_ws_url,
    visible_sidebar,
)

__all__ = [
    "ADMIN_ACCOUNT",
    "ApiClient",
    "ApiResponse",
    "BinaryApiResponse",
    "DEFAULT_TIMEOUT_MS",
    "DESKTOP_VIEWPORT",
    "E2EContext",
    "MEMBER_ACCOUNT",
    "MOBILE_TOUCH_MIN_PX",
    "MOBILE_VIEWPORT",
    "ParitySelectors",
    "ParityTestCase",
    "SHORT_TIMEOUT_MS",
    "Selectors",
    "TestCase",
    "VIEWER_ACCOUNT",
    "WsClient",
    "WsClosedError",
    "api_get_with_params",
    "assert_no_horizontal_overflow",
    "assert_status",
    "assert_touch_target_size",
    "build_multipart_body",
    "build_query_path",
    "connect_ws_for_role",
    "confirm_bulk_delete_if_modal",
    "drag_by_offset",
    "drag_locator_to_locator",
    "ensure_realtime_connected",
    "ensure_timeline_tab",
    "extract_api_list",
    "fetch_binary",
    "http_to_ws_url",
    "iso_date_offset",
    "iso_datetime_offset",
    "make_minimal_gif",
    "make_minimal_jpeg",
    "make_minimal_png",
    "make_minimal_webp",
    "make_oversized_png_payload",
    "make_paragraph_doc",
    "make_spoofed_png_payload",
    "make_svg_xss_payload",
    "make_yjs_dummy_update_b64",
    "open_command_palette",
    "open_page_more_menu",
    "open_slash_menu_and_pick",
    "pick_emoji_in_picker",
    "reset_browser_ui_prefs",
    "run_dual_viewport_parity",
    "select_editor_text",
    "select_option_matching",
    "set_theme_mode_via_ui",
    "track_comment",
    "track_database_property",
    "track_database_view",
    "track_favorite",
    "track_mark_all_notifications_read",
    "track_temp_file",
    "upload_file_multipart",
    "upload_tiny_png",
    "visible_sidebar",
    "wait_for_page_saved",
    "ws_assert_no_matching_event",
    "ws_join_page_and_confirm",
]


# ==============================================================================
# 1. M5-Compatible Test Metadata
# ==============================================================================


@dataclass(frozen=True)
class ParityTestCase(TestCase):
    """Frozen TestCase subclass adding Notion Parity phase (1..4) and feature tags (F02..F39)."""

    phase: int = 1
    features: tuple[str, ...] = ()


# ==============================================================================
# 2. Semantic ARIA/Role/Test-ID Selectors for Phases 1–4
# ==============================================================================


class ParitySelectors:
    """Resilient semantic selectors aligned with PROJECT.md & opaque-box requirements."""

    # Phase 1: Shell, Unified Top Bar, Theme, Toast, Page Header, Side-Peek
    TOP_BAR = "header:visible"
    BREADCRUMB_NAV = 'nav[aria-label="Breadcrumb"]'
    TOAST_REGION = '[role="status"]'
    SIDEBAR_RESIZE_HANDLE = (
        'aside:visible [role="separator"], '
        'aside:visible [data-testid="sidebar-resize-handle"], '
        'aside:visible [aria-label*="độ rộng"], '
        'aside:visible [aria-label*="resize" i]'
    )
    RENAME_DIALOG_NAME = "Đổi tên trang"
    RENAME_INPUT_PH = "Nhập tiêu đề trang mới..."
    RENAME_SUBMIT_BTN = "Lưu tên"

    FAVORITE_BTN_RE = re.compile(r"yêu thích|favorite|bỏ yêu thích|gỡ yêu thích", re.I)
    PAGE_MORE_BTN_RE = re.compile(r"tùy chọn trang|menu trang|thêm tùy chọn|page menu|\.\.\.|•••", re.I)
    THEME_TOGGLE_RE = re.compile(r"giao diện|chế độ tối|chế độ sáng|dark|light", re.I)
    UNDO_BTN_RE = re.compile(r"hoàn tác|undo", re.I)

    # Phase 2: Block Editor
    BUBBLE_TOOLBAR = (
        '[data-testid="editor-bubble-menu"], '
        '[role="toolbar"][aria-label="Thanh định dạng nổi"], '
        '[role="toolbar"][aria-label="Thanh định dạng văn bản"], '
        '[role="toolbar"]:visible'
    )
    BLOCK_HANDLE_ADD = (
        '[data-testid="block-handle-add"], '
        'button[aria-label*="Thêm khối" i], '
        'button[aria-label*="Chèn khối" i], '
        'button[aria-label*="Add block" i]'
    )
    BLOCK_HANDLE_DRAG = (
        '[data-testid="block-handle-drag"], '
        'button[aria-label*="Kéo khối" i], '
        'button[aria-label*="Tùy chọn khối" i], '
        'button[aria-label*="Drag" i]'
    )
    TOGGLE_NODE = '.ProseMirror details, .ProseMirror [data-type="details"]'
    CALLOUT_NODE = '.ProseMirror [data-type="callout"], .ProseMirror blockquote[data-callout-variant]'
    MENTION_NODE = '.ProseMirror [data-type="mention"], .ProseMirror [data-mention-id]'
    LINKED_DB_NODE = (
        '[data-type="linkedDatabase"], '
        '[data-testid^="inline-database-"], '
        'section[aria-label*="Bảng công việc"]'
    )
    EMPTY_STARTER = '[data-testid="empty-page-starter"]'

    # Phase 3: Database Views, Filter/Sort, Timeline, Calendar, Gallery, Search
    VIEW_TABLIST = 'div[role="tablist"][aria-label="Chế độ xem"], div[role="tablist"][aria-label="Chế độ xem bảng công việc"]'
    TIMELINE_TODAY_MARKER = '[data-testid="timeline-today-marker"]'
    TIMELINE_BAR_PREFIX = "timeline-bar-"
    CALENDAR_CELL = '[data-date], [data-testid^="calendar-day-"]'
    GALLERY_CARD = '[data-testid^="gallery-card-"], article'

    # Phase 4: Inline Comments, Inbox, Activity, Yjs, Version History
    COMMENT_ANCHOR = ".ProseMirror [data-comment-anchor], .ProseMirror mark[data-anchor-id], .ProseMirror [data-anchor-id]"
    COMMENT_SECTION = 'section[aria-label="Bình luận"]'
    INBOX_LINK_RE = re.compile(r"hộp thư đến|inbox", re.I)
    ACTIVITY_PANEL = '[data-testid="activity-log-panel"], section[aria-label*="Hoạt động" i], [aria-label*="Lịch sử hoạt động" i]'
    VERSION_DRAWER = (
        '[data-testid="page-version-history-drawer"], '
        '[data-testid="version-history-drawer"], '
        '[role="dialog"][aria-label*="Lịch sử phiên bản" i], '
        '[role="dialog"][aria-label*="Version" i]'
    )


# ==============================================================================
# 3. Pure-Stdlib Multipart Upload, Binary Download & Payload Factories
# ==============================================================================


@dataclass
class BinaryApiResponse:
    """Raw-byte HTTP response preserving image magic bytes and response headers."""

    status: int
    headers: dict[str, str]
    body: bytes

    def header(self, name: str, default: str | None = None) -> str | None:
        target = name.lower()
        for k, v in self.headers.items():
            if k.lower() == target:
                return v
        return default


def build_multipart_body(
    field_name: str,
    filename: str,
    content: bytes,
    content_type: str,
    extra_fields: dict[str, str] | None = None,
) -> tuple[bytes, str]:
    """Construct an RFC 7578 multipart/form-data payload with a unique boundary."""
    boundary = f"----TeamDeskE2E{uuid4().hex}"
    parts: list[bytes] = []
    if extra_fields:
        for k, v in extra_fields.items():
            parts.append(
                (
                    f"--{boundary}\r\n"
                    f'Content-Disposition: form-data; name="{k}"\r\n\r\n'
                    f"{v}\r\n"
                ).encode("utf-8")
            )
    parts.append(
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'
            f"Content-Type: {content_type}\r\n\r\n"
        ).encode("utf-8")
        + content
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), boundary


def upload_file_multipart(
    client: ApiClient,
    filename: str,
    content: bytes,
    content_type: str,
    field_name: str = "file",
    extra_headers: dict[str, str] | None = None,
) -> ApiResponse:
    """Send a multipart/form-data file upload to POST /api/v1/uploads."""
    body, boundary = build_multipart_body(field_name, filename, content, content_type)
    headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
    if extra_headers:
        headers.update(extra_headers)
    return client.request("POST", "/api/v1/uploads", raw_body=body, headers=headers)


def fetch_binary(
    client: ApiClient,
    path: str,
    headers: dict[str, str] | None = None,
    use_bearer: bool = True,
    timeout: float = 15.0,
) -> BinaryApiResponse:
    """Perform a GET request using client auth/cookies and return unmodified raw bytes."""
    url = path if path.startswith("http") else f"{client.base_url}{path}"
    req_headers: dict[str, str] = dict(client.default_headers)
    if use_bearer and client.bearer_token and "Authorization" not in (headers or {}):
        req_headers["Authorization"] = f"Bearer {client.bearer_token}"
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url=url, headers=req_headers, method="GET")
    try:
        with client._opener.open(req, timeout=timeout) as resp:
            return BinaryApiResponse(
                status=resp.status,
                headers=dict(resp.headers.items()),
                body=resp.read(),
            )
    except urllib.error.HTTPError as err:
        return BinaryApiResponse(
            status=err.code,
            headers=dict(err.headers.items()) if err.headers else {},
            body=err.read(),
        )


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def make_minimal_png() -> bytes:
    """Generate a valid 1x1 RGBA PNG with exact CRC32 checksums (Chromium decodable)."""
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = _png_chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
    raw_scanline = b"\x00\x3b\x82\xf6\xff"
    idat = _png_chunk(b"IDAT", zlib.compress(raw_scanline))
    iend = _png_chunk(b"IEND", b"")
    return sig + ihdr + idat + iend


def make_minimal_jpeg() -> bytes:
    """Return a valid 1x1 grayscale JFIF JPEG (magic FF D8 FF E0 ... FF D9)."""
    return base64.b64decode(
        "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkK"
        "DA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A"
        "n4//2Q=="
    )


def make_minimal_gif() -> bytes:
    """Return a valid 1x1 transparent GIF89a image (43 bytes)."""
    return base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")


def make_minimal_webp() -> bytes:
    """Return a valid 1x1 lossless VP8L WebP image (RIFF....WEBPVP8L...)."""
    return base64.b64decode("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=")


def make_svg_xss_payload() -> bytes:
    """Return an adversarial SVG payload containing inline XSS event handler & script."""
    return b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>'


def make_spoofed_png_payload() -> bytes:
    """Return non-PNG HTML/script bytes intended to test server-side magic-byte validation."""
    return b"<html><body><script>window.__xss=99;</script></body></html>"


def make_oversized_png_payload(size_bytes: int = 5 * 1024 * 1024 + 4096) -> bytes:
    """Generate a valid PNG prefix padded beyond the 5 MiB upload limit."""
    base_png = make_minimal_png()
    pad_len = max(0, size_bytes - len(base_png))
    return base_png + (b"\x00" * pad_len)


def upload_tiny_png(client: ApiClient, filename: str = "tiny.png") -> dict[str, Any]:
    """Upload a valid 1x1 PNG via POST /api/v1/uploads and return the `upload` object."""
    resp = assert_status(upload_file_multipart(client, filename, make_minimal_png(), "image/png"), 201)
    assert isinstance(resp.json_data, dict) and "upload" in resp.json_data, f"Unexpected upload payload: {resp.text}"
    return resp.json_data["upload"]


def make_yjs_dummy_update_b64() -> str:
    """Return a minimal valid Yjs v1 empty state update encoded as base64."""
    return base64.b64encode(b"\x00\x00").decode("ascii")


def make_paragraph_doc(text: str) -> dict[str, Any]:
    """Return a minimal valid TipTap document containing a single text paragraph."""
    return {
        "type": "doc",
        "content": [{"type": "paragraph", "content": [{"type": "text", "text": text}]}],
    }


# ==============================================================================
# 4. Query-String & Date Helpers
# ==============================================================================


def build_query_path(path: str, params: dict[str, Any]) -> str:
    """Encode query parameters cleanly, JSON-serializing list/dict values and omitting None."""
    pairs: list[tuple[str, str]] = []
    for k, v in params.items():
        if v is None:
            continue
        if isinstance(v, (dict, list)):
            pairs.append((k, json.dumps(v, ensure_ascii=False, separators=(",", ":"))))
        elif isinstance(v, bool):
            pairs.append((k, "true" if v else "false"))
        else:
            pairs.append((k, str(v)))
    if not pairs:
        return path
    sep = "&" if "?" in path else "?"
    return f"{path}{sep}{urllib.parse.urlencode(pairs)}"


def api_get_with_params(client: ApiClient, path: str, params: dict[str, Any], **kwargs: Any) -> ApiResponse:
    """Issue GET with JSON-encoded filter/sort/search query params."""
    return client.get(build_query_path(path, params), **kwargs)


def iso_date_offset(days: int) -> str:
    """Return YYYY-MM-DD in UTC+7 (Asia/Ho_Chi_Minh) offset by `days` from today."""
    tz_vn = datetime.timezone(datetime.timedelta(hours=7))
    target = datetime.datetime.now(tz=tz_vn).date() + datetime.timedelta(days=days)
    return target.isoformat()


def iso_datetime_offset(days: int) -> str:
    """Return ISO-8601 UTC midnight timestamp for `iso_date_offset(days)` (for REST startDate/dueDate)."""
    return f"{iso_date_offset(days)}T00:00:00.000Z"


# ==============================================================================
# 5. TipTap Selection, Pointer Drag & Resilient UI Action Helpers
# ==============================================================================


def extract_api_list(payload: Any, *keys: str) -> list[Any]:
    """Extract a list from a JSON object using canonical API collection keys (e.g. notifications/activities/versions/items)."""
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        for key in (*keys, "items"):
            val = payload.get(key)
            if isinstance(val, list):
                return val
    raise KeyError(f"None of collection keys {(*keys, 'items')!r} found as list in payload keys={list(payload.keys()) if isinstance(payload, dict) else type(payload)}")


def pick_emoji_in_picker(page: Page, emoji_re: re.Pattern[str]) -> None:
    """Click an emoji button inside EmojiIconPicker by its rendered emoji glyph (aria-label holds the Vietnamese name)."""
    picker = page.locator('[role="dialog"]:visible').last
    picker.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    btn = picker.locator("button", has_text=emoji_re).first
    if btn.count() == 0:
        btn = page.locator("button", has_text=emoji_re).first
    btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    btn.click()


def ensure_timeline_tab(page: Page) -> None:
    """Switch to the Timeline view tab, creating it via '+ Timeline' when the database has only default views."""
    tab = page.get_by_role("tab", name=re.compile(r"Timeline|Dòng thời gian", re.I)).first
    if tab.count() > 0 and tab.is_visible():
        tab.click()
        return
    add_tl = page.get_by_role("button", name="+ Timeline", exact=True)
    add_tl.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    with page.expect_response(
        lambda r: "/views" in r.url and r.request.method == "POST" and r.status == 201,
        timeout=DEFAULT_TIMEOUT_MS,
    ):
        add_tl.click()
    tab.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    if tab.get_attribute("aria-selected") != "true":
        tab.click()


def confirm_bulk_delete_if_modal(page: Page) -> None:
    """Confirm the 'Xác nhận xóa hàng loạt' safety modal when triggered by Table bulk delete."""
    confirm_dialog = page.get_by_role("dialog", name=re.compile(r"Xác nhận xóa hàng loạt", re.I))
    confirm_dialog.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
    confirm_dialog.get_by_role("button", name=re.compile(r"Xác nhận xóa", re.I)).click()


def select_editor_text(page: Page, target_text: str, editor_selector: str = Selectors.PROSEMIRROR) -> None:
    """Focus ProseMirror, select an exact substring via DOM TreeWalker + Range, and emit selection events."""
    pm = page.locator(editor_selector).first
    pm.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    # Click/focus ProseMirror BEFORE setting DOM Range so TipTap's view.hasFocus() is true for BubbleMenu.
    if not page.evaluate(
        "(sel) => { const r = document.querySelector(sel); return Boolean(r && r.contains(document.activeElement)); }",
        editor_selector,
    ):
        pm.click()
    found = page.evaluate(
        """({ selector, needle }) => {
            const root = document.querySelector(selector);
            if (!root) return false;
            root.focus();
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            let node = walker.nextNode();
            while (node) {
                const text = node.textContent || "";
                const idx = text.indexOf(needle);
                if (idx !== -1) {
                    const range = document.createRange();
                    range.setStart(node, idx);
                    range.setEnd(node, idx + needle.length);
                    const sel = window.getSelection();
                    if (!sel) return false;
                    sel.removeAllRanges();
                    sel.addRange(range);
                    document.dispatchEvent(new Event("selectionchange"));
                    root.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
                    return true;
                }
                node = walker.nextNode();
            }
            return false;
        }""",
        {"selector": editor_selector, "needle": target_text},
    )
    assert found, f"Could not locate text {target_text!r} inside {editor_selector!r} to select"


def drag_by_offset(page: Page, handle: Locator, dx: float, dy: float = 0.0, steps: int = 14) -> None:
    """Perform a multi-step pointer drag by (dx, dy), overcoming @dnd-kit's >8px activation threshold."""
    handle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    box = handle.bounding_box()
    assert box is not None, "Drag handle bounding box is None"
    start_x = box["x"] + box["width"] / 2.0
    start_y = box["y"] + box["height"] / 2.0
    page.mouse.move(start_x, start_y)
    page.mouse.down()
    # Initial nudge to activate PointerSensor distance threshold
    nudge_x = start_x + (10.0 if dx > 0 else (-10.0 if dx < 0 else 0.0))
    nudge_y = start_y + (10.0 if dy > 0 else (-10.0 if dy < 0 else 0.0))
    page.mouse.move(nudge_x, nudge_y, steps=3)
    page.mouse.move(start_x + dx, start_y + dy, steps=steps)
    page.mouse.up()


def drag_locator_to_locator(
    page: Page,
    source: Locator,
    target: Locator,
    target_offset_y_ratio: float = 0.5,
    steps: int = 16,
) -> None:
    """Multi-step pointer drag from source locator center to target locator (with vertical ratio)."""
    source.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    target.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    source.scroll_into_view_if_needed()
    target.scroll_into_view_if_needed()
    src_box = source.bounding_box()
    dst_box = target.bounding_box()
    assert src_box is not None and dst_box is not None, "Source or target bounding box unavailable for drag"

    sx = src_box["x"] + src_box["width"] / 2.0
    sy = src_box["y"] + src_box["height"] / 2.0
    tx = dst_box["x"] + dst_box["width"] / 2.0
    ty = dst_box["y"] + dst_box["height"] * target_offset_y_ratio

    page.mouse.move(sx, sy)
    page.mouse.down()
    # Move >8px towards target to activate PointerSensor
    dx = tx - sx
    dy = ty - sy
    dist = max((dx * dx + dy * dy) ** 0.5, 1.0)
    nudge = min(12.0, dist)
    page.mouse.move(sx + (dx / dist) * nudge, sy + (dy / dist) * nudge, steps=3)
    page.mouse.move(tx, ty, steps=steps)
    page.mouse.up()


def wait_for_page_saved(page: Page, timeout: int = DEFAULT_TIMEOUT_MS) -> None:
    """Wait until the page autosave indicator displays 'Đã lưu'."""
    page.get_by_text(Selectors.PAGE_SAVE_DONE, exact=False).first.wait_for(state="visible", timeout=timeout)


def open_slash_menu_and_pick(
    page: Page,
    query: str,
    option_pattern: str | re.Pattern[str],
    editor_selector: str = Selectors.PROSEMIRROR,
) -> None:
    """Type /{query} inside ProseMirror, await the Slash Command Menu, and click the matching option."""
    pm = page.locator(editor_selector).first
    pm.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    page.keyboard.type(f"/{query}")
    listbox = page.locator(Selectors.SLASH_LISTBOX)
    listbox.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    pat = re.compile(option_pattern, re.I) if isinstance(option_pattern, str) else option_pattern
    opt = listbox.locator(Selectors.SLASH_OPTION).filter(has_text=pat).first
    opt.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
    opt.click()


def select_option_matching(select_loc: Locator, pattern: re.Pattern[str]) -> str:
    """Select the first <option> whose visible text or value matches `pattern`, returning its matched label."""
    select_loc.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    options = select_loc.locator("option")
    count = options.count()
    seen: list[tuple[str, str]] = []
    for idx in range(count):
        opt = options.nth(idx)
        label = (opt.inner_text() or "").strip()
        val = opt.get_attribute("value") or ""
        seen.append((val, label))
        if pattern.search(label) or pattern.search(val):
            if val:
                select_loc.select_option(value=val)
            else:
                select_loc.select_option(label=label)
            return label or val
    raise AssertionError(f"No <option> matching {pattern.pattern!r} found; available options: {seen}")


def open_page_more_menu(page: Page) -> Locator:
    """Click the unified Top Bar Page `•••` button and wait for its menu/popover."""
    header = page.locator(ParitySelectors.TOP_BAR).first
    header.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    trigger = header.get_by_role("button", name=ParitySelectors.PAGE_MORE_BTN_RE).or_(
        header.locator('button[aria-haspopup="menu"]')
    ).first
    trigger.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    trigger.click()
    menu = page.locator('[role="menu"]:visible, [data-testid="page-more-menu"]:visible').first
    menu.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
    return menu


def open_command_palette(page: Page) -> Locator:
    """Open the Command Palette via Control+k and return its dialog locator."""
    page.keyboard.press("Control+k")
    dialog = page.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
    dialog.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    return dialog


def set_theme_mode_via_ui(page: Page, target_theme: str = "dark") -> None:
    """Toggle UI theme to 'dark' or 'light' via Command Palette Quick Action or Sidebar menu."""
    current = page.evaluate("() => document.documentElement.getAttribute('data-theme') || 'light'")
    if current == target_theme:
        return
    # Try sidebar toggle button directly if visible
    sb = visible_sidebar(page)
    direct = sb.get_by_role("button", name=ParitySelectors.THEME_TOGGLE_RE).first
    if direct.count() > 0 and direct.is_visible():
        direct.click()
        after = page.evaluate("() => document.documentElement.getAttribute('data-theme') || 'light'")
        if after == target_theme:
            return
    # Fallback: Command Palette quick action
    dialog = open_command_palette(page)
    inp = dialog.locator("input").first
    inp.fill("giao diện" if target_theme == "dark" else "sáng")
    action = dialog.get_by_role("button", name=ParitySelectors.THEME_TOGGLE_RE).or_(
        dialog.get_by_role("option", name=ParitySelectors.THEME_TOGGLE_RE)
    ).first
    if action.count() == 0:
        inp.fill("dark" if target_theme == "dark" else "light")
        action = dialog.get_by_role("button", name=ParitySelectors.THEME_TOGGLE_RE).or_(
            dialog.get_by_role("option", name=ParitySelectors.THEME_TOGGLE_RE)
        ).first
    action.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
    action.click()
    page.wait_for_function(
        "(expected) => (document.documentElement.getAttribute('data-theme') || 'light') === expected",
        arg=target_theme,
        timeout=SHORT_TIMEOUT_MS,
    )


def ensure_realtime_connected(page: Page, timeout: int = DEFAULT_TIMEOUT_MS) -> None:
    """Wait for the sidebar 'Realtime' indicator confirming live WebSocket attachment."""
    visible_sidebar(page).get_by_text("Realtime", exact=True).wait_for(state="visible", timeout=timeout)


def reset_browser_ui_prefs(page: Page) -> None:
    """Clear localStorage UI preference keys (theme, sidebar width, recents, peek mode)."""
    page.evaluate("() => { window.localStorage.clear(); document.documentElement.removeAttribute('data-theme'); }")


def run_dual_viewport_parity(
    ctx: E2EContext,
    label: str,
    desktop_fn: Callable[[Page], None],
    mobile_fn: Callable[[Page], None],
    role: str = "admin",
) -> None:
    """Execute desktop (1440x900) and mobile (390x844) parity checks with screenshots and overflow audits."""
    desktop_ctx = ctx.new_browser_context(role=role, viewport=DESKTOP_VIEWPORT)
    try:
        dp = desktop_ctx.new_page()
        desktop_fn(dp)
        assert_no_horizontal_overflow(dp, f"{label} desktop 1440x900")
        dp.screenshot(path=str(ctx.screenshot_dir / f"{label}_desktop.png"))
    finally:
        desktop_ctx.close()

    mobile_ctx = ctx.new_browser_context(role=role, viewport=MOBILE_VIEWPORT)
    try:
        mp = mobile_ctx.new_page()
        mobile_fn(mp)
        assert_no_horizontal_overflow(mp, f"{label} mobile 390x844")
        mp.screenshot(path=str(ctx.screenshot_dir / f"{label}_mobile.png"))
    finally:
        mobile_ctx.close()


# ==============================================================================
# 6. WebSocket Protocol Helpers
# ==============================================================================


def connect_ws_for_role(
    ctx: E2EContext,
    role: str = "admin",
    use_cookie: bool = False,
    extra_headers: dict[str, str] | None = None,
    timeout: float = 5.0,
) -> WsClient:
    """Open an authenticated RFC 6455 WsClient to /ws for the given role."""
    client = ctx.api_client(role)
    token = client.bearer_token or client.get_cookie_value("teamdesk_token")
    assert token, f"Missing auth token for role {role!r}"
    headers: dict[str, str] = {}
    if use_cookie:
        headers["Cookie"] = f"teamdesk_token={token}"
    else:
        headers["Authorization"] = f"Bearer {token}"
    if extra_headers:
        headers.update(extra_headers)
    return WsClient(http_to_ws_url(ctx.api_url), headers=headers, timeout=timeout)


def ws_join_page_and_confirm(ws: WsClient, page_id: str, timeout: float = 5.0) -> dict[str, Any]:
    """Send join_page and await presence:update confirmation for page:{page_id}."""
    ws.send_json({"type": "join_page", "pageId": page_id})
    return ws.wait_for_event(
        lambda e: e.get("type") == "presence:update" and e.get("roomId") == f"page:{page_id}",
        timeout=timeout,
    )


def ws_assert_no_matching_event(
    ws: WsClient,
    forbidden_predicate: Callable[[dict[str, Any]], bool],
    label: str,
    timeout: float = 5.0,
) -> list[dict[str, Any]]:
    """Deterministically assert zero forbidden WS frames arrived using a ping->pong fence."""
    ws.send_json({"type": "ping"})
    _, prior = ws.drain_until_event(lambda e: e.get("type") == "pong", timeout=timeout)
    leaked = [evt for evt in prior if forbidden_predicate(evt)]
    assert not leaked, f"Unexpected leaked WS event(s) during {label}: {leaked}"
    return prior


# ==============================================================================
# 7. Cleanup Registration Helpers (Built Read-Only on ctx.cleanup.register)
# ==============================================================================


def track_favorite(ctx: E2EContext, client: ApiClient, target_type: str, target_id: str) -> None:
    """Register LIFO cleanup to un-favorite a page or database for the owning user."""
    ctx.cleanup.register(
        f"unfavorite:{target_type}:{target_id}",
        lambda c=client, tt=target_type, tid=target_id: c.delete(f"/api/v1/favorites/{tt}/{tid}"),
    )


def track_database_view(ctx: E2EContext, database_id: str, view_id: str) -> None:
    """Register LIFO cleanup to delete an added database view."""
    ctx.cleanup.register(
        f"delete_view:{database_id}:{view_id}",
        lambda db=database_id, vid=view_id: ctx.api_client("admin").delete(
            f"/api/v1/databases/{db}/views/{vid}"
        ),
    )


def track_database_property(ctx: E2EContext, database_id: str, property_id: str) -> None:
    """Register LIFO cleanup to delete an added custom database property."""
    ctx.cleanup.register(
        f"delete_prop:{database_id}:{property_id}",
        lambda db=database_id, pid=property_id: ctx.api_client("admin").delete(
            f"/api/v1/databases/{db}/properties/{pid}"
        ),
    )


def track_comment(ctx: E2EContext, page_id: str, comment_id: str) -> None:
    """Register LIFO cleanup to delete a comment created on a shared page."""
    ctx.cleanup.register(
        f"delete_comment:{page_id}:{comment_id}",
        lambda pid=page_id, cid=comment_id: ctx.api_client("admin").delete(
            f"/api/v1/comments/{cid}"
        ),
    )


def track_mark_all_notifications_read(ctx: E2EContext, role: str) -> None:
    """Register LIFO cleanup to mark all notifications read for `role` after test completion."""
    ctx.cleanup.register(
        f"read_all_notifs:{role}",
        lambda r=role: ctx.api_client(r).post("/api/v1/notifications/read-all"),
    )


def track_temp_file(ctx: E2EContext, file_path: Path) -> None:
    """Register LIFO cleanup to unlink a temporary test artifact file."""
    ctx.cleanup.register(
        f"unlink_temp:{file_path.name}",
        lambda p=file_path: p.unlink(missing_ok=True),
    )

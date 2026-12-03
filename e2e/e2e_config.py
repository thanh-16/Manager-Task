"""Shared configuration, seed constants, viewports, and resilient selector constants for TeamDesk E2E."""

from __future__ import annotations

import os
import re
import urllib.parse
from dataclasses import dataclass
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
_ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_INLINE_COMMENT_RE = re.compile(r"\s+#.*$")


def load_dotenv_file(env_path: Path | None = None) -> dict[str, str]:
    """Parse a .env file with zero external dependencies without overwriting existing os.environ keys."""
    target = env_path if env_path is not None else (ROOT_DIR / ".env")
    loaded: dict[str, str] = {}
    if not target.is_file():
        return loaded

    for raw_line in target.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue

        key, raw_value = line.split("=", 1)
        key = key.strip()
        if not _ENV_KEY_RE.match(key):
            continue

        value = raw_value.strip()
        if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
            value = value[1:-1].replace('\\"', '"').replace("\\\\", "\\")
        elif len(value) >= 2 and value[0] == "'" and value[-1] == "'":
            value = value[1:-1]
        else:
            value = _INLINE_COMMENT_RE.sub("", value).strip()

        loaded[key] = value
        if key not in os.environ:
            os.environ[key] = value

    return loaded


def validate_test_database_url(url: str | None) -> str:
    """Verify that an E2E PostgreSQL URL targets a dedicated '*test*' database unless explicitly overridden."""
    if not url or not url.strip():
        raise RuntimeError(
            "E2E database URL is not configured. Set E2E_DATABASE_URL or TEST_DATABASE_URL "
            "pointing to a dedicated '*test*' PostgreSQL database (e.g. 'teamdesk_test')."
        )

    cleaned = url.strip()
    parsed = urllib.parse.urlparse(cleaned)
    scheme = parsed.scheme.lower()
    if scheme not in ("postgres", "postgresql") and not scheme.startswith("postgresql+"):
        raise RuntimeError(
            "Invalid E2E database URL scheme (expected postgresql:// or postgres://). "
            "Set E2E_DATABASE_URL or TEST_DATABASE_URL to a valid PostgreSQL connection string."
        )

    db_name = urllib.parse.unquote(parsed.path.lstrip("/").split("/", 1)[0]).strip()
    if not db_name:
        raise RuntimeError(
            "E2E database URL is missing a database name in its path "
            "(expected a dedicated '*test*' database such as 'teamdesk_test')."
        )

    allow_live = os.environ.get("ALLOW_LIVE_E2E_DB") == "true"
    if "test" not in db_name.lower() and not allow_live:
        raise RuntimeError(
            f"Refusing to run E2E against non-test PostgreSQL database '{db_name}' to prevent live data pollution. "
            "Set E2E_DATABASE_URL or TEST_DATABASE_URL to a '*test*' database (e.g. 'teamdesk_test'), "
            "or set ALLOW_LIVE_E2E_DB=true to override explicitly."
        )

    return cleaned


def resolve_default_database_url() -> str | None:
    """Resolve DEFAULT_DATABASE_URL strictly from E2E_DATABASE_URL or TEST_DATABASE_URL (never DATABASE_URL)."""
    raw_url = (os.environ.get("E2E_DATABASE_URL") or os.environ.get("TEST_DATABASE_URL") or "").strip()
    if not raw_url:
        return None
    return validate_test_database_url(raw_url)


# Load repo root .env before resolving defaults (existing shell env vars always take precedence)
load_dotenv_file(ROOT_DIR / ".env")

_API_PORT = (os.environ.get("API_PORT") or "4000").strip() or "4000"
_WEB_PORT = (os.environ.get("WEB_PORT") or "5173").strip() or "5173"

DEFAULT_SCREENSHOT_DIR = Path(os.environ.get("E2E_SCREENSHOT_DIR", str(ROOT_DIR / "e2e_out")))
DEFAULT_API_URL = (os.environ.get("E2E_API_URL") or f"http://127.0.0.1:{_API_PORT}").rstrip("/")
DEFAULT_WEB_URL = (os.environ.get("E2E_WEB_URL") or f"http://127.0.0.1:{_WEB_PORT}").rstrip("/")
DEFAULT_DATABASE_URL: str | None = resolve_default_database_url()

DESKTOP_VIEWPORT = {"width": 1440, "height": 900}
MOBILE_VIEWPORT = {"width": 390, "height": 844}

DEFAULT_TIMEOUT_MS = 10_000
SHORT_TIMEOUT_MS = 5_000
LONG_TIMEOUT_MS = 15_000
MOBILE_TOUCH_MIN_PX = 36


@dataclass(frozen=True)
class SeedAccount:
    role: str
    email: str
    password: str
    display_name: str
    quick_fill_label: str


ADMIN_ACCOUNT = SeedAccount(
    role="admin",
    email="admin@teamdesk.local",
    password="Admin@123456",
    display_name="Quang Thanh (Admin)",
    quick_fill_label="Admin",
)

MEMBER_ACCOUNT = SeedAccount(
    role="member",
    email="member@teamdesk.local",
    password="Member@123456",
    display_name="Minh Anh (Member)",
    quick_fill_label="Member",
)

VIEWER_ACCOUNT = SeedAccount(
    role="viewer",
    email="viewer@teamdesk.local",
    password="Viewer@123456",
    display_name="Khanh Linh (Viewer)",
    quick_fill_label="Viewer",
)

ACCOUNTS_BY_ROLE: dict[str, SeedAccount] = {
    "admin": ADMIN_ACCOUNT,
    "member": MEMBER_ACCOUNT,
    "viewer": VIEWER_ACCOUNT,
}

SEED_WORKSPACE_NAME = "TeamDesk HQ"
SEED_WORKSPACE_SLUG = "teamdesk-hq"
SEED_SPACE_NAME = "Engineering"
SEED_SPACE_SLUG = "engineering"
SEED_WELCOME_PAGE_TITLE = "Bắt đầu với TeamDesk"
SEED_DATABASE_NAME = "Sprint Tasks"

STATUS_KEYS = ("backlog", "todo", "in_progress", "review", "done")
PRIORITY_KEYS = ("low", "medium", "high", "urgent")
AGENT_SCOPES = ("pages:read", "pages:write", "tasks:read", "tasks:write", "comments:write")


class Selectors:
    """Centralized resilient UI selectors matching apps/web/src/**."""

    # Login (Notion 2-step flow: Step 1 email -> "Tiếp tục" -> Step 2 password -> submit)
    LOGIN_EMAIL_INPUT = "#login-email"
    LOGIN_CONTINUE_BTN = "Tiếp tục"
    LOGIN_PASSWORD_INPUT = "#login-password"
    LOGIN_SUBMIT_BTN = "Đăng nhập vào Workspace"

    # Shell & Navigation
    ASIDE = "aside"
    NAV_TREE = 'nav[aria-label="Cây tài liệu và bảng task"]'
    MOBILE_OPEN_MENU = "Mở menu điều hướng"
    MOBILE_CLOSE_MENU = "Đóng menu"
    SIDEBAR_COLLAPSE = "Thu gọn thanh bên"
    SIDEBAR_EXPAND = "Mở thanh bên"
    LOGOUT_BTN = "Đăng xuất"
    LINK_TRASH = "Thùng rác"
    LINK_SETTINGS = "Team & Agent Keys"

    # Editor & Slash Menu
    PROSEMIRROR = ".ProseMirror"
    SLASH_LISTBOX = '[role="listbox"][aria-label="Slash Command Menu"]'
    SLASH_OPTION = '[role="option"]'
    PAGE_TITLE_INPUT = "Tiêu đề trang"
    PAGE_ACTIONS_MENU = "Tùy chọn trang"
    PAGE_LOCK_BTN = "Khóa trang"
    PAGE_UNLOCK_BTN = "Mở khóa"
    PAGE_SAVE_DONE = "Đã lưu"
    PAGE_CONFLICT_RELOAD = "Tải bản mới nhất"

    # Command Palette
    COMMAND_PALETTE_DIALOG = "Tìm kiếm nhanh tài liệu và task"

    # Database & Kanban & Side-Peek
    KANBAN_COL_PREFIX = "kanban-col-"
    KANBAN_CARD_PREFIX = "kanban-card-"
    SIDE_PEEK_DIALOG = "Chi tiết công việc"
    SIDE_PEEK_CLOSE = "Đóng bảng chi tiết"
    SIDE_PEEK_OPEN_FULL = "Mở toàn trang"
    CREATE_TASK_SPLIT_BTN = "Tạo mới"
    CREATE_TASK_SPLIT_MENU = "Tạo mới từ mẫu"
    CREATE_TASK_MODAL_TITLE_PH = "Ví dụ: Hoàn thiện API đồng bộ WebSocket..."
    CREATE_TASK_MODAL_MD_PH = "## Mục tiêu\n- [ ] Checklist 1\n- [ ] Checklist 2"

    # Settings
    CREATED_API_KEY = '[data-testid="created-api-key"]'

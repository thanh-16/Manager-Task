"""Tier 1: 60 isolated happy-path feature tests (5 per Feature Inventory Area 1..12)."""

from __future__ import annotations

import json
import subprocess
import sys
from uuid import uuid4

from e2e_config import (
    ACCOUNTS_BY_ROLE,
    ADMIN_ACCOUNT,
    DEFAULT_TIMEOUT_MS,
    MEMBER_ACCOUNT,
    ROOT_DIR,
    SEED_DATABASE_NAME,
    SEED_SPACE_NAME,
    SEED_WELCOME_PAGE_TITLE,
    SEED_WORKSPACE_NAME,
    STATUS_KEYS,
    VIEWER_ACCOUNT,
    Selectors,
)
from e2e_helpers import (
    ApiClient,
    CleanupRegistry,
    E2EContext,
    TestCase,
    WsClient,
    add_database_filter_rule,
    assert_no_horizontal_overflow,
    assert_page_version,
    assert_status,
    clear_database_filters,
    drag_kanban_card_to_column,
    fill_property_date,
    http_to_ws_url,
    login_via_ui,
    open_page_actions_menu,
    select_property_option,
    set_database_sort,
    trash_row_for_title,
    visible_sidebar,
)


# ==============================================================================
# Area 1: Auth, Session & Security Hardening (T1-01-01 .. T1-01-05)
# ==============================================================================


def t1_01_01_login_quick_fill_and_redirect(ctx: E2EContext) -> None:
    bctx = ctx.new_browser_context(role=None)
    try:
        page = bctx.new_page()
        login_via_ui(page, ADMIN_ACCOUNT, ctx.web_url, use_quick_fill=True)
        assert "/login" not in page.url
        assert_no_horizontal_overflow(page, "SpaceHome 1440")
        cookies = bctx.cookies(ctx.web_url)
        token_cookie = next((c for c in cookies if c["name"] == "teamdesk_token"), None)
        assert token_cookie is not None and token_cookie.get("httpOnly") is True, (
            f"Expected HttpOnly teamdesk_token cookie, got {cookies}"
        )
    finally:
        bctx.close()


def t1_01_02_session_persistence_across_reload(ctx: E2EContext) -> None:
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        page.wait_for_selector("text=Bảng công việc", timeout=DEFAULT_TIMEOUT_MS)
        page.reload(wait_until="networkidle")
        assert "/login" not in page.url
        page.wait_for_selector("text=Bảng công việc", timeout=DEFAULT_TIMEOUT_MS)
        session_resp = assert_status(ctx.api_client("admin").get("/api/v1/auth/session"), 200)
        assert session_resp.json_data["authenticated"] is True
    finally:
        bctx.close()


def t1_01_03_logout_and_token_revocation(ctx: E2EContext) -> None:
    _, email, password = ctx.create_ephemeral_member(role="member", prefix="logout")
    api = ctx.new_api_client(email, password)
    old_bearer = api.bearer_token
    assert old_bearer

    bctx = ctx.new_browser_context(role=None)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/login", wait_until="networkidle")
        page.locator(Selectors.LOGIN_EMAIL_INPUT).fill(email)
        page.locator(Selectors.LOGIN_PASSWORD_INPUT).fill(password)
        page.get_by_role("button", name=Selectors.LOGIN_SUBMIT_BTN).click()
        page.wait_for_selector("text=Bảng công việc", timeout=DEFAULT_TIMEOUT_MS)

        # Capture token issued for browser context too
        browser_cookie = next((c["value"] for c in bctx.cookies(ctx.web_url) if c["name"] == "teamdesk_token"), None)
        assert browser_cookie

        visible_sidebar(page).get_by_label(Selectors.LOGOUT_BTN).click()
        page.wait_for_url("**/login", timeout=DEFAULT_TIMEOUT_MS)
        page.goto(ctx.web_url, wait_until="networkidle")
        page.wait_for_url("**/login", timeout=DEFAULT_TIMEOUT_MS)

        # Prior browser JWT must be revoked via token_version increment [M1]
        probe = ApiClient(ctx.api_url)
        probe.bearer_token = browser_cookie
        assert_status(probe.get("/api/v1/auth/me"), 401)
    finally:
        bctx.close()


def t1_01_04_profile_display_name_and_workspace_rename(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    orig_ws_name = seed["workspace"]["name"]
    orig_admin_name = seed["admin_user"]["displayName"]

    admin = ctx.api_client("admin")
    ctx.cleanup.track_workspace_name(orig_ws_name)
    ctx.cleanup.register(
        "restore_admin_display_name",
        lambda: admin.patch("/api/v1/auth/me", json_body={"displayName": orig_admin_name}),
    )

    new_ws_name = ctx.tag("HQ")[:60]
    new_display = ctx.tag("Thanh Lead")[:60]
    assert_status(admin.patch("/api/v1/workspace", json_body={"name": new_ws_name}), 200)
    assert_status(admin.patch("/api/v1/auth/me", json_body={"displayName": new_display}), 200)

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        visible_sidebar(page).get_by_text(new_ws_name).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        visible_sidebar(page).get_by_text(new_display).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()
        admin.patch("/api/v1/workspace", json_body={"name": orig_ws_name})
        admin.patch("/api/v1/auth/me", json_body={"displayName": orig_admin_name})


def t1_01_05_password_change_and_relogin(ctx: E2EContext) -> None:
    _, email, old_password = ctx.create_ephemeral_member(role="member", prefix="pwd")
    new_password = f"NewPass!{uuid4().hex[:8]}"
    user_api = ctx.new_api_client(email, old_password)
    old_token = user_api.bearer_token

    resp = assert_status(
        user_api.patch(
            "/api/v1/auth/password",
            json_body={"currentPassword": old_password, "newPassword": new_password},
        ),
        200,
    )
    assert resp.status == 200

    # Old token revoked after password change [M1]
    stale = ApiClient(ctx.api_url)
    stale.bearer_token = old_token
    assert_status(stale.get("/api/v1/auth/me"), 401)

    bctx = ctx.new_browser_context(role=None)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/login", wait_until="networkidle")
        page.locator(Selectors.LOGIN_EMAIL_INPUT).fill(email)
        page.locator(Selectors.LOGIN_PASSWORD_INPUT).fill(new_password)
        page.get_by_role("button", name=Selectors.LOGIN_SUBMIT_BTN).click()
        page.wait_for_selector("text=Bảng công việc", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


# ==============================================================================
# Area 2: Team RBAC & Member Management (T1-02-01 .. T1-02-05)
# ==============================================================================


def t1_02_01_admin_creates_member_via_settings_ui(ctx: E2EContext) -> None:
    uid = uuid4().hex[:8]
    email = f"ui-member-{ctx.run_id}-{uid}@teamdesk.local"
    display_name = ctx.tag(f"UI Member {uid}")
    password = f"MemPass!{uid}"

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/settings/integrations", wait_until="networkidle")
        page.get_by_placeholder("Họ và tên").fill(display_name)
        page.get_by_placeholder("email@teamdesk.local").fill(email)
        page.get_by_placeholder("Mật khẩu (>= 8 ký tự)").fill(password)
        page.get_by_role("button", name="Thêm", exact=True).click()
        page.locator("table").get_by_text(display_name).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        # Track created user for deactivation in cleanup
        members = assert_status(ctx.api_client("admin").get("/api/v1/members"), 200).json_data["items"]
        created = next((m for m in members if m["email"] == email), None)
        assert created is not None
        ctx.cleanup.register(
            f"deactivate:{created['userId']}",
            lambda mid=created["userId"]: ctx.api_client("admin").patch(
                f"/api/v1/members/{mid}", json_body={"isActive": False}
            ),
        )

        # Verify new member can log in via UI
        bctx2 = ctx.new_browser_context(role=None)
        try:
            p2 = bctx2.new_page()
            p2.goto(f"{ctx.web_url}/login", wait_until="networkidle")
            p2.locator(Selectors.LOGIN_EMAIL_INPUT).fill(email)
            p2.locator(Selectors.LOGIN_PASSWORD_INPUT).fill(password)
            p2.get_by_role("button", name=Selectors.LOGIN_SUBMIT_BTN).click()
            p2.wait_for_selector("text=Bảng công việc", timeout=DEFAULT_TIMEOUT_MS)
        finally:
            bctx2.close()
    finally:
        bctx.close()


def t1_02_02_admin_updates_member_role_in_ui(ctx: E2EContext) -> None:
    member, _, _ = ctx.create_ephemeral_member(role="member", prefix="roleui")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/settings/integrations", wait_until="networkidle")
        role_select = page.get_by_label(f"Vai trò của {member['displayName']}")
        role_select.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/members/{member['userId']}/role" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            role_select.select_option("viewer")
        page.reload(wait_until="networkidle")
        assert page.get_by_label(f"Vai trò của {member['displayName']}").input_value() == "viewer"
    finally:
        bctx.close()


def t1_02_03_admin_deactivates_and_reactivates_member(ctx: E2EContext) -> None:
    member, email, password = ctx.create_ephemeral_member(role="member", prefix="toggle")
    user_id = member["userId"]
    admin = ctx.api_client("admin")
    user_api = ctx.new_api_client(email, password)

    assert_status(admin.patch(f"/api/v1/members/{user_id}", json_body={"isActive": False}), 200)
    assert_status(user_api.get("/api/v1/auth/me"), 401)

    assert_status(admin.patch(f"/api/v1/members/{user_id}", json_body={"isActive": True}), 200)
    res = user_api.login(email, password)
    assert_status(res, 200)


def t1_02_04_member_settings_and_workspace_write_capabilities(ctx: E2EContext) -> None:
    bctx = ctx.new_browser_context(role="member")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/settings/integrations", wait_until="networkidle")
        page.get_by_text("Chỉ quản trị viên (Admin) mới có quyền tạo và thu hồi Agent API Keys.").wait_for(
            timeout=DEFAULT_TIMEOUT_MS
        )
        assert page.get_by_role("button", name="Tạo Agent API Key").count() == 0
        assert page.get_by_role("button", name="Thêm", exact=True).count() == 0

        # Member can create page via SpaceHome
        page.goto(ctx.web_url, wait_until="networkidle")
        page.get_by_role("button", name="Tạo trang mới").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        created = ctx.create_ephemeral_page("MemberPage", client=ctx.api_client("member"))
        page.goto(f"{ctx.web_url}/pages/{created['id']}", wait_until="networkidle")
        page.get_by_label(Selectors.PAGE_TITLE_INPUT).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_02_05_viewer_read_only_ui_enforcement(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    ep_page = ctx.create_ephemeral_page("ViewerReadOnly")
    bctx = ctx.new_browser_context(role="viewer")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        assert page.get_by_role("button", name="Tạo trang mới").count() == 0
        assert visible_sidebar(page).get_by_label("Tạo Space mới").count() == 0

        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        assert page.get_by_role("button", name=Selectors.PAGE_LOCK_BTN).count() == 0
        assert page.get_by_role("button", name="Thêm trang con").count() == 0
        page.get_by_text("Tài khoản Viewer chỉ có quyền xem thảo luận.").wait_for(timeout=DEFAULT_TIMEOUT_MS)

        page.goto(f"{ctx.web_url}/databases/{seed['database']['id']}", wait_until="networkidle")
        assert page.get_by_role("button", name=Selectors.CREATE_TASK_SPLIT_BTN, exact=True).count() == 0
        assert page.get_by_role("button", name=Selectors.CREATE_TASK_SPLIT_MENU).count() == 0
        assert page.get_by_role("button", name="Thêm task").count() == 0

        page.goto(f"{ctx.web_url}/trash", wait_until="networkidle")
        assert page.get_by_role("button", name="Khôi phục").count() == 0
        assert page.get_by_role("button", name="Xóa vĩnh viễn").count() == 0
    finally:
        bctx.close()


# ==============================================================================
# Area 3: Realtime WebSocket Sync (T1-03-01 .. T1-03-05)
# ==============================================================================


def t1_03_01_ws_connection_indicator_and_presence_avatars(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("PresencePage")
    ctx_a = ctx.new_browser_context(role="admin")
    ctx_b = ctx.new_browser_context(role="member")
    try:
        pa = ctx_a.new_page()
        pb = ctx_b.new_page()
        pa.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pb.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")

        visible_sidebar(pa).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        visible_sidebar(pb).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pa.locator('[title*="Minh Anh"]').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pb.locator('[title*="Quang Thanh"]').wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        ctx_a.close()
        ctx_b.close()


def t1_03_02_live_kanban_card_upsert(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    db_id = seed["database"]["id"]
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        visible_sidebar(page).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        task = ctx.create_ephemeral_task("WSLiveCard", database_id=db_id, status_key="todo", client=ctx.api_client("member"))
        page.locator(f'[data-testid="kanban-col-todo"] >> text={task["title"]}').wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_03_03_live_kanban_move(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    db_id = seed["database"]["id"]
    task = ctx.create_ephemeral_task("WSMoveCard", database_id=db_id, status_key="backlog")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        visible_sidebar(page).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.locator(f'[data-testid="kanban-col-backlog"] >> text={task["title"]}').wait_for(timeout=DEFAULT_TIMEOUT_MS)

        assert_status(
            ctx.api_client("member").post(
                f"/api/v1/items/{task['id']}/move",
                json_body={"statusKey": "in_progress"},
            ),
            200,
        )
        page.locator(f'[data-testid="kanban-col-in_progress"] >> text={task["title"]}').wait_for(
            timeout=DEFAULT_TIMEOUT_MS
        )
    finally:
        bctx.close()


def t1_03_04_live_sidebar_tree_and_title_sync(ctx: E2EContext) -> None:
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        visible_sidebar(page).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        created = ctx.create_ephemeral_page("WSTreeCreate", client=ctx.api_client("member"))
        visible_sidebar(page).get_by_role("link", name=created["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        renamed = ctx.tag("WSTreeRenamed")
        assert_status(
            ctx.api_client("member").patch(
                f"/api/v1/pages/{created['id']}",
                json_body={"title": renamed, "rowVersion": created["rowVersion"]},
            ),
            200,
        )
        visible_sidebar(page).get_by_role("link", name=renamed).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_03_05_live_comment_resolve_and_actor_self_guard(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("WSCommentPage")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        visible_sidebar(page).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        # Admin starts typing locally; self-save / peer comment must not wipe active typing
        editor = page.locator(Selectors.PROSEMIRROR)
        editor.click()
        local_text = f"LocalDraft-{ctx.run_id}"
        page.keyboard.type(local_text)

        comment_text = ctx.tag("WSCommentBody")
        c_resp = assert_status(
            ctx.api_client("member").post(
                f"/api/v1/pages/{ep_page['id']}/comments",
                json_body={"body": comment_text},
            ),
            201,
        )
        comment_id = c_resp.json_data["comment"]["id"]
        page.get_by_text(comment_text).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_text("Thảo luận (1)").wait_for(timeout=DEFAULT_TIMEOUT_MS)

        assert_status(
            ctx.api_client("member").patch(
                f"/api/v1/comments/{comment_id}/resolve",
                json_body={"isResolved": True},
            ),
            200,
        )
        page.get_by_text("Thảo luận (0)").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert local_text in editor.inner_text()
    finally:
        bctx.close()


# ==============================================================================
# Area 4: Shared Contracts & Markdown <-> TipTap Fidelity (T1-04-01 .. T1-04-05)
# ==============================================================================


def t1_04_01_headings_inline_marks_and_divider_roundtrip(ctx: E2EContext) -> None:
    md = "# H1 Title\n## H2 Sub\n### H3 Minor\n**bold** *italic* ~~strike~~ `code`\n---"
    ep_page = ctx.create_ephemeral_page("MdInline", markdown=md)
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.locator("h1", has_text="H1 Title").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("h2", has_text="H2 Sub").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("h3", has_text="H3 Minor").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("strong", has_text="bold").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("em", has_text="italic").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("s", has_text="strike").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("code", has_text="code").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("hr").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.reload(wait_until="networkidle")
        pm.locator("h1", has_text="H1 Title").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_04_02_checklist_bullet_and_nested_lists(ctx: E2EContext) -> None:
    md = "- [x] Done item\n- [ ] Open item\n- Parent bullet\n  - Child bullet\n1. First step\n2. Second step"
    ep_page = ctx.create_ephemeral_page("MdLists", markdown=md)
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.locator('ul[data-type="taskList"] li[data-checked="true"]', has_text="Done item").wait_for(
            timeout=DEFAULT_TIMEOUT_MS
        )
        open_item = pm.locator('ul[data-type="taskList"] li[data-checked="false"]', has_text="Open item")
        open_item.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("ol li", has_text="First step").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        # Nested list check [M1]
        pm.locator("ul li ul li", has_text="Child bullet").wait_for(timeout=DEFAULT_TIMEOUT_MS)

        # Toggle checkbox and verify persistence across reload
        open_item.locator('input[type="checkbox"]').click()
        page.wait_for_selector(f"text={Selectors.PAGE_SAVE_DONE}", timeout=DEFAULT_TIMEOUT_MS)
        page.reload(wait_until="networkidle")
        pm.locator('ul[data-type="taskList"] li[data-checked="true"]', has_text="Open item").wait_for(
            timeout=DEFAULT_TIMEOUT_MS
        )
    finally:
        bctx.close()


def t1_04_03_code_block_and_callout_variant_fidelity(ctx: E2EContext) -> None:
    md = "```ts\nconst ok: boolean = true;\n```\n\n> [!TIP] Useful callout hint"
    ep_page = ctx.create_ephemeral_page("MdCallout", markdown=md)
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.locator("pre code", has_text="const ok: boolean = true;").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("blockquote", has_text="Useful callout hint").wait_for(timeout=DEFAULT_TIMEOUT_MS)

        detail = assert_status(ctx.api_client("admin").get(f"/api/v1/pages/{ep_page['id']}"), 200).json_data
        blocks = detail["page"]["contentJson"].get("content", [])
        blockquote = next((b for b in blocks if b.get("type") == "blockquote"), None)
        assert blockquote is not None
        assert (blockquote.get("attrs") or {}).get("calloutVariant") == "tip"
    finally:
        bctx.close()


def t1_04_04_safe_links_attributes(ctx: E2EContext) -> None:
    md = "Visit [Docs](https://example.com/docs) or [Mail](mailto:team@teamdesk.local)"
    ep_page = ctx.create_ephemeral_page("MdLinks", markdown=md)
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        a1 = pm.locator('a[href="https://example.com/docs"]')
        a1.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert a1.get_attribute("target") == "_blank"
        assert "noopener" in (a1.get_attribute("rel") or "")
        a2 = pm.locator('a[href="mailto:team@teamdesk.local"]')
        a2.wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_04_05_markdown_bidirectional_export(ctx: E2EContext) -> None:
    md = "# Export Heading\n\n- [x] Ship tests\n\n> [!TIP] Keep green\n\n```py\nprint(42)\n```"
    ep_page = ctx.create_ephemeral_page("MdExport", markdown=md)
    _, plain_key = ctx.create_ephemeral_api_key("MdExportReader", scopes=["pages:read"])
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})
    resp = assert_status(agent.get(f"/api/v1/agent/pages/{ep_page['id']}"), 200)
    exported_md = resp.json_data.get("markdown") or resp.json_data.get("page", {}).get("markdown", "")
    assert "# Export Heading" in exported_md
    assert "- [x] Ship tests" in exported_md
    assert "[!TIP]" in exported_md
    assert "print(42)" in exported_md


# ==============================================================================
# Area 5: Spaces & Private Teamspaces (T1-05-01 .. T1-05-05)
# ==============================================================================


def t1_05_01_create_public_space_via_sidebar_modal(ctx: E2EContext) -> None:
    space_name = ctx.tag("Product")[:40]
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        visible_sidebar(page).get_by_label("Tạo Space mới").click()
        dialog = page.get_by_role("dialog")
        dialog.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.get_by_placeholder("Ví dụ: Product, Backend...").fill(space_name)
        dialog.get_by_role("button", name="Tạo ngay").click()
        page.wait_for_url("**/spaces/**", timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("heading", name=space_name).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        space_id = page.url.split("/spaces/")[1].split("?")[0]
        ctx.cleanup.track_space(space_id)
        spaces = assert_status(ctx.api_client("admin").get("/api/v1/spaces"), 200).json_data["items"]
        assert any(s["id"] == space_id and s["name"] == space_name for s in spaces)
    finally:
        bctx.close()


def t1_05_02_switch_between_spaces_updates_tree(ctx: E2EContext) -> None:
    space2 = ctx.create_ephemeral_space("SpaceTwo")
    p2 = ctx.create_ephemeral_page("OnlyInSpaceTwo", space_id=space2["id"])

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        visible_sidebar(page).get_by_role("button", name=space2["name"]).click()
        page.wait_for_url(f"**/spaces/{space2['id']}", timeout=DEFAULT_TIMEOUT_MS)
        visible_sidebar(page).get_by_role("link", name=p2["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert visible_sidebar(page).get_by_role("link", name=SEED_WELCOME_PAGE_TITLE).count() == 0
    finally:
        bctx.close()


def t1_05_03_update_space_name_and_icon(ctx: E2EContext) -> None:
    space = ctx.create_ephemeral_space("RenameSrc")
    new_name = ctx.tag("RenameDst")[:40]
    resp = assert_status(
        ctx.api_client("admin").patch(f"/api/v1/spaces/{space['id']}", json_body={"name": new_name, "icon": "rocket"}),
        200,
    )
    assert resp.json_data["space"]["name"] == new_name

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/spaces/{space['id']}", wait_until="networkidle")
        page.get_by_role("heading", name=new_name).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_05_04_create_private_space_with_members(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admin_id = seed["admin_user"]["id"]
    member_row = next(m for m in seed["members"] if m["email"] == MEMBER_ACCOUNT.email)
    priv = ctx.create_ephemeral_space("PrivateOps", is_private=True, member_user_ids=[admin_id, member_row["userId"]])
    assert priv["isPrivate"] is True

    member_spaces = assert_status(ctx.api_client("member").get("/api/v1/spaces"), 200).json_data["items"]
    assert any(s["id"] == priv["id"] for s in member_spaces)
    assert_status(ctx.api_client("member").get(f"/api/v1/spaces/{priv['id']}/tree"), 200)


def t1_05_05_delete_empty_space(ctx: E2EContext) -> None:
    space = ctx.create_ephemeral_space("DeleteMe")
    assert_status(ctx.api_client("admin").delete(f"/api/v1/spaces/{space['id']}"), 200)
    spaces = assert_status(ctx.api_client("admin").get("/api/v1/spaces"), 200).json_data["items"]
    assert all(s["id"] != space["id"] for s in spaces)


# ==============================================================================
# Area 6: Hierarchical Pages & Trash Lifecycle (T1-06-01 .. T1-06-05)
# ==============================================================================


def t1_06_01_create_root_subpages_and_breadcrumbs(ctx: E2EContext) -> None:
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        page.get_by_role("button", name="Tạo trang mới").click()
        page.wait_for_url("**/pages/**", timeout=DEFAULT_TIMEOUT_MS)
        root_id = page.url.split("/pages/")[1].split("?")[0]
        ctx.cleanup.track_page(root_id)

        root_title = ctx.tag("RootDoc")
        page.get_by_label(Selectors.PAGE_TITLE_INPUT).fill(root_title)
        page.wait_for_selector(f"text={Selectors.PAGE_SAVE_DONE}", timeout=DEFAULT_TIMEOUT_MS)

        page.get_by_role("button", name="Thêm trang con", exact=True).click()
        page.wait_for_url(lambda u: "/pages/" in u and root_id not in u, timeout=DEFAULT_TIMEOUT_MS)
        child_id = page.url.split("/pages/")[1].split("?")[0]
        ctx.cleanup.track_page(child_id)
        page.locator('nav[aria-label="Breadcrumb"] a', has_text=root_title).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        child_title = ctx.tag("ChildDoc")
        page.get_by_label(Selectors.PAGE_TITLE_INPUT).fill(child_title)
        page.wait_for_selector(f"text={Selectors.PAGE_SAVE_DONE}", timeout=DEFAULT_TIMEOUT_MS)

        page.get_by_role("button", name="Thêm trang con", exact=True).click()
        page.wait_for_url(lambda u: "/pages/" in u and child_id not in u, timeout=DEFAULT_TIMEOUT_MS)
        grand_id = page.url.split("/pages/")[1].split("?")[0]
        ctx.cleanup.track_page(grand_id)

        bc = page.locator('nav[aria-label="Breadcrumb"]')
        bc.get_by_text(root_title).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        bc.get_by_text(child_title).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        visible_sidebar(page).get_by_role("link", name=child_title).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_06_02_page_autosave_and_version_increment(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("AutoSave")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        assert_page_version(page, 1)

        editor = page.locator(Selectors.PROSEMIRROR)
        editor.click()
        page.keyboard.type("AutoSave persistent body line")
        page.wait_for_selector(f"text={Selectors.PAGE_SAVE_DONE}", timeout=DEFAULT_TIMEOUT_MS)
        assert_page_version(page, 2)

        page.reload(wait_until="networkidle")
        editor.get_by_text("AutoSave persistent body line").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_06_03_reorder_and_reparent_page(ctx: E2EContext) -> None:
    space = ctx.create_ephemeral_space("MoveTree")
    pa = ctx.create_ephemeral_page("PageA", space_id=space["id"])
    pb = ctx.create_ephemeral_page("PageB", space_id=space["id"])
    pc = ctx.create_ephemeral_page("PageC", space_id=space["id"])
    admin = ctx.api_client("admin")

    # Move C between A and B
    assert_status(
        admin.post(
            f"/api/v1/pages/{pc['id']}/move",
            json_body={"parentPageId": None, "beforePageId": pa["id"], "afterPageId": pb["id"]},
        ),
        200,
    )
    tree = assert_status(admin.get(f"/api/v1/spaces/{space['id']}/tree"), 200).json_data
    ids = [p["id"] for p in tree["pages"]]
    assert ids == [pa["id"], pc["id"], pb["id"]], f"Unexpected order: {ids}"

    # Single-bound move: place A after B
    assert_status(
        admin.post(
            f"/api/v1/pages/{pa['id']}/move",
            json_body={"parentPageId": None, "beforePageId": pb["id"]},
        ),
        200,
    )
    tree2 = assert_status(admin.get(f"/api/v1/spaces/{space['id']}/tree"), 200).json_data
    ids2 = [p["id"] for p in tree2["pages"]]
    assert ids2 == [pc["id"], pb["id"], pa["id"]], f"Unexpected single-bound order: {ids2}"


def t1_06_04_duplicate_page(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("OriginalDoc", markdown="# Duplicated Spec\n- [x] Clone me")
    resp = assert_status(ctx.api_client("admin").post(f"/api/v1/pages/{ep_page['id']}/duplicate"), 201)
    dup = resp.json_data["page"]
    ctx.cleanup.track_page(dup["id"])
    assert dup["id"] != ep_page["id"]
    assert dup["rowVersion"] == 1
    assert ep_page["title"] in dup["title"]


def t1_06_05_lock_soft_delete_restore_and_permanent_delete(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("TrashFlow")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")

        menu = open_page_actions_menu(page)
        menu.get_by_role("menuitem", name=Selectors.PAGE_LOCK_BTN).click()
        page.wait_for_selector("text=Immutability Lock", timeout=DEFAULT_TIMEOUT_MS)
        menu = open_page_actions_menu(page)
        menu.get_by_role("menuitem", name=Selectors.PAGE_UNLOCK_BTN, exact=True).click()
        page.get_by_text("Immutability Lock").wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)

        menu = open_page_actions_menu(page)
        menu.get_by_role("menuitem", name=Selectors.PAGE_LOCK_BTN).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        menu.get_by_role("menuitem", name="Xóa", exact=True).click()
        page.wait_for_url("**/spaces/**", timeout=DEFAULT_TIMEOUT_MS)

        page.goto(f"{ctx.web_url}/trash", wait_until="networkidle")
        row = trash_row_for_title(page, ep_page["title"])
        row.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        row.get_by_role("button", name="Khôi phục").click()
        row.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)

        # Delete again and permanently purge via Trash confirm modal
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        menu = open_page_actions_menu(page)
        menu.get_by_role("menuitem", name="Xóa", exact=True).click()
        page.wait_for_url("**/spaces/**", timeout=DEFAULT_TIMEOUT_MS)
        page.goto(f"{ctx.web_url}/trash", wait_until="networkidle")

        row2 = trash_row_for_title(page, ep_page["title"])
        row2.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        row2.get_by_role("button", name="Xóa vĩnh viễn").click()
        confirm = page.get_by_role("dialog")
        confirm.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        confirm.get_by_role("button", name="Xóa vĩnh viễn").click()
        row2.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


# ==============================================================================
# Area 7: Task Databases, Properties, Views & Side-Peek (T1-07-01 .. T1-07-05)
# ==============================================================================


def t1_07_01_create_database_and_verify_schema_views(ctx: E2EContext) -> None:
    db_name = ctx.tag("Board")[:60]
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        visible_sidebar(page).get_by_label("Tạo bảng Task mới").click()
        dialog = page.get_by_role("dialog")
        dialog.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.get_by_placeholder("Ví dụ: Sprint 02 Tasks...").fill(db_name)
        dialog.get_by_role("button", name="Tạo ngay").click()
        page.wait_for_url("**/databases/**", timeout=DEFAULT_TIMEOUT_MS)

        db_id = page.url.split("/databases/")[1].split("?")[0]
        ctx.cleanup.track_database(db_id)
        page.get_by_role("heading", name=db_name).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        for status in STATUS_KEYS:
            page.locator(f'[data-testid="kanban-col-{status}"]').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("tab", name="Kanban Board").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("tab", name="Bảng chi tiết").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("tab", name="Danh sách").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_07_02_quick_add_modal_create_and_kanban_dnd(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("DnDBoard")
    db_id = db_bundle["database"]["id"]
    quick_title = ctx.tag("QuickTask")
    modal_title = ctx.tag("ModalTask")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")

        # Quick add in Todo
        page.get_by_label("Thêm task vào cột Todo").click()
        page.get_by_placeholder("Nhập tiêu đề task...").fill(quick_title)
        page.get_by_role("button", name="Thêm", exact=True).click()
        page.locator(f'[data-testid="kanban-col-todo"] >> text={quick_title}').wait_for(timeout=DEFAULT_TIMEOUT_MS)

        # Instant create via Split "Tạo mới" button -> opens Side-Peek directly
        page.get_by_role("button", name=Selectors.CREATE_TASK_SPLIT_BTN, exact=True).click()
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_label("Tiêu đề Task").fill(modal_title)
        drawer.locator(Selectors.PROSEMIRROR).click()
        page.keyboard.type("Spec Check")
        drawer.get_by_text(Selectors.PAGE_SAVE_DONE).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_label(Selectors.SIDE_PEEK_CLOSE).click()
        page.locator(f'[data-testid="kanban-col-todo"] >> text={modal_title}').wait_for(timeout=DEFAULT_TIMEOUT_MS)

        # Drag quick_title card from todo -> in_progress & track both UI-created items for teardown
        items = assert_status(ctx.api_client("admin").get(f"/api/v1/databases/{db_id}"), 200).json_data["items"]
        quick_item = next(i for i in items if i["title"] == quick_title)
        modal_item = next(i for i in items if i["title"] == modal_title)
        ctx.cleanup.track_item(db_id, quick_item["id"], quick_item.get("pageId"))
        ctx.cleanup.track_item(db_id, modal_item["id"], modal_item.get("pageId"))
        drag_kanban_card_to_column(page, quick_item["id"], "in_progress")
        page.locator(f'[data-testid="kanban-col-in_progress"] >> text={quick_title}').wait_for(
            timeout=DEFAULT_TIMEOUT_MS
        )

        page.reload(wait_until="networkidle")
        page.locator(f'[data-testid="kanban-col-in_progress"] >> text={quick_title}').wait_for(
            timeout=DEFAULT_TIMEOUT_MS
        )
    finally:
        bctx.close()


def t1_07_03_table_inline_edit_and_list_view_parity(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("TableListDB")
    db_id = db_bundle["database"]["id"]
    task = ctx.create_ephemeral_task("InlineTask", database_id=db_id, status_key="todo", priority_key="low")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name="Bảng chi tiết").click()
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}" in r.url and "/items/" not in r.url and r.request.method == "GET" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            with page.expect_response(
                lambda r: f"/api/v1/databases/{db_id}/items/{task['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
                timeout=DEFAULT_TIMEOUT_MS,
            ):
                select_property_option(page, f"Đổi trạng thái cho {task['title']}", "In Review")

        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{task['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            select_property_option(page, f"Đổi ưu tiên cho {task['title']}", "Urgent")

        page.reload(wait_until="networkidle")
        page.get_by_role("tab", name="Bảng chi tiết").click()
        status_cell = page.get_by_label(f"Đổi trạng thái cho {task['title']}")
        priority_cell = page.get_by_label(f"Đổi ưu tiên cho {task['title']}")
        assert status_cell.get_attribute("data-value") == "review"
        assert "In Review" in status_cell.inner_text()
        assert priority_cell.get_attribute("data-value") == "urgent"
        assert "Urgent" in priority_cell.inner_text()

        page.get_by_role("tab", name="Danh sách").click()
        list_row = page.locator("button", has_text=task["title"])
        list_row.get_by_text("In Review").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        list_row.get_by_text("Urgent").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_07_04_filter_and_sort_controls(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admin_id = seed["admin_user"]["id"]
    db_bundle = ctx.create_ephemeral_database("FilterSortDB")
    db_id = db_bundle["database"]["id"]

    t_alpha = ctx.create_ephemeral_task("AlphaTask", database_id=db_id, status_key="todo", priority_key="high", assignee_id=admin_id)
    t_beta = ctx.create_ephemeral_task("BetaTask", database_id=db_id, status_key="done", priority_key="low")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name="Bảng chi tiết").click()

        add_database_filter_rule(page, "status", "todo")
        add_database_filter_rule(page, "priority", "high")
        add_database_filter_rule(page, "assignee", admin_id)
        page.get_by_text(t_alpha["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_text(t_beta["title"]).wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)
        assert page.get_by_text(t_beta["title"]).count() == 0

        clear_database_filters(page)
        page.get_by_text(t_beta["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        set_database_sort(page, "title", "asc")
        first_row = page.locator("tbody tr").first
        first_row.get_by_text(t_alpha["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_07_05_custom_property_view_crud_and_side_peek_full_edit(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("CustomPropsDB")
    db_id = db_bundle["database"]["id"]
    admin = ctx.api_client("admin")

    # Create custom property [M3] & custom view [M3]
    prop_resp = assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/properties",
            json_body={"key": "story_points", "name": "Story Points", "type": "number"},
        ),
        201,
    )
    assert prop_resp.json_data["property"]["key"] == "story_points"
    view_resp = assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/views",
            json_body={"name": "Compact List", "type": "list"},
        ),
        201,
    )
    assert view_resp.json_data["view"]["name"] == "Compact List"

    task = ctx.create_ephemeral_task("CustomTask", database_id=db_id)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{task['id']}",
            json_body={"rowVersion": task["rowVersion"], "customValues": {"story_points": 8}},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_text(task["title"]).first.click()
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{task['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            fill_property_date(drawer, "Hạn hoàn thành", "2026-12-15")
        drawer.get_by_text(Selectors.PAGE_SAVE_DONE).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_role("link", name=Selectors.SIDE_PEEK_OPEN_FULL).click()
        page.wait_for_url(f"**/pages/{task['pageId']}", timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("link", name="Mở trong Bảng Task").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


# ==============================================================================
# Area 8: Comments, Threading & Resolve (T1-08-01 .. T1-08-05)
# ==============================================================================


def t1_08_01_post_root_comment_on_page_and_task(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("CommentRoot")
    comment_text = ctx.tag("RootCommentText")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        page.get_by_placeholder("Viết bình luận hoặc cập nhật tiến độ...").fill(comment_text)
        page.get_by_role("button", name="Gửi", exact=True).click()
        page.get_by_text(comment_text).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_text("Thảo luận (1)").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_08_02_threaded_reply_grouping(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("CommentThread")
    root_a = ctx.tag("ParentMsgA")
    root_b = ctx.tag("ParentMsgB")
    reply_text = ctx.tag("ChildReplyMsg")
    admin = ctx.api_client("admin")
    assert_status(
        admin.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": root_a}),
        201,
    )
    assert_status(
        admin.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": root_b}),
        201,
    )
    bctx = ctx.new_browser_context(role="member")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        comment_section = page.locator('section[aria-label="Bình luận"]')
        comment_section.get_by_text(root_a).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        comment_section.get_by_text(root_b).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        root_a_card = (
            comment_section.locator("div.rounded-lg")
            .filter(has_text=root_a)
            .filter(has_not_text=root_b)
        )
        root_a_card.get_by_role("button", name="Trả lời").click()
        page.get_by_text("Đang trả lời bình luận").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_placeholder("Viết bình luận hoặc cập nhật tiến độ...").fill(reply_text)
        page.get_by_role("button", name="Gửi", exact=True).click()
        comment_section.locator("p", has_text=reply_text).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        # Verify hierarchical tree grouping: reply to Root A renders before Root B
        rendered_text = comment_section.inner_text()
        assert rendered_text.index(root_a) < rendered_text.index(reply_text) < rendered_text.index(root_b), (
            f"Expected reply to group under Root A before Root B, got:\n{rendered_text}"
        )
    finally:
        bctx.close()


def t1_08_03_edit_and_delete_own_comment(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("CommentEditDel")
    member = ctx.api_client("member")
    created = assert_status(
        member.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "Initial body"}),
        201,
    ).json_data["comment"]
    edited = assert_status(
        member.patch(f"/api/v1/comments/{created['id']}", json_body={"body": "Edited body v2"}),
        200,
    ).json_data["comment"]
    assert edited["body"] == "Edited body v2"

    assert_status(member.delete(f"/api/v1/comments/{created['id']}"), 200)
    listed = assert_status(member.get(f"/api/v1/pages/{ep_page['id']}/comments"), 200).json_data["items"]
    assert all(c["id"] != created["id"] for c in listed)


def t1_08_04_resolve_and_reopen_thread_with_filter_toggle(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("CommentResolve")
    c_body = ctx.tag("ResolveTarget")
    assert_status(
        ctx.api_client("admin").post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": c_body}),
        201,
    )
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        page.get_by_text(c_body).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("button", name="Resolve", exact=True).click()
        page.get_by_text(c_body).wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)

        page.get_by_role("button", name="Hiện 1 bình luận đã xong").click()
        page.get_by_text(c_body).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("button", name="Mở lại", exact=True).click()
        page.get_by_text("Thảo luận (1)").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_08_05_comment_pagination(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("CommentPaginate")
    admin = ctx.api_client("admin")
    created_ids: list[str] = []
    for idx in range(5):
        r = assert_status(
            admin.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": f"PageComment-{idx}"}),
            201,
        )
        created_ids.append(r.json_data["comment"]["id"])

    p1 = assert_status(admin.get(f"/api/v1/pages/{ep_page['id']}/comments?limit=2&offset=0"), 200).json_data["items"]
    p2 = assert_status(admin.get(f"/api/v1/pages/{ep_page['id']}/comments?limit=2&offset=2"), 200).json_data["items"]
    assert len(p1) == 2 and len(p2) == 2
    assert {c["id"] for c in p1}.isdisjoint({c["id"] for c in p2})


# ==============================================================================
# Area 9: Full-Text & Vietnamese Search (T1-09-01 .. T1-09-05)
# ==============================================================================


def t1_09_01_ctrl_k_and_ctrl_p_recent_items(ctx: E2EContext) -> None:
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        page.keyboard.press("Control+k")
        dialog = page.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
        dialog.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.get_by_text("Cập nhật gần đây").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Escape")
        dialog.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)

        page.keyboard.press("Control+p")
        dialog.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Escape")
    finally:
        bctx.close()


def t1_09_02_search_page_by_body_plaintext_and_navigate(ctx: E2EContext) -> None:
    token = f"KienTrucMicroservice{ctx.run_id}"
    ep_page = ctx.create_ephemeral_page("BodySearchPage", markdown=f"## Spec\nUnique token {token} inside document.")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        page.keyboard.press("Control+k")
        dialog = page.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
        dialog.locator("input").fill(token)
        dialog.get_by_text(f'Kết quả cho "{token}"').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.get_by_text(ep_page["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Enter")
        page.wait_for_url(f"**/pages/{ep_page['id']}", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_09_03_search_task_by_title_and_open_side_peek(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    query = f"TrienKhaiOAuth2-{ctx.run_id}"
    task = ctx.create_ephemeral_task(query, database_id=seed["database"]["id"])
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        page.keyboard.press("Control+k")
        dialog = page.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
        dialog.locator("input").fill(query)
        dialog.get_by_text(f'Kết quả cho "{query}"').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.get_by_text(task["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Enter")
        page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_09_04_vietnamese_accent_insensitive_and_prefix_search(ctx: E2EContext) -> None:
    unique_suffix = ctx.run_id
    ep_page = ctx.create_ephemeral_page(f"Báo cáo nghiệm thu {unique_suffix}")
    resp = assert_status(
        ctx.api_client("admin").get(f"/api/v1/search?q=bao%20cao%20nghiem%20{unique_suffix}"),
        200,
    )
    items = resp.json_data.get("items", [])
    assert any(it["pageId"] == ep_page["id"] for it in items), f"Vietnamese unaccented search missed page: {items}"


def t1_09_05_search_task_databases_and_arrow_navigation(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database(f"SearchDB-{ctx.run_id}")
    db_name = db_bundle["database"]["name"]
    t1 = ctx.create_ephemeral_task(f"NavHitOne-{ctx.run_id}", database_id=db_bundle["database"]["id"])
    t2 = ctx.create_ephemeral_task(f"NavHitTwo-{ctx.run_id}", database_id=db_bundle["database"]["id"])

    # API returns database result [M2]
    resp = assert_status(ctx.api_client("admin").get(f"/api/v1/search?q=SearchDB-{ctx.run_id}"), 200)
    assert any(it.get("databaseId") == db_bundle["database"]["id"] for it in resp.json_data["items"])

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        page.keyboard.press("Control+k")
        dialog = page.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
        query = "NavHit"
        dialog.locator("input").fill(query)
        dialog.get_by_text(f'Kết quả cho "{query}"').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.get_by_text(t1["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.get_by_text(t2["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("ArrowDown")
        page.keyboard.press("ArrowUp")
        page.keyboard.press("Enter")
        page.wait_for_url(f"**/databases/{db_bundle['database']['id']}**", timeout=DEFAULT_TIMEOUT_MS)
        assert db_name
    finally:
        bctx.close()


# ==============================================================================
# Area 10: Antigravity Agent Push API & CLI (T1-10-01 .. T1-10-05)
# ==============================================================================


def t1_10_01_create_scoped_agent_key_and_cli_discovery(ctx: E2EContext) -> None:
    key_name = ctx.tag("SprintBotUI")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/settings/integrations", wait_until="networkidle")
        page.get_by_label("Tên khóa tích hợp").fill(key_name)
        exp_input = page.locator('#api-key-expires, input[name="expiresInDays"], input[type="number"]')
        if exp_input.count() == 1:
            exp_input.fill("30")
        page.get_by_role("button", name="Tạo Agent API Key").click()
        key_el = page.locator(Selectors.CREATED_API_KEY)
        key_el.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        plain_key = key_el.inner_text().strip()
        assert plain_key.startswith("tdk_")

        # Track key ID for cleanup
        keys = assert_status(ctx.api_client("admin").get("/api/v1/integrations/api-keys"), 200).json_data["items"]
        created_key = next(k for k in keys if k["name"] == key_name)
        ctx.cleanup.track_api_key(created_key["id"])

        # Verify expiresInDays API contract sets expiresAt cleanly
        exp_meta, _ = ctx.create_ephemeral_api_key("ExpiryCheckBot", scopes=["tasks:read"], expires_in_days=30)
        assert exp_meta.get("expiresAt") is not None, f"Expected expiresAt for expiresInDays=30: {exp_meta}"

        # Reload must hide plaintext one-time secret
        page.reload(wait_until="networkidle")
        assert page.locator(Selectors.CREATED_API_KEY).count() == 0
        page.get_by_text(key_name).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        cli = subprocess.run(
            ["node", "scripts/agent_push_task.mjs", "--list-databases", "--url", ctx.api_url, "--api-key", plain_key],
            cwd=str(ROOT_DIR),
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=True,
            timeout=15,
        )
        parsed = json.loads(cli.stdout)
        assert any(d["name"] == SEED_DATABASE_NAME for d in parsed["items"])
    finally:
        bctx.close()


def t1_10_02_push_markdown_task_via_cli(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    db_id = seed["database"]["id"]
    _, plain_key = ctx.create_ephemeral_api_key("CliPushBot", scopes=["tasks:read", "tasks:write"])
    task_title = ctx.tag("CliPushTask")

    cli = subprocess.run(
        [
            "node",
            "scripts/agent_push_task.mjs",
            "--url",
            ctx.api_url,
            "--api-key",
            plain_key,
            "--database-id",
            db_id,
            "--title",
            task_title,
            "--status",
            "review",
            "--priority",
            "urgent",
            "--markdown",
            "## Spec from CLI\\n- [x] Parsed TipTap\\n- [ ] Live Board",
        ],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
        timeout=15,
    )
    out = json.loads(cli.stdout)
    ctx.cleanup.track_item(db_id, out["task"]["id"], out["task"]["pageId"])

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}?item={out['task']['id']}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.locator("h2", has_text="Spec from CLI").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_text("Parsed TipTap").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_10_03_agent_idempotent_retry_replay(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    db_id = seed["database"]["id"]
    _, plain_key = ctx.create_ephemeral_api_key("IdemBot", scopes=["tasks:read", "tasks:write"])
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})

    idem_key = f"idem-{ctx.run_id}-{uuid4().hex[:8]}"
    title = ctx.tag("IdemTask")
    body1 = json.dumps(
        {"databaseId": db_id, "title": title, "statusKey": "todo", "priorityKey": "high", "markdown": "# Idem"},
        ensure_ascii=False,
    )
    # Reordered keys should produce canonical identical requestHash [M2]
    body2 = json.dumps(
        {"markdown": "# Idem", "priorityKey": "high", "statusKey": "todo", "title": title, "databaseId": db_id},
        ensure_ascii=False,
    )

    r1 = assert_status(agent.post("/api/v1/agent/tasks", raw_body=body1, headers={"Idempotency-Key": idem_key}), 201)
    task_id = r1.json_data["task"]["id"]
    ctx.cleanup.track_item(db_id, task_id, r1.json_data["task"]["pageId"])

    r2 = assert_status(agent.post("/api/v1/agent/tasks", raw_body=body2, headers={"Idempotency-Key": idem_key}), 201)
    assert r2.header("X-Idempotency-Replayed") == "true"
    assert r2.json_data["task"]["id"] == task_id

    # PATCH /agent/tasks/:id Idempotency-Key [M2]
    patch_idem = f"patch-{idem_key}"
    p1 = assert_status(
        agent.patch(f"/api/v1/agent/tasks/{task_id}", json_body={"statusKey": "in_progress"}, headers={"Idempotency-Key": patch_idem}),
        200,
    )
    p2 = assert_status(
        agent.patch(f"/api/v1/agent/tasks/{task_id}", json_body={"statusKey": "in_progress"}, headers={"Idempotency-Key": patch_idem}),
        200,
    )
    assert p2.header("X-Idempotency-Replayed") == "true"
    assert p1.json_data["task"]["statusKey"] == "in_progress"


def t1_10_04_agent_patch_append_and_replace_markdown(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    task = ctx.create_ephemeral_task("AgentPatchMd", database_id=seed["database"]["id"], markdown="First paragraph")
    _, plain_key = ctx.create_ephemeral_api_key("PatchBot", scopes=["tasks:read", "tasks:write"])
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})

    r_app = assert_status(
        agent.patch(f"/api/v1/agent/tasks/{task['id']}", json_body={"appendMarkdown": "## Appended Section"}),
        200,
    )
    content = r_app.json_data["task"]["contentJson"]["content"]
    assert len(content) >= 2
    assert content[0]["type"] == "paragraph"
    assert content[-1]["type"] == "heading"

    r_rep = assert_status(
        agent.patch(f"/api/v1/agent/tasks/{task['id']}", json_body={"replaceMarkdown": "# Replaced Only"}),
        200,
    )
    rep_content = r_rep.json_data["task"]["contentJson"]["content"]
    assert len(rep_content) == 1 and rep_content[0]["type"] == "heading"


def t1_10_05_agent_pages_and_comments(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    _, plain_key = ctx.create_ephemeral_api_key(
        "PageCommentBot", scopes=["pages:read", "pages:write", "comments:write"]
    )
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})

    r_create = assert_status(
        agent.post(
            "/api/v1/agent/pages",
            json_body={"spaceId": seed["space"]["id"], "title": ctx.tag("AgentADR"), "markdown": "# ADR-01"},
        ),
        201,
    )
    page_id = r_create.json_data["page"]["id"]
    ctx.cleanup.track_page(page_id)

    listed = assert_status(agent.get("/api/v1/agent/pages"), 200).json_data["items"]
    assert any(p["id"] == page_id for p in listed)
    assert_status(agent.get(f"/api/v1/agent/pages/{page_id}"), 200)
    assert_status(agent.patch(f"/api/v1/agent/pages/{page_id}", json_body={"replaceMarkdown": "# ADR-01 Updated"}), 200)

    c_body = ctx.tag("AgentComment")
    assert_status(agent.post(f"/api/v1/agent/pages/{page_id}/comments", json_body={"body": c_body}), 201)

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{page_id}", wait_until="networkidle")
        page.get_by_text(c_body).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


# ==============================================================================
# Area 11: Block Editor UX, Shortcuts & Error Handling (T1-11-01 .. T1-11-05)
# ==============================================================================


def t1_11_01_slash_command_menu_filtering_and_keyboard(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("SlashMenu")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.click()
        page.keyboard.type("/code")
        menu = page.locator(Selectors.SLASH_LISTBOX)
        menu.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        menu.get_by_role("option", name="Code Block").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Enter")
        pm.locator("pre code").wait_for(timeout=DEFAULT_TIMEOUT_MS)

        # Exit Code Block cleanly and open Slash Menu again, then close via Escape without inserting
        page.keyboard.press("Control+Enter")
        page.keyboard.type("/")
        menu.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Escape")
        menu.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_11_02_all_nine_block_types_via_slash_and_toolbar(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("NineBlocks")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.click()

        slash_blocks = [
            ("Heading 1", "H1 Text"),
            ("Heading 2", "H2 Text"),
            ("Heading 3", "H3 Text"),
            ("Checklist (To-do)", "Task Text"),
            ("Bullet List", "Bullet Text"),
            ("Numbered List", "Number Text"),
            ("Code Block", "code_line()"),
            ("Callout / Quote", "Quote Text"),
        ]
        for opt_name, text in slash_blocks:
            page.keyboard.type("/")
            page.locator(Selectors.SLASH_LISTBOX).wait_for(timeout=DEFAULT_TIMEOUT_MS)
            page.get_by_role("option", name=opt_name).click()
            page.keyboard.type(text)
            if opt_name == "Code Block":
                # TipTap CodeBlock exits cleanly on Mod+Enter (double Enter stays inside <pre><code>)
                page.keyboard.press("Control+Enter")
            else:
                page.keyboard.press("Enter")
                # Exit list/quote cleanly
                page.keyboard.press("Enter")

        page.keyboard.type("/")
        page.locator(Selectors.SLASH_LISTBOX).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("option", name="Divider").click()

        # Exercise toggleable compact formatting toolbar button (Bold) and verify persistence
        page.get_by_role("button", name="Hiện thanh định dạng").click()
        with page.expect_response(
            lambda r: f"/api/v1/pages/{ep_page['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200
            and "ToolbarBoldText" in (r.request.post_data or ""),
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.get_by_role("toolbar", name="Thanh định dạng văn bản").get_by_label("Đậm").click()
            # TipTap's editor.chain().focus() restores DOM focus asynchronously via requestAnimationFrame
            page.wait_for_function(
                "() => Boolean(document.activeElement?.closest('.ProseMirror'))",
                timeout=DEFAULT_TIMEOUT_MS,
            )
            page.keyboard.type("ToolbarBoldText")
            pm.locator("strong", has_text="ToolbarBoldText").wait_for(timeout=DEFAULT_TIMEOUT_MS)

        page.wait_for_selector(f"text={Selectors.PAGE_SAVE_DONE}", timeout=DEFAULT_TIMEOUT_MS)
        page.reload(wait_until="networkidle")
        pm.locator("h1", has_text="H1 Text").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("h2", has_text="H2 Text").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("h3", has_text="H3 Text").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator('ul[data-type="taskList"] li', has_text="Task Text").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator('ul:not([data-type="taskList"]) li', has_text="Bullet Text").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("ol li", has_text="Number Text").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("pre code", has_text="code_line()").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("blockquote", has_text="Quote Text").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("hr").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.locator("strong", has_text="ToolbarBoldText").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_11_03_link_popover_and_safe_url_insertion(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("LinkPopover")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.click()
        page.keyboard.type("DocsLink")
        page.keyboard.press("Control+a")
        bubble = page.get_by_role("toolbar", name="Thanh định dạng nổi")
        bubble.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        bubble.get_by_label("Chèn liên kết").click()
        page.get_by_placeholder("https://...").fill("https://teamdesk.local/docs")
        page.get_by_role("button", name="Áp dụng").click()

        link = pm.locator('a[href="https://teamdesk.local/docs"]')
        link.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert "noopener" in (link.get_attribute("rel") or "")
    finally:
        bctx.close()


def t1_11_04_sidebar_collapse_and_modal_escape(ctx: E2EContext) -> None:
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        visible_sidebar(page).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        page.keyboard.press("Control+\\")
        page.get_by_label(Selectors.SIDEBAR_EXPAND).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert visible_sidebar(page).count() == 0

        page.keyboard.press("Control+\\")
        visible_sidebar(page).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        visible_sidebar(page).get_by_label("Tạo Space mới").click()
        dialog = page.get_by_role("dialog")
        dialog.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Escape")
        dialog.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t1_11_05_flush_on_unmount_persistence(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("FlushUnmount")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.click()
        marker = f"FlushMarker-{ctx.run_id}"
        page.keyboard.type(marker)
        # Immediately navigate away before debounce expires [M5]
        visible_sidebar(page).get_by_role("link", name=SEED_DATABASE_NAME).click()
        page.wait_for_url("**/databases/**", timeout=DEFAULT_TIMEOUT_MS)

        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm.get_by_text(marker).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


# ==============================================================================
# Area 12: E2E Runner Stability, OpenAPI Hygiene & Viewport Parity (T1-12-01..05)
# ==============================================================================


def t1_12_01_health_and_openapi_contract_availability(ctx: E2EContext) -> None:
    health = assert_status(ctx.api_client("admin").get("/health"), 200).json_data
    assert health["status"] == "ok" and health["db"] == "connected"
    spec = assert_status(ctx.api_client("admin").get("/openapi.json"), 200).json_data
    assert spec["openapi"] == "3.1.0"
    assert "/api/v1/agent/tasks" in spec["paths"]
    assert "/api/v1/auth/login" in spec["paths"]


def t1_12_02_runner_cli_flags_and_listing(ctx: E2EContext) -> None:
    res_help = subprocess.run(
        [sys.executable, "-X", "utf8", "e2e/verify_teamdesk.py", "--help"],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
        timeout=15,
    )
    assert "--tier" in res_help.stdout and "--no-spawn" in res_help.stdout
    res_list = subprocess.run(
        [sys.executable, "-X", "utf8", "e2e/verify_teamdesk.py", "--list-tests"],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
        timeout=15,
    )
    assert "T1-01-01" in res_list.stdout and "T4-R10" in res_list.stdout


def t1_12_03_ws_ping_pong_and_ready_check(ctx: E2EContext) -> None:
    client = ctx.api_client("admin")
    token = client.get_cookie_value("teamdesk_token") or client.bearer_token
    assert token
    with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {token}"}) as ws:
        ws.send_json({"type": "ping"})
        ev = ws.wait_for_event(lambda e: e.get("type") == "pong", timeout=5.0)
        assert ev["type"] == "pong"


def t1_12_04_zero_console_pageerror_5xx_across_routes(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        for url in (
            ctx.web_url,
            f"{ctx.web_url}/spaces/{seed['space']['id']}",
            f"{ctx.web_url}/pages/{seed['welcome_page']['id']}",
            f"{ctx.web_url}/databases/{seed['database']['id']}",
            f"{ctx.web_url}/settings/integrations",
            f"{ctx.web_url}/trash",
        ):
            page.goto(url, wait_until="networkidle")
            assert_no_horizontal_overflow(page, url)
    finally:
        bctx.close()


def t1_12_05_deterministic_cleanup_verification(ctx: E2EContext) -> None:
    local_cleanup = CleanupRegistry(ctx.api_client("admin"))
    seed = ctx.discover_seed_baseline()
    admin = ctx.api_client("admin")

    p = assert_status(admin.post("/api/v1/pages", json_body={"spaceId": seed["space"]["id"], "title": ctx.tag("CleanPage")}), 201).json_data["page"]
    local_cleanup.track_page(p["id"])
    t = assert_status(admin.post(f"/api/v1/databases/{seed['database']['id']}/items", json_body={"title": ctx.tag("CleanTask")}), 201).json_data["item"]
    local_cleanup.track_item(seed["database"]["id"], t["id"], t["pageId"])
    k = assert_status(admin.post("/api/v1/integrations/api-keys", json_body={"name": ctx.tag("CleanKey"), "scopes": ["tasks:read"]}), 201).json_data["apiKey"]
    local_cleanup.track_api_key(k["id"])

    warnings = local_cleanup.cleanup_all()
    assert not warnings, f"Unexpected cleanup warnings: {warnings}"
    assert_status(admin.get(f"/api/v1/pages/{p['id']}"), 404)
    assert_status(admin.get(f"/api/v1/databases/{seed['database']['id']}/items/{t['id']}"), 404)
    keys = assert_status(admin.get("/api/v1/integrations/api-keys"), 200).json_data["items"]
    revoked = next(row for row in keys if row["id"] == k["id"])
    assert revoked["revokedAt"] is not None


TIER1_TESTS: list[TestCase] = [
    # Area 1
    TestCase("T1-01-01", 1, 1, "Login via Quick-Fill & Redirect", t1_01_01_login_quick_fill_and_redirect),
    TestCase("T1-01-02", 1, 1, "Session Persistence Across Reload", t1_01_02_session_persistence_across_reload),
    TestCase("T1-01-03", 1, 1, "Logout & Token Revocation", t1_01_03_logout_and_token_revocation),
    TestCase("T1-01-04", 1, 1, "Profile Display Name & Workspace Rename", t1_01_04_profile_display_name_and_workspace_rename),
    TestCase("T1-01-05", 1, 1, "Password Change & Re-login", t1_01_05_password_change_and_relogin),
    # Area 2
    TestCase("T1-02-01", 1, 2, "Admin Creates Member via Settings UI", t1_02_01_admin_creates_member_via_settings_ui),
    TestCase("T1-02-02", 1, 2, "Admin Updates Member Role in UI", t1_02_02_admin_updates_member_role_in_ui),
    TestCase("T1-02-03", 1, 2, "Admin Deactivates & Reactivates Member", t1_02_03_admin_deactivates_and_reactivates_member),
    TestCase("T1-02-04", 1, 2, "Member Settings & Workspace Capabilities", t1_02_04_member_settings_and_workspace_write_capabilities),
    TestCase("T1-02-05", 1, 2, "Viewer Read-Only UI Enforcement", t1_02_05_viewer_read_only_ui_enforcement),
    # Area 3
    TestCase("T1-03-01", 1, 3, "WS Connection Indicator & Presence Avatars", t1_03_01_ws_connection_indicator_and_presence_avatars),
    TestCase("T1-03-02", 1, 3, "Live Kanban Card Upsert", t1_03_02_live_kanban_card_upsert),
    TestCase("T1-03-03", 1, 3, "Live Kanban Move", t1_03_03_live_kanban_move),
    TestCase("T1-03-04", 1, 3, "Live Sidebar Tree & Title Sync", t1_03_04_live_sidebar_tree_and_title_sync),
    TestCase("T1-03-05", 1, 3, "Live Comment/Resolve Sync & Actor Self-Guard", t1_03_05_live_comment_resolve_and_actor_self_guard),
    # Area 4
    TestCase("T1-04-01", 1, 4, "Headings, Inline Marks & Divider Round-Trip", t1_04_01_headings_inline_marks_and_divider_roundtrip),
    TestCase("T1-04-02", 1, 4, "Checklist, Bullet & Nested Lists", t1_04_02_checklist_bullet_and_nested_lists),
    TestCase("T1-04-03", 1, 4, "Code Block & Callout Variant Fidelity", t1_04_03_code_block_and_callout_variant_fidelity),
    TestCase("T1-04-04", 1, 4, "Safe Links Attributes", t1_04_04_safe_links_attributes),
    TestCase("T1-04-05", 1, 4, "Markdown Bidirectional Export", t1_04_05_markdown_bidirectional_export),
    # Area 5
    TestCase("T1-05-01", 1, 5, "Create Public Space via Sidebar Modal", t1_05_01_create_public_space_via_sidebar_modal),
    TestCase("T1-05-02", 1, 5, "Switch Between Spaces Updates Tree", t1_05_02_switch_between_spaces_updates_tree),
    TestCase("T1-05-03", 1, 5, "Update Space Name & Icon", t1_05_03_update_space_name_and_icon),
    TestCase("T1-05-04", 1, 5, "Create Private Space with Members", t1_05_04_create_private_space_with_members),
    TestCase("T1-05-05", 1, 5, "Delete Empty Space", t1_05_05_delete_empty_space),
    # Area 6
    TestCase("T1-06-01", 1, 6, "Create Root Page, Subpages & Breadcrumbs", t1_06_01_create_root_subpages_and_breadcrumbs),
    TestCase("T1-06-02", 1, 6, "Page Auto-Save & Version Increment", t1_06_02_page_autosave_and_version_increment),
    TestCase("T1-06-03", 1, 6, "Reorder & Reparent Page", t1_06_03_reorder_and_reparent_page),
    TestCase("T1-06-04", 1, 6, "Duplicate Page", t1_06_04_duplicate_page),
    TestCase("T1-06-05", 1, 6, "Lock, Soft-Delete, Restore & Permanent Delete", t1_06_05_lock_soft_delete_restore_and_permanent_delete),
    # Area 7
    TestCase("T1-07-01", 1, 7, "Create Database & Verify Default Schema/Views", t1_07_01_create_database_and_verify_schema_views),
    TestCase("T1-07-02", 1, 7, "Quick-Add, Modal Create & Kanban DnD", t1_07_02_quick_add_modal_create_and_kanban_dnd),
    TestCase("T1-07-03", 1, 7, "Table Inline Edit & List View Parity", t1_07_03_table_inline_edit_and_list_view_parity),
    TestCase("T1-07-04", 1, 7, "Filter & Sort Controls", t1_07_04_filter_and_sort_controls),
    TestCase("T1-07-05", 1, 7, "Custom Property/View CRUD & Side-Peek Edit", t1_07_05_custom_property_view_crud_and_side_peek_full_edit),
    # Area 8
    TestCase("T1-08-01", 1, 8, "Post Root Comment on Page", t1_08_01_post_root_comment_on_page_and_task),
    TestCase("T1-08-02", 1, 8, "Threaded Reply Grouping", t1_08_02_threaded_reply_grouping),
    TestCase("T1-08-03", 1, 8, "Edit & Delete Own Comment", t1_08_03_edit_and_delete_own_comment),
    TestCase("T1-08-04", 1, 8, "Resolve & Reopen Thread with Toggle", t1_08_04_resolve_and_reopen_thread_with_filter_toggle),
    TestCase("T1-08-05", 1, 8, "Comment Pagination", t1_08_05_comment_pagination),
    # Area 9
    TestCase("T1-09-01", 1, 9, "Ctrl+K & Ctrl+P Open & Recent Items", t1_09_01_ctrl_k_and_ctrl_p_recent_items),
    TestCase("T1-09-02", 1, 9, "Search Page by Body & Navigate", t1_09_02_search_page_by_body_plaintext_and_navigate),
    TestCase("T1-09-03", 1, 9, "Search Task & Open Side-Peek", t1_09_03_search_task_by_title_and_open_side_peek),
    TestCase("T1-09-04", 1, 9, "Vietnamese Accent-Insensitive Search", t1_09_04_vietnamese_accent_insensitive_and_prefix_search),
    TestCase("T1-09-05", 1, 9, "Search Task Databases & Arrow Navigation", t1_09_05_search_task_databases_and_arrow_navigation),
    # Area 10
    TestCase("T1-10-01", 1, 10, "Create Scoped Agent Key & CLI Discovery", t1_10_01_create_scoped_agent_key_and_cli_discovery),
    TestCase("T1-10-02", 1, 10, "Push Markdown Task via CLI", t1_10_02_push_markdown_task_via_cli),
    TestCase("T1-10-03", 1, 10, "Agent Idempotent Retry Replay", t1_10_03_agent_idempotent_retry_replay),
    TestCase("T1-10-04", 1, 10, "Agent Patch Append & Replace Markdown", t1_10_04_agent_patch_append_and_replace_markdown),
    TestCase("T1-10-05", 1, 10, "Agent Push/Read/Update Page & Post Comment", t1_10_05_agent_pages_and_comments),
    # Area 11
    TestCase("T1-11-01", 1, 11, "Slash Menu Filtering & Keyboard Selection", t1_11_01_slash_command_menu_filtering_and_keyboard),
    TestCase("T1-11-02", 1, 11, "All 9 Block Types via Slash & Toolbar", t1_11_02_all_nine_block_types_via_slash_and_toolbar),
    TestCase("T1-11-03", 1, 11, "Link Popover & Safe URL Insertion", t1_11_03_link_popover_and_safe_url_insertion),
    TestCase("T1-11-04", 1, 11, "Sidebar Collapse (Ctrl+\\) & Modal Escape", t1_11_04_sidebar_collapse_and_modal_escape),
    TestCase("T1-11-05", 1, 11, "Flush-on-Unmount Navigation Persistence", t1_11_05_flush_on_unmount_persistence),
    # Area 12
    TestCase("T1-12-01", 1, 12, "/health & /openapi.json Contract Availability", t1_12_01_health_and_openapi_contract_availability),
    TestCase("T1-12-02", 1, 12, "Runner CLI Flags & Test Listing", t1_12_02_runner_cli_flags_and_listing),
    TestCase("T1-12-03", 1, 12, "WebSocket Ping/Pong & Readiness Check", t1_12_03_ws_ping_pong_and_ready_check),
    TestCase("T1-12-04", 1, 12, "Zero Console/PageError/5xx Across Routes", t1_12_04_zero_console_pageerror_5xx_across_routes),
    TestCase("T1-12-05", 1, 12, "Deterministic Cleanup Verification", t1_12_05_deterministic_cleanup_verification),
]

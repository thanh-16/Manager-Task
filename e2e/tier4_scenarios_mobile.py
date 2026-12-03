"""Tier 4: 5 real-world E2E scenarios (T4-S1..S5) + 10 Desktop/Mobile responsive parity audits (T4-R01..R10)."""

from __future__ import annotations

import json
import subprocess

from e2e_config import (
    ADMIN_ACCOUNT,
    DEFAULT_TIMEOUT_MS,
    DESKTOP_VIEWPORT,
    MOBILE_VIEWPORT,
    ROOT_DIR,
    SEED_SPACE_NAME,
    Selectors,
)
from e2e_helpers import (
    ApiClient,
    E2EContext,
    TestCase,
    add_database_filter_rule,
    advance_login_to_password_step,
    assert_no_horizontal_overflow,
    assert_status,
    assert_touch_target_size,
    drag_kanban_card_to_column,
    login_via_ui,
    select_property_option,
    set_database_sort,
    trash_row_for_title,
    visible_sidebar,
)


# ==============================================================================
# 1. Real-World Application Scenarios (T4-S1 .. T4-S5)
# ==============================================================================


def t4_s1_sprint_planning_and_execution_lifecycle(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admin_id = seed["admin_user"]["id"]
    space = ctx.create_ephemeral_space("Sprint12")
    db_bundle = ctx.create_ephemeral_database("Sprint12Board", space_id=space["id"])
    db_id = db_bundle["database"]["id"]
    assert_status(
        ctx.api_client("admin").post(
            f"/api/v1/databases/{db_id}/properties",
            json_body={"key": "points", "name": "Points", "type": "number"},
        ),
        201,
    )

    t1 = ctx.create_ephemeral_task("S1-AuthHardening", database_id=db_id, status_key="todo", priority_key="high", assignee_id=admin_id, markdown="## Checklist\n- [ ] Token version")
    t2 = ctx.create_ephemeral_task("S1-SearchIndex", database_id=db_id, status_key="backlog", priority_key="medium", assignee_id=admin_id)
    ctx.create_ephemeral_task("S1-MobileAudit", database_id=db_id, status_key="todo", priority_key="low")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        drag_kanban_card_to_column(page, t1["id"], "in_progress")
        page.locator(f'[data-testid="kanban-col-in_progress"] >> text={t1["title"]}').wait_for(timeout=DEFAULT_TIMEOUT_MS)

        drag_kanban_card_to_column(page, t2["id"], "review")
        page.locator(f'[data-testid="kanban-col-review"] >> text={t2["title"]}').wait_for(timeout=DEFAULT_TIMEOUT_MS)

        page.get_by_role("tab", name="Bảng chi tiết").click()
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{t2['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            select_property_option(page, f"Đổi ưu tiên cho {t2['title']}", "Urgent")
        add_database_filter_rule(page, "assignee", admin_id)
        set_database_sort(page, "title", "asc")
        page.get_by_text(t1["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        page.get_by_text(t1["title"]).first.click()
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        # Await the 600ms debounced TipTap checkbox save before setting status=done so body save persists
        with page.expect_response(
            lambda r: f"/api/v1/pages/{t1['pageId']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drawer.locator('ul[data-type="taskList"] input[type="checkbox"]').first.click()
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{t1['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            select_property_option(drawer, "Trạng thái", "Done")
        drawer.get_by_text(Selectors.PAGE_SAVE_DONE).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t4_s2_antigravity_agent_triage_and_human_approval_lock(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    db_id = seed["database"]["id"]
    _, plain_key = ctx.create_ephemeral_api_key(
        "ScenarioTriageBot",
        scopes=["tasks:read", "tasks:write", "pages:read", "pages:write", "comments:write"],
    )
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})

    adr = assert_status(
        agent.post(
            "/api/v1/agent/pages",
            json_body={"spaceId": seed["space"]["id"], "title": ctx.tag("ADR-Realtime"), "markdown": "# ADR\n> [!NOTE] WS Protocol"},
        ),
        201,
    ).json_data["page"]
    ctx.cleanup.track_page(adr["id"])

    task_title = ctx.tag("AgentTriageTask")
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
            "high",
            "--markdown",
            "## Initial Proposal\n- [ ] Verify E2E",
        ],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
        timeout=15,
    )
    task_id = json.loads(cli.stdout)["task"]["id"]
    task_page_id = json.loads(cli.stdout)["task"]["pageId"]
    ctx.cleanup.track_item(db_id, task_id, task_page_id)

    bctx = ctx.new_browser_context(role="member")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}?item={task_id}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_placeholder("Viết bình luận hoặc cập nhật tiến độ...").fill("Please append rollout checklist")
        drawer.get_by_role("button", name="Gửi", exact=True).click()
        drawer.get_by_text("Please append rollout checklist").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        visible_sidebar(page).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        assert_status(
            agent.patch(f"/api/v1/agent/tasks/{task_id}", json_body={"appendMarkdown": "## Rollout\n- [x] Blue/green ready"}),
            200,
        )
        drawer.get_by_text("Blue/green ready", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_role("button", name="Resolve", exact=True).first.click()
        drawer.get_by_role("button", name="Khóa", exact=True).click()
        drawer.get_by_text("Task này đang bị khóa chỉnh sửa").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert_status(agent.patch(f"/api/v1/agent/tasks/{task_id}", json_body={"statusKey": "done"}), 403, "PAGE_LOCKED")
    finally:
        bctx.close()


def t4_s3_multi_user_admin_member_viewer_collaboration(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admin_id = seed["admin_user"]["id"]
    priv = ctx.create_ephemeral_space("CollabSecret", is_private=True, member_user_ids=[admin_id])
    public_doc = ctx.create_ephemeral_page("CollabSharedDoc")

    ctx_admin = ctx.new_browser_context(role="admin")
    ctx_member = ctx.new_browser_context(role="member")
    ctx_viewer = ctx.new_browser_context(role="viewer")
    try:
        pa = ctx_admin.new_page()
        pm = ctx_member.new_page()
        pv = ctx_viewer.new_page()

        pa.goto(ctx.web_url, wait_until="networkidle")
        pm.goto(f"{ctx.web_url}/pages/{public_doc['id']}", wait_until="networkidle")
        pv.goto(f"{ctx.web_url}/pages/{public_doc['id']}", wait_until="networkidle")

        # Viewer does not see private space and cannot edit
        assert visible_sidebar(pv).get_by_role("button", name=priv["name"]).count() == 0
        assert pv.get_by_role("button", name=Selectors.PAGE_LOCK_BTN).count() == 0

        # Wait until both WebSockets connect and Viewer joins the page room before collaborative edits
        visible_sidebar(pm).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        visible_sidebar(pv).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pv.locator('[title="Đang xem cùng trang này"]').wait_for(timeout=DEFAULT_TIMEOUT_MS)

        # Member edits shared doc and posts comment; Viewer sees live sync
        ed_m = pm.locator(Selectors.PROSEMIRROR)
        ed_m.click()
        pm.keyboard.type("LiveCollabLine")
        pm.get_by_text(Selectors.PAGE_SAVE_DONE).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm.get_by_placeholder("Viết bình luận hoặc cập nhật tiến độ...").fill("Member update for team")
        pm.get_by_role("button", name="Gửi", exact=True).click()

        pv.get_by_text("Member update for team").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pv.locator(Selectors.PROSEMIRROR).get_by_text("LiveCollabLine").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        ctx_admin.close()
        ctx_member.close()
        ctx_viewer.close()


def t4_s4_engineering_wiki_hierarchy_and_trash_recovery(ctx: E2EContext) -> None:
    space = ctx.create_ephemeral_space("WikiRecovery")
    p_arch = ctx.create_ephemeral_page("WikiArch", space_id=space["id"])
    p_api = ctx.create_ephemeral_page("WikiAPI", space_id=space["id"], parent_page_id=p_arch["id"])
    p_auth = ctx.create_ephemeral_page(
        "WikiAuthSpec",
        space_id=space["id"],
        parent_page_id=p_api["id"],
        markdown="# Auth Spec\n> [!TIP] Scrypt + HS256\n[Ref](https://teamdesk.local/auth)",
    )
    member = ctx.api_client("member")
    dup = assert_status(member.post(f"/api/v1/pages/{p_auth['id']}/duplicate"), 201).json_data["page"]
    ctx.cleanup.track_page(dup["id"])

    # Soft-delete p_api subtree, restore p_api, verify hierarchy intact
    assert_status(member.delete(f"/api/v1/pages/{p_api['id']}"), 200)
    assert_status(member.post(f"/api/v1/pages/{p_api['id']}/restore"), 200)
    tree = assert_status(member.get(f"/api/v1/spaces/{space['id']}/tree"), 200).json_data["pages"]
    assert any(p["id"] == p_api["id"] for p in tree)


def t4_s5_database_views_custom_props_and_vietnamese_discovery(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("VietnameseDiscoveryDB")
    db_id = db_bundle["database"]["id"]
    task = ctx.create_ephemeral_task(
        f"Tối ưu truy vấn bảng công việc {ctx.run_id}",
        database_id=db_id,
        status_key="in_progress",
        priority_key="high",
    )

    bctx = ctx.new_browser_context(role="member")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        add_database_filter_rule(page, "status", "in_progress")
        page.get_by_role("tab", name="Bảng chi tiết").click()
        page.get_by_text(task["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("tab", name="Danh sách").click()
        page.get_by_text(task["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        page.goto(ctx.web_url, wait_until="networkidle")
        page.keyboard.press("Control+k")
        dialog = page.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
        dialog.locator("input").fill(f"toi uu truy van bang {ctx.run_id}")
        dialog.get_by_text(f'Kết quả cho "toi uu truy van bang {ctx.run_id}"').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.get_by_text(task["title"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Enter")
        page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


# ==============================================================================
# 2. Desktop (1440x900) & Mobile (390x844) Responsive Parity Audits (T4-R01..R10)
# ==============================================================================


def _run_dual_viewport_check(ctx: E2EContext, route_name: str, desktop_fn, mobile_fn) -> None:
    ctx_d = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        pd = ctx_d.new_page()
        desktop_fn(pd)
        assert_no_horizontal_overflow(pd, f"{route_name} 1440x900")
        pd.screenshot(path=str(ctx.screenshot_dir / f"{route_name}_desktop.png"))
    finally:
        ctx_d.close()

    ctx_m = ctx.new_browser_context(role="admin", viewport=MOBILE_VIEWPORT)
    try:
        pm = ctx_m.new_page()
        mobile_fn(pm)
        assert_no_horizontal_overflow(pm, f"{route_name} 390x844")
        pm.screenshot(path=str(ctx.screenshot_dir / f"{route_name}_mobile.png"))
    finally:
        ctx_m.close()


def t4_r01_responsive_login_page(ctx: E2EContext) -> None:
    for vp_name, vp in (("desktop", DESKTOP_VIEWPORT), ("mobile", MOBILE_VIEWPORT)):
        bctx = ctx.new_browser_context(role=None, viewport=vp)
        try:
            page = bctx.new_page()
            page.goto(f"{ctx.web_url}/login", wait_until="networkidle")
            page.get_by_role("heading", name="TeamDesk").wait_for(timeout=DEFAULT_TIMEOUT_MS)
            # Step 1 (email only): "Tiếp tục" visible, no password field rendered yet
            page.get_by_role("button", name=Selectors.LOGIN_CONTINUE_BTN, exact=True).wait_for(
                timeout=DEFAULT_TIMEOUT_MS
            )
            assert page.locator(Selectors.LOGIN_PASSWORD_INPUT).count() == 0, (
                f"LoginPage {vp_name} Step 1 must not render the password field"
            )
            assert_no_horizontal_overflow(page, f"LoginPage Step 1 {vp_name}")
            page.screenshot(path=str(ctx.screenshot_dir / f"r01_login_{vp_name}.png"))
            # Step 2 (password): submit button reachable without overflow
            advance_login_to_password_step(page, ADMIN_ACCOUNT.email)
            page.get_by_role("button", name=Selectors.LOGIN_SUBMIT_BTN).wait_for(timeout=DEFAULT_TIMEOUT_MS)
            assert_no_horizontal_overflow(page, f"LoginPage Step 2 {vp_name}")
            page.screenshot(path=str(ctx.screenshot_dir / f"r01_login_step2_{vp_name}.png"))
        finally:
            bctx.close()


def t4_r02_responsive_space_home(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    url = f"{ctx.web_url}/spaces/{seed['space']['id']}"

    def check_desktop(p) -> None:
        p.goto(url, wait_until="networkidle")
        p.get_by_role("heading", name=SEED_SPACE_NAME).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        visible_sidebar(p).wait_for(timeout=DEFAULT_TIMEOUT_MS)

    def check_mobile(p) -> None:
        p.goto(url, wait_until="networkidle")
        p.get_by_role("heading", name=SEED_SPACE_NAME).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        p.get_by_label(Selectors.MOBILE_OPEN_MENU).wait_for(timeout=DEFAULT_TIMEOUT_MS)

    _run_dual_viewport_check(ctx, "r02_space_home", check_desktop, check_mobile)


def t4_r03_responsive_mobile_nav_drawer_and_collapse(ctx: E2EContext) -> None:
    def check_desktop(p) -> None:
        p.goto(ctx.web_url, wait_until="networkidle")
        p.get_by_label(Selectors.SIDEBAR_COLLAPSE).click()
        p.get_by_label(Selectors.SIDEBAR_EXPAND).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        p.get_by_label(Selectors.SIDEBAR_EXPAND).click()
        visible_sidebar(p).wait_for(timeout=DEFAULT_TIMEOUT_MS)

    def check_mobile(p) -> None:
        p.goto(ctx.web_url, wait_until="networkidle")
        open_btn = p.get_by_label(Selectors.MOBILE_OPEN_MENU)
        assert_touch_target_size(open_btn, "mobile open menu")
        open_btn.click()
        sidebar = visible_sidebar(p)
        sidebar.get_by_role("link", name=Selectors.LINK_TRASH).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert_touch_target_size(sidebar.get_by_role("link", name=Selectors.LINK_TRASH), "mobile trash link")
        assert_no_horizontal_overflow(p, "MobileDrawer open 390x844")
        p.get_by_label(Selectors.MOBILE_CLOSE_MENU).last.click()

    _run_dual_viewport_check(ctx, "r03_nav_drawer", check_desktop, check_mobile)


def t4_r04_responsive_page_editor_and_slash_menu(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("ResponsiveEditor", markdown="# Heading\n- [ ] Checklist item")
    url = f"{ctx.web_url}/pages/{ep_page['id']}"

    def check_both(p) -> None:
        p.goto(url, wait_until="networkidle")
        p.get_by_label(Selectors.PAGE_TITLE_INPUT).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pm = p.locator(Selectors.PROSEMIRROR)
        pm.click()
        p.keyboard.press("Enter")
        p.keyboard.type("/")
        p.locator(Selectors.SLASH_LISTBOX).wait_for(timeout=DEFAULT_TIMEOUT_MS)

    _run_dual_viewport_check(ctx, "r04_page_editor", check_both, check_both)


def t4_r05_responsive_database_kanban(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    url = f"{ctx.web_url}/databases/{seed['database']['id']}"

    def check_both(p) -> None:
        p.goto(url, wait_until="networkidle")
        p.locator('[data-testid="kanban-col-todo"]').wait_for(timeout=DEFAULT_TIMEOUT_MS)

    _run_dual_viewport_check(ctx, "r05_kanban", check_both, check_both)


def t4_r06_responsive_database_table_list_and_modal(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    url = f"{ctx.web_url}/databases/{seed['database']['id']}"

    def check_both(p) -> None:
        p.goto(url, wait_until="networkidle")
        p.get_by_role("tab", name="Bảng chi tiết").click()
        p.locator("table").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert_no_horizontal_overflow(p, "Database Table")
        p.get_by_role("tab", name="Danh sách").click()
        p.get_by_role("button", name=Selectors.CREATE_TASK_SPLIT_MENU).click()
        p.get_by_role("menuitem", name="Mở kho mẫu").click()
        p.get_by_role("dialog").wait_for(timeout=DEFAULT_TIMEOUT_MS)

    _run_dual_viewport_check(ctx, "r06_table_modal", check_both, check_both)


def t4_r07_responsive_side_peek_drawer(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    task = ctx.create_ephemeral_task("ResponsiveSidePeek", database_id=seed["database"]["id"])
    url = f"{ctx.web_url}/databases/{seed['database']['id']}?item={task['id']}"

    def check_both(p) -> None:
        p.goto(url, wait_until="networkidle")
        drawer = p.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_label("Tiêu đề Task").wait_for(timeout=DEFAULT_TIMEOUT_MS)

    _run_dual_viewport_check(ctx, "r07_side_peek", check_both, check_both)


def t4_r08_responsive_command_palette(ctx: E2EContext) -> None:
    def check_both(p) -> None:
        p.goto(ctx.web_url, wait_until="networkidle")
        p.keyboard.press("Control+k")
        dialog = p.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
        dialog.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        dialog.locator("input").fill("Sprint")
        dialog.get_by_text("Sprint Tasks").first.wait_for(timeout=DEFAULT_TIMEOUT_MS)

    _run_dual_viewport_check(ctx, "r08_command_palette", check_both, check_both)


def t4_r09_responsive_settings_integrations(ctx: E2EContext) -> None:
    url = f"{ctx.web_url}/settings/integrations"

    def check_both(p) -> None:
        p.goto(url, wait_until="networkidle")
        p.get_by_role("heading", name="Quản trị Team & Tích hợp Antigravity Agent").wait_for(timeout=DEFAULT_TIMEOUT_MS)

    _run_dual_viewport_check(ctx, "r09_settings", check_both, check_both)


def t4_r10_responsive_trash_and_confirm_modal(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("ResponsiveTrashItem")
    assert_status(ctx.api_client("admin").delete(f"/api/v1/pages/{ep_page['id']}"), 200)
    url = f"{ctx.web_url}/trash"

    def check_both(p) -> None:
        p.goto(url, wait_until="networkidle")
        p.get_by_role("heading", name="Thùng rác").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        row = trash_row_for_title(p, ep_page["title"])
        row.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        row.get_by_role("button", name="Xóa vĩnh viễn").click()
        p.get_by_role("dialog").wait_for(timeout=DEFAULT_TIMEOUT_MS)

    _run_dual_viewport_check(ctx, "r10_trash_modal", check_both, check_both)


TIER4_TESTS: list[TestCase] = [
    # 5 Real-World Scenarios
    TestCase("T4-S1", 4, 7, "Scenario: Sprint Planning & Execution Lifecycle", t4_s1_sprint_planning_and_execution_lifecycle),
    TestCase("T4-S2", 4, 10, "Scenario: Antigravity Agent Triage & Approval Lock", t4_s2_antigravity_agent_triage_and_human_approval_lock),
    TestCase("T4-S3", 4, 2, "Scenario: Multi-User Admin + Member + Viewer Collaboration", t4_s3_multi_user_admin_member_viewer_collaboration),
    TestCase("T4-S4", 4, 6, "Scenario: Engineering Wiki Hierarchy & Trash Recovery", t4_s4_engineering_wiki_hierarchy_and_trash_recovery),
    TestCase("T4-S5", 4, 9, "Scenario: Database Views, Custom Props & Vietnamese Discovery", t4_s5_database_views_custom_props_and_vietnamese_discovery),
    # 10 Desktop (1440x900) & Mobile (390x844) Parity Audits
    TestCase("T4-R01", 4, 12, "Responsive Parity: LoginPage (1440x900 & 390x844)", t4_r01_responsive_login_page),
    TestCase("T4-R02", 4, 12, "Responsive Parity: SpaceHomePage (1440x900 & 390x844)", t4_r02_responsive_space_home),
    TestCase("T4-R03", 4, 11, "Responsive Parity: MobileNavDrawer & Ctrl+\\ (1440x900 & 390x844)", t4_r03_responsive_mobile_nav_drawer_and_collapse),
    TestCase("T4-R04", 4, 11, "Responsive Parity: PageEditorPage & SlashMenu (1440x900 & 390x844)", t4_r04_responsive_page_editor_and_slash_menu),
    TestCase("T4-R05", 4, 7, "Responsive Parity: DatabasePage Kanban (1440x900 & 390x844)", t4_r05_responsive_database_kanban),
    TestCase("T4-R06", 4, 7, "Responsive Parity: DatabasePage Table, List & Modal (1440x900 & 390x844)", t4_r06_responsive_database_table_list_and_modal),
    TestCase("T4-R07", 4, 7, "Responsive Parity: SidePeekDrawer (1440x900 & 390x844)", t4_r07_responsive_side_peek_drawer),
    TestCase("T4-R08", 4, 9, "Responsive Parity: CommandPalette Ctrl+K (1440x900 & 390x844)", t4_r08_responsive_command_palette),
    TestCase("T4-R09", 4, 2, "Responsive Parity: SettingsIntegrationsPage (1440x900 & 390x844)", t4_r09_responsive_settings_integrations),
    TestCase("T4-R10", 4, 6, "Responsive Parity: TrashPage & Confirm Modal (1440x900 & 390x844)", t4_r10_responsive_trash_and_confirm_modal),
]

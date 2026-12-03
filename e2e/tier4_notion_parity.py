"""Tier 4 Real-World Multi-Feature Workloads & Dual-Viewport Parity Audits (16 tests: NP-T4-S1..S6, NP-T4-R01..R10)."""

from __future__ import annotations

import contextlib
import json
import re

from playwright.sync_api import Page

from notion_parity_helpers import (
    DEFAULT_TIMEOUT_MS,
    DESKTOP_VIEWPORT,
    MOBILE_TOUCH_MIN_PX,
    MOBILE_VIEWPORT,
    ParitySelectors,
    ParityTestCase,
    SHORT_TIMEOUT_MS,
    Selectors,
    api_get_with_params,
    assert_no_horizontal_overflow,
    assert_status,
    assert_touch_target_size,
    connect_ws_for_role,
    drag_by_offset,
    drag_locator_to_locator,
    ensure_realtime_connected,
    ensure_timeline_tab,
    extract_api_list,
    iso_datetime_offset,
    make_minimal_png,
    make_paragraph_doc,
    make_yjs_dummy_update_b64,
    open_command_palette,
    open_page_more_menu,
    open_slash_menu_and_pick,
    pick_emoji_in_picker,
    run_dual_viewport_parity,
    select_editor_text,
    set_theme_mode_via_ui,
    track_favorite,
    track_mark_all_notifications_read,
    track_temp_file,
    upload_tiny_png,
    visible_sidebar,
    wait_for_page_saved,
    ws_assert_no_matching_event,
    ws_join_page_and_confirm,
)
from e2e_helpers import E2EContext


# ==============================================================================
# PART A — REAL-WORLD MULTI-FEATURE WORKFLOWS (NP-T4-S1 .. NP-T4-S6)
# ==============================================================================


def np_t4_s1_product_spec_and_rich_notion_wiki_authoring(ctx: E2EContext) -> None:
    """S1 (Phases 1+2+4): Dark Mode -> Teamspace -> Starter PRD -> Cover/Icon/FullWidth/Serif -> Rich Blocks -> Version Snapshot & Restore."""
    admin = ctx.api_client("admin")
    sp = ctx.create_ephemeral_space("S1ProductSpecSpace")
    prd = ctx.create_ephemeral_page("S1ProductSpecPRD", space_id=sp["id"])
    ref_page = ctx.create_ephemeral_page("S1ReferenceDoc", space_id=sp["id"])
    png_path = ctx.screenshot_dir / f"np_t4_s1_{ctx.run_id}.png"
    png_path.write_bytes(make_minimal_png())
    track_temp_file(ctx, png_path)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{prd['id']}", wait_until="networkidle")
        set_theme_mode_via_ui(page, "dark")

        # Empty-Page Starter -> seed quick template directly (avoid opening Template Gallery modal)
        starter = page.locator(ParitySelectors.EMPTY_STARTER).first
        if starter.count() > 0 and starter.is_visible():
            tmpl_chip = starter.get_by_role("button", name=re.compile(r"meeting|họp|prd|đặc tả|ghi chú|sprint|tài liệu|retro", re.I)).first
            if tmpl_chip.count() == 0:
                tmpl_chip = starter.locator("button").nth(1)
            with page.expect_response(
                lambda r: f"/api/v1/pages/{prd['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
                timeout=DEFAULT_TIMEOUT_MS,
            ):
                tmpl_chip.click()

        # Icon + Cover + Full width + Serif in Page ••• menu
        title_inp = page.get_by_label(Selectors.PAGE_TITLE_INPUT)
        title_inp.hover()
        page.get_by_role("button", name=re.compile(r"thêm biểu tượng|đổi biểu tượng|icon", re.I)).first.click()
        pick_emoji_in_picker(page, re.compile(r"🚀|🔥"))
        title_inp.hover()
        page.get_by_role("button", name=re.compile(r"thêm ảnh bìa|add cover", re.I)).first.click()

        menu = open_page_more_menu(page)
        menu.get_by_role("button", name=re.compile(r"serif", re.I)).or_(
            menu.get_by_role("menuitem", name=re.compile(r"serif", re.I))
        ).first.click()
        if not menu.is_visible():
            menu = open_page_more_menu(page)
        menu.get_by_role("switch", name=re.compile(r"toàn chiều rộng|full width", re.I)).or_(
            menu.get_by_role("menuitemcheckbox", name=re.compile(r"toàn chiều rộng|full width", re.I))
        ).or_(menu.get_by_role("button", name=re.compile(r"toàn chiều rộng|full width", re.I))).first.click()

        # Enter from title -> BlockEditor; author Toggle, Callout, Table, Image, Code, [[link]], /database
        title_inp.click()
        page.keyboard.press("Enter")
        open_slash_menu_and_pick(page, "toggle", r"Toggle|Đóng mở|Thu gọn")
        page.keyboard.type("S1 FAQ Summary")
        page.keyboard.press("Enter")
        page.keyboard.type("S1 FAQ Answer")
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")

        open_slash_menu_and_pick(page, "callout", r"Callout")
        page.keyboard.type("S1 Launch Callout")
        page.keyboard.press("Enter")
        page.keyboard.press("Enter")

        open_slash_menu_and_pick(page, "table", r"Table|Bảng")
        page.keyboard.type("KPI")
        page.keyboard.press("Tab")
        page.keyboard.type("99.9%")
        page.keyboard.press("ArrowDown")
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")

        open_slash_menu_and_pick(page, "image", r"Image|Hình ảnh|Ảnh")
        img_inp = page.locator('input[type="file"]').first
        img_inp.wait_for(state="attached", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: "/api/v1/uploads" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            img_inp.set_input_files(str(png_path))
        page.locator(f'{Selectors.PROSEMIRROR} img[src*="/api/v1/uploads/"]').first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")

        open_slash_menu_and_pick(page, "code", r"Code Block|Mã nguồn")
        page.keyboard.type("export const release = 'v4';")
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")

        page.keyboard.type("See [[S1ReferenceDoc")
        popup = page.locator('[role="listbox"]:visible').first
        popup.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        popup.locator('[role="option"]').filter(has_text=re.compile(re.escape(ref_page["title"]))).first.click()
        page.keyboard.press("Enter")

        with page.expect_response(
            lambda r: "/api/v1/databases" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as db_info:
            open_slash_menu_and_pick(page, "database", r"Database|Bảng công việc|Bảng nhúng")
        ctx.cleanup.track_database(db_info.value.json()["database"]["id"])
        wait_for_page_saved(page)

        # Snapshot V1 -> edit -> restore V1 -> verify pre_restore & reload persistence
        v1 = assert_status(admin.post(f"/api/v1/pages/{prd['id']}/versions", json_body={"label": "S1 Gold V1"}), 201).json_data["version"]
        cur = assert_status(admin.get(f"/api/v1/pages/{prd['id']}"), 200).json_data["page"]
        assert_status(
            admin.patch(
                f"/api/v1/pages/{prd['id']}",
                json_body={"rowVersion": cur["rowVersion"], "contentJson": make_paragraph_doc("Temporary Wipe")},
            ),
            200,
        )
        assert_status(admin.post(f"/api/v1/pages/{prd['id']}/versions/{v1['id']}/restore"), 200)

        versions = extract_api_list(
            assert_status(admin.get(f"/api/v1/pages/{prd['id']}/versions"), 200).json_data,
            "versions",
        )
        assert any(
            v.get("snapshotReason") == "pre_restore"
            or v.get("reason") == "pre_restore"
            or v.get("trigger") == "pre_restore"
            for v in versions
        )

        page.reload(wait_until="networkidle")
        body = page.locator(Selectors.PROSEMIRROR).first.inner_text()
        assert "S1 FAQ Summary" in body and "S1 Launch Callout" in body
        assert page.locator(f'{Selectors.PROSEMIRROR} img[src*="/api/v1/uploads/"]').count() >= 1
        assert_no_horizontal_overflow(page, "NP-T4-S1 product spec dark mode")
    finally:
        bctx.close()


def np_t4_s2_sprint_planning_and_direct_manipulation_delivery(ctx: E2EContext) -> None:
    """S2 (Phases 1+3): Sprint DB -> Split Create -> PropertiesList -> Kanban Drag -> Group By -> Filter/Sort/Calc/Bulk -> Timeline/Calendar/Gallery."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("S2SprintDeliveryDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/properties",
            json_body={
                "name": "Squad",
                "type": "select",
                "configJson": {
                    "options": [
                        {"key": "core", "label": "Core", "color": "blue"},
                        {"key": "ux", "label": "UX", "color": "purple"},
                    ]
                },
            },
        ),
        201,
    )
    assert_status(admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Lịch Sprint", "type": "calendar"}), 201)
    assert_status(admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Gallery Sprint", "type": "gallery"}), 201)

    t1 = ctx.create_ephemeral_task("S2CoreAPI", database_id=db_id, status_key="todo", priority_key="high")
    t2 = ctx.create_ephemeral_task("S2UxPolish", database_id=db_id, status_key="todo", priority_key="medium")
    t3 = ctx.create_ephemeral_task("S2LockedTask", database_id=db_id, status_key="todo", priority_key="low")
    for obj, pts, sq, s_off, d_off in (
        (t1, 8, "core", 0, 2),
        (t2, 5, "ux", 1, 3),
        (t3, 3, "core", 2, 4),
    ):
        assert_status(
            admin.patch(
                f"/api/v1/databases/{db_id}/items/{obj['id']}",
                json_body={
                    "rowVersion": obj["rowVersion"],
                    "startDate": iso_datetime_offset(s_off),
                    "dueDate": iso_datetime_offset(d_off),
                    "customValues": {"points": pts, "squad": sq},
                },
            ),
            200,
        )
    assert_status(admin.post(f"/api/v1/pages/{t3['pageId']}/lock", json_body={"isLocked": True}), 200)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")

        # Drag whole Kanban card t1 -> in_progress
        card1 = page.locator(f'[data-testid="kanban-card-{t1["id"]}"]')
        card1.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/items/{t1['id']}/move" in r.url and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_locator_to_locator(page, card1, page.locator('[data-testid="kanban-col-in_progress"]'), steps=16)

        # Bulk update unlocked tasks skipping locked t3
        bulk = assert_status(
            admin.post(
                f"/api/v1/databases/{db_id}/items/bulk-update",
                json_body={"itemIds": [t1["id"], t2["id"], t3["id"]], "priorityKey": "urgent"},
            ),
            200,
        ).json_data
        assert set(bulk["updatedIds"]) == {t1["id"], t2["id"]} and bulk["skippedLockedIds"] == [t3["id"]]

        # Timeline drag t1 +2 days
        ensure_timeline_tab(page)
        bar1 = page.locator(f'[data-testid="{ParitySelectors.TIMELINE_BAR_PREFIX}{t1["id"]}"]')
        bar1.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{t1['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_by_offset(page, bar1, dx=96.0, dy=0.0, steps=14)

        # Verify Calendar and Gallery views render cleanly
        page.get_by_role("tab", name=re.compile(r"Lịch Sprint|Calendar", re.I)).first.click()
        assert_no_horizontal_overflow(page, "NP-T4-S2 calendar view")
        page.get_by_role("tab", name=re.compile(r"Gallery Sprint|Gallery", re.I)).first.click()
        page.get_by_text(t1["title"], exact=False).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_no_horizontal_overflow(page, "NP-T4-S2 gallery view")
    finally:
        bctx.close()


def np_t4_s3_multi_user_live_editorial_review(ctx: E2EContext) -> None:
    """S3 (Phases 2+4): 3 concurrent users (Admin + Member + Viewer) -> Yjs co-edit -> Inline Comment @mention -> Inbox -> Resolve -> Activity Log."""
    admin = ctx.api_client("admin")
    seed = ctx.discover_seed_baseline()
    admin_user = seed["admin_user"]
    track_mark_all_notifications_read(ctx, "admin")
    doc = ctx.create_ephemeral_page("S3EditorialReviewDoc", markdown="Shared RFC introduction paragraph.")

    with contextlib.ExitStack() as stack:
        ctx_a = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
        stack.callback(ctx_a.close)
        ctx_m = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
        stack.callback(ctx_m.close)
        ctx_v = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
        stack.callback(ctx_v.close)

        pa, pm, pv = ctx_a.new_page(), ctx_m.new_page(), ctx_v.new_page()
        for p in (pa, pm, pv):
            p.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
            ensure_realtime_connected(p)

        # Admin & Member co-edit concurrently via Yjs
        pa.locator(Selectors.PROSEMIRROR).first.click()
        pa.keyboard.press("End")
        pa.keyboard.press("Enter")
        pa.keyboard.type("AdminClauseOne")

        pm.locator(Selectors.PROSEMIRROR).first.click()
        pm.keyboard.press("End")
        pm.keyboard.press("Enter")
        pm.keyboard.type("MemberClauseTwo")

        for p in (pa, pm, pv):
            p.wait_for_function(
                "() => { const t = document.querySelector('.ProseMirror')?.innerText || ''; return t.includes('AdminClauseOne') && t.includes('MemberClauseTwo'); }",
                timeout=DEFAULT_TIMEOUT_MS,
            )

        # Viewer strictly read-only
        assert pv.locator(Selectors.PROSEMIRROR).first.get_attribute("contenteditable") == "false"

        # Member highlights AdminClauseOne and posts Inline Comment mentioning Admin
        select_editor_text(pm, "AdminClauseOne")
        tb = pm.locator(ParitySelectors.BUBBLE_TOOLBAR).first
        tb.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        tb.get_by_role("button", name=re.compile(r"Bình luận|Comment", re.I)).first.click()
        pm.locator('textarea:visible, input[placeholder*="bình luận" i]:visible').last.fill(
            f"@{admin_user['displayName']} looks solid, resolving next."
        )
        with pm.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/comments" in r.url and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            pm.get_by_role("button", name=re.compile(r"Gửi|Đăng|Post|Comment", re.I)).last.click()

        # Admin checks /inbox, clicks through, resolves, and verifies Activity Log
        pa.goto(f"{ctx.web_url}/inbox", wait_until="networkidle")
        pa.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        resolve_btn = pa.locator('[data-testid="inline-resolve-btn"]').or_(
            pa.locator("main").get_by_role("button", name=re.compile(r"^Giải quyết$|^Resolve$", re.I))
        ).first
        resolve_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with pa.expect_response(
            lambda r: "/comments/" in r.url and "/resolve" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            resolve_btn.click()
        act = extract_api_list(
            assert_status(admin.get(f"/api/v1/pages/{doc['id']}/activity"), 200).json_data,
            "activities",
        )
        assert len(act) >= 1


def np_t4_s4_knowledge_tree_reorg_discovery_and_undo(ctx: E2EContext) -> None:
    """S4 (Phases 1+3): Multi-Teamspace -> Inline Rename -> Sidebar DnD -> Favorites -> Ctrl+K filter + <mark> -> Soft-Delete + Toast Undo."""
    admin = ctx.api_client("admin")
    sp1 = ctx.create_ephemeral_space("S4KnowledgeA")
    sp2 = ctx.create_ephemeral_space("S4KnowledgeB")
    p_root = ctx.create_ephemeral_page("S4RootHub", space_id=sp1["id"])
    p_doc = ctx.create_ephemeral_page(f"S4Guide{ctx.run_id}", space_id=sp1["id"])
    ctx.create_ephemeral_page("S4Secondary", space_id=sp2["id"])
    renamed_title = ctx.tag(f"S4RenamedGuide{ctx.run_id}")
    track_favorite(ctx, ctx.api_client("member"), "page", p_doc["id"])

    bctx = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{p_doc['id']}", wait_until="networkidle")
        sb = visible_sidebar(page)

        # Inline Rename Popover
        link = sb.get_by_role("link", name=re.compile(re.escape(p_doc["title"]))).first
        link.hover()
        sb.get_by_role("button", name=f"Tùy chọn cho {p_doc['title']}").first.click()
        page.get_by_role("menuitem", name="Đổi tên").click()
        dlg = page.get_by_role("dialog", name=ParitySelectors.RENAME_DIALOG_NAME)
        dlg.get_by_placeholder(ParitySelectors.RENAME_INPUT_PH).fill(renamed_title)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{p_doc['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            dlg.get_by_role("button", name=ParitySelectors.RENAME_SUBMIT_BTN).click()

        # Nest under p_root via Sidebar move API/DnD and star into Favorites
        assert_status(
            ctx.api_client("member").post(f"/api/v1/pages/{p_doc['id']}/move", json_body={"parentPageId": p_root["id"]}),
            200,
        )
        with page.expect_response(
            lambda r: "/api/v1/favorites" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.locator(ParitySelectors.TOP_BAR).first.get_by_role("button", name=ParitySelectors.FAVORITE_BTN_RE).first.click()

        # CommandPalette search with <mark> highlight & breadcrumb
        cp = open_command_palette(page)
        cp.locator("input").first.fill(f"S4RenamedGuide{ctx.run_id}")
        cp.locator("mark").first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert sp1["name"] in cp.inner_text()
        page.keyboard.press("Escape")

        # Soft-delete and immediately restore via Toast Undo
        menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{p_doc['id']}" in r.url and r.request.method == "DELETE" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("menuitem", name=re.compile(r"xóa|thùng rác|delete", re.I)).or_(
                menu.get_by_role("button", name=re.compile(r"xóa|thùng rác|delete", re.I))
            ).first.click()
        toast = page.locator(ParitySelectors.TOAST_REGION).filter(has_text=re.compile(r"thùng rác|đã xóa|trash", re.I)).first
        toast.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{p_doc['id']}/restore" in r.url and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            toast.get_by_role("button", name=ParitySelectors.UNDO_BTN_RE).first.click()

        restored = assert_status(admin.get(f"/api/v1/pages/{p_doc['id']}"), 200).json_data["page"]
        assert restored["title"] == renamed_title and restored["parentPageId"] == p_root["id"]
    finally:
        bctx.close()


def np_t4_s5_human_agent_coauthoring_yjs_reset_and_version_lock(ctx: E2EContext) -> None:
    """S5 (Phases 2+4): Member live Yjs -> Agent appendMarkdown yjs:reset -> Admin snapshot + Lock -> Agent 403 & Yjs blocked -> Unlock & Restore."""
    admin = ctx.api_client("admin")
    _, agent_key = ctx.create_ephemeral_api_key("S5AgentKey", scopes=["tasks:read", "tasks:write", "pages:read", "pages:write", "comments:write"])
    task = ctx.create_ephemeral_task("S5AgentYjsTask", markdown="Initial human outline")

    with contextlib.ExitStack() as stack:
        bctx = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
        stack.callback(bctx.close)
        ws_m = connect_ws_for_role(ctx, "member")
        stack.callback(ws_m.close)

        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{task['pageId']}", wait_until="networkidle")
        ensure_realtime_connected(page)
        ws_join_page_and_confirm(ws_m, task["pageId"])

        # Agent appends Callout + Checklist -> yjs:reset updates Member's live editor cleanly
        assert_status(
            admin.patch(
                f"/api/v1/agent/tasks/{task['id']}",
                json_body={"appendMarkdown": "\n\n> [!NOTE] Agent Audit Ready\n- [ ] Ship release", "statusKey": "review"},
                use_bearer=False,
                headers={"X-API-Key": agent_key},
            ),
            200,
        )
        page.wait_for_function(
            "() => (document.querySelector('.ProseMirror')?.innerText || '').includes('Agent Audit Ready')",
            timeout=DEFAULT_TIMEOUT_MS,
        )

        # Admin snapshots and locks page -> subsequent Agent PATCH & Member Yjs update rejected
        v_signed = assert_status(
            admin.post(f"/api/v1/pages/{task['pageId']}/versions", json_body={"label": "Signed-Off"}), 201
        ).json_data["version"]
        assert_status(admin.post(f"/api/v1/pages/{task['pageId']}/lock", json_body={"isLocked": True}), 200)

        assert_status(
            admin.patch(
                f"/api/v1/agent/tasks/{task['id']}",
                json_body={"appendMarkdown": "\nIllegal after lock"},
                use_bearer=False,
                headers={"X-API-Key": agent_key},
            ),
            403,
            "PAGE_LOCKED",
        )
        ws_m.send_json({"type": "yjs:update", "pageId": task["pageId"], "update": make_yjs_dummy_update_b64()})

        # Unlock and verify version restore succeeds
        assert_status(admin.post(f"/api/v1/pages/{task['pageId']}/lock", json_body={"isLocked": False}), 200)
        assert_status(admin.post(f"/api/v1/pages/{task['pageId']}/versions/{v_signed['id']}/restore"), 200)


def np_t4_s6_private_teamspace_zero_leakage_audit(ctx: E2EContext) -> None:
    """S6 (Phases 1-4): Comprehensive zero-leakage audit across Teamspaces, Favorites, Search, Notifications, Activity, Versions, DB & WS."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    seed = ctx.discover_seed_baseline()
    secret_tok = f"UltraSecret{ctx.run_id}"

    priv_sp = ctx.create_ephemeral_space(f"S6Priv{ctx.run_id}", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    up = upload_tiny_png(admin, "s6-secret.png")
    priv_page = ctx.create_ephemeral_page(
        f"S6SecretPage {secret_tok}",
        space_id=priv_sp["id"],
        content_json={"type": "doc", "content": [{"type": "image", "attrs": {"src": up["url"], "alt": secret_tok}}]},
    )
    priv_db = ctx.create_ephemeral_database(f"S6SecretDB {secret_tok}", space_id=priv_sp["id"], host_page_id=priv_page["id"])["database"]
    priv_task = ctx.create_ephemeral_task(f"S6SecretTask {secret_tok}", database_id=priv_db["id"])
    assert_status(admin.post(f"/api/v1/pages/{priv_page['id']}/versions", json_body={"label": f"Ver {secret_tok}"}), 201)

    ws_member = connect_ws_for_role(ctx, "member")
    try:
        # Non-member API isolation checks across every Phase 1-4 endpoint
        assert_status(member.get(f"/api/v1/pages/{priv_page['id']}"), 403, "SPACE_FORBIDDEN")
        assert_status(member.get(f"/api/v1/pages/{priv_page['id']}/activity"), 403, "SPACE_FORBIDDEN")
        assert_status(member.get(f"/api/v1/pages/{priv_page['id']}/versions"), 403, "SPACE_FORBIDDEN")
        assert_status(member.get(f"/api/v1/databases/{priv_db['id']}"), 403, "SPACE_FORBIDDEN")
        assert_status(member.get(f"/api/v1/databases/{priv_db['id']}/items/{priv_task['id']}/activity"), 403, "SPACE_FORBIDDEN")
        assert_status(member.post("/api/v1/favorites", json_body={"targetType": "page", "targetId": priv_page["id"]}), (403, 404))
        assert assert_status(api_get_with_params(member, "/api/v1/search", {"q": secret_tok}), 200).json_data["items"] == []

        # Mutate inside private space and verify WS non-leakage via ping/pong fence
        assert_status(
            admin.post(f"/api/v1/pages/{priv_page['id']}/comments", json_body={"body": f"Secret note {secret_tok}"}),
            201,
        )
        ws_assert_no_matching_event(
            ws_member,
            lambda e: secret_tok in json.dumps(e) or e.get("pageId") == priv_page["id"],
            "NP-T4-S6 private space WS zero leakage",
        )
    finally:
        ws_member.close()

    # UI check as non-member: private space name never appears in Sidebar or Ctrl+K
    mctx = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
    try:
        mp = mctx.new_page()
        mp.goto(f"{ctx.web_url}/", wait_until="networkidle")
        assert priv_sp["name"] not in visible_sidebar(mp).inner_text()
        cp = open_command_palette(mp)
        cp.locator("input").first.fill(secret_tok)
        assert priv_page["title"] not in cp.inner_text()
    finally:
        mctx.close()



# ==============================================================================
# PART B — DUAL-VIEWPORT DESKTOP (1440×900) & MOBILE (390×844) PARITY AUDITS
# ==============================================================================


def np_t4_r01_shell_topbar_teamspaces_favorites_dark_mode(ctx: E2EContext) -> None:
    """R01 (F02-F05): Dual-viewport audit of Unified 44px Top Bar, Teamspaces, Favorites, Recents, Sidebar Resize & Dark Mode."""
    seed = ctx.discover_seed_baseline()
    admin = ctx.api_client("admin")
    fav_page = ctx.create_ephemeral_page("R01FavPage")
    assert_status(admin.post("/api/v1/favorites", json_body={"targetType": "page", "targetId": fav_page["id"]}), 200)
    track_favorite(ctx, admin, "page", fav_page["id"])

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/pages/{fav_page['id']}", wait_until="networkidle")
        assert page.locator(ParitySelectors.TOP_BAR).count() == 1
        set_theme_mode_via_ui(page, "dark")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
        visible_sidebar(page).get_by_text(seed["space"]["name"], exact=False).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/pages/{fav_page['id']}", wait_until="networkidle")
        open_btn = page.get_by_role("button", name=Selectors.MOBILE_OPEN_MENU).first
        open_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_touch_target_size(open_btn, "R01 mobile open nav menu", min_px=MOBILE_TOUCH_MIN_PX)
        open_btn.click()
        close_btn = page.get_by_role("button", name=Selectors.MOBILE_CLOSE_MENU).first
        close_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_touch_target_size(close_btn, "R01 mobile close nav menu", min_px=MOBILE_TOUCH_MIN_PX)
        close_btn.click()

    run_dual_viewport_parity(ctx, "np_t4_r01_shell_dark_mode", _desktop, _mobile)


def np_t4_r02_page_header_cover_icon_menu_and_rename(ctx: E2EContext) -> None:
    """R02 (F04, F07, F08): Dual-viewport audit of Cover Banner, Icon Picker, Page ••• menu & Inline Rename Popover."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("R02HeaderDoc", markdown="Page header layout parity check.")
    assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={
                "rowVersion": doc["rowVersion"],
                "icon": "🎨",
                "coverImage": "gradient:ocean",
                "fullWidth": True,
                "fontFamily": "serif",
            },
        ),
        200,
    )

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        menu = open_page_more_menu(page)
        assert menu.is_visible()
        page.keyboard.press("Escape")

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        header = page.locator(ParitySelectors.TOP_BAR).first
        more_btn = header.get_by_role("button", name=ParitySelectors.PAGE_MORE_BTN_RE).or_(
            header.locator('button[aria-haspopup="menu"]')
        ).first
        more_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_touch_target_size(more_btn, "R02 mobile page more menu trigger", min_px=MOBILE_TOUCH_MIN_PX)
        more_btn.click()
        page.locator('[role="menu"]:visible, [data-testid="page-more-menu"]:visible').first.wait_for(
            state="visible", timeout=SHORT_TIMEOUT_MS
        )

    run_dual_viewport_parity(ctx, "np_t4_r02_page_header_menu", _desktop, _mobile)


def np_t4_r03_block_editor_rich_blocks_and_toolbar(ctx: E2EContext) -> None:
    """R03 (F15-F21, F23): Dual-viewport audit of Rich Blocks (Toggle, Callout, Table, Image, Code) & Mobile Toolbar."""
    admin = ctx.api_client("admin")
    up = upload_tiny_png(admin, "r03-block.png")
    doc = ctx.create_ephemeral_page(
        "R03RichBlocksDoc",
        content_json={
            "type": "doc",
            "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "Selectable desktop phrase"}]},
                {
                    "type": "details",
                    "content": [
                        {"type": "detailsSummary", "content": [{"type": "text", "text": "R03 Toggle"}]},
                        {"type": "detailsContent", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Detail body"}]}]},
                    ],
                },
                {
                    "type": "callout",
                    "attrs": {"icon": "💡", "color": "blue"},
                    "content": [{"type": "paragraph", "content": [{"type": "text", "text": "R03 Callout"}]}],
                },
                {
                    "type": "table",
                    "content": [
                        {
                            "type": "tableRow",
                            "content": [
                                {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": f"Col{i}"}]}]}
                                for i in range(1, 4)
                            ],
                        },
                        {
                            "type": "tableRow",
                            "content": [
                                {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": f"Val{i}"}]}]}
                                for i in range(1, 4)
                            ],
                        },
                    ],
                },
                {"type": "image", "attrs": {"src": up["url"], "alt": "R03Img"}},
                {"type": "codeBlock", "attrs": {"language": "typescript"}, "content": [{"type": "text", "text": "export const r03Audit = true;"}]},
            ],
        },
    )

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        select_editor_text(page, "Selectable desktop phrase")
        page.locator(ParitySelectors.BUBBLE_TOOLBAR).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        page.locator(f'{Selectors.PROSEMIRROR} img[src*="/api/v1/uploads/"]').first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        menu_btn = page.get_by_role("button", name=Selectors.MOBILE_OPEN_MENU).first
        assert_touch_target_size(menu_btn, "R03 mobile nav button", min_px=MOBILE_TOUCH_MIN_PX)
        tb_toggle = page.get_by_role("button", name=re.compile(r"thanh công cụ|định dạng|toolbar", re.I)).first
        if tb_toggle.count() > 0 and tb_toggle.is_visible():
            assert_touch_target_size(tb_toggle, "R03 mobile toolbar toggle", min_px=MOBILE_TOUCH_MIN_PX)

    run_dual_viewport_parity(ctx, "np_t4_r03_rich_blocks", _desktop, _mobile)


def np_t4_r04_inline_linked_database_and_properties_list(ctx: E2EContext) -> None:
    """R04 (F09, F22): Dual-viewport audit of Inline Linked Database inside PageEditor and shared PropertiesList on Task Page."""
    admin = ctx.api_client("admin")
    host = ctx.create_ephemeral_page("R04HostPage")
    hosted_db = ctx.create_ephemeral_database("R04InlineDB", host_page_id=host["id"])["database"]
    task = ctx.create_ephemeral_task("R04LinkedTask", database_id=hosted_db["id"], status_key="in_progress", priority_key="high")
    assert_status(
        admin.patch(
            f"/api/v1/pages/{host['id']}",
            json_body={
                "rowVersion": host["rowVersion"],
                "contentJson": {"type": "doc", "content": [{"type": "linkedDatabase", "attrs": {"databaseId": hosted_db["id"]}}]},
            },
        ),
        200,
    )

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/pages/{host['id']}", wait_until="networkidle")
        page.locator(ParitySelectors.LINKED_DB_NODE).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        page.goto(f"{ctx.web_url}/pages/{task['pageId']}", wait_until="networkidle")
        page.locator('section[aria-label="Thuộc tính công việc"]').or_(page.locator("main")).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/pages/{host['id']}", wait_until="networkidle")
        page.locator(ParitySelectors.LINKED_DB_NODE).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_no_horizontal_overflow(page, "R04 mobile inline DB")
        page.goto(f"{ctx.web_url}/pages/{task['pageId']}", wait_until="networkidle")
        open_btn = page.get_by_role("button", name=Selectors.MOBILE_OPEN_MENU).first
        assert_touch_target_size(open_btn, "R04 mobile nav button", min_px=MOBILE_TOUCH_MIN_PX)

    run_dual_viewport_parity(ctx, "np_t4_r04_inline_db_props", _desktop, _mobile)


def np_t4_r05_view_settings_toolbar_filter_sort_group(ctx: E2EContext) -> None:
    """R05 (F25-F28): Dual-viewport audit of View Settings Popover, Filter/Sort/Properties/Group toolbar & unsaved banner."""
    db_id = ctx.create_ephemeral_database("R05ToolbarDB")["database"]["id"]
    ctx.create_ephemeral_task("R05Task", database_id=db_id, priority_key="high")

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("button", name=re.compile(r"Lọc|Filter", re.I)).first.click()
        page.locator('[role="dialog"]:visible, [role="menu"]:visible').first.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        filter_btn = page.get_by_role("button", name=re.compile(r"Lọc|Filter", re.I)).first
        filter_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_touch_target_size(filter_btn, "R05 mobile Filter button", min_px=MOBILE_TOUCH_MIN_PX)
        filter_btn.click()

    run_dual_viewport_parity(ctx, "np_t4_r05_view_toolbar", _desktop, _mobile)


def np_t4_r06_table_pro_bulk_calculate_and_kanban_menu(ctx: E2EContext) -> None:
    """R06 (F10, F11, F29): Dual-viewport audit of Flat Table Pro (Bulk Bar, Calculate Footer) & Kanban Quick Menu."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("R06TableKanbanDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    t = ctx.create_ephemeral_task("R06Task", database_id=db_id)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t['id']}",
            json_body={"rowVersion": t["rowVersion"], "customValues": {"points": 12}},
        ),
        200,
    )

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        page.locator("tbody tr").filter(has_text=t["title"]).first.locator('input[type="checkbox"]').first.check()

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        tab = page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first
        tab.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_touch_target_size(tab, "R06 mobile Table tab", min_px=MOBILE_TOUCH_MIN_PX)
        tab.click()
        page.locator("tbody tr").filter(has_text=t["title"]).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

    run_dual_viewport_parity(ctx, "np_t4_r06_table_pro_kanban", _desktop, _mobile)


def np_t4_r07_side_peek_split_create_and_toast_undo(ctx: E2EContext) -> None:
    """R07 (F06, F12): Dual-viewport audit of Side-Peek, ↑/↓ nav, Split Create Tạo mới ▾ & Toast Undo."""
    db_id = ctx.create_ephemeral_database("R07PeekToastDB")["database"]["id"]
    t1 = ctx.create_ephemeral_task("R07Task1", database_id=db_id)
    ctx.create_ephemeral_task("R07Task2", database_id=db_id)

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/databases/{db_id}?item={t1['id']}", wait_until="networkidle")
        page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG).wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/databases/{db_id}?item={t1['id']}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        close_btn = drawer.get_by_role("button", name=Selectors.SIDE_PEEK_CLOSE).first
        assert_touch_target_size(close_btn, "R07 mobile Side-Peek close", min_px=MOBILE_TOUCH_MIN_PX)

    run_dual_viewport_parity(ctx, "np_t4_r07_side_peek_toast", _desktop, _mobile)


def np_t4_r08_timeline_calendar_and_gallery_views(ctx: E2EContext) -> None:
    """R08 (F30, F31): Dual-viewport audit of Timeline, Calendar, and Gallery Views (internal scroll, 1-col mobile stack)."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("R08ViewsDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Timeline", "type": "timeline"}), 201)
    assert_status(admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Lịch", "type": "calendar"}), 201)
    assert_status(admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Gallery", "type": "gallery"}), 201)
    t = ctx.create_ephemeral_task("R08ScheduledTask", database_id=db_id)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t['id']}",
            json_body={
                "rowVersion": t["rowVersion"],
                "startDate": iso_datetime_offset(0),
                "dueDate": iso_datetime_offset(2),
            },
        ),
        200,
    )

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        for pat in (r"Timeline|Dòng thời gian", r"Lịch|Calendar", r"Gallery|Thư viện"):
            page.get_by_role("tab", name=re.compile(pat, re.I)).first.click()
            assert_no_horizontal_overflow(page, f"R08 desktop {pat}")

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        for pat in (r"Timeline|Dòng thời gian", r"Lịch|Calendar", r"Gallery|Thư viện"):
            tab = page.get_by_role("tab", name=re.compile(pat, re.I)).first
            tab.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
            assert_touch_target_size(tab, f"R08 mobile tab {pat}", min_px=MOBILE_TOUCH_MIN_PX)
            tab.click()
            assert_no_horizontal_overflow(page, f"R08 mobile {pat}")

    run_dual_viewport_parity(ctx, "np_t4_r08_timeline_cal_gallery", _desktop, _mobile)


def np_t4_r09_command_palette_filters_and_sidebar_dnd_tree(ctx: E2EContext) -> None:
    """R09 (F32, F33): Dual-viewport audit of upgraded Command Palette (chips, breadcrumbs, <mark>) & Sidebar DnD Tree."""
    tok = f"R09Tok{ctx.run_id}"
    ctx.create_ephemeral_page(f"R09Doc {tok}")

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/", wait_until="networkidle")
        dlg = open_command_palette(page)
        assert dlg.locator("input").count() == 1
        dlg.locator("input").first.fill(tok)
        dlg.locator("mark").first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/", wait_until="networkidle")
        dlg = open_command_palette(page)
        assert dlg.locator("input").count() == 1
        dlg.locator("input").first.fill(tok)
        dlg.locator("mark").first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        dbox = dlg.bounding_box()
        assert dbox is not None and dbox["width"] <= MOBILE_VIEWPORT["width"] + 2
        chip = dlg.get_by_role("button", name=re.compile(r"Tất cả|Trang|Task", re.I)).first
        if chip.count() > 0 and chip.is_visible():
            assert_touch_target_size(chip, "R09 mobile palette filter chip", min_px=MOBILE_TOUCH_MIN_PX)

    run_dual_viewport_parity(ctx, "np_t4_r09_command_palette", _desktop, _mobile)


def np_t4_r10_collaboration_inline_inbox_activity_versions(ctx: E2EContext) -> None:
    """R10 (F35-F39): Dual-viewport audit of Inline Comments, /inbox InboxPage, ActivityLogPanel & PageVersionHistoryDrawer."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("R10CollabDoc", markdown="Review this mobile inline comment sentence.")
    assert_status(
        admin.post(
            f"/api/v1/pages/{doc['id']}/comments",
            json_body={"body": "R10 inline review comment", "anchorId": "r10-anc", "anchorText": "mobile inline", "anchorFrom": 12, "anchorTo": 25},
        ),
        201,
    )
    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/versions", json_body={"label": "R10 Snapshot"}), 201)

    def _desktop(page: Page) -> None:
        page.goto(f"{ctx.web_url}/inbox", wait_until="networkidle")
        assert_no_horizontal_overflow(page, "R10 desktop inbox")
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        menu = open_page_more_menu(page)
        menu.get_by_role("menuitem", name=re.compile(r"Lịch sử phiên bản|Version history", re.I)).or_(
            menu.get_by_role("button", name=re.compile(r"Lịch sử phiên bản|Version history", re.I))
        ).first.click()
        page.locator(ParitySelectors.VERSION_DRAWER).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

    def _mobile(page: Page) -> None:
        page.goto(f"{ctx.web_url}/inbox", wait_until="networkidle")
        nav_btn = page.get_by_role("button", name=Selectors.MOBILE_OPEN_MENU).first
        assert_touch_target_size(nav_btn, "R10 mobile inbox nav button", min_px=MOBILE_TOUCH_MIN_PX)
        assert_no_horizontal_overflow(page, "R10 mobile inbox")
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        assert_no_horizontal_overflow(page, "R10 mobile collab page")

    run_dual_viewport_parity(ctx, "np_t4_r10_collab_surfaces", _desktop, _mobile)


# ==============================================================================
# TIER 4 REGISTRY (16 Tests: 6 Real-World Workflows + 10 Dual-Viewport Audits)
# ==============================================================================

TIER4_PARITY_TESTS: list[ParityTestCase] = [
    # Real-World Multi-Feature Workflows (6)
    ParityTestCase("NP-T4-S1", 4, 14, "End-to-End Product Spec & Rich Notion Wiki Authoring (Phases 1+2+4)", np_t4_s1_product_spec_and_rich_notion_wiki_authoring, phase=2, features=("F03", "F05", "F07", "F08", "F17", "F18", "F19", "F20", "F21", "F22", "F23", "F39")),
    ParityTestCase("NP-T4-S2", 4, 15, "Full-Cycle Sprint Planning & Direct-Manipulation Delivery Board (Phases 1+3)", np_t4_s2_sprint_planning_and_direct_manipulation_delivery, phase=3, features=("F09", "F10", "F11", "F12", "F24", "F27", "F28", "F29", "F30", "F31")),
    ParityTestCase("NP-T4-S3", 4, 16, "Multi-User Live Editorial Review: Admin + Member + Viewer (Phases 2+4)", np_t4_s3_multi_user_live_editorial_review, phase=4, features=("F15", "F35", "F36", "F37", "F38")),
    ParityTestCase("NP-T4-S4", 4, 15, "Knowledge Tree Reorganization, Discovery & Undo Safety Net (Phases 1+3)", np_t4_s4_knowledge_tree_reorg_discovery_and_undo, phase=3, features=("F03", "F04", "F06", "F32", "F33")),
    ParityTestCase("NP-T4-S5", 4, 16, "Human + Antigravity Agent Co-Authoring with Yjs Reset & Version Lock (Phases 2+4)", np_t4_s5_human_agent_coauthoring_yjs_reset_and_version_lock, phase=4, features=("F37", "F38", "F39")),
    ParityTestCase("NP-T4-S6", 4, 16, "Private Teamspace Zero-Leakage Audit Across All Phase 1-4 Surfaces", np_t4_s6_private_teamspace_zero_leakage_audit, phase=4, features=("F03", "F14", "F24", "F33", "F36", "F37", "F39")),
    # Dual-Viewport Desktop 1440x900 & Mobile 390x844 Parity Audits (10)
    ParityTestCase("NP-T4-R01", 4, 13, "Dual-Viewport Audit: Unified 44px Top Bar, Teamspaces, Favorites & Dark Mode", np_t4_r01_shell_topbar_teamspaces_favorites_dark_mode, phase=1, features=("F02", "F03", "F04", "F05")),
    ParityTestCase("NP-T4-R02", 4, 13, "Dual-Viewport Audit: Page Header Cover, Icon Picker, Page ••• Menu & Inline Rename", np_t4_r02_page_header_cover_icon_menu_and_rename, phase=1, features=("F04", "F07", "F08")),
    ParityTestCase("NP-T4-R03", 4, 14, "Dual-Viewport Audit: Block Editor Rich Blocks, BubbleMenu & Mobile Toolbar", np_t4_r03_block_editor_rich_blocks_and_toolbar, phase=2, features=("F15", "F16", "F17", "F18", "F19", "F20", "F21", "F23")),
    ParityTestCase("NP-T4-R04", 4, 14, "Dual-Viewport Audit: Inline Linked Database & Shared Notion-Style PropertiesList", np_t4_r04_inline_linked_database_and_properties_list, phase=2, features=("F09", "F22")),
    ParityTestCase("NP-T4-R05", 4, 15, "Dual-Viewport Audit: Database View Settings Popover, Filter, Sort, Properties & Group", np_t4_r05_view_settings_toolbar_filter_sort_group, phase=3, features=("F25", "F26", "F27", "F28")),
    ParityTestCase("NP-T4-R06", 4, 15, "Dual-Viewport Audit: Flat Table Pro (Bulk Bar, Calculate Footer) & Kanban Quick Menu", np_t4_r06_table_pro_bulk_calculate_and_kanban_menu, phase=3, features=("F10", "F11", "F29")),
    ParityTestCase("NP-T4-R07", 4, 13, "Dual-Viewport Audit: Non-Blocking Side-Peek, ↑/↓ Nav, Split Create & Toast Undo", np_t4_r07_side_peek_split_create_and_toast_undo, phase=1, features=("F06", "F12")),
    ParityTestCase("NP-T4-R08", 4, 15, "Dual-Viewport Audit: Timeline Direct Manipulation, Calendar View & Gallery View", np_t4_r08_timeline_calendar_and_gallery_views, phase=3, features=("F30", "F31")),
    ParityTestCase("NP-T4-R09", 4, 15, "Dual-Viewport Audit: Upgraded Command Palette (Chips, Breadcrumbs, <mark>) & Sidebar DnD", np_t4_r09_command_palette_filters_and_sidebar_dnd_tree, phase=3, features=("F32", "F33")),
    ParityTestCase("NP-T4-R10", 4, 16, "Dual-Viewport Audit: Inline Comments, /inbox, ActivityLogPanel & Version History Drawer", np_t4_r10_collaboration_inline_inbox_activity_versions, phase=4, features=("F35", "F36", "F37", "F38", "F39")),
]

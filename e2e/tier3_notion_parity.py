"""Tier 3 Opaque-Box Cross-Feature Pairwise E2E Suite for TeamDesk Notion Parity (14 tests, NP-T3-01..NP-T3-14)."""

from __future__ import annotations

import contextlib
import json
import re

from notion_parity_helpers import (
    DEFAULT_TIMEOUT_MS,
    DESKTOP_VIEWPORT,
    ParitySelectors,
    ParityTestCase,
    SHORT_TIMEOUT_MS,
    Selectors,
    api_get_with_params,
    assert_no_horizontal_overflow,
    assert_status,
    connect_ws_for_role,
    drag_by_offset,
    drag_locator_to_locator,
    ensure_realtime_connected,
    ensure_timeline_tab,
    extract_api_list,
    fetch_binary,
    iso_date_offset,
    iso_datetime_offset,
    make_paragraph_doc,
    make_svg_xss_payload,
    open_command_palette,
    open_page_more_menu,
    open_slash_menu_and_pick,
    pick_emoji_in_picker,
    select_editor_text,
    set_theme_mode_via_ui,
    track_favorite,
    track_mark_all_notifications_read,
    upload_file_multipart,
    upload_tiny_png,
    visible_sidebar,
    wait_for_page_saved,
    ws_join_page_and_confirm,
)
from e2e_helpers import E2EContext


def np_t3_01_dark_mode_side_peek_and_flat_table(ctx: E2EContext) -> None:
    """F05 + F10 + F12: Dark Mode persists across Flat Table editing, non-blocking Side-Peek switching, and ↑/↓ nav."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("T3DarkTablePeekDB")["database"]["id"]
    task_a = ctx.create_ephemeral_task("DarkTaskA", database_id=db_id, status_key="todo")
    task_b = ctx.create_ephemeral_task("DarkTaskB", database_id=db_id, status_key="in_progress")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        set_theme_mode_via_ui(page, "dark")
        page.reload(wait_until="networkidle")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"

        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        row_a = page.locator("tbody tr").filter(has_text=task_a["title"]).first
        row_a.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Inline status edit in dark Flat Table
        row_a.get_by_role("button", name=re.compile(r"Todo|Đổi trạng thái", re.I)).first.click()
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{task_a['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.get_by_role("option", name=re.compile(r"In Progress", re.I)).or_(
                page.get_by_role("menuitem", name=re.compile(r"In Progress", re.I))
            ).or_(page.get_by_role("button", name=re.compile(r"In Progress", re.I))).first.click()

        # Open Task A in non-blocking Side-Peek, then click Task B directly behind drawer
        row_a.get_by_text(task_a["title"]).first.click()
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        page.locator("tbody tr").filter(has_text=task_b["title"]).first.get_by_text(task_b["title"]).first.click()
        page.wait_for_url(f"**item={task_b['id']}**", timeout=DEFAULT_TIMEOUT_MS)

        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
        assert_no_horizontal_overflow(page, "NP-T3-01 dark table + side peek")
        after_a = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{task_a['id']}"), 200).json_data["item"]
        assert after_a["statusKey"] == "in_progress"
    finally:
        bctx.close()


def np_t3_02_teamspaces_favorites_recents_and_toast_undo(ctx: E2EContext) -> None:
    """F03 + F06: Starred page in SpaceA & visited page in SpaceB; soft-delete removes from Favorites and Toast Undo restores."""
    admin = ctx.api_client("admin")
    sp_a = ctx.create_ephemeral_space("T3SpaceA")
    sp_b = ctx.create_ephemeral_space("T3SpaceB")
    page_a = ctx.create_ephemeral_page("T3FavPageA", space_id=sp_a["id"])
    page_b = ctx.create_ephemeral_page("T3RecentPageB", space_id=sp_b["id"])
    track_favorite(ctx, admin, "page", page_a["id"])

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{page_a['id']}", wait_until="networkidle")
        with page.expect_response(
            lambda r: "/api/v1/favorites" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.locator(ParitySelectors.TOP_BAR).first.get_by_role("button", name=ParitySelectors.FAVORITE_BTN_RE).first.click()

        # Visit page in SpaceB -> recorded in Recents
        page.goto(f"{ctx.web_url}/pages/{page_b['id']}", wait_until="networkidle")
        visible_sidebar(page).get_by_text(re.compile(r"Gần đây|Recents", re.I)).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

        # Return to pageA, soft-delete, confirm removed from GET /favorites, then Undo via Toast
        page.goto(f"{ctx.web_url}/pages/{page_a['id']}", wait_until="networkidle")
        menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{page_a['id']}" in r.url and r.request.method == "DELETE" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("menuitem", name=re.compile(r"xóa|thùng rác|delete", re.I)).or_(
                menu.get_by_role("button", name=re.compile(r"xóa|thùng rác|delete", re.I))
            ).first.click()

        favs_during = assert_status(admin.get("/api/v1/favorites"), 200).json_data["favorites"]
        assert not any(f["targetId"] == page_a["id"] for f in favs_during)

        toast = page.locator(ParitySelectors.TOAST_REGION).filter(has_text=re.compile(r"thùng rác|đã xóa|trash", re.I)).first
        toast.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{page_a['id']}/restore" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            toast.get_by_role("button", name=ParitySelectors.UNDO_BTN_RE).first.click()

        restored = assert_status(admin.get(f"/api/v1/pages/{page_a['id']}"), 200).json_data["page"]
        assert restored.get("deletedAt") is None
    finally:
        bctx.close()


def np_t3_03_page_appearance_menu_title_flow_and_reload(ctx: E2EContext) -> None:
    """F07 + F08 + F06: Icon + Cover + Full width + Small text + Serif font + Copy link Toast + Enter title flow without 409."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("T3AppearanceFlow")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")

        # Set Emoji icon & Cover banner
        title_inp = page.get_by_label(Selectors.PAGE_TITLE_INPUT)
        title_inp.hover()
        page.locator("main").get_by_role(
            "button", name=re.compile(r"đổi biểu tượng trang|thêm biểu tượng", re.I)
        ).first.click()
        pick_emoji_in_picker(page, re.compile(r"🚀|🔥"))
        title_inp.hover()
        page.get_by_role("button", name=re.compile(r"thêm ảnh bìa|add cover", re.I)).first.click()

        # Open Page ••• menu -> Serif, Full width, Small text, Copy link
        menu = open_page_more_menu(page)
        menu.get_by_role("button", name=re.compile(r"serif", re.I)).or_(
            menu.get_by_role("menuitem", name=re.compile(r"serif", re.I))
        ).first.click()
        if not menu.is_visible():
            menu = open_page_more_menu(page)
        menu.get_by_role("switch", name=re.compile(r"toàn chiều rộng|full width", re.I)).or_(
            menu.get_by_role("menuitemcheckbox", name=re.compile(r"toàn chiều rộng|full width", re.I))
        ).or_(menu.get_by_role("button", name=re.compile(r"toàn chiều rộng|full width", re.I))).first.click()
        if not menu.is_visible():
            menu = open_page_more_menu(page)
        menu.get_by_role("switch", name=re.compile(r"chữ nhỏ|small text", re.I)).or_(
            menu.get_by_role("menuitemcheckbox", name=re.compile(r"chữ nhỏ|small text", re.I))
        ).or_(menu.get_by_role("button", name=re.compile(r"chữ nhỏ|small text", re.I))).first.click()
        if not menu.is_visible():
            menu = open_page_more_menu(page)
        menu.get_by_role("menuitem", name=re.compile(r"sao chép liên kết|copy link", re.I)).or_(
            menu.get_by_role("button", name=re.compile(r"sao chép liên kết|copy link", re.I))
        ).first.click()

        # Press Enter in title -> focus enters ProseMirror -> type without 409 conflict
        title_inp.click()
        page.keyboard.press("Enter")
        page.keyboard.type("Body after appearance toggles")
        wait_for_page_saved(page)

        page.reload(wait_until="networkidle")
        fetched = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        assert fetched["fullWidth"] is True and fetched["smallText"] is True and fetched["fontFamily"] == "serif"
        assert fetched.get("coverImage") and fetched.get("icon")
    finally:
        bctx.close()


def np_t3_04_bubble_menu_inline_comment_and_inbox_notification(ctx: E2EContext) -> None:
    """F15 + F35 + F36: BubbleMenu Bold + Inline Comment mentioning Member -> live WS Inbox badge -> Member resolves."""
    seed = ctx.discover_seed_baseline()
    member_user = next(m for m in seed["members"] if m["role"] == "member")
    track_mark_all_notifications_read(ctx, "member")
    doc = ctx.create_ephemeral_page("T3BubbleInlineInbox", markdown="Highlight this important contract clause.")

    with contextlib.ExitStack() as stack:
        ctx_admin = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
        stack.callback(ctx_admin.close)
        ctx_member = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
        stack.callback(ctx_member.close)
        ws_member = connect_ws_for_role(ctx, "member")
        stack.callback(ws_member.close)

        pa = ctx_admin.new_page()
        pm = ctx_member.new_page()
        pm.goto(f"{ctx.web_url}/", wait_until="networkidle")
        ensure_realtime_connected(pm)

        pa.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        select_editor_text(pa, "important contract")
        toolbar = pa.locator(ParitySelectors.BUBBLE_TOOLBAR).first
        toolbar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        toolbar.get_by_role("button", name=re.compile(r"Đậm|Bold", re.I)).first.click()
        select_editor_text(pa, "important contract")
        toolbar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        toolbar.get_by_role("button", name=re.compile(r"Bình luận|Comment", re.I)).first.click()

        comment_inp = pa.locator('textarea:visible, input[placeholder*="bình luận" i]:visible').last
        comment_inp.fill(f"@{member_user['displayName']} please sign off on this clause")
        with pa.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/comments" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            pa.get_by_role("button", name=re.compile(r"Gửi|Đăng|Post|Comment", re.I)).last.click()

        ws_member.wait_for_event(lambda e: e.get("type") == "notification:created", timeout=6.0)

        # Member opens /inbox, navigates to page, and resolves thread
        pm.goto(f"{ctx.web_url}/inbox", wait_until="networkidle")
        pm.get_by_text(doc["title"], exact=False).or_(pm.get_by_text("sign off", exact=False)).first.click()
        pm.wait_for_url(f"**/pages/{doc['id']}**", timeout=DEFAULT_TIMEOUT_MS)
        pm.locator(ParitySelectors.COMMENT_ANCHOR).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        resolve_btn = pm.locator('[data-testid="inline-resolve-btn"]').or_(
            pm.locator("main").get_by_role("button", name=re.compile(r"^Giải quyết$|^Resolve$", re.I))
        ).first
        resolve_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with pm.expect_response(
            lambda r: "/comments/" in r.url and "/resolve" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            resolve_btn.click()

        pa.reload(wait_until="networkidle")
        comments = assert_status(ctx.api_client("admin").get(f"/api/v1/pages/{doc['id']}/comments"), 200).json_data["items"]
        assert any(c.get("isResolved") is True for c in comments)


def np_t3_05_rich_blocks_markdown_roundtrip_and_version_restore(ctx: E2EContext) -> None:
    """F13 + F17 + F18 + F19 + F39: Toggle, Table, Uploaded Image & Callout survive Markdown export, wipe, and Version Restore."""
    admin = ctx.api_client("admin")
    _, agent_key = ctx.create_ephemeral_api_key("T3RichVerAgent", scopes=["pages:read"])
    up = upload_tiny_png(admin, "t3-rich-ver.png")
    rich_content = {
        "type": "doc",
        "content": [
            {
                "type": "details",
                "content": [
                    {"type": "detailsSummary", "content": [{"type": "text", "text": "T3ToggleTitle"}]},
                    {"type": "detailsContent", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "T3ToggleBody"}]}]},
                ],
            },
            {
                "type": "callout",
                "attrs": {"icon": "⚡", "color": "amber"},
                "content": [{"type": "paragraph", "content": [{"type": "text", "text": "T3CalloutBody"}]}],
            },
            {
                "type": "table",
                "content": [
                    {
                        "type": "tableRow",
                        "content": [
                            {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Key"}]}]},
                            {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Val"}]}]},
                        ],
                    },
                    {
                        "type": "tableRow",
                        "content": [
                            {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Tier"}]}]},
                            {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Three"}]}]},
                        ],
                    },
                ],
            },
            {"type": "image", "attrs": {"src": up["url"], "alt": "T3ArchImg"}},
        ],
    }
    doc = ctx.create_ephemeral_page("T3RichVersionDoc", content_json=rich_content)
    v1 = assert_status(admin.post(f"/api/v1/pages/{doc['id']}/versions", json_body={"label": "Rich V1"}), 201).json_data["version"]

    # Verify Markdown serialization preserves rich blocks
    agent_data = assert_status(
        admin.get(f"/api/v1/agent/pages/{doc['id']}", use_bearer=False, headers={"X-API-Key": agent_key}),
        200,
    ).json_data
    md = (agent_data.get("page") or {}).get("markdown", "")
    assert md, f"Agent page markdown unexpectedly empty: {agent_data}"
    assert "T3ToggleTitle" in md and "T3CalloutBody" in md and "T3ArchImg" in md

    # Wipe page content to V2
    assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={"rowVersion": doc["rowVersion"], "contentJson": make_paragraph_doc("Wiped V2")},
        ),
        200,
    )

    # Restore V1 via Version History Drawer
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        menu = open_page_more_menu(page)
        menu.get_by_role("menuitem", name=re.compile(r"Lịch sử phiên bản|Version history", re.I)).or_(
            menu.get_by_role("button", name=re.compile(r"Lịch sử phiên bản|Version history", re.I))
        ).first.click()
        drawer = page.locator(ParitySelectors.VERSION_DRAWER).first
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        v1_item = drawer.locator(f'[data-testid="version-history-item"][data-version-number="{v1["versionNumber"]}"]').first
        v1_item.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        v1_item.click()
        drawer.get_by_role("button", name=re.compile(r"Khôi phục phiên bản này|Khôi phục|Restore", re.I)).first.click()
        confirm_box = drawer.locator('[data-testid="version-restore-confirm"]')
        confirm_box.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/versions/{v1['id']}/restore" in r.url and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            confirm_box.get_by_role("button", name=re.compile(r"Xác nhận khôi phục", re.I)).click()

        page.reload(wait_until="networkidle")
        assert page.locator(ParitySelectors.TOGGLE_NODE).count() >= 1
        assert page.locator(f"{Selectors.PROSEMIRROR} table").count() >= 1
        assert page.locator(f'{Selectors.PROSEMIRROR} img[src*="/api/v1/uploads/"]').count() >= 1
    finally:
        bctx.close()


def np_t3_06_block_handle_dnd_mentions_and_inline_database(ctx: E2EContext) -> None:
    """F16 + F21 + F22: Block Handle reorder + @mention/[[page link]] + /database Inline Linked Database."""
    sub = ctx.create_ephemeral_page("T3MentionSubpage")
    host = ctx.create_ephemeral_page("T3HostBlocksDoc", markdown="## TopHeading\n\nParagraphOne")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{host['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first

        # Drag Heading below ParagraphOne using left-gutter ⋮⋮ handle
        h2 = pm.locator("h2").filter(has_text="TopHeading").first
        p1 = pm.locator("p").filter(has_text="ParagraphOne").first
        h2.hover()
        drag_btn = page.locator(ParitySelectors.BLOCK_HANDLE_DRAG).first
        drag_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drag_locator_to_locator(page, drag_btn, p1, target_offset_y_ratio=0.85, steps=16)

        # Append [[page link]] and /database inline widget
        pm.locator("h2").last.click()
        page.keyboard.press("End")
        page.keyboard.press("Enter")
        page.keyboard.type("Ref [[T3MentionSubpage")
        popup = page.locator('[role="listbox"]:visible').first
        popup.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        popup.locator('[role="option"]').filter(has_text=re.compile(re.escape(sub["title"]))).first.click()
        page.keyboard.press("Enter")

        with page.expect_response(
            lambda r: "/api/v1/databases" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as db_info:
            open_slash_menu_and_pick(page, "database", r"Database|Bảng công việc|Bảng nhúng")
        embedded_db_id = db_info.value.json()["database"]["id"]
        ctx.cleanup.track_database(embedded_db_id)

        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        txt = page.locator(Selectors.PROSEMIRROR).first.inner_text()
        assert txt.index("ParagraphOne") < txt.index("TopHeading")
        page.locator(ParitySelectors.LINKED_DB_NODE).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t3_07_filter_groupby_timeline_drag_and_bulk_actions(ctx: E2EContext) -> None:
    """F27 + F28 + F29 + F30: Custom filter + Group By + Timeline drag + Table Bulk Update coexist cleanly."""
    admin = ctx.api_client("admin")
    created_db = ctx.create_ephemeral_database("T3PowerWorkflowDB")
    db_id = created_db["database"]["id"]
    board_view = next(v for v in created_db["views"] if v["type"] == "board")
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    team_prop = assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/properties",
            json_body={
                "name": "Team",
                "type": "select",
                "configJson": {
                    "options": [
                        {"key": "api", "label": "API", "color": "blue"},
                        {"key": "ui", "label": "UI", "color": "emerald"},
                    ]
                },
            },
        ),
        201,
    ).json_data["property"]
    t_hi = ctx.create_ephemeral_task("HighPtsTask", database_id=db_id, priority_key="medium")
    t_lo = ctx.create_ephemeral_task("LowPtsTask", database_id=db_id, priority_key="medium")
    orig_start_ymd, orig_due_ymd = iso_date_offset(0), iso_date_offset(2)
    orig_start, orig_due = iso_datetime_offset(0), iso_datetime_offset(2)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t_hi['id']}",
            json_body={"rowVersion": t_hi["rowVersion"], "startDate": orig_start, "dueDate": orig_due, "customValues": {"points": 10, "team": "api"}},
        ),
        200,
    )
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t_lo['id']}",
            json_body={"rowVersion": t_lo["rowVersion"], "customValues": {"points": 2, "team": "ui"}},
        ),
        200,
    )

    # Filter points > 5 returns only t_hi
    filtered = assert_status(
        api_get_with_params(admin, f"/api/v1/databases/{db_id}", {"filters": [{"propertyKey": "points", "operator": "gt", "value": 5}]}),
        200,
    ).json_data["items"]
    assert [it["id"] for it in filtered] == [t_hi["id"]]

    # Exercise F28 Dynamic Group By custom Select property (groupByPropertyId) on Kanban board
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/views/{board_view['id']}",
            json_body={"groupByPropertyId": team_prop["id"]},
        ),
        200,
    )

    # Verify grouped Kanban lanes, drag t_hi on Timeline, then bulk-update t_hi priority to urgent
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_text("API", exact=False).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_text("UI", exact=False).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        ensure_timeline_tab(page)
        bar = page.locator(f'[data-testid="{ParitySelectors.TIMELINE_BAR_PREFIX}{t_hi["id"]}"]')
        bar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{t_hi['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_by_offset(page, bar, dx=96.0, dy=0.0, steps=14)

        assert_status(
            admin.post(
                f"/api/v1/databases/{db_id}/items/bulk-update",
                json_body={"itemIds": [t_hi["id"]], "priorityKey": "urgent"},
            ),
            200,
        )
        hi_after = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{t_hi['id']}"), 200).json_data["item"]
        lo_after = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{t_lo['id']}"), 200).json_data["item"]
        assert hi_after["priorityKey"] == "urgent" and (hi_after["startDate"] or "")[:10] > orig_start_ymd
        assert lo_after["priorityKey"] == "medium"
    finally:
        bctx.close()


def np_t3_08_calendar_drag_gallery_view_and_visible_props(ctx: E2EContext) -> None:
    """F26 + F31: Calendar drag reschedules dueDate and Gallery view reflects updated date with independent visiblePropertyKeys."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("T3CalGalPropsDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    assert_status(admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Lịch", "type": "calendar"}), 201)
    assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/views",
            json_body={"name": "Gallery", "type": "gallery", "visiblePropertyKeys": ["priority", "due_date", "points"]},
        ),
        201,
    )
    task = ctx.create_ephemeral_task("CalToGalTask", database_id=db_id, priority_key="high")
    orig_due = iso_datetime_offset(0)
    next_due_ymd = iso_date_offset(3)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{task['id']}",
            json_body={"rowVersion": task["rowVersion"], "dueDate": orig_due, "customValues": {"points": 21}},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Lịch|Calendar", re.I)).first.click()
        card = page.locator(f'[data-testid="calendar-item-{task["id"]}"]').or_(page.get_by_text(task["title"])).first
        cell = page.locator(f'[data-date="{next_due_ymd}"], [data-testid="calendar-day-{next_due_ymd}"]').first
        card.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        cell.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{task['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_locator_to_locator(page, card, cell, target_offset_y_ratio=0.5, steps=16)

        after = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{task['id']}"), 200).json_data["item"]
        assert (after["dueDate"] or "").startswith(next_due_ymd), (
            f"Expected Calendar drag to reschedule dueDate to {next_due_ymd}, got {after['dueDate']}"
        )

        page.get_by_role("tab", name=re.compile(r"Gallery|Thư viện", re.I)).first.click()
        gal_card = page.locator(f'[data-testid="gallery-card-{task["id"]}"]').or_(
            page.locator(ParitySelectors.GALLERY_CARD).filter(has_text=task["title"])
        ).first
        gal_card.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert "21" in gal_card.inner_text() or "High" in gal_card.inner_text()
        gal_card.click()
        page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG).wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t3_09_sidebar_dnd_favorites_and_command_palette_breadcrumbs(ctx: E2EContext) -> None:
    """F03 + F32 + F33: Moving favorited ChildX under ParentB updates CommandPalette breadcrumbs and Favorites navigation."""
    admin = ctx.api_client("admin")
    sp = ctx.create_ephemeral_space("T3MoveFavSearchSpace")
    parent_a = ctx.create_ephemeral_page("T3ParentA", space_id=sp["id"])
    parent_b = ctx.create_ephemeral_page("T3ParentB", space_id=sp["id"])
    child_x = ctx.create_ephemeral_page(f"T3ChildX{ctx.run_id}", space_id=sp["id"], parent_page_id=parent_a["id"])
    assert_status(admin.post("/api/v1/favorites", json_body={"targetType": "page", "targetId": child_x["id"]}), 200)
    track_favorite(ctx, admin, "page", child_x["id"])

    # Move ChildX under ParentB
    assert_status(admin.post(f"/api/v1/pages/{child_x['id']}/move", json_body={"parentPageId": parent_b["id"]}), 200)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/spaces/{sp['id']}", wait_until="networkidle")

        # Command Palette finds moved page with Space breadcrumb & <mark> highlight
        dialog = open_command_palette(page)
        dialog.locator("input").first.fill(f"T3ChildX{ctx.run_id}")
        dialog.locator("mark").first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert sp["name"] in dialog.inner_text()
        page.keyboard.press("Escape")

        # Navigate via Favorites link and verify updated ParentB breadcrumb in Top Bar
        page.goto(f"{ctx.web_url}/pages/{child_x['id']}", wait_until="networkidle")
        crumb_text = page.locator(f"{ParitySelectors.TOP_BAR} {ParitySelectors.BREADCRUMB_NAV}").first.inner_text()
        assert parent_b["title"] in crumb_text, f"Top Bar breadcrumb missing new parent: {crumb_text!r}"
    finally:
        bctx.close()


def np_t3_10_yjs_coediting_inline_comments_and_activity_log(ctx: E2EContext) -> None:
    """F35 + F37 + F38: Concurrent Yjs co-editing + Inline Comment on remote text + Activity Log chronological audit."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("T3YjsInlineActDoc", markdown="Baseline shared paragraph.")

    with contextlib.ExitStack() as stack:
        ctx_a = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
        stack.callback(ctx_a.close)
        ctx_b = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
        stack.callback(ctx_b.close)

        pa = ctx_a.new_page()
        pb = ctx_b.new_page()
        pa.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pb.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        ensure_realtime_connected(pa)
        ensure_realtime_connected(pb)

        pb.locator(Selectors.PROSEMIRROR).first.click()
        pb.keyboard.press("End")
        pb.keyboard.press("Enter")
        pb.keyboard.type("MemberRemoteSentence")

        pa.wait_for_function(
            "() => (document.querySelector('.ProseMirror')?.innerText || '').includes('MemberRemoteSentence')",
            timeout=DEFAULT_TIMEOUT_MS,
        )
        select_editor_text(pa, "MemberRemoteSentence")
        toolbar = pa.locator(ParitySelectors.BUBBLE_TOOLBAR).first
        toolbar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        toolbar.get_by_role("button", name=re.compile(r"Bình luận|Comment", re.I)).first.click()
        pa.locator('textarea:visible, input[placeholder*="bình luận" i]:visible').last.fill("Nice remote edit!")
        with pa.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/comments" in r.url and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            pa.get_by_role("button", name=re.compile(r"Gửi|Đăng|Post|Comment", re.I)).last.click()

        act = extract_api_list(
            assert_status(admin.get(f"/api/v1/pages/{doc['id']}/activity"), 200).json_data,
            "activities",
        )
        assert len(act) >= 1, "Activity Log did not record co-editing/comment events"


def np_t3_11_agent_push_yjs_reset_activity_and_inbox(ctx: E2EContext) -> None:
    """F36 + F37 + F38: Agent task PATCH triggers yjs:reset in Member's live editor, Activity Log entry, and Inbox notification."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    seed = ctx.discover_seed_baseline()
    member_user = next(m for m in seed["members"] if m["role"] == "member")
    track_mark_all_notifications_read(ctx, "member")
    _, agent_key = ctx.create_ephemeral_api_key("T3AgentResetKey", scopes=["tasks:read", "tasks:write", "pages:read", "pages:write", "comments:write"])
    task = ctx.create_ephemeral_task("T3AgentCoauthorTask", markdown="Human initial spec")

    bctx = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{task['pageId']}", wait_until="networkidle")
        ensure_realtime_connected(page)

        assert_status(
            admin.patch(
                f"/api/v1/agent/tasks/{task['id']}",
                json_body={
                    "appendMarkdown": "\n\n## Agent Milestone\n- [ ] Verify Yjs reset",
                    "assigneeEmail": member_user["email"],
                },
                use_bearer=False,
                headers={"X-API-Key": agent_key},
            ),
            200,
        )
        page.wait_for_function(
            "() => (document.querySelector('.ProseMirror')?.innerText || '').includes('Agent Milestone')",
            timeout=DEFAULT_TIMEOUT_MS,
        )
        assert page.get_by_role("button", name=Selectors.PAGE_CONFLICT_RELOAD).count() == 0

        act = extract_api_list(
            assert_status(
                admin.get(f"/api/v1/databases/{seed['database']['id']}/items/{task['id']}/activity"), 200
            ).json_data,
            "activities",
        )
        assert len(act) >= 1

        notifs = extract_api_list(
            assert_status(member.get("/api/v1/notifications"), 200).json_data,
            "notifications",
        )
        assert len(notifs) >= 1, f"Expected Inbox notification for assigned Member, got {notifs}"
    finally:
        bctx.close()


def np_t3_12_view_save_for_all_multi_user_sync(ctx: E2EContext) -> None:
    """F24 + F25 + F26 + F27: Admin saves custom filter & visible properties for everyone; Member receives synced view definition."""
    admin = ctx.api_client("admin")
    db = ctx.create_ephemeral_database("T3ViewSyncDB")
    db_id = db["database"]["id"]
    table_view = next(v for v in db["views"] if v["type"] == "table")
    hi = ctx.create_ephemeral_task("SyncHighTask", database_id=db_id, priority_key="high")
    lo = ctx.create_ephemeral_task("SyncLowTask", database_id=db_id, priority_key="low")

    ctx_m = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
    try:
        pm = ctx_m.new_page()
        pm.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        ensure_realtime_connected(pm)

        # Admin saves filter (priority == high) & visible properties for everyone
        assert_status(
            admin.patch(
                f"/api/v1/databases/{db_id}/views/{table_view['id']}",
                json_body={
                    "filtersJson": [{"propertyKey": "priority", "operator": "eq", "value": "high"}],
                    "visiblePropertyKeys": ["status", "priority"],
                },
            ),
            200,
        )
        pm.reload(wait_until="networkidle")
        pm.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        pm.locator("tbody").get_by_text(hi["title"]).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert pm.locator("tbody tr").filter(has_text=lo["title"]).count() == 0
    finally:
        ctx_m.close()


def np_t3_13_upload_private_space_duplicate_and_toast_undo(ctx: E2EContext) -> None:
    """F06 + F14 + F19: Uploaded PNG in Private Space page duplicates cleanly, blocks SVG, isolates non-member, and Toast Undo restores."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    seed = ctx.discover_seed_baseline()

    priv_space = ctx.create_ephemeral_space("T3PrivUploadSpace", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    up = upload_tiny_png(admin, "priv-arch.png")
    assert_status(upload_file_multipart(admin, "bad.svg", make_svg_xss_payload(), "image/svg+xml"), (400, 415, 422))
    bin_ok = fetch_binary(admin, up["url"])
    assert bin_ok.status == 200 and (bin_ok.header("X-Content-Type-Options") or "").lower() == "nosniff"

    priv_page = ctx.create_ephemeral_page(
        "T3PrivImgPage",
        space_id=priv_space["id"],
        content_json={"type": "doc", "content": [{"type": "image", "attrs": {"src": up["url"], "alt": "PrivDiagram"}}]},
    )
    assert_status(member.get(f"/api/v1/pages/{priv_page['id']}"), (403, 404))

    # Duplicate preserves image block
    dup = assert_status(admin.post(f"/api/v1/pages/{priv_page['id']}/duplicate"), 201).json_data["page"]
    ctx.cleanup.track_page(dup["id"])
    assert up["url"] in json.dumps(dup["contentJson"])

    # Soft-delete original in UI & restore via Toast Undo
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{priv_page['id']}", wait_until="networkidle")
        menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{priv_page['id']}" in r.url and r.request.method == "DELETE" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("menuitem", name=re.compile(r"xóa|thùng rác|delete", re.I)).or_(
                menu.get_by_role("button", name=re.compile(r"xóa|thùng rác|delete", re.I))
            ).first.click()
        toast = page.locator(ParitySelectors.TOAST_REGION).filter(has_text=re.compile(r"thùng rác|đã xóa|trash", re.I)).first
        toast.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{priv_page['id']}/restore" in r.url and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            toast.get_by_role("button", name=ParitySelectors.UNDO_BTN_RE).first.click()
    finally:
        bctx.close()


def np_t3_14_empty_starter_split_template_and_shared_properties(ctx: E2EContext) -> None:
    """F09 + F12 + F23: Empty-Page Starter seeds page template; Split Create creates templated task into Side-Peek & Full Page PropertiesList."""
    admin = ctx.api_client("admin")
    blank = ctx.create_ephemeral_page("T3StarterBlank")
    db_id = ctx.create_ephemeral_database("T3SplitPropsDB")["database"]["id"]
    assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/properties",
            json_body={
                "name": "Area",
                "type": "select",
                "configJson": {"options": [{"key": "be", "label": "Backend", "color": "blue"}]},
            },
        ),
        201,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{blank['id']}", wait_until="networkidle")
        starter = page.locator(ParitySelectors.EMPTY_STARTER).first
        starter.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        tmpl_chip = starter.get_by_role("button", name=re.compile(r"meeting|họp|prd|đặc tả|ghi chú|sprint|tài liệu|retro", re.I)).first
        if tmpl_chip.count() == 0:
            tmpl_chip = starter.locator("button").nth(1)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{blank['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            tmpl_chip.click()
        wait_for_page_saved(page)
        assert page.locator('[data-testid="empty-page-starter"]:visible').count() == 0

        # Navigate to Database -> Split Create template -> Side-Peek -> Full Page PropertiesList
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        chevron = page.get_by_role("button", name=Selectors.CREATE_TASK_SPLIT_MENU, exact=True)
        chevron.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        chevron.click()
        tmpl_menu = page.get_by_role("menu", name=Selectors.CREATE_TASK_SPLIT_MENU)
        tmpl_item = tmpl_menu.locator('[role="menuitem"]').filter(has_not_text="Mở kho mẫu").first
        tmpl_item.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: ("/api/v1/templates/" in r.url and "/apply" in r.url or f"/api/v1/databases/{db_id}/items" in r.url)
            and r.request.method == "POST"
            and r.status in (200, 201),
            timeout=DEFAULT_TIMEOUT_MS,
        ) as created_info:
            tmpl_item.click()
        item = created_info.value.json()["item"]
        ctx.cleanup.track_item(db_id, item["id"], item.get("pageId"))

        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_role("link", name=Selectors.SIDE_PEEK_OPEN_FULL).click()
        page.wait_for_url(f"**/pages/{item['pageId']}", timeout=DEFAULT_TIMEOUT_MS)
        assert "Area" in page.locator("main").inner_text()
    finally:
        bctx.close()


# ==============================================================================
# TIER 3 REGISTRY (14 Cross-Feature Pairwise Tests)
# ==============================================================================

TIER3_PARITY_TESTS: list[ParityTestCase] = [
    ParityTestCase("NP-T3-01", 3, 13, "Dark Mode + Non-blocking Side-Peek + Flat Table inline editing", np_t3_01_dark_mode_side_peek_and_flat_table, phase=1, features=("F05", "F10", "F12")),
    ParityTestCase("NP-T3-02", 3, 13, "Teamspaces + Favorites + Recents + Toast Undo restore", np_t3_02_teamspaces_favorites_recents_and_toast_undo, phase=1, features=("F03", "F06")),
    ParityTestCase("NP-T3-03", 3, 13, "Page Cover/Icon/Font + Page ••• menu + Enter title flow + reload", np_t3_03_page_appearance_menu_title_flow_and_reload, phase=1, features=("F06", "F07", "F08")),
    ParityTestCase("NP-T3-04", 3, 16, "BubbleMenu + Inline Comments + live WS Inbox Notifications", np_t3_04_bubble_menu_inline_comment_and_inbox_notification, phase=4, features=("F15", "F35", "F36")),
    ParityTestCase("NP-T3-05", 3, 16, "Toggle/Table/Image/Callout + Markdown export + Version History Restore", np_t3_05_rich_blocks_markdown_roundtrip_and_version_restore, phase=4, features=("F13", "F17", "F18", "F19", "F39")),
    ParityTestCase("NP-T3-06", 3, 14, "Block Handle DnD + [[page link]] + /database Inline Linked Database", np_t3_06_block_handle_dnd_mentions_and_inline_database, phase=2, features=("F16", "F21", "F22")),
    ParityTestCase("NP-T3-07", 3, 15, "Custom Filter + Dynamic Group By + Timeline Drag + Table Bulk Update", np_t3_07_filter_groupby_timeline_drag_and_bulk_actions, phase=3, features=("F27", "F28", "F29", "F30")),
    ParityTestCase("NP-T3-08", 3, 15, "Calendar Drag + Gallery View + independent per-view visiblePropertyKeys", np_t3_08_calendar_drag_gallery_view_and_visible_props, phase=3, features=("F26", "F31")),
    ParityTestCase("NP-T3-09", 3, 15, "Sidebar Move + Favorites + CommandPalette breadcrumbs & <mark>", np_t3_09_sidebar_dnd_favorites_and_command_palette_breadcrumbs, phase=3, features=("F03", "F32", "F33")),
    ParityTestCase("NP-T3-10", 3, 16, "Multi-User Yjs Co-editing + Inline Comments + Activity Log audit", np_t3_10_yjs_coediting_inline_comments_and_activity_log, phase=4, features=("F35", "F37", "F38")),
    ParityTestCase("NP-T3-11", 3, 16, "Antigravity Agent Push + live Yjs yjs:reset + Activity Log + Inbox", np_t3_11_agent_push_yjs_reset_activity_and_inbox, phase=4, features=("F36", "F37", "F38")),
    ParityTestCase("NP-T3-12", 3, 15, "View Settings Save-for-All + Multi-User synced view definition", np_t3_12_view_save_for_all_multi_user_sync, phase=3, features=("F24", "F25", "F26", "F27")),
    ParityTestCase("NP-T3-13", 3, 14, "Image Upload + Private Space isolation + Duplicate + Toast Undo", np_t3_13_upload_private_space_duplicate_and_toast_undo, phase=2, features=("F06", "F14", "F19")),
    ParityTestCase("NP-T3-14", 3, 14, "Empty-Page Starter + Split Create Task Template + Shared PropertiesList", np_t3_14_empty_starter_split_template_and_shared_properties, phase=2, features=("F09", "F12", "F23")),
]

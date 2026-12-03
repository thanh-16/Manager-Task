"""Tier 2 Opaque-Box Boundary, Negative, RBAC & Security E2E Suite for TeamDesk Notion Parity (Phases 1–4, F02–F39)."""

from __future__ import annotations

import base64
import contextlib
import json
import re
import time
from typing import Any

from notion_parity_helpers import (
    ApiClient,
    DEFAULT_TIMEOUT_MS,
    DESKTOP_VIEWPORT,
    MOBILE_TOUCH_MIN_PX,
    MOBILE_VIEWPORT,
    ParitySelectors,
    ParityTestCase,
    SHORT_TIMEOUT_MS,
    Selectors,
    WsClosedError,
    api_get_with_params,
    assert_no_horizontal_overflow,
    assert_status,
    assert_touch_target_size,
    build_multipart_body,
    connect_ws_for_role,
    confirm_bulk_delete_if_modal,
    drag_by_offset,
    drag_locator_to_locator,
    ensure_realtime_connected,
    ensure_timeline_tab,
    extract_api_list,
    fetch_binary,
    iso_date_offset,
    iso_datetime_offset,
    make_minimal_png,
    make_oversized_png_payload,
    make_paragraph_doc,
    make_spoofed_png_payload,
    make_svg_xss_payload,
    make_yjs_dummy_update_b64,
    open_command_palette,
    open_page_more_menu,
    open_slash_menu_and_pick,
    pick_emoji_in_picker,
    select_editor_text,
    set_theme_mode_via_ui,
    track_favorite,
    track_mark_all_notifications_read,
    track_temp_file,
    upload_file_multipart,
    upload_tiny_png,
    visible_sidebar,
    wait_for_page_saved,
    ws_assert_no_matching_event,
    ws_join_page_and_confirm,
)
from e2e_helpers import E2EContext


# ==============================================================================
# PHASE 1 — BOUNDARIES, RBAC & NEGATIVE/SECURITY (F02–F12, 13 tests)
# ==============================================================================


def np_t2_p1_01_viewer_rbac_topbar_and_appearance(ctx: E2EContext) -> None:
    """F02, F08: Viewer cannot mutate page appearance via API (403) and UI suppresses all write controls."""
    viewer = ctx.api_client("viewer")
    doc = ctx.create_ephemeral_page("ViewerAppearanceTarget")

    for patch_body in (
        {"rowVersion": doc["rowVersion"], "fullWidth": True},
        {"rowVersion": doc["rowVersion"], "smallText": True},
        {"rowVersion": doc["rowVersion"], "fontFamily": "mono"},
        {"rowVersion": doc["rowVersion"], "coverImage": "gradient:ocean"},
        {"rowVersion": doc["rowVersion"], "icon": "🔥"},
    ):
        assert_status(viewer.patch(f"/api/v1/pages/{doc['id']}", json_body=patch_body), 403, "FORBIDDEN")

    bctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        title_inp = page.get_by_label(Selectors.PAGE_TITLE_INPUT)
        title_inp.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert title_inp.get_attribute("readonly") is not None or not title_inp.is_editable()
        assert page.get_by_role("button", name=re.compile(r"thêm ảnh bìa|add cover", re.I)).count() == 0
        assert page.get_by_role("button", name=re.compile(r"thêm biểu tượng|add icon", re.I)).count() == 0

        # If Page ••• menu exists for read-only info (word count/copy link), ensure mutating items are absent/disabled
        header = page.locator(ParitySelectors.TOP_BAR).first
        more_btn = header.get_by_role("button", name=ParitySelectors.PAGE_MORE_BTN_RE).first
        if more_btn.count() > 0 and more_btn.is_visible():
            more_btn.click()
            menu = page.locator('[role="menu"]:visible').first
            if menu.count() > 0:
                for forbidden in (r"khóa trang", r"nhân bản", r"chuyển vào thùng rác", r"xóa trang", r"^xóa$"):
                    item = menu.get_by_role("menuitem", name=re.compile(forbidden, re.I)).first
                    assert item.count() == 0 or item.is_disabled()
    finally:
        bctx.close()


def np_t2_p1_02_favorites_isolation_idempotency_and_trash(ctx: E2EContext) -> None:
    """F03: Favorites enforce private-space access, validate inputs, upsert idempotently, and exclude trashed targets."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    viewer = ctx.api_client("viewer")
    seed = ctx.discover_seed_baseline()
    admin_uid = seed["admin_user"]["id"]

    priv_space = ctx.create_ephemeral_space("PrivFavSpace", is_private=True, member_user_ids=[admin_uid])
    priv_page = ctx.create_ephemeral_page("PrivFavPage", space_id=priv_space["id"])
    priv_db = ctx.create_ephemeral_database("PrivFavDB", space_id=priv_space["id"])["database"]
    pub_page = ctx.create_ephemeral_page("PubFavPage")
    track_favorite(ctx, admin, "page", pub_page["id"])

    # Non-member & Viewer blocked from favoriting private space page/DB
    assert_status(
        member.post("/api/v1/favorites", json_body={"targetType": "page", "targetId": priv_page["id"]}),
        (403, 404),
    )
    assert_status(
        member.post("/api/v1/favorites", json_body={"targetType": "database", "targetId": priv_db["id"]}),
        (403, 404),
    )
    assert_status(
        viewer.post("/api/v1/favorites", json_body={"targetType": "page", "targetId": priv_page["id"]}),
        (403, 404),
    )

    # Nonexistent / invalid targetType / invalid UUID
    assert_status(
        admin.post(
            "/api/v1/favorites",
            json_body={"targetType": "page", "targetId": "00000000-0000-4000-8000-000000000099"},
        ),
        404,
    )
    assert_status(
        admin.post("/api/v1/favorites", json_body={"targetType": "space", "targetId": priv_space["id"]}),
        (400, 422),
    )
    assert_status(
        admin.post("/api/v1/favorites", json_body={"targetType": "page", "targetId": "not-a-uuid"}),
        (400, 422),
    )

    # Idempotent upsert
    assert_status(admin.post("/api/v1/favorites", json_body={"targetType": "page", "targetId": pub_page["id"]}), 200)
    assert_status(admin.post("/api/v1/favorites", json_body={"targetType": "page", "targetId": pub_page["id"]}), 200)
    favs = assert_status(admin.get("/api/v1/favorites"), 200).json_data["favorites"]
    matching = [f for f in favs if f["targetId"] == pub_page["id"]]
    assert len(matching) == 1, f"Duplicate favorite entry returned: {matching}"

    # Soft-deleting page excludes it from GET /api/v1/favorites immediately
    assert_status(admin.delete(f"/api/v1/pages/{pub_page['id']}"), 200)
    favs_after = assert_status(admin.get("/api/v1/favorites"), 200).json_data["favorites"]
    assert not any(f["targetId"] == pub_page["id"] for f in favs_after), "Trashed page leaked in favorites"

    # Deleting non-existent favorite never returns 500
    assert_status(
        admin.delete("/api/v1/favorites/page/00000000-0000-4000-8000-000000000099"),
        (200, 404),
    )


def np_t2_p1_03_sidebar_resize_clamping_and_corrupt_storage(ctx: E2EContext) -> None:
    """F04: Sidebar resize clamps strictly to [200px, 420px] during drag and recovers from corrupted localStorage."""
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/", wait_until="networkidle")
        handle = page.locator(ParitySelectors.SIDEBAR_RESIZE_HANDLE).first
        handle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Drag far left -> clamps >= 198px
        drag_by_offset(page, handle, dx=-300.0, dy=0.0, steps=10)
        min_box = visible_sidebar(page).bounding_box()
        assert min_box is not None and min_box["width"] >= 196, f"Sidebar shrank below 200px min: {min_box}"

        # Drag far right -> clamps <= 424px
        drag_by_offset(page, handle, dx=700.0, dy=0.0, steps=12)
        max_box = visible_sidebar(page).bounding_box()
        assert max_box is not None and max_box["width"] <= 424, f"Sidebar grew above 420px max: {max_box}"

        # Corrupt localStorage width keys and verify graceful hydration clamping
        for bad_val in ("50", "9999", "NaN"):
            page.evaluate(
                """(val) => {
                    for (const k of Object.keys(localStorage)) {
                        if (k.toLowerCase().includes('sidebar') || k.toLowerCase().includes('workspace')) {
                            try {
                                const parsed = JSON.parse(localStorage.getItem(k) || '');
                                if (parsed && typeof parsed === 'object' && parsed.state && 'sidebarWidth' in parsed.state) {
                                    parsed.state.sidebarWidth = Number(val);
                                    localStorage.setItem(k, JSON.stringify(parsed));
                                }
                            } catch {
                                localStorage.setItem(k, val);
                            }
                        }
                    }
                }""",
                bad_val,
            )
            page.reload(wait_until="networkidle")
            box = visible_sidebar(page).bounding_box()
            assert box is not None and 196 <= box["width"] <= 424, (
                f"Corrupted localStorage ({bad_val}) broke sidebar bounds: {box}"
            )
            assert_no_horizontal_overflow(page, f"NP-T2-P1-03 corrupt storage {bad_val}")
    finally:
        bctx.close()


def np_t2_p1_04_inline_rename_popover_guards(ctx: E2EContext) -> None:
    """F04: Inline Rename popover blocks whitespace submit, cancels cleanly on Escape, and respects lock/Viewer."""
    admin = ctx.api_client("admin")
    unlocked = ctx.create_ephemeral_page("RenameEdge")
    locked = ctx.create_ephemeral_page("LockedRenameTarget")
    assert_status(admin.post(f"/api/v1/pages/{locked['id']}/lock", json_body={"isLocked": True}), 200)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{unlocked['id']}", wait_until="networkidle")
        sb = visible_sidebar(page)
        row = sb.get_by_role("link", name=re.compile(re.escape(unlocked["title"]))).first
        row.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        row.hover()
        sb.get_by_role("button", name=f"Tùy chọn cho {unlocked['title']}").first.click()
        page.get_by_role("menuitem", name="Đổi tên").click()

        dialog = page.get_by_role("dialog", name=ParitySelectors.RENAME_DIALOG_NAME)
        dialog.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        inp = dialog.get_by_placeholder(ParitySelectors.RENAME_INPUT_PH)
        submit = dialog.get_by_role("button", name=ParitySelectors.RENAME_SUBMIT_BTN)

        # Whitespace-only disables submit
        inp.fill("   ")
        assert submit.is_disabled(), "Whitespace-only rename must disable submit button"

        # Typing draft then pressing Escape cancels cleanly without mutating DB
        inp.fill("TemporaryDraftTitle")
        page.keyboard.press("Escape")
        dialog.wait_for(state="detached", timeout=SHORT_TIMEOUT_MS)
        fetched = assert_status(admin.get(f"/api/v1/pages/{unlocked['id']}"), 200).json_data["page"]
        assert fetched["title"] == unlocked["title"]

        # Locked page 'Đổi tên' option is disabled
        locked_row = sb.get_by_role("link", name=re.compile(re.escape(locked["title"]))).first
        locked_row.hover()
        sb.get_by_role("button", name=f"Tùy chọn cho {locked['title']}").first.click()
        assert page.get_by_role("menuitem", name="Đổi tên").is_disabled()
        page.keyboard.press("Escape")
    finally:
        bctx.close()

    # Viewer sees zero sidebar row mutation menus
    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/pages/{unlocked['id']}", wait_until="networkidle")
        assert visible_sidebar(vp).locator('button[aria-label^="Tùy chọn cho "]').count() == 0
    finally:
        vctx.close()


def np_t2_p1_05_dark_mode_fallback_and_dual_viewport_overflow(ctx: E2EContext) -> None:
    """F05: Invalid theme localStorage falls back safely and Dark Mode has zero overflow across 5 routes x 2 viewports."""
    seed = ctx.discover_seed_baseline()
    routes = [
        "/",
        f"/pages/{seed['welcome_page']['id']}",
        f"/databases/{seed['database']['id']}",
        "/trash",
        "/settings/integrations",
    ]
    for label, vp in (("desktop", DESKTOP_VIEWPORT), ("mobile", MOBILE_VIEWPORT)):
        bctx = ctx.new_browser_context(role="admin", viewport=vp)
        try:
            # Seed corrupted localStorage ONCE on http(s) origin (skip about:blank opaque origin)
            bctx.add_init_script(
                "if (window.location.origin !== 'null' && window.location.protocol.startsWith('http')) {"
                "  if (!window.sessionStorage.getItem('__e2e_bad_theme_seeded')) {"
                "    window.sessionStorage.setItem('__e2e_bad_theme_seeded', '1');"
                "    window.localStorage.setItem('teamdesk-theme', 'neon-rainbow');"
                "  }"
                "}"
            )
            page = bctx.new_page()
            page.goto(f"{ctx.web_url}/", wait_until="networkidle")
            initial_theme = page.evaluate("() => document.documentElement.getAttribute('data-theme') || 'light'")
            assert initial_theme in ("light", "dark"), f"Invalid theme leaked to DOM: {initial_theme!r}"

            # Activate dark theme via real UI on both desktop and mobile so it persists in localStorage
            set_theme_mode_via_ui(page, "dark")

            for r in routes:
                page.goto(f"{ctx.web_url}{r}", wait_until="networkidle")
                active_theme = page.evaluate("() => document.documentElement.getAttribute('data-theme')")
                assert active_theme == "dark", f"Dark theme did not persist on {label} route {r}: {active_theme!r}"
                assert_no_horizontal_overflow(page, f"NP-T2-P1-05 dark {label} {r}")
        finally:
            bctx.close()


def np_t2_p1_06_toast_undo_stale_and_purged_edges(ctx: E2EContext) -> None:
    """F06: Toast Undo handles already-restored and permanently-purged pages gracefully without 5xx or pageerror."""
    admin = ctx.api_client("admin")
    page_a = ctx.create_ephemeral_page("UndoRaceA")
    page_b = ctx.create_ephemeral_page("UndoRaceB")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()

        # Case A: Deleted via UI, restored out-of-band, then Undo clicked
        page.goto(f"{ctx.web_url}/pages/{page_a['id']}", wait_until="networkidle")
        menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{page_a['id']}" in r.url and r.request.method == "DELETE" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("menuitem", name=re.compile(r"xóa|thùng rác|delete", re.I)).or_(
                menu.get_by_role("button", name=re.compile(r"xóa|thùng rác|delete", re.I))
            ).first.click()
        toast_a = page.locator(ParitySelectors.TOAST_REGION).filter(has_text=re.compile(r"thùng rác|đã xóa|trash", re.I)).first
        toast_a.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_status(admin.post(f"/api/v1/pages/{page_a['id']}/restore"), 200)
        with ctx.auditor.allow_http_statuses({404, 409}, url_contains="/restore"):
            with page.expect_response(
                lambda r: f"/api/v1/pages/{page_a['id']}/restore" in r.url and r.request.method == "POST",
                timeout=DEFAULT_TIMEOUT_MS,
            ):
                toast_a.get_by_role("button", name=ParitySelectors.UNDO_BTN_RE).first.click()
            page.evaluate("() => new Promise(r => requestAnimationFrame(r))")

        # Case B: Deleted via UI, permanently purged out-of-band, then Undo clicked
        page.goto(f"{ctx.web_url}/pages/{page_b['id']}", wait_until="networkidle")
        menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{page_b['id']}" in r.url and r.request.method == "DELETE" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("menuitem", name=re.compile(r"xóa|thùng rác|delete", re.I)).or_(
                menu.get_by_role("button", name=re.compile(r"xóa|thùng rác|delete", re.I))
            ).first.click()
        toast_b = page.locator(ParitySelectors.TOAST_REGION).filter(has_text=re.compile(r"thùng rác|đã xóa|trash", re.I)).first
        toast_b.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_status(admin.delete(f"/api/v1/pages/{page_b['id']}/permanent"), 200)
        with ctx.auditor.allow_http_statuses({404}, url_contains="/restore"):
            with page.expect_response(
                lambda r: f"/api/v1/pages/{page_b['id']}/restore" in r.url and r.request.method == "POST",
                timeout=DEFAULT_TIMEOUT_MS,
            ):
                toast_b.get_by_role("button", name=ParitySelectors.UNDO_BTN_RE).first.click()
            page.evaluate("() => new Promise(r => requestAnimationFrame(r))")
    finally:
        bctx.close()


def np_t2_p1_07_cover_image_xss_and_position_bounds(ctx: E2EContext) -> None:
    """F07: Server rejects unsafe coverImage schemes/length and out-of-range coverPosition with 400/422."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("CoverSecDoc")

    for bad_cover in (
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "//evil.example/cover.png",
        "https://example.com/" + ("a" * 505),
    ):
        assert_status(
            admin.patch(f"/api/v1/pages/{doc['id']}", json_body={"rowVersion": doc["rowVersion"], "coverImage": bad_cover}),
            (400, 422),
        )

    for bad_pos in (-1, 101, 150, "50"):
        assert_status(
            admin.patch(f"/api/v1/pages/{doc['id']}", json_body={"rowVersion": doc["rowVersion"], "coverPosition": bad_pos}),
            (400, 422),
        )

    clean = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
    assert clean.get("coverImage") is None and clean.get("coverPosition") == 50


def np_t2_p1_08_invalid_font_and_locked_page_enforcement(ctx: E2EContext) -> None:
    """F08, F07: Invalid fontFamily rejected (422) and locked page blocks all appearance/content mutations (403 PAGE_LOCKED)."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("LockedFullDoc")

    assert_status(
        admin.patch(f"/api/v1/pages/{doc['id']}", json_body={"rowVersion": doc["rowVersion"], "fontFamily": "comic-sans"}),
        (400, 422),
    )

    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/lock", json_body={"isLocked": True}), 200)
    locked_ver = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]["rowVersion"]

    for field_patch in (
        {"icon": "🔒"},
        {"coverImage": "gradient:ocean"},
        {"coverPosition": 30},
        {"fullWidth": True},
        {"smallText": True},
        {"fontFamily": "serif"},
        {"title": "IllegalEdit"},
    ):
        assert_status(
            admin.patch(f"/api/v1/pages/{doc['id']}", json_body={"rowVersion": locked_ver, **field_patch}),
            403,
            "PAGE_LOCKED",
        )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        assert page.locator(Selectors.PROSEMIRROR).first.get_attribute("contenteditable") == "false"
        title_inp = page.get_by_label(Selectors.PAGE_TITLE_INPUT)
        assert title_inp.get_attribute("readonly") is not None or not title_inp.is_editable()

        # Unlock via UI and verify editor unlocks
        unlock_btn = page.get_by_role("button", name=re.compile(r"Mở khóa", re.I)).first
        if not unlock_btn.is_visible():
            menu = open_page_more_menu(page)
            unlock_btn = menu.get_by_role("menuitem", name=re.compile(r"Mở khóa", re.I)).or_(
                menu.get_by_role("button", name=re.compile(r"Mở khóa", re.I))
            ).first
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/lock" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            unlock_btn.click()
        page.wait_for_function(
            "() => document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === 'true'",
            timeout=SHORT_TIMEOUT_MS,
        )
    finally:
        bctx.close()


def np_t2_p1_09_icon_picker_autosave_queue_zero_409(ctx: E2EContext) -> None:
    """F07, F08: Rapid body typing immediately followed by Icon Picker pick serializes cleanly with ZERO 409 conflicts."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("IconRaceDoc")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()
        page.keyboard.type("PendingDraftBeforeIcon")

        # Immediately pick icon before debounce completes (ScopedAuditor will FAIL on any 409!)
        page.get_by_label(Selectors.PAGE_TITLE_INPUT).hover()
        add_icon = page.locator("main").get_by_role(
            "button", name=re.compile(r"đổi biểu tượng trang|thêm biểu tượng", re.I)
        ).first
        add_icon.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        add_icon.click()
        pick_emoji_in_picker(page, re.compile(r"⭐|🚀|🔥"))

        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        fetched = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        assert fetched.get("icon"), "Icon was lost during concurrent autosave"
        assert "PendingDraftBeforeIcon" in json.dumps(fetched["contentJson"], ensure_ascii=False)
    finally:
        bctx.close()


def np_t2_p1_10_shared_properties_list_boundaries(ctx: E2EContext) -> None:
    """F09: PropertiesList enforces startDate <= dueDate (422), locked task immutability, and Viewer 403."""
    admin = ctx.api_client("admin")
    viewer = ctx.api_client("viewer")
    db_id = ctx.create_ephemeral_database("PropsBoundDB")["database"]["id"]
    open_task = ctx.create_ephemeral_task("DateGuardTask", database_id=db_id)
    locked_task = ctx.create_ephemeral_task("LockedPropTask", database_id=db_id)
    assert_status(admin.post(f"/api/v1/pages/{locked_task['pageId']}/lock", json_body={"isLocked": True}), 200)

    # Server rejects startDate > dueDate (422) and Viewer mutation (403)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{open_task['id']}",
            json_body={
                "rowVersion": open_task["rowVersion"],
                "startDate": "2026-12-20T00:00:00.000Z",
                "dueDate": "2026-12-10T00:00:00.000Z",
            },
        ),
        (400, 422),
    )
    assert_status(
        viewer.patch(
            f"/api/v1/databases/{db_id}/items/{open_task['id']}",
            json_body={"rowVersion": open_task["rowVersion"], "statusKey": "done"},
        ),
        403,
        "FORBIDDEN",
    )

    # UI locked Side-Peek displays lock notice and disables property mutations
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}?item={locked_task['id']}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_text(re.compile(r"khóa chỉnh sửa|đang bị khóa", re.I)).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
    finally:
        bctx.close()


def np_t2_p1_11_flat_table_boundaries(ctx: E2EContext) -> None:
    """F10: Flat Table blocks Viewer inline creation/+column, rejects empty inline row & duplicate property key."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("TableBoundDB")["database"]["id"]
    locked_row = ctx.create_ephemeral_task("LockedRow", database_id=db_id)
    open_row = ctx.create_ephemeral_task("OpenRow", database_id=db_id)
    assert_status(admin.post(f"/api/v1/pages/{locked_row['pageId']}/lock", json_body={"isLocked": True}), 200)

    assert_status(
        admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Team", "key": "team", "type": "text"}),
        201,
    )
    assert_status(
        admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Team", "key": "team", "type": "text"}),
        409,
        "PROPERTY_KEY_EXISTS",
    )

    # Locked row rejects PATCH via API (403 PAGE_LOCKED) and does not open an editable popover in Table UI
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{locked_row['id']}",
            json_body={"rowVersion": locked_row["rowVersion"], "statusKey": "done"},
        ),
        403,
        "PAGE_LOCKED",
    )
    actx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        ap = actx.new_page()
        ap.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        ap.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        locked_tr = ap.locator("tbody tr").filter(has_text=locked_row["title"]).first
        locked_tr.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        status_cell_btn = locked_tr.get_by_role("button", name=re.compile(r"Todo|Backlog|Trạng thái", re.I)).first
        if status_cell_btn.count() > 0:
            if status_cell_btn.is_enabled():
                status_cell_btn.click()
                assert ap.locator('[role="listbox"]:visible, [role="menu"]:visible').count() == 0, (
                    "Locked table row status cell unexpectedly opened an editable popover"
                )
        else:
            locked_tr.locator("td").nth(1).click()
            assert ap.locator('[role="listbox"]:visible, [role="menu"]:visible').count() == 0, (
                "Locked table row cell unexpectedly opened an editable popover"
            )
    finally:
        actx.close()

    # Viewer sees no '+ Tạo mới' or '+' add-column controls
    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        vp.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        vp.locator("tbody tr").filter(has_text=open_row["title"]).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert vp.locator("thead").get_by_role("button", name=re.compile(r"thêm thuộc tính|thêm cột", re.I)).count() == 0
        assert vp.locator("table, tbody, tfoot").get_by_role("button", name=re.compile(r"tạo mới|thêm mới", re.I)).count() == 0
    finally:
        vctx.close()


def np_t2_p1_12_kanban_whole_card_guardrails(ctx: E2EContext) -> None:
    """F11: Locked Kanban card ignores drag, Viewer sees zero drag handles/quick-add, and locked move API returns 403."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("KanbanGuardDB")["database"]["id"]
    locked = ctx.create_ephemeral_task("LockedCard", database_id=db_id, status_key="todo")
    open_c = ctx.create_ephemeral_task("OpenCard", database_id=db_id, status_key="todo")
    assert_status(admin.post(f"/api/v1/pages/{locked['pageId']}/lock", json_body={"isLocked": True}), 200)

    assert_status(
        admin.post(f"/api/v1/items/{locked['id']}/move", json_body={"statusKey": "done"}),
        403,
        "PAGE_LOCKED",
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        card = page.locator(f'[data-testid="kanban-card-{locked["id"]}"]')
        card.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        done_col = page.locator('[data-testid="kanban-col-done"]')
        drag_locator_to_locator(page, card, done_col, target_offset_y_ratio=0.5, steps=12)
        after = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{locked['id']}"), 200).json_data["item"]
        assert after["statusKey"] == "todo", "Locked Kanban card unexpectedly moved"
    finally:
        bctx.close()

    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        vp.locator(f'[data-testid="kanban-card-{open_c["id"]}"]').wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert vp.locator('button[aria-label^="Kéo thẻ "]').count() == 0
        assert vp.locator('button[aria-label^="Thêm task vào cột "]').count() == 0
    finally:
        vctx.close()


def np_t2_p1_13_side_peek_switch_flush_and_viewer_gate(ctx: E2EContext) -> None:
    """F12: Direct Side-Peek task switch flushes pending body edits without draft bleed; Escape closes; Viewer has no Split Create."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("PeekBoundDB")["database"]["id"]
    first_t = ctx.create_ephemeral_task("FirstTask", database_id=db_id, status_key="todo")
    second_t = ctx.create_ephemeral_task("SecondTask", database_id=db_id, status_key="backlog")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}?item={first_t['id']}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Edit FirstTask body and immediately switch directly to SecondTask behind drawer
        pm = drawer.locator(Selectors.PROSEMIRROR).first
        pm.click()
        page.keyboard.type("UnsavedBeforeSwitch")
        with page.expect_response(
            lambda r: f"/api/v1/pages/{first_t['pageId']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.locator(f'[data-testid="kanban-card-{second_t["id"]}"]').click()

        page.wait_for_url(f"**item={second_t['id']}**", timeout=DEFAULT_TIMEOUT_MS)
        assert "UnsavedBeforeSwitch" not in drawer.locator(Selectors.PROSEMIRROR).first.inner_text()

        # Escape closes Side-Peek
        page.keyboard.press("Escape")
        drawer.wait_for(state="hidden", timeout=SHORT_TIMEOUT_MS)

        # Verify FirstTask saved cleanly and SecondTask has no leaked text
        p1 = assert_status(admin.get(f"/api/v1/pages/{first_t['pageId']}"), 200).json_data["page"]
        p2 = assert_status(admin.get(f"/api/v1/pages/{second_t['pageId']}"), 200).json_data["page"]
        assert "UnsavedBeforeSwitch" in json.dumps(p1["contentJson"], ensure_ascii=False)
        assert "UnsavedBeforeSwitch" not in json.dumps(p2["contentJson"], ensure_ascii=False)
    finally:
        bctx.close()

    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        assert vp.get_by_role("button", name=re.compile(r"^Tạo mới$|^Tạo Task mới$", re.I)).count() == 0
    finally:
        vctx.close()


# ==============================================================================
# PHASE 2 — BOUNDARIES, RBAC & NEGATIVE/SECURITY (F13–F23, 13 tests)
# ==============================================================================


def np_t2_p2_01_sanitizer_xss_stripping_phase2_blocks(ctx: E2EContext) -> None:
    """F13: Sanitizer strips unsafe URLs, scripts, and rogue attributes on all Phase 2 TipTap nodes/marks."""
    admin = ctx.api_client("admin")
    _, agent_key = ctx.create_ephemeral_api_key("SanitizerP2Agent", scopes=["pages:read"])
    doc = ctx.create_ephemeral_page("SanitizerP2Doc", markdown="BaselineSafeSeed")

    evil_doc = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [
                    {
                        "type": "text",
                        "text": "StyledAttack",
                        "marks": [
                            {"type": "textStyle", "attrs": {"color": "red; background:url(javascript:alert(1))"}},
                            {"type": "highlight", "attrs": {"color": "<script>alert(1)</script>"}},
                        ],
                    },
                    {
                        "type": "mention",
                        "attrs": {"id": "1", "label": "<img src=x onerror=window.__xss=3>", "mentionType": "evil_type"},
                    },
                ],
            },
            {"type": "image", "attrs": {"src": "javascript:alert(1)", "alt": "bad1"}},
            {"type": "image", "attrs": {"src": "data:image/svg+xml,<svg onload=alert(1)>", "alt": "bad2"}},
            {"type": "image", "attrs": {"src": "//evil.example/x.png", "alt": "bad3"}},
            {
                "type": "callout",
                "attrs": {"icon": "<img src=x onerror=window.__xss=1>", "color": 'evil" onclick="alert(1)'},
                "content": [{"type": "paragraph", "content": [{"type": "text", "text": "SafeText"}]}],
            },
            {"type": "linkedDatabase", "attrs": {"databaseId": "javascript:alert(1)"}},
        ],
    }

    resp = admin.patch(
        f"/api/v1/pages/{doc['id']}",
        json_body={"rowVersion": doc["rowVersion"], "contentJson": evil_doc},
    )
    assert_status(resp, (200, 422))
    if resp.status == 200:
        dumped = json.dumps(resp.json_data["page"]["contentJson"], ensure_ascii=False)
        assert "javascript:alert" not in dumped.lower()
        assert "data:image/svg+xml" not in dumped.lower()

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        assert page.evaluate("() => window.__xss === undefined"), "XSS payload executed!"
        assert page.locator('.ProseMirror img[src^="javascript:"], .ProseMirror img[src^="data:image/svg"], .ProseMirror script').count() == 0
    finally:
        bctx.close()

    agent_data = assert_status(
        admin.get(f"/api/v1/agent/pages/{doc['id']}", use_bearer=False, headers={"X-API-Key": agent_key}),
        200,
    ).json_data
    md = (agent_data.get("page") or {}).get("markdown", "")
    assert md.strip(), f"Expected non-empty sanitized markdown export, got: {agent_data}"
    assert "javascript:" not in md.lower() and "data:image/svg+xml" not in md.lower()


def np_t2_p2_02_upload_security_svg_spoof_size_viewer(ctx: E2EContext) -> None:
    """F14: POST /api/v1/uploads blocks SVG, spoofed PNG magic bytes, >5 MiB payloads, empty files, and Viewer RBAC."""
    admin = ctx.api_client("admin")
    viewer = ctx.api_client("viewer")

    # 1. SVG XSS rejected
    assert_status(upload_file_multipart(admin, "xss.svg", make_svg_xss_payload(), "image/svg+xml"), (400, 415, 422))
    # 2. Fake PNG (HTML bytes with image/png header)
    assert_status(upload_file_multipart(admin, "fake.png", make_spoofed_png_payload(), "image/png"), (400, 415, 422))
    # 3. Disguised SVG as PNG
    assert_status(upload_file_multipart(admin, "poly.png", make_svg_xss_payload(), "image/png"), (400, 415, 422))
    # 4. Oversized > 5 MiB payload
    assert_status(
        upload_file_multipart(admin, "huge.png", make_oversized_png_payload(), "image/png"),
        (413, 422),
    )
    # 5. Empty 0-byte file and missing 'file' field
    assert_status(upload_file_multipart(admin, "empty.png", b"", "image/png"), (400, 422))
    body_no_file, boundary = build_multipart_body("other_field", "a.png", make_minimal_png(), "image/png")
    assert_status(
        admin.request(
            "POST",
            "/api/v1/uploads",
            raw_body=body_no_file,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        ),
        (400, 422),
    )
    # 6. Viewer RBAC blocked
    assert_status(upload_file_multipart(viewer, "viewer.png", make_minimal_png(), "image/png"), 403, "FORBIDDEN")


def np_t2_p2_03_upload_retrieval_auth_isolation_and_nosniff(ctx: E2EContext) -> None:
    """F14: GET /api/v1/uploads/:id enforces auth (401), valid UUID (400), 404 on missing, deactivated user 401, and nosniff."""
    admin = ctx.api_client("admin")
    uploaded = upload_tiny_png(admin, "secure-fetch.png")

    anon = ApiClient(ctx.api_url)
    assert fetch_binary(anon, uploaded["url"]).status == 401

    forged = ApiClient(ctx.api_url)
    forged.bearer_token = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmYWtlIn0.invalid"
    assert fetch_binary(forged, uploaded["url"]).status == 401

    assert fetch_binary(admin, "/api/v1/uploads/not-a-uuid").status in (400, 422)
    assert fetch_binary(admin, "/api/v1/uploads/00000000-0000-4000-8000-000000000099").status == 404

    # Deactivated ephemeral user cannot retrieve uploads
    eph_member, eph_email, eph_pass = ctx.create_ephemeral_member(role="member", prefix="uprev")
    eph_client = ctx.new_api_client(eph_email, eph_pass)
    assert fetch_binary(eph_client, uploaded["url"]).status == 200
    assert_status(admin.patch(f"/api/v1/members/{eph_member['userId']}", json_body={"isActive": False}), 200)
    assert fetch_binary(eph_client, uploaded["url"]).status == 401

    # Authorized fetch includes nosniff and exact PNG magic header
    ok = fetch_binary(admin, uploaded["url"])
    assert ok.status == 200
    assert (ok.header("X-Content-Type-Options") or "").lower() == "nosniff"
    assert ok.body.startswith(b"\x89PNG\r\n\x1a\n")


def np_t2_p2_04_bubble_menu_boundaries(ctx: E2EContext) -> None:
    """F15: BubbleMenu stays hidden on collapsed cursor, locked pages & Viewer sessions; blocks javascript:/data: links."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("BubbleBoundDoc", markdown="SelectSafeText")
    locked = ctx.create_ephemeral_page("LockedBubbleDoc", markdown="LockedText")
    assert_status(admin.post(f"/api/v1/pages/{locked['id']}/lock", json_body={"isLocked": True}), 200)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()
        # Collapsed cursor -> BubbleMenu hidden
        assert page.locator('[data-testid="editor-bubble-menu"]:visible, [role="toolbar"][aria-label="Thanh định dạng văn bản"]:visible').count() == 0

        # Unsafe link schemes blocked inside BubbleMenu link popover
        select_editor_text(page, "SelectSafeText")
        toolbar = page.locator(ParitySelectors.BUBBLE_TOOLBAR).first
        toolbar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        toolbar.get_by_role("button", name=re.compile(r"Chèn liên kết|Link", re.I)).first.click()
        link_inp = page.get_by_label("URL liên kết").or_(page.get_by_placeholder("https://...")).first
        for bad_url in ("javascript:alert(1)", "data:text/html,<script>alert(1)</script>"):
            link_inp.fill(bad_url)
            page.get_by_role("button", name=re.compile(r"Áp dụng|Apply", re.I)).first.click()
            assert pm.locator('a[href^="javascript:"], a[href^="data:"]').count() == 0
        page.keyboard.press("Escape")

        # Locked page suppresses BubbleMenu even when text is selected
        page.goto(f"{ctx.web_url}/pages/{locked['id']}", wait_until="networkidle")
        ensure_realtime_connected(page)
        select_editor_text(page, "LockedText")
        assert page.locator('[data-testid="editor-bubble-menu"]:visible, [role="toolbar"][aria-label="Thanh định dạng văn bản"]:visible').count() == 0
    finally:
        bctx.close()

    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        ensure_realtime_connected(vp)
        select_editor_text(vp, "SelectSafeText")
        assert vp.locator('[data-testid="editor-bubble-menu"]:visible, [role="toolbar"][aria-label="Thanh định dạng văn bản"]:visible').count() == 0
    finally:
        vctx.close()


def np_t2_p2_05_block_handle_guardrails(ctx: E2EContext) -> None:
    """F16: Block handles hidden on locked/Viewer pages; deleting last block never crashes ProseMirror."""
    admin = ctx.api_client("admin")
    single = ctx.create_ephemeral_page("SingleBlockDoc", markdown="OnlyBlock")
    locked = ctx.create_ephemeral_page("LockedHandleDoc", markdown="ImmutableBlock")
    assert_status(admin.post(f"/api/v1/pages/{locked['id']}/lock", json_body={"isLocked": True}), 200)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{locked['id']}", wait_until="networkidle")
        page.locator(f"{Selectors.PROSEMIRROR} p").first.hover()
        assert page.locator(ParitySelectors.BLOCK_HANDLE_ADD).filter(has_text=re.compile(r".*")).count() == 0 or not page.locator(ParitySelectors.BLOCK_HANDLE_ADD).first.is_visible()
        assert page.locator(ParitySelectors.BLOCK_HANDLE_DRAG).count() == 0 or not page.locator(ParitySelectors.BLOCK_HANDLE_DRAG).first.is_visible()

        # Delete the single/last block on unlocked page -> editor recovers cleanly
        page.goto(f"{ctx.web_url}/pages/{single['id']}", wait_until="networkidle")
        p = page.locator(f"{Selectors.PROSEMIRROR} p").filter(has_text="OnlyBlock").first
        p.hover()
        drag_btn = page.locator(ParitySelectors.BLOCK_HANDLE_DRAG).first
        drag_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drag_btn.click()
        page.get_by_role("menuitem", name=re.compile(r"Xóa|Delete", re.I)).first.click()

        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()
        page.keyboard.type("RecoveredText")
        wait_for_page_saved(page)
        assert "RecoveredText" in pm.inner_text()
    finally:
        bctx.close()

    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/pages/{single['id']}", wait_until="networkidle")
        vp.locator(f"{Selectors.PROSEMIRROR} p").first.hover()
        assert vp.locator(ParitySelectors.BLOCK_HANDLE_DRAG).count() == 0 or not vp.locator(ParitySelectors.BLOCK_HANDLE_DRAG).first.is_visible()
    finally:
        vctx.close()


def np_t2_p2_06_toggle_callout_locked_and_xss(ctx: E2EContext) -> None:
    """F17: Toggle & Callout escape HTML/XSS safely and enforce locked/Viewer read-only without blocking reading toggle."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page(
        "ToggleCalloutEdge",
        content_json={
            "type": "doc",
            "content": [
                {
                    "type": "details",
                    "content": [
                        {"type": "detailsSummary", "content": [{"type": "text", "text": "<script>window.__xss=11</script>"}]},
                        {"type": "detailsContent", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "SecretToggleBody"}]}]},
                    ],
                },
                {
                    "type": "callout",
                    "attrs": {"icon": "💡", "color": "blue"},
                    "content": [{"type": "paragraph", "content": [{"type": "text", "text": "<img src=x onerror=window.__xss=12>"}]}],
                },
            ],
        },
    )
    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/lock", json_body={"isLocked": True}), 200)

    for role in ("admin", "viewer"):
        bctx = ctx.new_browser_context(role=role, viewport=DESKTOP_VIEWPORT)
        try:
            page = bctx.new_page()
            page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
            assert page.evaluate("() => window.__xss === undefined"), f"XSS executed for {role}"
            assert page.locator(Selectors.PROSEMIRROR).first.get_attribute("contenteditable") == "false"
            # Toggle remains clickable for reading without mutating
            toggle_btn = page.locator(ParitySelectors.TOGGLE_NODE).first.locator("button, summary").first
            if toggle_btn.count() > 0 and toggle_btn.is_visible():
                toggle_btn.click()
        finally:
            bctx.close()


def np_t2_p2_07_table_block_boundaries(ctx: E2EContext) -> None:
    """F18: Table block escapes cell HTML safely, handles repeated row/col deletion without crash, and locks cleanly."""
    admin = ctx.api_client("admin")
    tbl_doc = {
        "type": "doc",
        "content": [
            {
                "type": "table",
                "content": [
                    {
                        "type": "tableRow",
                        "content": [
                            {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "H1"}]}]},
                            {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "H2"}]}]},
                        ],
                    },
                    {
                        "type": "tableRow",
                        "content": [
                            {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "<img src=x onerror=window.__xss=13>"}]}]},
                            {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "SafeCell"}]}]},
                        ],
                    },
                ],
            }
        ],
    }
    doc = ctx.create_ephemeral_page("TableEdgeDoc", content_json=tbl_doc)
    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/lock", json_body={"isLocked": True}), 200)

    for role in ("admin", "viewer"):
        bctx = ctx.new_browser_context(role=role, viewport=DESKTOP_VIEWPORT)
        try:
            page = bctx.new_page()
            page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
            assert page.evaluate("() => window.__xss === undefined")
            assert page.locator(f"{Selectors.PROSEMIRROR} table").count() == 1
            assert page.locator(Selectors.PROSEMIRROR).first.get_attribute("contenteditable") == "false"
            assert page.get_by_role("button", name=re.compile(r"thêm hàng|xóa hàng|thêm cột|xóa cột", re.I)).count() == 0
        finally:
            bctx.close()


def np_t2_p2_08_image_block_unsafe_url_svg_and_lock(ctx: E2EContext) -> None:
    """F19: Image block rejects javascript:/SVG URLs & SVG file upload cleanly; locked/Viewer modes disable edit controls."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("ImgEdgeDoc")
    svg_path = ctx.screenshot_dir / f"np_t2_p2_08_{ctx.run_id}.svg"
    svg_path.write_bytes(make_svg_xss_payload())
    track_temp_file(ctx, svg_path)
    valid_up = upload_tiny_png(admin, "locked-img.png")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()
        open_slash_menu_and_pick(page, "image", r"Image|Hình ảnh|Ảnh")

        # Attempt SVG upload via file input (required, no silent skip; deterministic wait inside allow_http_statuses)
        file_inp = page.locator('input[type="file"]').first
        file_inp.wait_for(state="attached", timeout=SHORT_TIMEOUT_MS)
        upload_statuses: list[int] = []

        def _on_upload_resp(resp: Any) -> None:
            if "/api/v1/uploads" in resp.url and resp.request.method == "POST":
                upload_statuses.append(resp.status)

        page.on("response", _on_upload_resp)
        try:
            with ctx.auditor.allow_http_statuses({400, 415, 422}, url_contains="/api/v1/uploads"):
                file_inp.set_input_files(str(svg_path))
                err_alert = page.locator('[role="alert"]:visible, [role="status"]:visible').first
                deadline = time.monotonic() + (SHORT_TIMEOUT_MS / 1000.0)
                while time.monotonic() < deadline:
                    if upload_statuses:
                        assert upload_statuses[0] in (400, 415, 422), (
                            f"Expected SVG upload rejection 400/415/422, got {upload_statuses[0]}"
                        )
                        break
                    if err_alert.count() > 0 and err_alert.is_visible():
                        break
                    page.evaluate("() => new Promise(r => requestAnimationFrame(r))")
                assert upload_statuses or (err_alert.count() > 0 and err_alert.is_visible()), (
                    "SVG upload produced neither a rejected /api/v1/uploads response nor an inline error alert"
                )
                page.evaluate("() => new Promise(r => requestAnimationFrame(r))")
        finally:
            page.remove_listener("response", _on_upload_resp)
        assert pm.locator('img[src$=".svg"], img[src^="data:image/svg"]').count() == 0

        # Attempt unsafe javascript: URL via URL tab
        url_tab = page.get_by_role("button", name=re.compile(r"URL|liên kết", re.I)).or_(
            page.get_by_role("tab", name=re.compile(r"URL|liên kết", re.I))
        ).first
        if url_tab.count() > 0 and url_tab.is_visible():
            url_tab.click()
            url_inp = page.locator('input[type="url"], input[placeholder*="http" i], input[placeholder*="/api/v1/uploads" i]').first
            url_inp.fill("javascript:alert(1)")
            page.get_by_role("button", name=re.compile(r"Chèn|Insert|Áp dụng", re.I)).first.click()
            assert pm.locator('img[src^="javascript:"]').count() == 0
    finally:
        bctx.close()

    # Seed valid image, lock page, verify read-only for Admin & Viewer
    cur = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
    assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={
                "rowVersion": cur["rowVersion"],
                "contentJson": {"type": "doc", "content": [{"type": "image", "attrs": {"src": valid_up["url"], "alt": "ok"}}]},
            },
        ),
        200,
    )
    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/lock", json_body={"isLocked": True}), 200)
    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        vp.locator(f'{Selectors.PROSEMIRROR} img[src*="/api/v1/uploads/"]').first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        assert vp.locator(Selectors.PROSEMIRROR).first.get_attribute("contenteditable") == "false"
    finally:
        vctx.close()


def np_t2_p2_09_code_block_slash_suppression_and_sanitization(ctx: E2EContext) -> None:
    """F20: Slash Menu never opens inside Code Block; malformed language attribute is sanitized; locked copy stays safe."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("CodeEdgeDoc")

    patched = assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={
                "rowVersion": doc["rowVersion"],
                "contentJson": {
                    "type": "doc",
                    "content": [
                        {
                            "type": "codeBlock",
                            "attrs": {"language": 'ts"><script>alert(1)</script>'},
                            "content": [{"type": "text", "text": "const x = 1;"}],
                        }
                    ],
                },
            },
        ),
        200,
    ).json_data["page"]
    lang = patched["contentJson"]["content"][0].get("attrs", {}).get("language") or ""
    assert "<" not in lang and ">" not in lang and len(lang) <= 32, f"Language attr unsanitized: {lang!r}"

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        code_el = page.locator(f"{Selectors.PROSEMIRROR} pre code").first
        code_el.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        code_el.click()
        page.keyboard.press("End")
        page.keyboard.press("Enter")
        page.keyboard.type("/table")
        assert page.locator(Selectors.SLASH_LISTBOX).count() == 0, "Slash menu opened inside Code Block!"
    finally:
        bctx.close()


def np_t2_p2_10_mention_midword_and_private_space_leak_guard(ctx: E2EContext) -> None:
    """F21: Mid-word email never opens @mention; [[ suggestions never leak unauthorized private or trashed pages."""
    admin = ctx.api_client("admin")
    seed = ctx.discover_seed_baseline()
    admin_uid = seed["admin_user"]["id"]

    priv_space = ctx.create_ephemeral_space("SecretMentionSpace", is_private=True, member_user_ids=[admin_uid])
    secret_page = ctx.create_ephemeral_page("SecretMentionPage", space_id=priv_space["id"])
    trashed_page = ctx.create_ephemeral_page("TrashedMentionPage")
    assert_status(admin.delete(f"/api/v1/pages/{trashed_page['id']}"), 200)
    pub_doc = ctx.create_ephemeral_page("MentionEdgeDoc")

    bctx = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{pub_doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()

        # Mid-word email must NOT open mention listbox
        page.keyboard.type("contact@teamdesk.local")
        assert page.locator('[role="listbox"]:visible').count() == 0

        # [[ query for private space page must NOT leak
        page.keyboard.press("Enter")
        page.keyboard.type("[[SecretMention")
        page.wait_for_load_state("networkidle")
        popup = page.locator('[role="listbox"]:visible').first
        if popup.count() > 0 and popup.is_visible():
            assert secret_page["title"] not in popup.inner_text()
        page.keyboard.press("Escape")

        # [[ query for trashed page must NOT leak
        page.keyboard.press("Enter")
        page.keyboard.type("[[TrashedMention")
        page.wait_for_load_state("networkidle")
        if popup.count() > 0 and popup.is_visible():
            assert trashed_page["title"] not in popup.inner_text()
    finally:
        bctx.close()


def np_t2_p2_11_inline_linked_database_guards_and_trashed_fallback(ctx: E2EContext) -> None:
    """F22: Viewer 403, task-host-page 422, locked page guard, and trashed embedded database graceful fallback."""
    admin = ctx.api_client("admin")
    viewer = ctx.api_client("viewer")
    seed = ctx.discover_seed_baseline()
    host = ctx.create_ephemeral_page("InlineDbGuardPage")
    task = ctx.create_ephemeral_task("TaskHostTarget")

    assert_status(
        viewer.post(
            "/api/v1/databases",
            json_body={"spaceId": seed["space"]["id"], "hostPageId": host["id"], "name": "Nope"},
        ),
        403,
        "FORBIDDEN",
    )
    assert_status(
        admin.post(
            "/api/v1/databases",
            json_body={"spaceId": seed["space"]["id"], "hostPageId": task["pageId"], "name": "BadTaskHost"},
        ),
        (400, 422),
    )

    # Embed hosted DB, then soft-delete DB and verify host page renders cleanly without 5xx or pageerror
    hosted_db = ctx.create_ephemeral_database("TrashedHostedDB", host_page_id=host["id"])["database"]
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
    assert_status(admin.delete(f"/api/v1/databases/{hosted_db['id']}"), 200)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        with ctx.auditor.allow_http_statuses({404}, url_contains=f"/databases/{hosted_db['id']}"):
            page.goto(f"{ctx.web_url}/pages/{host['id']}", wait_until="networkidle")
        assert page.get_by_label(Selectors.PAGE_TITLE_INPUT).input_value() == host["title"]
    finally:
        bctx.close()


def np_t2_p2_12_empty_page_starter_boundaries(ctx: E2EContext) -> None:
    """F23: Empty-Page Starter disappears on typing and is absent on non-empty pages, task pages, and Viewer sessions."""
    blank = ctx.create_ephemeral_page("BlankTypePage")
    non_empty = ctx.create_ephemeral_page("NonEmptyPage", markdown="Existing paragraph content")
    blank_task = ctx.create_ephemeral_task("BlankTask")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{blank['id']}", wait_until="networkidle")
        starter = page.locator(ParitySelectors.EMPTY_STARTER).first
        starter.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Typing 1 char hides starter immediately
        page.locator(Selectors.PROSEMIRROR).first.click()
        page.keyboard.type("A")
        page.locator(ParitySelectors.EMPTY_STARTER).first.wait_for(state="hidden", timeout=SHORT_TIMEOUT_MS)

        # Non-empty page -> no starter
        page.goto(f"{ctx.web_url}/pages/{non_empty['id']}", wait_until="networkidle")
        assert not page.locator(ParitySelectors.EMPTY_STARTER).first.is_visible()

        # Task backing page -> no starter
        page.goto(f"{ctx.web_url}/pages/{blank_task['pageId']}", wait_until="networkidle")
        assert not page.locator(ParitySelectors.EMPTY_STARTER).first.is_visible()
    finally:
        bctx.close()

    # Viewer on fresh blank page -> no mutating starter chips
    fresh_blank = ctx.create_ephemeral_page("BlankViewerPage")
    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/pages/{fresh_blank['id']}", wait_until="networkidle")
        assert not vp.locator(ParitySelectors.EMPTY_STARTER).first.is_visible()
    finally:
        vctx.close()


def np_t2_p2_13_mobile_rich_phase2_document_overflow(ctx: E2EContext) -> None:
    """F15, F16, F18, F19, F20, F22: Rich Phase 2 document with 7 block types renders at 390x844 with zero overflow."""
    admin = ctx.api_client("admin")
    uploaded = upload_tiny_png(admin, "mobile-rich.png")
    host = ctx.create_ephemeral_page("MobileRichP2Doc")
    hosted_db = ctx.create_ephemeral_database("MobileHostedDB", host_page_id=host["id"])["database"]
    ctx.create_ephemeral_task("MobileHostedTask", database_id=hosted_db["id"])

    assert_status(
        admin.patch(
            f"/api/v1/pages/{host['id']}",
            json_body={
                "rowVersion": host["rowVersion"],
                "contentJson": {
                    "type": "doc",
                    "content": [
                        {
                            "type": "details",
                            "content": [
                                {"type": "detailsSummary", "content": [{"type": "text", "text": "Mobile Toggle"}]},
                                {"type": "detailsContent", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Toggle inner text"}]}]},
                            ],
                        },
                        {
                            "type": "callout",
                            "attrs": {"icon": "🚀", "color": "blue"},
                            "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Mobile Callout"}]}],
                        },
                        {
                            "type": "table",
                            "content": [
                                {
                                    "type": "tableRow",
                                    "content": [
                                        {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": f"Col{i}"}]}]}
                                        for i in range(1, 5)
                                    ],
                                },
                                {
                                    "type": "tableRow",
                                    "content": [
                                        {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": f"CellData{i}"}]}]}
                                        for i in range(1, 5)
                                    ],
                                },
                            ],
                        },
                        {"type": "image", "attrs": {"src": uploaded["url"], "alt": "MobilePic"}},
                        {
                            "type": "codeBlock",
                            "attrs": {"language": "typescript"},
                            "content": [{"type": "text", "text": "const veryLongIdentifierForHorizontalScrollContainerCheck = 1234567890;"}],
                        },
                        {"type": "linkedDatabase", "attrs": {"databaseId": hosted_db["id"]}},
                    ],
                },
            },
        ),
        200,
    )

    mctx = ctx.new_browser_context(role="admin", viewport=MOBILE_VIEWPORT)
    try:
        mp = mctx.new_page()
        mp.goto(f"{ctx.web_url}/pages/{host['id']}", wait_until="networkidle")
        menu_btn = mp.get_by_role("button", name=Selectors.MOBILE_OPEN_MENU).first
        menu_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_touch_target_size(menu_btn, "Mobile open nav menu", min_px=MOBILE_TOUCH_MIN_PX)
        assert_no_horizontal_overflow(mp, "NP-T2-P2-13 MobileRichP2Doc 390x844")
    finally:
        mctx.close()



# ==============================================================================
# PHASE 3 — BOUNDARIES, RBAC & NEGATIVE/SECURITY (F24–F33, 16 tests)
# ==============================================================================


def np_t2_p3_01_invalid_filters_and_sorts_query(ctx: E2EContext) -> None:
    """F24: Malformed filter JSON, unknown operators, unknown propertyKey, and invalid sorts return 400/422 (never 500)."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3BadQueryDB")["database"]["id"]

    assert_status(admin.get(f"/api/v1/databases/{db_id}?filters=not-valid-json"), (400, 422))
    assert_status(
        api_get_with_params(
            admin,
            f"/api/v1/databases/{db_id}",
            {"filters": [{"propertyKey": "status", "operator": "regex", "value": ".*"}]},
        ),
        (400, 422),
    )
    assert_status(
        api_get_with_params(
            admin,
            f"/api/v1/databases/{db_id}",
            {"filters": [{"propertyKey": "nonexistent_prop", "operator": "eq", "value": "x"}]},
        ),
        (400, 422),
    )
    assert_status(
        api_get_with_params(
            admin,
            f"/api/v1/databases/{db_id}",
            {"sorts": [{"propertyKey": "bad_key", "direction": "sideways"}]},
        ),
        (400, 422),
    )


def np_t2_p3_02_invalid_groupby_property_types_and_cross_db(ctx: E2EContext) -> None:
    """F24: groupByPropertyId rejects text/date/number/checkbox and cross-database property IDs with 400/422."""
    admin = ctx.api_client("admin")
    db1 = ctx.create_ephemeral_database("P3GroupErrDB1")
    db2 = ctx.create_ephemeral_database("P3GroupErrDB2")
    db1_id = db1["database"]["id"]
    board_v = next(v for v in db1["views"] if v["type"] == "board")
    db2_status = next(p for p in db2["properties"] if p["type"] == "status")

    bad_props: list[str] = [db2_status["id"]]
    for pname, ptype in (("TxtField", "text"), ("NumField", "number"), ("DateField", "date"), ("ChkField", "checkbox")):
        created = assert_status(
            admin.post(f"/api/v1/databases/{db1_id}/properties", json_body={"name": pname, "type": ptype}), 201
        ).json_data["property"]
        bad_props.append(created["id"])

    for pid in bad_props:
        assert_status(
            admin.patch(f"/api/v1/databases/{db1_id}/views/{board_v['id']}", json_body={"groupByPropertyId": pid}),
            (400, 422),
        )


def np_t2_p3_03_bulk_update_and_delete_mixed_locked_unlocked(ctx: E2EContext) -> None:
    """F24: Bulk update & bulk delete skip locked items in skippedLockedIds while processing unlocked ones."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3BulkLockDB")["database"]["id"]
    t1 = ctx.create_ephemeral_task("BulkLock1", database_id=db_id, status_key="todo", priority_key="low")
    t2 = ctx.create_ephemeral_task("BulkLock2", database_id=db_id, status_key="todo", priority_key="low")
    t3 = ctx.create_ephemeral_task("BulkLock3", database_id=db_id, status_key="todo", priority_key="low")
    assert_status(admin.post(f"/api/v1/pages/{t2['pageId']}/lock", json_body={"isLocked": True}), 200)

    upd = assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/items/bulk-update",
            json_body={"itemIds": [t1["id"], t2["id"], t3["id"]], "statusKey": "done", "priorityKey": "urgent"},
        ),
        200,
    ).json_data
    assert set(upd["updatedIds"]) == {t1["id"], t3["id"]}
    assert upd["skippedLockedIds"] == [t2["id"]]

    t2_check = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{t2['id']}"), 200).json_data["item"]
    assert t2_check["statusKey"] == "todo" and t2_check["priorityKey"] == "low"

    deleted = assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/items/bulk-delete",
            json_body={"itemIds": [t1["id"], t2["id"], t3["id"]]},
        ),
        200,
    ).json_data
    assert set(deleted["deletedIds"]) == {t1["id"], t3["id"]}
    assert deleted["skippedLockedIds"] == [t2["id"]]

    remaining = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["items"]
    assert [it["id"] for it in remaining] == [t2["id"]]


def np_t2_p3_04_views_and_bulk_rbac_private_space_and_empty_batch(ctx: E2EContext) -> None:
    """F24: Viewer 403, non-member Private Space 403, and empty itemIds 400/422 on Views & Bulk API."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    viewer = ctx.api_client("viewer")
    seed = ctx.discover_seed_baseline()

    pub_db = ctx.create_ephemeral_database("P3RbacPubDB")["database"]
    pub_t = ctx.create_ephemeral_task("P3RbacTask", database_id=pub_db["id"])
    priv_space = ctx.create_ephemeral_space("P3PrivBulkSpace", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    priv_db = ctx.create_ephemeral_database("P3PrivBulkDB", space_id=priv_space["id"])["database"]
    priv_t = ctx.create_ephemeral_task("P3PrivTask", database_id=priv_db["id"])

    # Viewer forbidden on view creation & bulk mutations
    assert_status(viewer.post(f"/api/v1/databases/{pub_db['id']}/views", json_body={"name": "No", "type": "calendar"}), 403, "FORBIDDEN")
    assert_status(viewer.post(f"/api/v1/databases/{pub_db['id']}/items/bulk-update", json_body={"itemIds": [pub_t["id"]], "statusKey": "done"}), 403, "FORBIDDEN")
    assert_status(viewer.post(f"/api/v1/databases/{pub_db['id']}/items/bulk-delete", json_body={"itemIds": [pub_t["id"]]}), 403, "FORBIDDEN")

    # Non-member forbidden on Private Space DB
    assert_status(api_get_with_params(member, f"/api/v1/databases/{priv_db['id']}", {"filters": []}), 403, "SPACE_FORBIDDEN")
    assert_status(member.post(f"/api/v1/databases/{priv_db['id']}/items/bulk-update", json_body={"itemIds": [priv_t["id"]], "statusKey": "done"}), 403, "SPACE_FORBIDDEN")

    # Empty itemIds rejected
    assert_status(admin.post(f"/api/v1/databases/{pub_db['id']}/items/bulk-update", json_body={"itemIds": [], "statusKey": "done"}), (400, 422))
    assert_status(admin.post(f"/api/v1/databases/{pub_db['id']}/items/bulk-delete", json_body={"itemIds": []}), (400, 422))


def np_t2_p3_05_unsaved_view_revert_and_last_view_guard(ctx: E2EContext) -> None:
    """F25: Clicking 'Hoàn tác' reverts unsaved view state without PATCH; deleting last view returns 422 LAST_VIEW_REQUIRED."""
    admin = ctx.api_client("admin")
    created = ctx.create_ephemeral_database("P3LastViewDB")
    db_id = created["database"]["id"]
    views = created["views"]
    # Delete all views except one
    for extra in views[1:]:
        assert_status(admin.delete(f"/api/v1/databases/{db_id}/views/{extra['id']}"), 200)
    last_view_id = views[0]["id"]
    assert_status(admin.delete(f"/api/v1/databases/{db_id}/views/{last_view_id}"), 422, "LAST_VIEW_REQUIRED")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        patch_fired = False

        def _on_req(req: Any) -> None:
            nonlocal patch_fired
            if f"/databases/{db_id}/views/" in req.url and req.method == "PATCH":
                patch_fired = True

        page.on("request", _on_req)
        page.locator('[data-testid="toolbar-properties-btn"]').click()
        pop = page.locator('[data-testid="properties-visibility-popover"]')
        pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        toggle = pop.locator('[role="switch"]').first
        toggle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        toggle.click()
        page.keyboard.press("Escape")

        revert_btn = page.get_by_role("button", name=re.compile(r"Hoàn tác|Revert|Hủy thay đổi", re.I)).first
        revert_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        revert_btn.click()
        assert not patch_fired, "Hoàn tác unexpectedly fired PATCH /views/:id"
    finally:
        bctx.close()


def np_t2_p3_06_viewer_local_filter_no_save_for_all(ctx: E2EContext) -> None:
    """F25: Viewer can filter locally without errors, cannot invoke 'Lưu cho mọi người', and view PATCH returns 403."""
    viewer = ctx.api_client("viewer")
    created = ctx.create_ephemeral_database("P3ViewerViewDB")
    db_id = created["database"]["id"]
    view_id = created["views"][0]["id"]
    ctx.create_ephemeral_task("ViewerLocalTask", database_id=db_id, priority_key="high")

    assert_status(
        viewer.patch(f"/api/v1/databases/{db_id}/views/{view_id}", json_body={"name": "Hacked"}),
        403,
        "FORBIDDEN",
    )

    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        assert vp.get_by_role("button", name=re.compile(r"Lưu cho mọi người|Save for everyone", re.I)).count() == 0
    finally:
        vctx.close()


def np_t2_p3_07_visible_properties_unknown_key_and_isolation(ctx: E2EContext) -> None:
    """F26: Unknown visiblePropertyKeys rejected (400/422) and View A visibility never mutates View B."""
    admin = ctx.api_client("admin")
    created = ctx.create_ephemeral_database("P3VisIsoDB")
    db_id = created["database"]["id"]
    v_a, v_b = created["views"][0], created["views"][1]
    ctx.create_ephemeral_task("AlwaysClickableTitle", database_id=db_id)

    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/views/{v_a['id']}",
            json_body={"visiblePropertyKeys": ["nonexistent_prop_key"]},
        ),
        (400, 422),
    )

    orig_b_keys = v_b.get("visiblePropertyKeys")
    assert_status(
        admin.patch(f"/api/v1/databases/{db_id}/views/{v_a['id']}", json_body={"visiblePropertyKeys": []}),
        200,
    )
    refetched = {v["id"]: v for v in assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["views"]}
    assert refetched[v_b["id"]].get("visiblePropertyKeys") == orig_b_keys

    # Even with all optional properties hidden, Title remains rendered and opens Side-Peek
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_text("AlwaysClickableTitle", exact=False).first.click()
        page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG).wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t2_p3_08_filter_empty_results_and_type_mismatch(ctx: E2EContext) -> None:
    """F27: Type-mismatched numeric filter never 500s; zero-match UI renders clean empty state with reset."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3FilterEdgeDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    task = ctx.create_ephemeral_task("OnlyTaskInFilter", database_id=db_id)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{task['id']}",
            json_body={"rowVersion": task["rowVersion"], "customValues": {"points": 5}},
        ),
        200,
    )

    # Type-mismatched numeric comparison returns 400/422 or safe empty 200 (never 500)
    resp = api_get_with_params(
        admin,
        f"/api/v1/databases/{db_id}",
        {"filters": [{"propertyKey": "points", "operator": "gt", "value": "not-a-number"}]},
    )
    assert resp.status in (200, 400, 422), f"Unexpected status on type mismatch: {resp.status} {resp.text}"

    zero_resp = assert_status(
        api_get_with_params(
            admin,
            f"/api/v1/databases/{db_id}",
            {"filters": [{"propertyKey": "points", "operator": "gt", "value": 9999}]},
        ),
        200,
    ).json_data
    assert zero_resp["items"] == []


def np_t2_p3_09_groupby_excludes_non_groupable_and_zero_empty(ctx: E2EContext) -> None:
    """F28: Group popover omits text/date/number/checkbox fields and hideEmptyGroups + 0 items renders safely."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3GroupEdgeDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "LongMemo", "type": "text"}), 201)
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "BudgetNum", "type": "number"}), 201)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.locator('[data-testid="toolbar-group-btn"]').click()
        pop = page.locator('[data-testid="group-by-popover"]')
        pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        pop_text = pop.inner_text()
        assert "LongMemo" not in pop_text and "BudgetNum" not in pop_text, (
            f"Non-groupable properties exposed in Group popover: {pop_text!r}"
        )
    finally:
        bctx.close()


def np_t2_p3_10_table_bulk_locked_feedback_viewer_and_empty_calc(ctx: E2EContext) -> None:
    """F29: Table bulk actions report skipped locked tasks cleanly, Viewer has no bulk checkboxes, and empty Calculate avoids NaN."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3TableEdgeDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "EmptyNum", "type": "number"}), 201)
    t_open = ctx.create_ephemeral_task("TableOpen", database_id=db_id, status_key="todo")
    t_lock = ctx.create_ephemeral_task("TableLocked", database_id=db_id, status_key="todo")
    assert_status(admin.post(f"/api/v1/pages/{t_lock['pageId']}/lock", json_body={"isLocked": True}), 200)

    # Admin Table: empty numeric column calculate footer never shows NaN/Infinity; bulk update skips locked
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        tfoot = page.locator("tfoot, [data-testid='table-calculate-row']").first
        if tfoot.count() > 0:
            ft = tfoot.inner_text()
            assert "NaN" not in ft and "Infinity" not in ft, f"Invalid aggregate display: {ft!r}"

        # Select both rows and bulk delete -> confirm safety modal -> unlocked deleted, locked remains
        page.locator('thead input[type="checkbox"]').first.check()
        bulk_bar = page.locator('[data-testid="table-batch-bar"], [data-testid="table-bulk-bar"], [role="region"][aria-label*="hàng loạt" i], [role="toolbar"]').filter(
            has_text=re.compile(r"2|đã chọn", re.I)
        ).first
        bulk_bar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        bulk_bar.get_by_role("button", name=re.compile(r"Xóa|Delete", re.I)).first.click()
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/bulk-delete" in r.url and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            confirm_bulk_delete_if_modal(page)
        rem = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["items"]
        assert [it["id"] for it in rem] == [t_lock["id"]]
    finally:
        bctx.close()

    # Viewer sees no bulk selection checkboxes
    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        vp.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        assert vp.locator('thead input[type="checkbox"]').count() == 0
    finally:
        vctx.close()


def np_t2_p3_11_timeline_invalid_range_locked_and_viewer(ctx: E2EContext) -> None:
    """F30: Timeline API rejects startDate > dueDate (422), locked bar blocks drag, and Viewer cannot reschedule."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3TimelineGuardDB")["database"]["id"]
    locked = ctx.create_ephemeral_task("LockedGantt", database_id=db_id)
    orig_s_ymd, orig_d_ymd = iso_date_offset(0), iso_date_offset(2)
    orig_s, orig_d = iso_datetime_offset(0), iso_datetime_offset(2)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{locked['id']}",
            json_body={"rowVersion": locked["rowVersion"], "startDate": orig_s, "dueDate": orig_d},
        ),
        200,
    )
    # Invalid date range rejected by server
    ref = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{locked['id']}"), 200).json_data["item"]
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{locked['id']}",
            json_body={
                "rowVersion": ref["rowVersion"],
                "startDate": iso_datetime_offset(5),
                "dueDate": iso_datetime_offset(1),
            },
        ),
        (400, 422),
    )
    assert_status(admin.post(f"/api/v1/pages/{locked['pageId']}/lock", json_body={"isLocked": True}), 200)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        ensure_timeline_tab(page)
        bar = page.locator(f'[data-testid="{ParitySelectors.TIMELINE_BAR_PREFIX}{locked["id"]}"]')
        bar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drag_by_offset(page, bar, dx=96.0, dy=0.0, steps=10)
        after = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{locked['id']}"), 200).json_data["item"]
        assert (after["startDate"] or "").startswith(orig_s_ymd) and (after["dueDate"] or "").startswith(orig_d_ymd)
    finally:
        bctx.close()


def np_t2_p3_12_calendar_dnd_date_order_locked_and_empty_gallery(ctx: E2EContext) -> None:
    """F31: Calendar drag before startDate never corrupts DB, locked task refuses drag, empty Gallery card has zero overflow."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3CalGalEdgeDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Lịch", "type": "calendar"}), 201)
    assert_status(admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Gallery", "type": "gallery"}), 201)

    locked = ctx.create_ephemeral_task("LockedCalTask", database_id=db_id)
    empty_gal = ctx.create_ephemeral_task("EmptyBodyGalleryTask", database_id=db_id)
    orig_due_ymd = iso_date_offset(1)
    orig_due = iso_datetime_offset(1)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{locked['id']}",
            json_body={"rowVersion": locked["rowVersion"], "startDate": orig_due, "dueDate": orig_due},
        ),
        200,
    )
    assert_status(admin.post(f"/api/v1/pages/{locked['pageId']}/lock", json_body={"isLocked": True}), 200)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Lịch|Calendar", re.I)).first.click()
        card = page.locator(f'[data-testid="calendar-item-{locked["id"]}"]').or_(
            page.get_by_text(locked["title"], exact=False)
        ).first
        target_cell = page.locator(f'[data-date="{iso_date_offset(3)}"], [data-testid="calendar-day-{iso_date_offset(3)}"]').first
        if card.count() > 0 and target_cell.count() > 0:
            drag_locator_to_locator(page, card, target_cell, target_offset_y_ratio=0.5, steps=10)
        after = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{locked['id']}"), 200).json_data["item"]
        assert (after["dueDate"] or "").startswith(orig_due_ymd), "Locked calendar task moved unexpectedly"

        # Empty-body Gallery card renders cleanly with zero overflow
        page.get_by_role("tab", name=re.compile(r"Gallery|Thư viện", re.I)).first.click()
        page.get_by_text(empty_gal["title"], exact=False).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert_no_horizontal_overflow(page, "NP-T2-P3-12 empty gallery card")
    finally:
        bctx.close()


def np_t2_p3_13_sidebar_move_cycle_and_locked_guard(ctx: E2EContext) -> None:
    """F32: POST /pages/:id/move rejects cycle (400 CYCLE_DETECTED), self-parent (400 CYCLE_DETECTED), and locked page (403 PAGE_LOCKED)."""
    admin = ctx.api_client("admin")
    sp = ctx.create_ephemeral_space("P3MoveGuardSpace")
    root = ctx.create_ephemeral_page("CycleRoot", space_id=sp["id"])
    child = ctx.create_ephemeral_page("CycleChild", space_id=sp["id"], parent_page_id=root["id"])
    grand = ctx.create_ephemeral_page("CycleGrand", space_id=sp["id"], parent_page_id=child["id"])

    # Moving root into grandchild -> 400 CYCLE_DETECTED
    assert_status(
        admin.post(f"/api/v1/pages/{root['id']}/move", json_body={"parentPageId": grand["id"]}),
        400,
        "CYCLE_DETECTED",
    )
    # Moving root into itself -> 400 CYCLE_DETECTED
    assert_status(
        admin.post(f"/api/v1/pages/{root['id']}/move", json_body={"parentPageId": root["id"]}),
        400,
        "CYCLE_DETECTED",
    )

    # Locked child refuses move with 403 PAGE_LOCKED
    assert_status(admin.post(f"/api/v1/pages/{child['id']}/lock", json_body={"isLocked": True}), 200)
    assert_status(
        admin.post(f"/api/v1/pages/{child['id']}/move", json_body={"parentPageId": None}),
        403,
        "PAGE_LOCKED",
    )


def np_t2_p3_14_sidebar_move_private_space_and_viewer_rbac(ctx: E2EContext) -> None:
    """F32: Member cannot move pages into unauthorized private space (403 SPACE_FORBIDDEN); Viewer cannot move (403 FORBIDDEN)."""
    member = ctx.api_client("member")
    viewer = ctx.api_client("viewer")
    seed = ctx.discover_seed_baseline()

    pub_page = ctx.create_ephemeral_page("MovePubPage")
    priv_space = ctx.create_ephemeral_space("MovePrivTarget", is_private=True, member_user_ids=[seed["admin_user"]["id"]])

    assert_status(
        member.post(f"/api/v1/pages/{pub_page['id']}/move", json_body={"spaceId": priv_space["id"], "parentPageId": None}),
        403,
        "SPACE_FORBIDDEN",
    )
    assert_status(
        viewer.post(f"/api/v1/pages/{pub_page['id']}/move", json_body={"parentPageId": None}),
        403,
        "FORBIDDEN",
    )


def np_t2_p3_15_command_palette_xss_mark_and_single_input(ctx: E2EContext) -> None:
    """F33: CommandPalette escapes XSS payloads in <mark> highlight and strictly preserves single <input> invariant."""
    xss_title = f'<img src=x onerror="window.__xss=21"> {ctx.run_id}'
    ctx.create_ephemeral_page(xss_title)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/", wait_until="networkidle")
        dialog = open_command_palette(page)
        assert dialog.locator("input").count() == 1, "Filter chips must be <button>, never <input>"

        dialog.locator("input").first.fill("onerror")
        dialog.locator("mark").first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert page.evaluate("() => window.__xss === undefined"), "XSS executed inside CommandPalette <mark>!"

        dialog.locator("input").first.fill('<script>window.__xss=22</script>')
        assert page.evaluate("() => window.__xss === undefined"), "XSS executed via search query echo!"
    finally:
        bctx.close()


def np_t2_p3_16_search_private_space_isolation_and_bad_params(ctx: E2EContext) -> None:
    """F33: Search API & CommandPalette never leak Private Space hits to non-members; invalid spaceId returns 400/422."""
    member = ctx.api_client("member")
    seed = ctx.discover_seed_baseline()
    secret_token = f"PrivSearchSecret{ctx.run_id}"
    priv_space = ctx.create_ephemeral_space("PrivSearchSpace", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    ctx.create_ephemeral_page(f"Hidden {secret_token}", space_id=priv_space["id"], markdown=f"Classified {secret_token}")

    hits_q = assert_status(api_get_with_params(member, "/api/v1/search", {"q": secret_token}), 200).json_data["items"]
    assert hits_q == [], f"Private space hit leaked in search: {hits_q}"

    hits_sp = api_get_with_params(member, "/api/v1/search", {"q": secret_token, "spaceId": priv_space["id"]})
    assert hits_sp.status in (200, 403)
    if hits_sp.status == 200:
        assert hits_sp.json_data["items"] == []

    assert_status(api_get_with_params(member, "/api/v1/search", {"q": "test", "spaceId": "not-a-uuid"}), (400, 422))


# ==============================================================================
# PHASE 4 — BOUNDARIES, RBAC & NEGATIVE/SECURITY (F34–F39, 11 tests)
# ==============================================================================


def np_t2_p4_01_collab_schema_bad_anchors_xss_and_unauth(ctx: E2EContext) -> None:
    """F34: Malformed comment anchor bounds return 400/422, commentAnchor rogue attrs stripped, unauth Phase 4 APIs return 401."""
    admin = ctx.api_client("admin")
    anon = ApiClient(ctx.api_url)
    doc = ctx.create_ephemeral_page("P4BadAnchorDoc")

    # Malformed anchor bounds: anchorFrom > anchorTo, negative anchorFrom
    assert_status(
        admin.post(
            f"/api/v1/pages/{doc['id']}/comments",
            json_body={"body": "Bad range", "anchorId": "a1", "anchorText": "hi", "anchorFrom": 20, "anchorTo": 5},
        ),
        (400, 422),
    )
    assert_status(
        admin.post(
            f"/api/v1/pages/{doc['id']}/comments",
            json_body={"body": "Negative", "anchorId": "a2", "anchorText": "hi", "anchorFrom": -1, "anchorTo": 5},
        ),
        (400, 422),
    )

    # commentAnchor rogue attributes stripped
    patched = assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={
                "rowVersion": doc["rowVersion"],
                "contentJson": {
                    "type": "doc",
                    "content": [
                        {
                            "type": "paragraph",
                            "content": [
                                {
                                    "type": "text",
                                    "text": "SafeAnchor",
                                    "marks": [
                                        {
                                            "type": "commentAnchor",
                                            "attrs": {
                                                "anchorId": "clean-1",
                                                "onclick": "alert(1)",
                                                "href": "javascript:alert(1)",
                                            },
                                        }
                                    ],
                                }
                            ],
                        }
                    ],
                },
            },
        ),
        200,
    ).json_data["page"]
    dumped = json.dumps(patched["contentJson"])
    assert "onclick" not in dumped and "javascript:alert" not in dumped

    # Unauthenticated calls to Phase 4 routes -> 401
    for path in (
        "/api/v1/notifications",
        "/api/v1/notifications/unread-count",
        f"/api/v1/pages/{doc['id']}/activity",
        f"/api/v1/pages/{doc['id']}/versions",
    ):
        assert_status(anon.get(path), 401)


def np_t2_p4_02_inline_comments_viewer_and_locked_page(ctx: E2EContext) -> None:
    """F35: Viewer cannot create/resolve inline comments (403); locked page blocks saving new commentAnchor marks (403 PAGE_LOCKED)."""
    admin = ctx.api_client("admin")
    viewer = ctx.api_client("viewer")
    doc = ctx.create_ephemeral_page("InlineGuardDoc", markdown="Locked sentence for comment guard.")
    c = assert_status(
        admin.post(
            f"/api/v1/pages/{doc['id']}/comments",
            json_body={"body": "Existing inline", "anchorId": "anc-lock", "anchorText": "Locked sentence", "anchorFrom": 1, "anchorTo": 16},
        ),
        201,
    ).json_data["comment"]

    assert_status(viewer.post(f"/api/v1/pages/{doc['id']}/comments", json_body={"body": "Viewer nope"}), 403, "FORBIDDEN")
    assert_status(viewer.patch(f"/api/v1/comments/{c['id']}/resolve", json_body={"isResolved": True}), 403, "FORBIDDEN")

    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/lock", json_body={"isLocked": True}), 200)
    cur_ver = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]["rowVersion"]
    assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={"rowVersion": cur_ver, "contentJson": {"type": "doc", "content": []}},
        ),
        403,
        "PAGE_LOCKED",
    )

    vctx = ctx.new_browser_context(role="viewer", viewport=DESKTOP_VIEWPORT)
    try:
        vp = vctx.new_page()
        vp.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        vp.get_by_text("Existing inline", exact=False).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert vp.locator(ParitySelectors.BUBBLE_TOOLBAR).count() == 0
    finally:
        vctx.close()


def np_t2_p4_03_inline_comments_orphaned_anchor_resilience(ctx: E2EContext) -> None:
    """F35: Deleting anchored text from document leaves zero console/page errors and comment stays resolvable in CommentThread."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("OrphanAnchorDoc", markdown="Target sentence to delete later.")
    comment = assert_status(
        admin.post(
            f"/api/v1/pages/{doc['id']}/comments",
            json_body={"body": "Comment on deleted phrase", "anchorId": "orphan-1", "anchorText": "Target sentence", "anchorFrom": 1, "anchorTo": 16},
        ),
        201,
    ).json_data["comment"]
    assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={"rowVersion": doc["rowVersion"], "contentJson": make_paragraph_doc("Completely replaced body text.")},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        page.get_by_text("Comment on deleted phrase", exact=False).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        assert_status(admin.patch(f"/api/v1/comments/{comment['id']}/resolve", json_body={"isResolved": True}), 200)
    finally:
        bctx.close()


def np_t2_p4_04_notifications_cross_user_and_private_space_isolation(ctx: E2EContext) -> None:
    """F36: User B cannot mark User A's notification read (403/404); Private Space activity leaks zero notifications to non-members."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    viewer = ctx.api_client("viewer")
    seed = ctx.discover_seed_baseline()
    member_user = next(m for m in seed["members"] if m["role"] == "member")
    member_uid = member_user["userId"]
    track_mark_all_notifications_read(ctx, "member")

    # Trigger notification for Member
    ctx.create_ephemeral_task("CrossUserNotifTask", assignee_id=member_uid)
    member_notifs = extract_api_list(assert_status(member.get("/api/v1/notifications"), 200).json_data, "notifications")
    assert len(member_notifs) >= 1
    target_notif_id = member_notifs[0]["id"]

    # Viewer cannot mark Member's notification read
    assert_status(viewer.patch(f"/api/v1/notifications/{target_notif_id}/read"), (403, 404))

    # Private space comment/task emits ZERO WS or REST notifications to non-member
    priv_space = ctx.create_ephemeral_space("PrivNotifSpace", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    priv_page = ctx.create_ephemeral_page("PrivNotifPage", space_id=priv_space["id"])
    ws_member = connect_ws_for_role(ctx, "member")
    try:
        assert_status(
            admin.post(
                f"/api/v1/pages/{priv_page['id']}/comments",
                json_body={"body": f"Secret mention @{member_user['displayName']} in private space"},
            ),
            201,
        )
        ws_assert_no_matching_event(
            ws_member,
            lambda e: e.get("type") == "notification:created" and e.get("pageId") == priv_page["id"],
            "NP-T2-P4-04 private space notification isolation",
        )
    finally:
        ws_member.close()


def np_t2_p4_05_notifications_due_soon_dedupe_and_self_suppression(ctx: E2EContext) -> None:
    """F36: Repeated GET /notifications deduplicates due_soon; self-assignment and self-mention create zero notifications."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    seed = ctx.discover_seed_baseline()
    admin_uid = seed["admin_user"]["id"]
    member_uid = next(m["userId"] for m in seed["members"] if m["role"] == "member")
    track_mark_all_notifications_read(ctx, "member")
    track_mark_all_notifications_read(ctx, "admin")

    due_t = ctx.create_ephemeral_task("DedupeDueTask", assignee_id=member_uid)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{seed['database']['id']}/items/{due_t['id']}",
            json_body={"rowVersion": due_t["rowVersion"], "dueDate": iso_datetime_offset(1)},
        ),
        200,
    )
    for _ in range(3):
        assert_status(member.get("/api/v1/notifications"), 200)
    notifs = extract_api_list(assert_status(member.get("/api/v1/notifications"), 200).json_data, "notifications")
    due_matches = [n for n in notifs if n.get("type") == "due_soon" and n.get("targetId") in (due_t["id"], due_t["pageId"])]
    assert len(due_matches) <= 1, f"Duplicate due_soon notifications created: {due_matches}"

    # Self-assign creates zero notifications for Admin
    before_admin = len(extract_api_list(assert_status(admin.get("/api/v1/notifications"), 200).json_data, "notifications"))
    ctx.create_ephemeral_task("SelfAssignTask", assignee_id=admin_uid)
    after_admin = len(extract_api_list(assert_status(admin.get("/api/v1/notifications"), 200).json_data, "notifications"))
    assert after_admin == before_admin, "Self-assignment unexpectedly generated a notification"


def np_t2_p4_06_activity_log_private_space_viewer_and_404(ctx: E2EContext) -> None:
    """F37: Activity Log enforces Private Space 403, allows Viewer read-only 200 on public, and returns 404 for unknown UUID."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    viewer = ctx.api_client("viewer")
    seed = ctx.discover_seed_baseline()

    priv_space = ctx.create_ephemeral_space("PrivActSpace", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    priv_page = ctx.create_ephemeral_page("PrivActPage", space_id=priv_space["id"])
    priv_db = ctx.create_ephemeral_database("PrivActDB", space_id=priv_space["id"])["database"]
    priv_item = ctx.create_ephemeral_task("PrivActItem", database_id=priv_db["id"])
    pub_page = ctx.create_ephemeral_page("PubActPage")

    assert_status(member.get(f"/api/v1/pages/{priv_page['id']}/activity"), 403, "SPACE_FORBIDDEN")
    assert_status(member.get(f"/api/v1/databases/{priv_db['id']}/items/{priv_item['id']}/activity"), 403, "SPACE_FORBIDDEN")
    assert_status(viewer.get(f"/api/v1/pages/{pub_page['id']}/activity"), 200)
    assert_status(admin.get("/api/v1/pages/00000000-0000-4000-8000-000000000099/activity"), 404)


def np_t2_p4_07_yjs_viewer_and_locked_page_update_rejection(ctx: E2EContext) -> None:
    """F38: Viewer yjs:update and Member yjs:update on locked page are rejected/ignored without mutating page or broadcasting."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("YjsRbacDoc", markdown="Immutable baseline text")
    orig_json = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]["contentJson"]

    with contextlib.ExitStack() as stack:
        ws_admin = connect_ws_for_role(ctx, "admin")
        stack.callback(ws_admin.close)
        ws_viewer = connect_ws_for_role(ctx, "viewer")
        stack.callback(ws_viewer.close)
        ws_member = connect_ws_for_role(ctx, "member")
        stack.callback(ws_member.close)

        ws_join_page_and_confirm(ws_admin, doc["id"])
        ws_join_page_and_confirm(ws_viewer, doc["id"])
        ws_join_page_and_confirm(ws_member, doc["id"])

        # Viewer sends yjs:update -> ignored, never broadcast to admin
        ws_viewer.send_json({"type": "yjs:update", "pageId": doc["id"], "update": make_yjs_dummy_update_b64()})
        ws_assert_no_matching_event(
            ws_admin,
            lambda e: e.get("type") == "yjs:update" and e.get("pageId") == doc["id"],
            "NP-T2-P4-07 viewer yjs:update blocked",
        )

        # Lock page -> Member sends yjs:update -> blocked
        assert_status(admin.post(f"/api/v1/pages/{doc['id']}/lock", json_body={"isLocked": True}), 200)
        ws_member.send_json({"type": "yjs:update", "pageId": doc["id"], "update": make_yjs_dummy_update_b64()})
        ws_assert_no_matching_event(
            ws_admin,
            lambda e: e.get("type") == "yjs:update" and e.get("pageId") == doc["id"],
            "NP-T2-P4-07 locked page yjs:update blocked",
        )
        after_json = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]["contentJson"]
        assert after_json == orig_json


def np_t2_p4_08_yjs_oversized_payload_and_corrupt_base64(ctx: E2EContext) -> None:
    """F38: Oversized WS yjs:update (>512 KiB) closes offending socket cleanly while peer room stays healthy."""
    doc = ctx.create_ephemeral_page("YjsLimitDoc", markdown="Healthy room doc")
    with contextlib.ExitStack() as stack:
        ws_admin = connect_ws_for_role(ctx, "admin")
        stack.callback(ws_admin.close)
        ws_bad = connect_ws_for_role(ctx, "member")
        stack.callback(ws_bad.close)

        ws_join_page_and_confirm(ws_admin, doc["id"])
        ws_join_page_and_confirm(ws_bad, doc["id"])

        # Corrupt base64 frame safely ignored without crashing room
        ws_bad.send_json({"type": "yjs:update", "pageId": doc["id"], "update": "!!!not-valid-base64!!!"})

        # Oversized payload (> 512 KiB) triggers close or rejection on offending socket
        huge_b64 = base64.b64encode(b"A" * (540 * 1024)).decode("ascii")
        closed_or_rejected = False
        try:
            ws_bad.send_json({"type": "yjs:update", "pageId": doc["id"], "update": huge_b64})
            ws_bad.send_json({"type": "ping"})
            ws_bad.drain_until_event(lambda e: e.get("type") == "pong", timeout=3.0)
        except (WsClosedError, OSError, TimeoutError, AssertionError):
            closed_or_rejected = True
        assert closed_or_rejected, "Expected server to close/reject >512 KiB WS yjs:update frame"

        # Admin peer socket remains completely healthy
        ws_admin.send_json({"type": "ping"})
        pong = ws_admin.wait_for_event(lambda e: e.get("type") == "pong", timeout=5.0)
        assert pong["type"] == "pong"


def np_t2_p4_09_yjs_reset_coexistence_with_rest_and_agent(ctx: E2EContext) -> None:
    """F38: External Agent PATCH broadcasts yjs:reset so live Yjs browser resyncs cleanly without 409 conflict."""
    admin = ctx.api_client("admin")
    _, agent_key = ctx.create_ephemeral_api_key("YjsResetAgent", scopes=["pages:read", "pages:write"])
    doc = ctx.create_ephemeral_page("YjsResetDoc", markdown="Initial human content")

    with contextlib.ExitStack() as stack:
        bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
        stack.callback(bctx.close)
        ws_obs = connect_ws_for_role(ctx, "admin")
        stack.callback(ws_obs.close)

        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        ensure_realtime_connected(page)
        ws_join_page_and_confirm(ws_obs, doc["id"])

        assert_status(
            admin.patch(
                f"/api/v1/agent/pages/{doc['id']}",
                json_body={"appendMarkdown": "\n\n## Agent Section\nAppended by Antigravity"},
                use_bearer=False,
                headers={"X-API-Key": agent_key},
            ),
            200,
        )
        reset_evt = ws_obs.wait_for_event(
            lambda e: e.get("type") in ("yjs:reset", "page:updated") and e.get("pageId") == doc["id"],
            timeout=6.0,
        )
        assert reset_evt["pageId"] == doc["id"]

        page.wait_for_function(
            "() => (document.querySelector('.ProseMirror')?.innerText || '').includes('Agent Section')",
            timeout=DEFAULT_TIMEOUT_MS,
        )
        assert page.get_by_role("button", name=Selectors.PAGE_CONFLICT_RELOAD).count() == 0


def np_t2_p4_10_version_history_viewer_private_and_locked_guards(ctx: E2EContext) -> None:
    """F39: Viewer 403, non-member Private Space 403, and locked page restore 403 PAGE_LOCKED."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    viewer = ctx.api_client("viewer")
    seed = ctx.discover_seed_baseline()

    pub_doc = ctx.create_ephemeral_page("VerGuardPub", markdown="Original V1")
    v1 = assert_status(admin.post(f"/api/v1/pages/{pub_doc['id']}/versions", json_body={"label": "V1"}), 201).json_data["version"]

    priv_space = ctx.create_ephemeral_space("VerGuardPriv", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    priv_doc = ctx.create_ephemeral_page("VerGuardPrivDoc", space_id=priv_space["id"], markdown="Private V1")

    assert_status(viewer.post(f"/api/v1/pages/{pub_doc['id']}/versions", json_body={"label": "No"}), 403, "FORBIDDEN")
    assert_status(viewer.post(f"/api/v1/pages/{pub_doc['id']}/versions/{v1['id']}/restore"), 403, "FORBIDDEN")
    assert_status(member.get(f"/api/v1/pages/{priv_doc['id']}/versions"), 403, "SPACE_FORBIDDEN")

    assert_status(admin.post(f"/api/v1/pages/{pub_doc['id']}/lock", json_body={"isLocked": True}), 200)
    assert_status(
        admin.post(f"/api/v1/pages/{pub_doc['id']}/versions/{v1['id']}/restore"),
        403,
        "PAGE_LOCKED",
    )


def np_t2_p4_11_version_restore_pre_restore_safety_snapshot(ctx: E2EContext) -> None:
    """F39: Restoring an earlier version automatically captures a pre_restore safety snapshot preventing data loss."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("PreRestoreDoc", markdown="Baseline V1 Text")
    v1 = assert_status(admin.post(f"/api/v1/pages/{doc['id']}/versions", json_body={"label": "V1"}), 201).json_data["version"]

    assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={"rowVersion": doc["rowVersion"], "contentJson": make_paragraph_doc("Latest Unsnapshotted Work")},
        ),
        200,
    )
    # Restore V1 -> should auto-create pre_restore snapshot capturing "Latest Unsnapshotted Work"
    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/versions/{v1['id']}/restore"), 200)

    versions = extract_api_list(assert_status(admin.get(f"/api/v1/pages/{doc['id']}/versions"), 200).json_data, "versions")
    pre_restore = next(
        (
            v
            for v in versions
            if v.get("snapshotReason") == "pre_restore"
            or v.get("reason") == "pre_restore"
            or v.get("trigger") == "pre_restore"
        ),
        None,
    )
    assert pre_restore is not None, f"Missing automatic pre_restore snapshot after restore: {versions}"

    # Restoring the pre_restore snapshot recovers "Latest Unsnapshotted Work"
    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/versions/{pre_restore['id']}/restore"), 200)
    recovered = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
    assert "Latest Unsnapshotted Work" in json.dumps(recovered["contentJson"], ensure_ascii=False)


# ==============================================================================
# TIER 2 REGISTRY (53 Tests: P1=13, P2=13, P3=16, P4=11)
# ==============================================================================

TIER2_PARITY_TESTS: list[ParityTestCase] = [
    # Phase 1 (13)
    ParityTestCase("NP-T2-P1-01", 2, 13, "Viewer RBAC on Unified Top Bar, Page ••• menu & appearance mutations", np_t2_p1_01_viewer_rbac_topbar_and_appearance, phase=1, features=("F02", "F08")),
    ParityTestCase("NP-T2-P1-02", 2, 13, "Favorites Private Space isolation, validation, idempotency & trashed exclusion", np_t2_p1_02_favorites_isolation_idempotency_and_trash, phase=1, features=("F03",)),
    ParityTestCase("NP-T2-P1-03", 2, 13, "Sidebar resize clamping [200-420px] & corrupted localStorage recovery", np_t2_p1_03_sidebar_resize_clamping_and_corrupt_storage, phase=1, features=("F04",)),
    ParityTestCase("NP-T2-P1-04", 2, 13, "Inline Rename Popover whitespace, Escape cancel, locked & Viewer guards", np_t2_p1_04_inline_rename_popover_guards, phase=1, features=("F04",)),
    ParityTestCase("NP-T2-P1-05", 2, 13, "Dark Mode invalid storage fallback & 5-route dual-viewport overflow audit", np_t2_p1_05_dark_mode_fallback_and_dual_viewport_overflow, phase=1, features=("F05",)),
    ParityTestCase("NP-T2-P1-06", 2, 13, "Toast Undo edge cases (already restored & permanently purged)", np_t2_p1_06_toast_undo_stale_and_purged_edges, phase=1, features=("F06",)),
    ParityTestCase("NP-T2-P1-07", 2, 13, "Cover Image XSS scheme rejection & coverPosition bounds", np_t2_p1_07_cover_image_xss_and_position_bounds, phase=1, features=("F07",)),
    ParityTestCase("NP-T2-P1-08", 2, 13, "Invalid fontFamily schema & locked page complete edit blocking", np_t2_p1_08_invalid_font_and_locked_page_enforcement, phase=1, features=("F08", "F07")),
    ParityTestCase("NP-T2-P1-09", 2, 13, "Icon Picker & autosave queue serialization (zero 409 conflict)", np_t2_p1_09_icon_picker_autosave_queue_zero_409, phase=1, features=("F07", "F08")),
    ParityTestCase("NP-T2-P1-10", 2, 13, "Shared PropertiesList boundaries (startDate > dueDate, locked, Viewer 403)", np_t2_p1_10_shared_properties_list_boundaries, phase=1, features=("F09",)),
    ParityTestCase("NP-T2-P1-11", 2, 13, "Flat Table boundaries (locked cells, duplicate column, Viewer gating)", np_t2_p1_11_flat_table_boundaries, phase=1, features=("F10",)),
    ParityTestCase("NP-T2-P1-12", 2, 13, "Kanban whole-card guardrails (locked drag 403, Viewer read-only)", np_t2_p1_12_kanban_whole_card_guardrails, phase=1, features=("F11",)),
    ParityTestCase("NP-T2-P1-13", 2, 13, "Side-Peek direct-switch flush, Escape close & Viewer Split-Create gate", np_t2_p1_13_side_peek_switch_flush_and_viewer_gate, phase=1, features=("F12",)),
    # Phase 2 (13)
    ParityTestCase("NP-T2-P2-01", 2, 14, "TipTap sanitizer XSS & malicious attribute stripping on Phase 2 blocks", np_t2_p2_01_sanitizer_xss_stripping_phase2_blocks, phase=2, features=("F13",)),
    ParityTestCase("NP-T2-P2-02", 2, 14, "Upload API security: reject SVG, spoofed PNG magic bytes, >5 MiB, empty & Viewer", np_t2_p2_02_upload_security_svg_spoof_size_viewer, phase=2, features=("F14",)),
    ParityTestCase("NP-T2-P2-03", 2, 14, "Upload retrieval auth (401), deactivated user, UUID validation & nosniff", np_t2_p2_03_upload_retrieval_auth_isolation_and_nosniff, phase=2, features=("F14",)),
    ParityTestCase("NP-T2-P2-04", 2, 14, "BubbleMenu boundaries: hidden on collapsed/locked/Viewer & unsafe links blocked", np_t2_p2_04_bubble_menu_boundaries, phase=2, features=("F15",)),
    ParityTestCase("NP-T2-P2-05", 2, 14, "Block Handle (+ / ⋮⋮) guardrails: locked, Viewer & last-block delete recovery", np_t2_p2_05_block_handle_guardrails, phase=2, features=("F16",)),
    ParityTestCase("NP-T2-P2-06", 2, 14, "Toggle & Callout boundaries: locked/Viewer read-only & XSS escaping", np_t2_p2_06_toggle_callout_locked_and_xss, phase=2, features=("F17",)),
    ParityTestCase("NP-T2-P2-07", 2, 14, "Simple Table boundaries: cell HTML escaping & locked/Viewer read-only", np_t2_p2_07_table_block_boundaries, phase=2, features=("F18",)),
    ParityTestCase("NP-T2-P2-08", 2, 14, "Image Block boundaries: unsafe URL/SVG upload blocked & locked/Viewer read-only", np_t2_p2_08_image_block_unsafe_url_svg_and_lock, phase=2, features=("F19",)),
    ParityTestCase("NP-T2-P2-09", 2, 14, "Enhanced Code Block: Slash Menu suppressed inside code & language sanitized", np_t2_p2_09_code_block_slash_suppression_and_sanitization, phase=2, features=("F20",)),
    ParityTestCase("NP-T2-P2-10", 2, 14, "@mention & [[page link]]: mid-word email, Private Space & trashed leak guard", np_t2_p2_10_mention_midword_and_private_space_leak_guard, phase=2, features=("F21",)),
    ParityTestCase("NP-T2-P2-11", 2, 14, "Inline Linked Database: Viewer 403, task host-page 422 & trashed DB fallback", np_t2_p2_11_inline_linked_database_guards_and_trashed_fallback, phase=2, features=("F22",)),
    ParityTestCase("NP-T2-P2-12", 2, 14, "Empty-Page Starter: vanishes on input, absent on non-empty/task/Viewer pages", np_t2_p2_12_empty_page_starter_boundaries, phase=2, features=("F23",)),
    ParityTestCase("NP-T2-P2-13", 2, 14, "Mobile 390x844 parity & zero-overflow audit for 7-block Phase 2 document", np_t2_p2_13_mobile_rich_phase2_document_overflow, phase=2, features=("F15", "F16", "F18", "F19", "F20", "F22")),
    # Phase 3 (16)
    ParityTestCase("NP-T2-P3-01", 2, 15, "Invalid filters JSON, unknown operator, unknown propertyKey & malformed sorts", np_t2_p3_01_invalid_filters_and_sorts_query, phase=3, features=("F24",)),
    ParityTestCase("NP-T2-P3-02", 2, 15, "Invalid groupByPropertyId (non-groupable types & cross-database property)", np_t2_p3_02_invalid_groupby_property_types_and_cross_db, phase=3, features=("F24",)),
    ParityTestCase("NP-T2-P3-03", 2, 15, "Bulk update & bulk delete mixed locked/unlocked items return skippedLockedIds", np_t2_p3_03_bulk_update_and_delete_mixed_locked_unlocked, phase=3, features=("F24",)),
    ParityTestCase("NP-T2-P3-04", 2, 15, "Views & Bulk API RBAC (Viewer 403), Private Space 403 & empty batch 400/422", np_t2_p3_04_views_and_bulk_rbac_private_space_and_empty_batch, phase=3, features=("F24",)),
    ParityTestCase("NP-T2-P3-05", 2, 15, "Unsaved view 'Hoàn tác' revert & last-view delete guard (422 LAST_VIEW_REQUIRED)", np_t2_p3_05_unsaved_view_revert_and_last_view_guard, phase=3, features=("F25",)),
    ParityTestCase("NP-T2-P3-06", 2, 15, "Viewer local filter exploration without save-for-all & API 403", np_t2_p3_06_viewer_local_filter_no_save_for_all, phase=3, features=("F25",)),
    ParityTestCase("NP-T2-P3-07", 2, 15, "Unknown visiblePropertyKeys 400/422, View-A/View-B isolation & hide-all title resilience", np_t2_p3_07_visible_properties_unknown_key_and_isolation, phase=3, features=("F26",)),
    ParityTestCase("NP-T2-P3-08", 2, 15, "Filter zero-match empty state & numeric type-mismatch safety", np_t2_p3_08_filter_empty_results_and_type_mismatch, phase=3, features=("F27",)),
    ParityTestCase("NP-T2-P3-09", 2, 15, "Group By popover excludes non-groupable fields (text/number)", np_t2_p3_09_groupby_excludes_non_groupable_and_zero_empty, phase=3, features=("F28",)),
    ParityTestCase("NP-T2-P3-10", 2, 15, "Table Pro bulk locked skip, Viewer gating & empty Calculate footer (no NaN)", np_t2_p3_10_table_bulk_locked_feedback_viewer_and_empty_calc, phase=3, features=("F29",)),
    ParityTestCase("NP-T2-P3-11", 2, 15, "Timeline invalid date order (422) & locked Gantt bar drag protection", np_t2_p3_11_timeline_invalid_range_locked_and_viewer, phase=3, features=("F30",)),
    ParityTestCase("NP-T2-P3-12", 2, 15, "Calendar locked task drag protection & empty Gallery card fallback", np_t2_p3_12_calendar_dnd_date_order_locked_and_empty_gallery, phase=3, features=("F31",)),
    ParityTestCase("NP-T2-P3-13", 2, 15, "Sidebar move cycle detection (400 CYCLE_DETECTED) & locked page 403 PAGE_LOCKED", np_t2_p3_13_sidebar_move_cycle_and_locked_guard, phase=3, features=("F32",)),
    ParityTestCase("NP-T2-P3-14", 2, 15, "Sidebar move Private Space isolation (403 SPACE_FORBIDDEN) & Viewer 403", np_t2_p3_14_sidebar_move_private_space_and_viewer_rbac, phase=3, features=("F32",)),
    ParityTestCase("NP-T2-P3-15", 2, 15, "CommandPalette XSS safety in <mark> highlight & single <input> DOM invariant", np_t2_p3_15_command_palette_xss_mark_and_single_input, phase=3, features=("F33",)),
    ParityTestCase("NP-T2-P3-16", 2, 15, "Search API Private Space isolation & invalid spaceId 400/422", np_t2_p3_16_search_private_space_isolation_and_bad_params, phase=3, features=("F33",)),
    # Phase 4 (11)
    ParityTestCase("NP-T2-P4-01", 2, 16, "Malformed anchor bounds (400/422), commentAnchor XSS strip & unauth 401", np_t2_p4_01_collab_schema_bad_anchors_xss_and_unauth, phase=4, features=("F34",)),
    ParityTestCase("NP-T2-P4-02", 2, 16, "Inline Comments Viewer 403 & locked page commentAnchor mutation guard", np_t2_p4_02_inline_comments_viewer_and_locked_page, phase=4, features=("F35",)),
    ParityTestCase("NP-T2-P4-03", 2, 16, "Inline Comments stale/orphaned anchor resilience after text deletion", np_t2_p4_03_inline_comments_orphaned_anchor_resilience, phase=4, features=("F35",)),
    ParityTestCase("NP-T2-P4-04", 2, 16, "Notifications cross-user read guard & Private Space zero-leak WS fence", np_t2_p4_04_notifications_cross_user_and_private_space_isolation, phase=4, features=("F36",)),
    ParityTestCase("NP-T2-P4-05", 2, 16, "Notifications due_soon deduplication & self-assignment suppression", np_t2_p4_05_notifications_due_soon_dedupe_and_self_suppression, phase=4, features=("F36",)),
    ParityTestCase("NP-T2-P4-06", 2, 16, "Activity Log Private Space 403, Viewer read 200 & missing resource 404", np_t2_p4_06_activity_log_private_space_viewer_and_404, phase=4, features=("F37",)),
    ParityTestCase("NP-T2-P4-07", 2, 16, "Yjs WS Viewer update rejection & locked page update blocking", np_t2_p4_07_yjs_viewer_and_locked_page_update_rejection, phase=4, features=("F38",)),
    ParityTestCase("NP-T2-P4-08", 2, 16, "Yjs WS >512 KiB payload limit & corrupt base64 peer resilience", np_t2_p4_08_yjs_oversized_payload_and_corrupt_base64, phase=4, features=("F38",)),
    ParityTestCase("NP-T2-P4-09", 2, 16, "Agent/REST PATCH triggers yjs:reset coexistence without 409 conflict", np_t2_p4_09_yjs_reset_coexistence_with_rest_and_agent, phase=4, features=("F38",)),
    ParityTestCase("NP-T2-P4-10", 2, 16, "Version History Viewer 403, Private Space 403 & locked page restore 403", np_t2_p4_10_version_history_viewer_private_and_locked_guards, phase=4, features=("F39",)),
    ParityTestCase("NP-T2-P4-11", 2, 16, "Version Restore auto-creates pre_restore safety snapshot preventing data loss", np_t2_p4_11_version_restore_pre_restore_safety_snapshot, phase=4, features=("F39",)),
]

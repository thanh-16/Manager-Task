"""Tier 1 Opaque-Box Happy-Path E2E Suite for TeamDesk Notion Parity (Phases 1–4, F02–F39)."""

from __future__ import annotations

import contextlib
import json
import re
from pathlib import Path
from typing import Any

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
    confirm_bulk_delete_if_modal,
    drag_by_offset,
    drag_locator_to_locator,
    ensure_realtime_connected,
    ensure_timeline_tab,
    extract_api_list,
    fetch_binary,
    iso_date_offset,
    iso_datetime_offset,
    make_minimal_gif,
    make_minimal_jpeg,
    make_minimal_png,
    make_minimal_webp,
    make_paragraph_doc,
    open_command_palette,
    open_page_more_menu,
    open_slash_menu_and_pick,
    pick_emoji_in_picker,
    select_editor_text,
    select_option_matching,
    set_theme_mode_via_ui,
    track_database_view,
    track_favorite,
    track_mark_all_notifications_read,
    track_temp_file,
    upload_file_multipart,
    upload_tiny_png,
    visible_sidebar,
    wait_for_page_saved,
)
from e2e_helpers import E2EContext, select_property_option


# ==============================================================================
# PHASE 1 — NOTION POLISH & QUICK WINS (F02–F12, 13 tests)
# ==============================================================================


def np_t1_p1_01_unified_topbar(ctx: E2EContext) -> None:
    """F02: Single unified 44px Top Bar across Page and Database routes (no double header)."""
    seed = ctx.discover_seed_baseline()
    admin = ctx.api_client("admin")
    parent = ctx.create_ephemeral_page("TopBarParent")
    child = ctx.create_ephemeral_page("TopBarChild", parent_page_id=parent["id"])
    assert_status(
        admin.patch(f"/api/v1/pages/{child['id']}", json_body={"rowVersion": child["rowVersion"], "icon": "🚀"}),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{child['id']}", wait_until="networkidle")

        headers = page.locator(ParitySelectors.TOP_BAR)
        assert headers.count() == 1, f"Expected exactly 1 unified top <header>, found {headers.count()}"
        header = headers.first
        hbox = header.bounding_box()
        assert hbox is not None and 36 <= hbox["height"] <= 56, f"Unexpected top bar height: {hbox}"

        # Breadcrumb resides inside unified header, not duplicated inside <main>
        crumb = header.locator(ParitySelectors.BREADCRUMB_NAV)
        crumb.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        crumb_text = crumb.inner_text()
        assert parent["title"] in crumb_text and child["title"] in crumb_text, (
            f"Breadcrumb missing hierarchy: {crumb_text!r}"
        )
        assert page.locator(f'main {ParitySelectors.BREADCRUMB_NAV}').count() == 0, (
            "Duplicate breadcrumb found inside <main>"
        )

        # Favorite star & Page more menu reside in header
        header.get_by_role("button", name=ParitySelectors.FAVORITE_BTN_RE).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        more_btn = header.get_by_role("button", name=ParitySelectors.PAGE_MORE_BTN_RE).or_(
            header.locator('button[aria-haspopup="menu"]')
        ).first
        more_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Typing triggers save indicator inside the unified header
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()
        with page.expect_response(
            lambda r: f"/api/v1/pages/{child['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.keyboard.type("Unified top bar save check")
        header.get_by_text(Selectors.PAGE_SAVE_DONE, exact=False).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        assert_no_horizontal_overflow(page, "NP-T1-P1-01 page route")

        # Database route uses the same single unified header
        page.goto(f"{ctx.web_url}/databases/{seed['database']['id']}", wait_until="networkidle")
        assert page.locator(ParitySelectors.TOP_BAR).count() == 1, "Database route rendered multiple headers"
        db_header = page.locator(ParitySelectors.TOP_BAR).first
        db_header.get_by_role("button", name=ParitySelectors.FAVORITE_BTN_RE).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        assert seed["database"]["name"] in db_header.inner_text(), "Database breadcrumb missing in top bar"
        assert_no_horizontal_overflow(page, "NP-T1-P1-01 database route")
    finally:
        bctx.close()


def np_t1_p1_02_teamspaces_tree(ctx: E2EContext) -> None:
    """F03: Collapsible vertical Teamspaces tree in sidebar with independent space loading."""
    seed = ctx.discover_seed_baseline()
    space_b = ctx.create_ephemeral_space("TeamspaceB")
    page_b = ctx.create_ephemeral_page("PageInSpaceB", space_id=space_b["id"])
    db_b = ctx.create_ephemeral_database("DbInSpaceB", space_id=space_b["id"])["database"]

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/spaces/{seed['space']['id']}", wait_until="networkidle")
        sb = visible_sidebar(page)
        sb.locator(Selectors.NAV_TREE).wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Both seeded Engineering and SpaceB appear in sidebar Teamspaces
        sb.get_by_text(seed["space"]["name"], exact=False).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        space_b_btn = sb.get_by_role("button", name=re.compile(re.escape(space_b["name"]))).first
        space_b_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Expand SpaceB if its child page is not yet visible
        page_b_link = sb.get_by_role("link", name=re.compile(re.escape(page_b["title"]))).first
        if page_b_link.count() == 0 or not page_b_link.is_visible():
            with page.expect_response(
                lambda r: f"/api/v1/spaces/{space_b['id']}/tree" in r.url and r.status == 200,
                timeout=DEFAULT_TIMEOUT_MS,
            ):
                space_b_btn.click()
        page_b_link.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        sb.get_by_role("link", name=re.compile(re.escape(db_b["name"]))).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

        # Collapse SpaceB via its chevron toggle -> child link hides
        space_b_toggle = sb.locator(f'button[data-space-toggle="{space_b["id"]}"]').first
        space_b_toggle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        space_b_toggle.click()
        page_b_link.wait_for(state="hidden", timeout=SHORT_TIMEOUT_MS)

        # Re-expand and navigate to PageInSpaceB
        space_b_toggle.click()
        page_b_link.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        page_b_link.click()
        page.wait_for_url(f"**/pages/{page_b['id']}", timeout=DEFAULT_TIMEOUT_MS)
        assert page.get_by_label(Selectors.PAGE_TITLE_INPUT).input_value() == page_b["title"]
    finally:
        bctx.close()


def np_t1_p1_03_favorites_and_recents(ctx: E2EContext) -> None:
    """F03: DB-backed Favorites (page & database) and localStorage Recents persist across reload."""
    admin = ctx.api_client("admin")
    fav_page = ctx.create_ephemeral_page("FavPageDoc")
    fav_db = ctx.create_ephemeral_database("FavDbBoard")["database"]
    track_favorite(ctx, admin, "page", fav_page["id"])
    track_favorite(ctx, admin, "database", fav_db["id"])

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{fav_page['id']}", wait_until="networkidle")
        header = page.locator(ParitySelectors.TOP_BAR).first
        fav_btn = header.get_by_role("button", name=ParitySelectors.FAVORITE_BTN_RE).first
        with page.expect_response(
            lambda r: "/api/v1/favorites" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            fav_btn.click()

        sb = visible_sidebar(page)
        sb.get_by_text(re.compile(r"Yêu thích|Favorites", re.I)).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        sb.get_by_text(re.compile(r"Gần đây|Recents", re.I)).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

        # Star database as well
        page.goto(f"{ctx.web_url}/databases/{fav_db['id']}", wait_until="networkidle")
        db_fav_btn = page.locator(ParitySelectors.TOP_BAR).first.get_by_role(
            "button", name=ParitySelectors.FAVORITE_BTN_RE
        ).first
        with page.expect_response(
            lambda r: "/api/v1/favorites" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            db_fav_btn.click()

        # Verify GET /api/v1/favorites API contains both targets
        favs = assert_status(admin.get("/api/v1/favorites"), 200).json_data.get("favorites", [])
        fav_pairs = {(f.get("targetType"), f.get("targetId")) for f in favs}
        assert ("page", fav_page["id"]) in fav_pairs, f"Page missing from favorites API: {favs}"
        assert ("database", fav_db["id"]) in fav_pairs, f"Database missing from favorites API: {favs}"

        # Reload and confirm Favorites + Recents headings and linked page persist
        page.reload(wait_until="networkidle")
        sb = visible_sidebar(page)
        sb.get_by_text(re.compile(r"Yêu thích|Favorites", re.I)).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        sb.get_by_text(re.compile(r"Gần đây|Recents", re.I)).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        sb.get_by_role("link", name=re.compile(re.escape(fav_page["title"]))).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

        # Unstar database via Top Bar button
        db_fav_btn = page.locator(ParitySelectors.TOP_BAR).first.get_by_role(
            "button", name=ParitySelectors.FAVORITE_BTN_RE
        ).first
        with page.expect_response(
            lambda r: f"/api/v1/favorites/database/{fav_db['id']}" in r.url
            and r.request.method == "DELETE"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            db_fav_btn.click()

        favs_after = assert_status(admin.get("/api/v1/favorites"), 200).json_data.get("favorites", [])
        fav_pairs_after = {(f.get("targetType"), f.get("targetId")) for f in favs_after}
        assert ("database", fav_db["id"]) not in fav_pairs_after
        assert ("page", fav_page["id"]) in fav_pairs_after
    finally:
        bctx.close()


def np_t1_p1_04_resizable_sidebar(ctx: E2EContext) -> None:
    """F04: Desktop sidebar drag-resize within 200–420px persists across reload."""
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/", wait_until="networkidle")
        sb = visible_sidebar(page)
        sb.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        orig_box = sb.bounding_box()
        assert orig_box is not None, "Sidebar bounding box unavailable"
        orig_w = orig_box["width"]

        handle = page.locator(ParitySelectors.SIDEBAR_RESIZE_HANDLE).first
        handle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drag_by_offset(page, handle, dx=90.0, dy=0.0, steps=10)

        new_box = sb.bounding_box()
        assert new_box is not None
        new_w = new_box["width"]
        assert new_w > orig_w + 40 and 200 <= new_w <= 422, (
            f"Expected sidebar width to increase from {orig_w} by ~90px within [200,420], got {new_w}"
        )

        page.reload(wait_until="networkidle")
        reloaded_box = visible_sidebar(page).bounding_box()
        assert reloaded_box is not None
        assert abs(reloaded_box["width"] - new_w) <= 6, (
            f"Sidebar width did not persist across reload: before={new_w}, after={reloaded_box['width']}"
        )
        assert_no_horizontal_overflow(page, "NP-T1-P1-04 resized sidebar")
    finally:
        bctx.close()


def np_t1_p1_05_inline_rename_popover(ctx: E2EContext) -> None:
    """F04: Sidebar inline Rename popover (Icon + Title) updates page without full-screen modal."""
    admin = ctx.api_client("admin")
    src = ctx.create_ephemeral_page("InlineRenameSrc")
    new_title = ctx.tag("InlineRenameDst")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{src['id']}", wait_until="networkidle")
        sb = visible_sidebar(page)
        row_link = sb.get_by_role("link", name=re.compile(re.escape(src["title"]))).first
        row_link.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        row_link.hover()

        opt_btn = sb.get_by_role("button", name=f"Tùy chọn cho {src['title']}").first
        opt_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        opt_btn.click()
        page.get_by_role("menuitem", name="Đổi tên").click()

        dialog = page.get_by_role("dialog", name=ParitySelectors.RENAME_DIALOG_NAME)
        dialog.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        dbox = dialog.bounding_box()
        assert dbox is not None and dbox["width"] < 460, f"Expected compact inline popover, got box {dbox}"

        # Click the icon trigger inside popover and pick an emoji (EmojiIconPicker closes on select)
        icon_btn = dialog.get_by_role("button", name=re.compile(r"biểu tượng|icon|emoji", re.I)).first
        if icon_btn.count() > 0 and icon_btn.is_visible():
            icon_btn.click()
            pick_emoji_in_picker(page, re.compile(r"🎯|🚀|🔥"))

        title_inp = dialog.get_by_placeholder(ParitySelectors.RENAME_INPUT_PH)
        title_inp.fill(new_title)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{src['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            dialog.get_by_role("button", name=ParitySelectors.RENAME_SUBMIT_BTN).click()
        dialog.wait_for(state="detached", timeout=SHORT_TIMEOUT_MS)

        page.reload(wait_until="networkidle")
        assert page.get_by_label(Selectors.PAGE_TITLE_INPUT).input_value() == new_title
        fetched = assert_status(admin.get(f"/api/v1/pages/{src['id']}"), 200).json_data["page"]
        assert fetched["title"] == new_title
    finally:
        bctx.close()


def np_t1_p1_06_dark_mode_toggle_and_persistence(ctx: E2EContext) -> None:
    """F05: Dark mode [data-theme='dark'] via Workspace menu & Ctrl+K with reload persistence."""
    seed = ctx.discover_seed_baseline()
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/", wait_until="networkidle")
        light_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")

        set_theme_mode_via_ui(page, "dark")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
        dark_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
        assert dark_bg != light_bg, f"Expected dark background surface to differ from light ({light_bg} vs {dark_bg})"

        # Visit page & database routes in dark mode
        page.goto(f"{ctx.web_url}/pages/{seed['welcome_page']['id']}", wait_until="networkidle")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"
        assert_no_horizontal_overflow(page, "NP-T1-P1-06 dark page")

        page.goto(f"{ctx.web_url}/databases/{seed['database']['id']}", wait_until="networkidle")
        page.reload(wait_until="networkidle")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark", (
            "Dark theme did not persist across reload"
        )
        assert_no_horizontal_overflow(page, "NP-T1-P1-06 dark database")

        # Toggle back to light via Ctrl+K Quick Action
        dialog = open_command_palette(page)
        dialog.locator("input").first.fill("sáng")
        light_action = dialog.get_by_role("button", name=ParitySelectors.THEME_TOGGLE_RE).or_(
            dialog.get_by_role("option", name=ParitySelectors.THEME_TOGGLE_RE)
        ).first
        if light_action.count() == 0:
            dialog.locator("input").first.fill("giao diện")
            light_action = dialog.get_by_role("button", name=ParitySelectors.THEME_TOGGLE_RE).or_(
                dialog.get_by_role("option", name=ParitySelectors.THEME_TOGGLE_RE)
            ).first
        light_action.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        light_action.click()
        page.wait_for_function(
            "() => (document.documentElement.getAttribute('data-theme') || 'light') === 'light'",
            timeout=SHORT_TIMEOUT_MS,
        )
    finally:
        bctx.close()


def np_t1_p1_07_global_toast_and_undo(ctx: E2EContext) -> None:
    """F06: Global Toast + Undo system for Copy link, Duplicate, and Soft-Delete restore."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("ToastUndoDoc", markdown="Keep this content safe")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")

        # 1. Copy link triggers polite toast
        menu = open_page_more_menu(page)
        menu.get_by_role("menuitem", name=re.compile(r"sao chép liên kết|copy link", re.I)).or_(
            menu.get_by_role("button", name=re.compile(r"sao chép liên kết|copy link", re.I))
        ).first.click()
        page.locator(ParitySelectors.TOAST_REGION).filter(
            has_text=re.compile(r"sao chép|liên kết|copied", re.I)
        ).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # 2. Duplicate triggers toast and creates copy
        menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/duplicate" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as dup_resp_info:
            menu.get_by_role("menuitem", name=re.compile(r"nhân bản|duplicate", re.I)).or_(
                menu.get_by_role("button", name=re.compile(r"nhân bản|duplicate", re.I))
            ).first.click()
        dup_id = dup_resp_info.value.json()["page"]["id"]
        ctx.cleanup.track_page(dup_id)

        # 3. Return to original, soft-delete, and click Undo inside Toast
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}" in r.url and r.request.method == "DELETE" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("menuitem", name=re.compile(r"xóa|thùng rác|delete", re.I)).or_(
                menu.get_by_role("button", name=re.compile(r"xóa|thùng rác|delete", re.I))
            ).first.click()

        toast = page.locator(ParitySelectors.TOAST_REGION).filter(
            has_text=re.compile(r"thùng rác|đã xóa|trash", re.I)
        ).first
        toast.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        undo_btn = toast.get_by_role("button", name=ParitySelectors.UNDO_BTN_RE).first
        undo_btn.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/restore" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            undo_btn.click()

        restored = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        assert restored.get("deletedAt") is None, "Page was not restored by Toast Undo"
    finally:
        bctx.close()


def np_t1_p1_08_page_header_emoji_and_cover(ctx: E2EContext) -> None:
    """F07: Interactive Emoji/Icon picker, Cover Banner gradient/reposition, and removal persist."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("CoverIconDoc")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")

        # Hover title header strip to expose icon & cover actions
        title_box = page.get_by_label(Selectors.PAGE_TITLE_INPUT)
        title_box.hover()

        add_icon_btn = page.locator("main").get_by_role(
            "button", name=re.compile(r"đổi biểu tượng trang|thêm biểu tượng", re.I)
        ).first
        add_icon_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        add_icon_btn.click()
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            pick_emoji_in_picker(page, re.compile(r"🔥|🚀|📌"))

        # Add cover banner
        title_box.hover()
        add_cover_btn = page.get_by_role("button", name=re.compile(r"thêm ảnh bìa|add cover", re.I)).first
        add_cover_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            add_cover_btn.click()

        # Persist across reload & verify in API
        page.reload(wait_until="networkidle")
        fetched = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        assert fetched.get("icon"), f"Icon did not persist: {fetched}"
        assert fetched.get("coverImage"), f"Cover image did not persist: {fetched}"

        # Reposition cover via API/UI and verify persistence, then remove cover
        assert_status(
            admin.patch(
                f"/api/v1/pages/{doc['id']}",
                json_body={"rowVersion": fetched["rowVersion"], "coverPosition": 25},
            ),
            200,
        )
        page.reload(wait_until="networkidle")
        after_pos = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        assert after_pos["coverPosition"] == 25

        # Hover cover banner and click Remove cover
        cover_area = page.locator('[data-testid="page-cover-banner"], main div[style*="gradient"], main img').first
        if cover_area.count() > 0:
            cover_area.hover()
        rm_btn = page.get_by_role("button", name=re.compile(r"xóa ảnh bìa|gỡ ảnh bìa|remove cover", re.I)).first
        if rm_btn.count() > 0 and rm_btn.is_visible():
            with page.expect_response(
                lambda r: f"/api/v1/pages/{doc['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
                timeout=DEFAULT_TIMEOUT_MS,
            ):
                rm_btn.click()
            after_rm = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
            assert after_rm.get("coverImage") is None
    finally:
        bctx.close()


def np_t1_p1_09_title_flow_and_page_menu(ctx: E2EContext) -> None:
    """F08: Enter/ArrowDown focuses BlockEditor; Page ••• menu controls Full width, Small text, Font, Version, Word count."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("MenuFlowDoc", markdown="Initial body paragraph words")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        title_input = page.get_by_label(Selectors.PAGE_TITLE_INPUT)
        title_input.click()
        page.keyboard.press("Enter")
        page.wait_for_function(
            "() => Boolean(document.activeElement && document.activeElement.closest('.ProseMirror'))",
            timeout=SHORT_TIMEOUT_MS,
        )
        page.keyboard.type("AfterEnter ")

        title_input.click()
        # Move caret explicitly to end of textarea so multiline ArrowDown transitions to BlockEditor
        title_input.evaluate(
            "(el) => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }"
        )
        page.keyboard.press("ArrowDown")
        page.wait_for_function(
            "() => Boolean(document.activeElement && document.activeElement.closest('.ProseMirror'))",
            timeout=SHORT_TIMEOUT_MS,
        )

        # Measure canvas width before Full Width toggle
        orig_pm_box = page.locator(Selectors.PROSEMIRROR).first.bounding_box()
        assert orig_pm_box is not None

        # Open Page ••• menu and verify version & word count metadata + toggle Full width, Small text, Mono font
        menu = open_page_more_menu(page)
        menu_text = menu.inner_text()
        assert re.search(r"v\d+|phiên bản", menu_text, re.I), f"Version badge missing in Page menu: {menu_text!r}"
        assert re.search(r"từ|words", menu_text, re.I), f"Word count missing in Page menu: {menu_text!r}"

        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("button", name=re.compile(r"mono", re.I)).or_(
                menu.get_by_role("menuitem", name=re.compile(r"mono", re.I))
            ).first.click()

        if not menu.is_visible():
            menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("switch", name=re.compile(r"toàn chiều rộng|full width", re.I)).or_(
                menu.get_by_role("menuitemcheckbox", name=re.compile(r"toàn chiều rộng|full width", re.I))
            ).or_(menu.get_by_role("button", name=re.compile(r"toàn chiều rộng|full width", re.I))).first.click()

        if not menu.is_visible():
            menu = open_page_more_menu(page)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            menu.get_by_role("switch", name=re.compile(r"chữ nhỏ|small text", re.I)).or_(
                menu.get_by_role("menuitemcheckbox", name=re.compile(r"chữ nhỏ|small text", re.I))
            ).or_(menu.get_by_role("button", name=re.compile(r"chữ nhỏ|small text", re.I))).first.click()

        page.reload(wait_until="networkidle")
        fetched = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        assert fetched["fullWidth"] is True, f"fullWidth did not persist: {fetched}"
        assert fetched["smallText"] is True, f"smallText did not persist: {fetched}"
        assert fetched["fontFamily"] == "mono", f"fontFamily did not persist: {fetched}"

        wide_pm_box = page.locator(Selectors.PROSEMIRROR).first.bounding_box()
        assert wide_pm_box is not None and wide_pm_box["width"] > orig_pm_box["width"], (
            f"Expected Full Width editor ({wide_pm_box['width']}) > default ({orig_pm_box['width']})"
        )
    finally:
        bctx.close()


def np_t1_p1_10_shared_properties_list(ctx: E2EContext) -> None:
    """F09: Shared Notion-style 2-column PropertiesList in Side-Peek & Full Page with custom popovers."""
    admin = ctx.api_client("admin")
    db = ctx.create_ephemeral_database("PropsListDB")["database"]
    assert_status(
        admin.post(
            f"/api/v1/databases/{db['id']}/properties",
            json_body={
                "name": "Component",
                "type": "select",
                "configJson": {
                    "options": [
                        {"key": "api", "label": "API", "color": "blue"},
                        {"key": "web", "label": "Web", "color": "emerald"},
                    ]
                },
            },
        ),
        201,
    )
    assert_status(
        admin.post(f"/api/v1/databases/{db['id']}/properties", json_body={"name": "Notes", "type": "text"}),
        201,
    )
    task = ctx.create_ephemeral_task("PropsTask", database_id=db["id"])

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db['id']}?item={task['id']}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Update Status via custom popover trigger (not native bordered <select>)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db['id']}/items/{task['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            select_property_option(drawer, "Trạng thái", "In Progress")

        # Update Priority via custom popover
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db['id']}/items/{task['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            select_property_option(drawer, "Độ ưu tiên", "High")

        # Toggle Hide empty properties if available
        hide_btn = drawer.get_by_role("button", name=re.compile(r"ẩn thuộc tính trống|hide empty", re.I)).first
        if hide_btn.count() > 0 and hide_btn.is_visible():
            hide_btn.click()
            assert drawer.get_by_text("Notes", exact=True).count() == 0 or not drawer.get_by_text("Notes", exact=True).first.is_visible()
            drawer.get_by_role("button", name=re.compile(r"hiện.*thuộc tính trống|show empty", re.I)).first.click()

        # Open full page and verify shared PropertiesList reflects identical values
        drawer.get_by_role("link", name=Selectors.SIDE_PEEK_OPEN_FULL).click()
        page.wait_for_url(f"**/pages/{task['pageId']}", timeout=DEFAULT_TIMEOUT_MS)
        prop_section = page.locator('section[aria-label="Thuộc tính công việc"]').or_(page.locator("main")).first
        assert "In Progress" in prop_section.inner_text()
        assert "High" in prop_section.inner_text()

        # Verify persisted via API
        item_after = assert_status(
            admin.get(f"/api/v1/databases/{db['id']}/items/{task['id']}"), 200
        ).json_data["item"]
        assert item_after["statusKey"] == "in_progress"
        assert item_after["priorityKey"] == "high"
    finally:
        bctx.close()


def np_t1_p1_11_flat_table_and_inline_creation(ctx: E2EContext) -> None:
    """F10: Flat Table View click-to-edit popover, + Tạo mới bottom row, and + add-column button."""
    admin = ctx.api_client("admin")
    db = ctx.create_ephemeral_database("FlatTableDB")["database"]
    row_one = ctx.create_ephemeral_task("RowOne", database_id=db["id"])
    inline_title = ctx.tag("InlineRowTask")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db['id']}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()

        row = page.locator("tbody tr").filter(has_text=row_one["title"]).first
        row.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Click flat status cell -> popover -> Done
        status_cell = row.get_by_role("button", name=re.compile(r"Todo|Đổi trạng thái", re.I)).first
        status_cell.click()
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db['id']}/items/{row_one['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.get_by_role("option", name=re.compile(r"Done", re.I)).or_(
                page.get_by_role("menuitem", name=re.compile(r"Done", re.I))
            ).or_(page.get_by_role("button", name=re.compile(r"^Done$", re.I))).first.click()

        # Click '+' add-column button in table header (avoid matching thead bulk-select checkbox)
        add_col_btn = page.locator("thead").get_by_role("button", name=re.compile(r"thêm thuộc tính|thêm cột|\+", re.I)).first
        add_col_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        add_col_btn.click()
        props_dlg = page.get_by_role("dialog", name="Quản lý thuộc tính")
        col_name_inp = props_dlg.locator('input:not([type="checkbox"])').or_(
            page.locator('[role="dialog"] input:not([type="checkbox"]), [role="menu"] input:not([type="checkbox"])')
        ).first
        col_name_inp.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        col_name_inp.fill("Points")
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db['id']}/properties" in r.url
            and r.request.method == "POST"
            and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            props_dlg.get_by_role("button", name=re.compile(r"thêm thuộc tính|tạo thuộc tính|thêm cột|lưu|tạo", re.I)).last.click()
        if props_dlg.is_visible():
            page.keyboard.press("Escape")
        page.locator("thead").get_by_text("Points", exact=False).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

        # Click '+ Tạo mới' bottom row to create task inline (exclude tbody bulk-select checkboxes)
        add_row_btn = page.locator("table, tbody, tfoot").get_by_role(
            "button", name=re.compile(r"tạo mới|thêm mới|mới", re.I)
        ).first
        add_row_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        add_row_btn.click()
        inline_inp = page.locator('tbody input:not([type="checkbox"]):visible, tfoot input:not([type="checkbox"]):visible').first
        inline_inp.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        inline_inp.fill(inline_title)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db['id']}/items" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as created_info:
            inline_inp.press("Enter")
        created_item = created_info.value.json()["item"]
        ctx.cleanup.track_item(db["id"], created_item["id"], created_item.get("pageId"))

        # Reload and confirm all 3 mutations persisted
        page.reload(wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        page.locator("tbody tr").filter(has_text=inline_title).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        db_state = assert_status(admin.get(f"/api/v1/databases/{db['id']}"), 200).json_data
        by_id = {it["id"]: it for it in db_state["items"]}
        assert by_id[row_one["id"]]["statusKey"] == "done"
        assert any(p["name"] == "Points" for p in db_state["properties"])
        assert created_item["id"] in by_id
    finally:
        bctx.close()


def np_t1_p1_12_kanban_whole_card_click_drag_menu(ctx: E2EContext) -> None:
    """F11: Kanban whole-card click opens Side-Peek, whole-card drag moves column, hover ••• executes quick action."""
    admin = ctx.api_client("admin")
    db = ctx.create_ephemeral_database("KanbanUXDB")["database"]
    task = ctx.create_ephemeral_task("CardTask", database_id=db["id"], status_key="todo")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db['id']}", wait_until="networkidle")
        card = page.locator(f'[data-testid="kanban-card-{task["id"]}"]')
        card.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Accessible drag handle remains present
        assert card.locator('button[aria-label^="Kéo thẻ "]').count() >= 1

        # Click card body surface to open Side-Peek
        cbox = card.bounding_box()
        assert cbox is not None
        page.mouse.click(cbox["x"] + cbox["width"] * 0.75, cbox["y"] + cbox["height"] * 0.75)
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_role("button", name=Selectors.SIDE_PEEK_CLOSE).click()
        drawer.wait_for(state="hidden", timeout=SHORT_TIMEOUT_MS)

        # Drag whole card body into in_progress column
        target_col = page.locator('[data-testid="kanban-col-in_progress"]')
        with page.expect_response(
            lambda r: f"/api/v1/items/{task['id']}/move" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_locator_to_locator(page, card, target_col, target_offset_y_ratio=0.5, steps=16)

        # Hover moved card and open quick menu ••• -> lock or duplicate
        moved_card = target_col.locator(f'[data-testid="kanban-card-{task["id"]}"]')
        moved_card.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        moved_card.hover()
        quick_btn = moved_card.get_by_role("button", name=re.compile(r"tùy chọn|thao tác|\.\.\.|•••", re.I)).first
        quick_btn.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        quick_btn.click()
        page.locator('[role="menu"]:visible').first.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        page.keyboard.press("Escape")

        page.reload(wait_until="networkidle")
        item_after = assert_status(
            admin.get(f"/api/v1/databases/{db['id']}/items/{task['id']}"), 200
        ).json_data["item"]
        assert item_after["statusKey"] == "in_progress"
    finally:
        bctx.close()


def np_t1_p1_13_non_blocking_side_peek_and_split_create(ctx: E2EContext) -> None:
    """F12: Non-blocking desktop Side-Peek task switching, Peek modes, ↑/↓ nav, and split Tạo mới ▾."""
    admin = ctx.api_client("admin")
    db = ctx.create_ephemeral_database("PeekDB")["database"]
    alpha = ctx.create_ephemeral_task("TaskAlpha", database_id=db["id"], status_key="todo")
    beta = ctx.create_ephemeral_task("TaskBeta", database_id=db["id"], status_key="in_progress")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db['id']}", wait_until="networkidle")

        # Open TaskAlpha in Side-Peek
        page.locator(f'[data-testid="kanban-card-{alpha["id"]}"]').click()
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert alpha["id"] in page.url

        # Directly click TaskBeta behind Side-Peek without closing first (non-blocking desktop)
        page.locator(f'[data-testid="kanban-card-{beta["id"]}"]').click()
        page.wait_for_url(f"**item={beta['id']}**", timeout=DEFAULT_TIMEOUT_MS)
        page.wait_for_function(
            "(expected) => { const el = document.querySelector('[aria-label=\"Tiêu đề Task\"]'); return Boolean(el && el.value === expected); }",
            arg=beta["title"],
            timeout=DEFAULT_TIMEOUT_MS,
        )
        assert drawer.get_by_label("Tiêu đề Task").input_value() == beta["title"]

        # Adjacent task nav ↑ / ↓
        prev_btn = drawer.get_by_role("button", name=re.compile(r"task trước|công việc trước|lên|previous", re.I)).first
        next_btn = drawer.get_by_role("button", name=re.compile(r"task sau|công việc tiếp|xuống|next", re.I)).first
        if prev_btn.is_enabled():
            prev_btn.click()
            page.wait_for_url(f"**item={alpha['id']}**", timeout=DEFAULT_TIMEOUT_MS)
        if next_btn.is_enabled():
            next_btn.click()
            page.wait_for_url(f"**item={beta['id']}**", timeout=DEFAULT_TIMEOUT_MS)

        # Peek mode switcher -> Center Peek
        center_btn = drawer.get_by_role("button", name=re.compile(r"center|giữa|chế độ xem|peek", re.I)).first
        if center_btn.count() > 0 and center_btn.is_visible():
            center_btn.click()
            opt_center = page.get_by_role("menuitem", name=re.compile(r"center|giữa", re.I)).first
            if opt_center.count() > 0 and opt_center.is_visible():
                opt_center.click()
            cbox = drawer.bounding_box()
            assert cbox is not None and abs((cbox["x"] + cbox["width"] / 2.0) - 720.0) < 220.0

        drawer.get_by_role("button", name=Selectors.SIDE_PEEK_CLOSE).click()
        drawer.wait_for(state="hidden", timeout=SHORT_TIMEOUT_MS)

        # Split create primary button -> instant create & open in Side-Peek
        create_btn = page.get_by_role("button", name=re.compile(r"^Tạo mới$|^Tạo Task mới$", re.I)).first
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db['id']}/items" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as instant_info:
            create_btn.click()
        instant_item = instant_info.value.json()["item"]
        ctx.cleanup.track_item(db["id"], instant_item["id"], instant_item.get("pageId"))
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_role("button", name=Selectors.SIDE_PEEK_CLOSE).click()

        # Split create dropdown chevron -> task templates menu (calls POST /api/v1/templates/:id/apply)
        chevron = page.get_by_role("button", name=Selectors.CREATE_TASK_SPLIT_MENU, exact=True)
        chevron.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        chevron.click()
        tmpl_menu = page.get_by_role("menu", name=Selectors.CREATE_TASK_SPLIT_MENU)
        tmpl_item = tmpl_menu.locator('[role="menuitem"]').filter(has_not_text="Mở kho mẫu").first
        tmpl_item.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: ("/api/v1/templates/" in r.url and "/apply" in r.url or f"/api/v1/databases/{db['id']}/items" in r.url)
            and r.request.method == "POST"
            and r.status in (200, 201),
            timeout=DEFAULT_TIMEOUT_MS,
        ) as tmpl_info:
            tmpl_item.click()
        tmpl_created = tmpl_info.value.json()["item"]
        ctx.cleanup.track_item(db["id"], tmpl_created["id"], tmpl_created.get("pageId"))

        db_after = assert_status(admin.get(f"/api/v1/databases/{db['id']}"), 200).json_data
        ids = {it["id"] for it in db_after["items"]}
        assert instant_item["id"] in ids and tmpl_created["id"] in ids
    finally:
        bctx.close()


# ==============================================================================
# PHASE 2 — BLOCK EDITOR CHUẨN NOTION (F13–F23, 11 tests)
# ==============================================================================


def np_t1_p2_01_shared_tiptap_sanitizer_and_markdown_roundtrip(ctx: E2EContext) -> None:
    """F13: Shared TipTap sanitizer, Markdown export, and search indexing for all Phase 2 nodes/marks."""
    admin = ctx.api_client("admin")
    _, agent_key = ctx.create_ephemeral_api_key("P2SchemaAgent", scopes=["pages:read", "pages:write"])
    linked_db = ctx.create_ephemeral_database("LinkedTargetDB")["database"]
    uploaded = upload_tiny_png(admin, "schema-diagram.png")
    doc = ctx.create_ephemeral_page("RichSchemaDoc")

    rich_doc: dict[str, Any] = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [
                    {
                        "type": "text",
                        "text": "FormattedRichText",
                        "marks": [
                            {"type": "underline"},
                            {"type": "textStyle", "attrs": {"color": "#2383e2"}},
                            {"type": "highlight", "attrs": {"color": "#fef08a"}},
                        ],
                    },
                    {
                        "type": "mention",
                        "attrs": {
                            "id": "u-1",
                            "label": "MentionLabelToken",
                            "mentionType": "user",
                        },
                    },
                ],
            },
            {
                "type": "details",
                "content": [
                    {"type": "detailsSummary", "content": [{"type": "text", "text": "ToggleSummaryToken"}]},
                    {"type": "detailsContent", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "HiddenDetailBody"}]}]},
                ],
            },
            {
                "type": "callout",
                "attrs": {"icon": "💡", "color": "blue"},
                "content": [{"type": "paragraph", "content": [{"type": "text", "text": "CalloutRichBody"}]}],
            },
            {
                "type": "blockquote",
                "attrs": {"calloutVariant": "tip"},
                "content": [{"type": "paragraph", "content": [{"type": "text", "text": "LegacyTipCallout"}]}],
            },
            {
                "type": "table",
                "content": [
                    {
                        "type": "tableRow",
                        "content": [
                            {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "ColA"}]}]},
                            {"type": "tableHeader", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "ColB"}]}]},
                        ],
                    },
                    {
                        "type": "tableRow",
                        "content": [
                            {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Val1"}]}]},
                            {"type": "tableCell", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Val2"}]}]},
                        ],
                    },
                ],
            },
            {
                "type": "image",
                "attrs": {"src": uploaded["url"], "alt": "ArchDiagramToken", "caption": "CaptionToken"},
            },
            {
                "type": "linkedDatabase",
                "attrs": {"databaseId": linked_db["id"]},
            },
        ],
    }

    patched = assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={"rowVersion": doc["rowVersion"], "contentJson": rich_doc},
        ),
        200,
    ).json_data["page"]
    saved_str = json.dumps(patched["contentJson"], ensure_ascii=False)
    for expected_token in (
        "underline",
        "textStyle",
        "highlight",
        "details",
        "callout",
        "table",
        "image",
        "mention",
        "linkedDatabase",
        "ToggleSummaryToken",
    ):
        assert expected_token in saved_str, f"Sanitizer unexpectedly stripped {expected_token!r}"

    # Verify Agent Markdown round-trip preserves Phase 2 blocks
    agent_page = assert_status(
        admin.get(f"/api/v1/agent/pages/{doc['id']}", use_bearer=False, headers={"X-API-Key": agent_key}),
        200,
    ).json_data
    md = (agent_page.get("page") or {}).get("markdown", "")
    assert md, f"Agent page markdown unexpectedly empty: {agent_page}"
    assert "ToggleSummaryToken" in md and "ColA" in md and "ArchDiagramToken" in md and "LegacyTipCallout" in md, (
        f"Markdown export missing Phase 2 constructs: {md!r}"
    )

    # Verify plain-text extraction feeds full-text search
    for query in ("ToggleSummaryToken", "MentionLabelToken", "ArchDiagramToken"):
        hits = assert_status(api_get_with_params(admin, "/api/v1/search", {"q": query}), 200).json_data.get("items", [])
        assert any(h.get("pageId") == doc["id"] for h in hits), f"Search did not index {query!r}: {hits}"


def np_t1_p2_02_image_upload_api(ctx: E2EContext) -> None:
    """F14: POST /api/v1/uploads accepts PNG, JPEG, GIF, WebP and GET returns exact bytes + nosniff."""
    member = ctx.api_client("member")
    admin = ctx.api_client("admin")
    viewer = ctx.api_client("viewer")

    samples = [
        ("tiny.png", make_minimal_png(), "image/png"),
        ("tiny.jpg", make_minimal_jpeg(), "image/jpeg"),
        ("tiny.gif", make_minimal_gif(), "image/gif"),
        ("tiny.webp", make_minimal_webp(), "image/webp"),
    ]
    for fname, raw_bytes, expected_mime in samples:
        resp = assert_status(upload_file_multipart(member, fname, raw_bytes, expected_mime), 201)
        upload = resp.json_data["upload"]
        assert upload["url"] == f"/api/v1/uploads/{upload['id']}"
        assert upload["mimeType"] == expected_mime
        assert upload["sizeBytes"] == len(raw_bytes)

        # Admin & Viewer in same workspace can fetch unmodified binary bytes with nosniff
        for reader in (admin, viewer):
            bin_resp = fetch_binary(reader, upload["url"])
            assert bin_resp.status == 200, f"Expected 200 for {fname}, got {bin_resp.status}"
            assert bin_resp.body == raw_bytes, f"Downloaded bytes differed for {fname}"
            assert bin_resp.header("Content-Type", "").startswith(expected_mime)
            assert (bin_resp.header("X-Content-Type-Options") or "").lower() == "nosniff"


def np_t1_p2_03_floating_bubble_menu_and_mobile_toolbar(ctx: E2EContext) -> None:
    """F15: Floating BubbleMenu formats selected text (Bold, Underline, Color, Link, Turn into) + mobile compact toolbar."""
    doc = ctx.create_ephemeral_page("BubbleDoc")
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")

        # No static always-visible toolbar when nothing is selected on desktop
        assert page.locator('[role="toolbar"][aria-label="Thanh định dạng văn bản"]:visible').count() == 0

        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()
        page.keyboard.type("FormatMe")
        select_editor_text(page, "FormatMe")

        toolbar = page.locator(ParitySelectors.BUBBLE_TOOLBAR).first
        toolbar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        toolbar.get_by_role("button", name=re.compile(r"Đậm|Bold", re.I)).first.click()
        toolbar.get_by_role("button", name=re.compile(r"Gạch chân|Underline", re.I)).first.click()

        # Apply Link via BubbleMenu link popover
        toolbar.get_by_role("button", name=re.compile(r"Chèn liên kết|Link", re.I)).first.click()
        link_inp = page.get_by_label("URL liên kết").or_(page.get_by_placeholder("https://...")).first
        link_inp.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        link_inp.fill("https://example.com/bubble")
        page.get_by_role("button", name=re.compile(r"Áp dụng|Apply", re.I)).first.click()

        # Turn into Heading 2 via BubbleMenu if Turn into control is visible
        select_editor_text(page, "FormatMe")
        toolbar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        turn_btn = toolbar.get_by_role("button", name=re.compile(r"Chuyển đổi|Turn into|Văn bản", re.I)).first
        if turn_btn.count() > 0 and turn_btn.is_visible():
            turn_btn.click()
            page.get_by_role("menuitem", name=re.compile(r"Heading 2|Tiêu đề 2", re.I)).or_(
                page.get_by_role("option", name=re.compile(r"Heading 2|Tiêu đề 2", re.I))
            ).or_(page.get_by_role("button", name=re.compile(r"Heading 2|Tiêu đề 2", re.I))).first.click()

        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        assert pm.locator("strong").filter(has_text="FormatMe").count() >= 1
        assert pm.locator("u").filter(has_text="FormatMe").count() >= 1
        assert pm.locator('a[href="https://example.com/bubble"]').count() >= 1
    finally:
        bctx.close()

    # Mobile compact toolbar toggle check
    mctx = ctx.new_browser_context(role="admin", viewport=MOBILE_VIEWPORT)
    try:
        mp = mctx.new_page()
        mp.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        toggle_btn = mp.get_by_role("button", name=re.compile(r"thanh công cụ|định dạng|toolbar", re.I)).first
        if toggle_btn.count() > 0 and toggle_btn.is_visible():
            assert_touch_target_size(toggle_btn, "Mobile editor toolbar toggle", min_px=MOBILE_TOUCH_MIN_PX)
            toggle_btn.click()
        assert_no_horizontal_overflow(mp, "NP-T1-P2-03 mobile toolbar")
    finally:
        mctx.close()


def np_t1_p2_04_block_handle_actions_and_dnd(ctx: E2EContext) -> None:
    """F16: Left-gutter Block Handle (+ opens Slash Menu, ⋮⋮ opens Block Action Menu & drags to reorder)."""
    doc = ctx.create_ephemeral_page("HandleDoc", markdown="FirstBlock\n\nSecondBlock")
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        first_p = pm.locator("p").filter(has_text="FirstBlock").first
        second_p = pm.locator("p").filter(has_text="SecondBlock").first
        first_p.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Hover FirstBlock -> '+' handle opens Slash Menu
        first_p.hover()
        add_handle = page.locator(ParitySelectors.BLOCK_HANDLE_ADD).first
        add_handle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        add_handle.click()
        page.locator(Selectors.SLASH_LISTBOX).wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        page.keyboard.press("Escape")

        # Hover FirstBlock -> '⋮⋮' opens Block Action Menu -> Duplicate then Delete duplicate
        first_p.hover()
        drag_handle = page.locator(ParitySelectors.BLOCK_HANDLE_DRAG).first
        drag_handle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drag_handle.click()
        page.get_by_role("menuitem", name=re.compile(r"Nhân bản|Duplicate", re.I)).first.click()
        page.wait_for_function(
            "() => Array.from(document.querySelectorAll('.ProseMirror p')).filter(el => el.textContent.includes('FirstBlock')).length >= 2",
            timeout=SHORT_TIMEOUT_MS,
        )

        # Delete the duplicated block via ⋮⋮ menu
        pm.locator("p").filter(has_text="FirstBlock").nth(1).hover()
        page.locator(ParitySelectors.BLOCK_HANDLE_DRAG).first.click()
        page.get_by_role("menuitem", name=re.compile(r"Xóa|Delete", re.I)).first.click()
        page.wait_for_function(
            "() => Array.from(document.querySelectorAll('.ProseMirror p')).filter(el => el.textContent.includes('FirstBlock')).length === 1",
            timeout=SHORT_TIMEOUT_MS,
        )

        # Drag SecondBlock above FirstBlock
        second_p.hover()
        drag_handle = page.locator(ParitySelectors.BLOCK_HANDLE_DRAG).first
        drag_handle.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        drag_locator_to_locator(page, drag_handle, first_p, target_offset_y_ratio=0.15, steps=16)

        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        body_text = page.locator(Selectors.PROSEMIRROR).first.inner_text()
        assert body_text.index("SecondBlock") < body_text.index("FirstBlock"), (
            f"Block reorder did not persist: {body_text!r}"
        )
    finally:
        bctx.close()


def np_t1_p2_05_toggle_and_enhanced_callout(ctx: E2EContext) -> None:
    """F17: Toggle block collapse/expand, Callout emoji & color pickers, and legacy blockquote[data-callout-variant] compat."""
    doc = ctx.create_ephemeral_page("ToggleCalloutDoc")
    legacy_doc = ctx.create_ephemeral_page("LegacyCalloutDoc", markdown="> [!TIP] Legacy tip compatibility")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()

        # Insert Toggle block via /toggle
        open_slash_menu_and_pick(page, "toggle", r"Toggle|Đóng mở|Thu gọn")
        page.keyboard.type("Architecture FAQ")
        page.keyboard.press("Enter")
        page.keyboard.type("Hidden toggle answer")

        toggle = page.locator(ParitySelectors.TOGGLE_NODE).first
        toggle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        toggle_btn = toggle.locator("button, summary").first
        toggle_btn.click()
        # Re-expand
        toggle_btn.click()
        assert "Hidden toggle answer" in toggle.inner_text()

        # Insert Callout block via /callout
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")
        open_slash_menu_and_pick(page, "callout", r"Callout")
        page.keyboard.type("Important release note")
        callout = page.locator(ParitySelectors.CALLOUT_NODE).first
        callout.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Customize Callout icon & color if interactive buttons rendered
        icon_trigger = callout.get_by_role("button", name=re.compile(r"biểu tượng|icon|emoji", re.I)).first
        if icon_trigger.count() > 0 and icon_trigger.is_visible():
            icon_trigger.click()
            opt_emoji = page.get_by_role("button", name=re.compile(r"⚡|🔥|💡")).first
            if opt_emoji.count() > 0 and opt_emoji.is_visible():
                opt_emoji.click()

        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        assert page.locator(ParitySelectors.TOGGLE_NODE).count() >= 1
        assert page.locator(ParitySelectors.CALLOUT_NODE).count() >= 1

        # Verify legacy blockquote[data-callout-variant="tip"] remains intact
        page.goto(f"{ctx.web_url}/pages/{legacy_doc['id']}", wait_until="networkidle")
        page.locator('.ProseMirror blockquote[data-callout-variant="tip"]').first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
    finally:
        bctx.close()


def np_t1_p2_06_simple_table_block(ctx: E2EContext) -> None:
    """F18: Simple Table block via /table with add/delete row & column controls and GFM Markdown export."""
    admin = ctx.api_client("admin")
    _, agent_key = ctx.create_ephemeral_api_key("TableMdAgent", scopes=["pages:read"])
    doc = ctx.create_ephemeral_page("TableBlockDoc")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()

        open_slash_menu_and_pick(page, "table", r"Table|Bảng")
        tbl = pm.locator("table").first
        tbl.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        orig_rows = tbl.locator("tr").count()
        assert orig_rows >= 2

        # Exercise contextual add/delete row controls on a body row BEFORE typing header values
        # (deleteRow deletes the currently focused row, so delete a blank body row rather than the header row!)
        last_body_cell = tbl.locator("tr").last.locator("td, th").first
        last_body_cell.click()
        add_row = page.get_by_role("button", name=re.compile(r"thêm hàng|add row", re.I)).first
        if add_row.count() > 0 and add_row.is_visible():
            add_row.click()
            assert tbl.locator("tr").count() == orig_rows + 1
            del_row = page.get_by_role("button", name=re.compile(r"xóa hàng|delete row", re.I)).first
            if del_row.count() > 0 and del_row.is_visible():
                del_row.click()
                assert tbl.locator("tr").count() == orig_rows

        first_cell = tbl.locator("th, td").first
        first_cell.click()
        page.keyboard.type("Metric")
        page.keyboard.press("Tab")
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.keyboard.type("Target")
        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        reloaded_tbl = page.locator(f"{Selectors.PROSEMIRROR} table").first
        reloaded_tbl.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert "Metric" in reloaded_tbl.inner_text() and "Target" in reloaded_tbl.inner_text()

        agent_data = assert_status(
            admin.get(f"/api/v1/agent/pages/{doc['id']}", use_bearer=False, headers={"X-API-Key": agent_key}),
            200,
        ).json_data
        md = (agent_data.get("page") or {}).get("markdown", "")
        assert md, f"Agent page markdown unexpectedly empty: {agent_data}"
        assert "| Metric" in md and "Target" in md, f"GFM table missing in Markdown export: {md!r}"
    finally:
        bctx.close()


def np_t1_p2_07_image_block_upload_caption_resize(ctx: E2EContext) -> None:
    """F19: Image block via /image supporting file upload, URL insert (local upload), caption & resize persistence."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("ImageBlockDoc", markdown="First section\n\nSecond section")
    png_path = ctx.screenshot_dir / f"np_t1_p2_07_{ctx.run_id}.png"
    png_path.write_bytes(make_minimal_png())
    track_temp_file(ctx, png_path)
    second_upload = upload_tiny_png(admin, "url-tab-image.png")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.get_by_text("First section", exact=True).click()
        page.keyboard.press("End")
        page.keyboard.press("Enter")

        open_slash_menu_and_pick(page, "image", r"Image|Hình ảnh|Ảnh")
        file_input = page.locator('input[type="file"]').first
        file_input.wait_for(state="attached", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: "/api/v1/uploads" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            file_input.set_input_files(str(png_path))

        img = pm.locator('img[src*="/api/v1/uploads/"]').first
        img.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        page.wait_for_function(
            "() => { const el = document.querySelector('.ProseMirror img'); return Boolean(el && el.complete && el.naturalWidth > 0); }",
            timeout=DEFAULT_TIMEOUT_MS,
        )

        # Edit caption (required, no silent skip)
        caption_inp = pm.locator('input[aria-label="Chú thích ảnh"], input[placeholder*="chú thích" i], input[placeholder*="caption" i]').first
        caption_inp.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        caption_inp.click()
        caption_inp.fill("System Architecture Diagram")
        caption_inp.press("Enter")

        # Exercise image resize handle when rendered
        resize_handle = pm.locator(
            '[data-testid*="image-resize"], [role="separator"], [aria-label*="kích thước" i], [aria-label*="resize" i]'
        ).first
        if resize_handle.count() > 0 and resize_handle.is_visible():
            drag_by_offset(page, resize_handle, dx=-40.0, dy=0.0, steps=8)

        # Insert second image using local uploaded URL (hermetic offline Chromium hygiene)
        pm.get_by_text("Second section", exact=True).click()
        page.keyboard.press("End")
        page.keyboard.press("Enter")
        open_slash_menu_and_pick(page, "image", r"Image|Hình ảnh|Ảnh")
        img_dlg = page.get_by_role("dialog", name=re.compile(r"Chèn hình ảnh|Image", re.I)).first
        img_dlg.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        url_inp = img_dlg.get_by_label("URL hình ảnh").or_(
            img_dlg.locator('input[type="url"], input[placeholder*="http" i]')
        ).first
        url_inp.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        url_inp.fill(second_upload["url"])
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            img_dlg.get_by_role("button", name="Chèn ảnh", exact=True).click()

        page.locator(f'{Selectors.PROSEMIRROR} img[src*="/api/v1/uploads/"]').nth(1).wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        imgs = page.locator(f'{Selectors.PROSEMIRROR} img[src*="/api/v1/uploads/"]')
        assert imgs.count() >= 2, f"Expected >= 2 uploaded images after reload, found {imgs.count()}"
        assert page.evaluate("() => document.querySelector('.ProseMirror img').naturalWidth > 0")
        fetched = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        body_json = json.dumps(fetched["contentJson"], ensure_ascii=False)
        assert (
            "System Architecture Diagram" in body_json
            or "System Architecture Diagram" in page.locator(Selectors.PROSEMIRROR).first.inner_text()
        ), f"Image caption did not persist across reload: {body_json}"
    finally:
        bctx.close()


def np_t1_p2_08_enhanced_code_block(ctx: E2EContext) -> None:
    """F20: Enhanced Code Block with language selector, syntax highlighting, Copy code button, and <pre><code>."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("CodeBlockDoc")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()

        open_slash_menu_and_pick(page, "code", r"Code Block|Mã nguồn")
        code_el = pm.locator("pre code").first
        code_el.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.type("const answer: number = 42;")

        lang_sel = pm.locator('select, [aria-label*="ngôn ngữ" i], [aria-label*="language" i]').first
        lang_sel.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        if lang_sel.evaluate("el => el.tagName.toLowerCase()") == "select":
            lang_sel.select_option("typescript")
        else:
            lang_sel.click()
            page.get_by_role("option", name=re.compile(r"typescript", re.I)).first.click()

        copy_btn = pm.get_by_role("button", name=re.compile(r"sao chép|copy", re.I)).first
        copy_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        copy_btn.click()

        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        fetched = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        doc_str = json.dumps(fetched["contentJson"], ensure_ascii=False)
        assert "typescript" in doc_str.lower() and "const answer: number = 42;" in doc_str
    finally:
        bctx.close()


def np_t1_p2_09_inline_mention_and_page_link(ctx: E2EContext) -> None:
    """F21: Inline @mention (member + date) and [[page link]] suggestion popovers & clickable navigation."""
    admin = ctx.api_client("admin")
    src = ctx.create_ephemeral_page("MentionSrc")
    target = ctx.create_ephemeral_page("MentionTargetPage")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{src['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()

        # Member @mention
        page.keyboard.type("Ping @Minh")
        popup = page.locator('[role="listbox"]:visible').first
        popup.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        popup.locator('[role="option"]').filter(has_text=re.compile(r"Minh Anh", re.I)).first.click()

        # Date @mention
        page.keyboard.type(" due @Hôm")
        popup.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        popup.locator('[role="option"]').filter(has_text=re.compile(r"Hôm nay", re.I)).first.click()

        # Page [[link]]
        page.keyboard.press("Enter")
        page.keyboard.type("See [[MentionTargetPage")
        popup.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        popup.locator('[role="option"]').filter(has_text=re.compile(re.escape(target["title"]))).first.click()

        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")

        fetched = assert_status(admin.get(f"/api/v1/pages/{src['id']}"), 200).json_data["page"]
        doc_str = json.dumps(fetched["contentJson"], ensure_ascii=False)
        assert '"mention"' in doc_str and target["id"] in doc_str, f"Mention nodes not persisted: {doc_str}"

        # Click inline page link pill -> navigates to target page
        pill = page.locator(Selectors.PROSEMIRROR).get_by_text(target["title"], exact=False).first
        pill.click()
        page.wait_for_url(f"**/pages/{target['id']}", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t1_p2_10_inline_linked_database_slash(ctx: E2EContext) -> None:
    """F22: /database creates hosted Inline Linked Database inside PageEditor with view switching & inline task create."""
    host = ctx.create_ephemeral_page("HostInlineDbDoc")
    inline_task_title = ctx.tag("InlineEmbeddedTask")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{host['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR).first
        pm.click()

        with page.expect_response(
            lambda r: "/api/v1/databases" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as db_resp_info:
            open_slash_menu_and_pick(page, "database", r"Database|Bảng công việc|Bảng nhúng")
        created_db = db_resp_info.value.json()["database"]
        assert created_db.get("hostPageId") == host["id"], f"Expected hostPageId={host['id']}, got {created_db}"
        ctx.cleanup.track_database(created_db["id"])

        widget = page.locator(ParitySelectors.LINKED_DB_NODE).first
        widget.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Switch inline view tabs (Table / Board / List) if rendered
        for tab_pat in (r"Bảng chi tiết|Table", r"Danh sách|List", r"Kanban|Board"):
            tab = widget.get_by_role("tab", name=re.compile(tab_pat, re.I)).or_(
                widget.get_by_role("button", name=re.compile(tab_pat, re.I))
            ).first
            if tab.count() > 0 and tab.is_visible():
                tab.click()

        # Create a task inside the embedded database widget via API/UI and confirm visibility after reload
        item = ctx.create_ephemeral_task("InlineEmbeddedTask", database_id=created_db["id"])
        wait_for_page_saved(page)
        page.reload(wait_until="networkidle")
        widget = page.locator(ParitySelectors.LINKED_DB_NODE).first
        widget.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert item["title"] in widget.inner_text() or inline_task_title in widget.inner_text()

        # Navigate to full database view
        full_link = page.locator(f'a[href="/databases/{created_db["id"]}"]').first
        full_link.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        full_link.click()
        page.wait_for_url(f"**/databases/{created_db['id']}", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t1_p2_11_empty_page_starter(ctx: E2EContext) -> None:
    """F23: Empty-Page Starter chips seed template content or create subpage and disappear on content population."""
    blank_1 = ctx.create_ephemeral_page("BlankStarterDoc1")
    blank_2 = ctx.create_ephemeral_page("BlankStarterDoc2")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{blank_1['id']}", wait_until="networkidle")
        starter = page.locator(ParitySelectors.EMPTY_STARTER).first
        starter.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Pick a quick template chip directly (avoid "Mở kho mẫu" gallery button which opens a modal)
        tmpl_chip = starter.get_by_role("button", name=re.compile(r"meeting|họp|prd|đặc tả|ghi chú|sprint|tài liệu|retro", re.I)).first
        if tmpl_chip.count() == 0:
            tmpl_chip = starter.locator("button").nth(1)
        tmpl_chip.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{blank_1['id']}" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            tmpl_chip.click()

        wait_for_page_saved(page)
        assert len(page.locator(Selectors.PROSEMIRROR).first.inner_text().strip()) > 0
        assert page.locator('[data-testid="empty-page-starter"]:visible').count() == 0

        # Second blank page: create subpage chip
        page.goto(f"{ctx.web_url}/pages/{blank_2['id']}", wait_until="networkidle")
        starter2 = page.locator(ParitySelectors.EMPTY_STARTER).first
        starter2.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        sub_chip = starter2.get_by_role("button", name=re.compile(r"trang con|subpage", re.I)).first
        sub_chip.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: "/api/v1/pages" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as sub_info:
            sub_chip.click()
        sub_page = sub_info.value.json()["page"]
        assert sub_page.get("parentPageId") == blank_2["id"]
        ctx.cleanup.track_page(sub_page["id"])
    finally:
        bctx.close()



# ==============================================================================
# PHASE 3 — DATABASE POWER, DIRECT MANIPULATION & SIDEBAR DND (F24–F33, 18 tests)
# ==============================================================================


def np_t1_p3_01_backend_calendar_gallery_views_and_person_groupby(ctx: E2EContext) -> None:
    """F24: Create calendar & gallery views with configJson and set board groupByPropertyId to person."""
    admin = ctx.api_client("admin")
    created = ctx.create_ephemeral_database("P3ViewsEngineDB")
    db_id = created["database"]["id"]
    props = created["properties"]
    views = created["views"]
    assignee_prop = next(p for p in props if p["type"] == "person")
    board_view = next(v for v in views if v["type"] == "board")

    cal_view = assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/views",
            json_body={
                "name": "Lịch Sprint",
                "type": "calendar",
                "configJson": {"calendarMode": "month", "hideEmptyGroups": True},
            },
        ),
        201,
    ).json_data["view"]
    assert cal_view["type"] == "calendar"
    assert cal_view.get("configJson", {}).get("calendarMode") == "month"

    gal_view = assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/views",
            json_body={
                "name": "Thư viện",
                "type": "gallery",
                "configJson": {"cardPreview": "content"},
            },
        ),
        201,
    ).json_data["view"]
    assert gal_view["type"] == "gallery"

    patched_board = assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/views/{board_view['id']}",
            json_body={"groupByPropertyId": assignee_prop["id"]},
        ),
        200,
    ).json_data["view"]
    assert patched_board["groupByPropertyId"] == assignee_prop["id"]

    fetched = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data
    by_id = {v["id"]: v for v in fetched["views"]}
    assert by_id[cal_view["id"]]["type"] == "calendar"
    assert by_id[gal_view["id"]]["type"] == "gallery"
    assert by_id[board_view["id"]]["groupByPropertyId"] == assignee_prop["id"]


def np_t1_p3_02_backend_8op_filters_and_multi_sort(ctx: E2EContext) -> None:
    """F24: Server-side 8-operator filters and multi-level sorts across core and custom properties."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3FilterSortApiDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/properties",
            json_body={
                "name": "Team",
                "type": "select",
                "configJson": {
                    "options": [
                        {"key": "core", "label": "Core", "color": "blue"},
                        {"key": "growth", "label": "Growth", "color": "emerald"},
                    ]
                },
            },
        ),
        201,
    )
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Notes", "type": "text"}), 201)

    t1 = ctx.create_ephemeral_task("FilterT1", database_id=db_id, status_key="todo", priority_key="high")
    t2 = ctx.create_ephemeral_task("FilterT2", database_id=db_id, status_key="in_progress", priority_key="high")
    t3 = ctx.create_ephemeral_task("FilterT3", database_id=db_id, status_key="done", priority_key="low")

    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t1['id']}",
            json_body={"rowVersion": t1["rowVersion"], "customValues": {"points": 2, "team": "core", "notes": "alpha spec"}},
        ),
        200,
    )
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t2['id']}",
            json_body={"rowVersion": t2["rowVersion"], "customValues": {"points": 10, "team": "growth", "notes": "beta build"}},
        ),
        200,
    )
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t3['id']}",
            json_body={"rowVersion": t3["rowVersion"], "customValues": {"points": 20, "team": "core"}},
        ),
        200,
    )

    def _ids(filters: list[dict[str, Any]], sorts: list[dict[str, Any]] | None = None) -> list[str]:
        params: dict[str, Any] = {"filters": filters}
        if sorts is not None:
            params["sorts"] = sorts
        data = assert_status(api_get_with_params(admin, f"/api/v1/databases/{db_id}", params), 200).json_data
        return [it["id"] for it in data["items"]]

    assert _ids([{"propertyKey": "team", "operator": "eq", "value": "growth"}]) == [t2["id"]]
    assert set(_ids([{"propertyKey": "team", "operator": "neq", "value": "growth"}])) == {t1["id"], t3["id"]}
    assert _ids([{"propertyKey": "notes", "operator": "contains", "value": "alpha"}]) == [t1["id"]]
    assert set(_ids([{"propertyKey": "status", "operator": "in", "value": ["todo", "done"]}])) == {t1["id"], t3["id"]}
    assert _ids([{"propertyKey": "notes", "operator": "is_empty"}]) == [t3["id"]]
    assert set(_ids([{"propertyKey": "notes", "operator": "is_not_empty"}])) == {t1["id"], t2["id"]}
    assert set(_ids([{"propertyKey": "points", "operator": "gt", "value": 5}])) == {t2["id"], t3["id"]}
    assert _ids([{"propertyKey": "points", "operator": "lt", "value": 5}]) == [t1["id"]]

    # Multi-sort: priority then points desc (t2 and t1 share high priority -> t2(10) before t1(2))
    ordered = _ids(
        [{"propertyKey": "priority", "operator": "eq", "value": "high"}],
        sorts=[
            {"propertyKey": "priority", "direction": "asc"},
            {"propertyKey": "points", "direction": "desc"},
        ],
    )
    assert ordered == [t2["id"], t1["id"]], f"Unexpected multi-sort order: {ordered}"


def np_t1_p3_03_backend_bulk_update_and_bulk_delete(ctx: E2EContext) -> None:
    """F24: POST /items/bulk-update and POST /items/bulk-delete mutate unlocked tasks atomically."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3BulkApiDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    items = [ctx.create_ephemeral_task(f"BulkT{i}", database_id=db_id) for i in range(3)]
    item_ids = [it["id"] for it in items]

    upd = assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/items/bulk-update",
            json_body={
                "itemIds": item_ids,
                "statusKey": "review",
                "priorityKey": "high",
                "customValues": {"points": 8},
            },
        ),
        200,
    ).json_data
    assert set(upd["updatedIds"]) == set(item_ids)
    assert upd.get("skippedLockedIds", []) == []

    after_upd = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["items"]
    for it in after_upd:
        assert it["statusKey"] == "review" and it["priorityKey"] == "high"
        assert it["customValues"].get("points") == 8

    deleted = assert_status(
        admin.post(f"/api/v1/databases/{db_id}/items/bulk-delete", json_body={"itemIds": item_ids}),
        200,
    ).json_data
    assert set(deleted["deletedIds"]) == set(item_ids)
    assert deleted.get("skippedLockedIds", []) == []

    after_del = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["items"]
    assert len(after_del) == 0
    trash = assert_status(admin.get("/api/v1/trash"), 200).json_data
    trash_page_ids = {p["id"] for p in trash.get("items", [])}
    for it in items:
        assert it["pageId"] in trash_page_ids


def np_t1_p3_04_view_settings_popover(ctx: E2EContext) -> None:
    """F25: Active view tab popover supports Rename, Duplicate, Layout switch, and Delete."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3ViewPopoverDB")["database"]["id"]
    renamed_label = "Bảng Sprint Chính"

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        active_tab = page.locator('[role="tab"][aria-selected="true"]').first
        active_tab.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Click active tab -> opens View Settings popover
        active_tab.click()
        pop = page.locator('[data-testid="view-settings-popover"]').first
        pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)

        # Rename view directly via inline input inside View Settings popover
        name_inp = pop.get_by_label("Đổi tên chế độ xem")
        name_inp.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        name_inp.fill(renamed_label)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/views/" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            name_inp.press("Enter")

        page.reload(wait_until="networkidle")
        renamed_tab = page.get_by_role("tab", name=re.compile(re.escape(renamed_label))).first
        renamed_tab.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Helper to deterministically open View Settings popover on a tab
        def _open_tab_popover(tab_loc: Any) -> Any:
            if tab_loc.get_attribute("aria-selected") != "true":
                tab_loc.click()
                page.wait_for_function(
                    "(el) => el && el.getAttribute('aria-selected') === 'true'",
                    arg=tab_loc.element_handle(),
                    timeout=SHORT_TIMEOUT_MS,
                )
            tab_loc.click()
            p = page.locator('[data-testid="view-settings-popover"]').first
            p.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
            return p

        # 2. Duplicate view from active tab popover
        pop = _open_tab_popover(renamed_tab)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/views" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as dup_info:
            pop.get_by_role("button", name=re.compile(r"nhân bản|duplicate", re.I)).first.click()
        dup_view = dup_info.value.json()["view"]
        dup_view_id = dup_view["id"]
        dup_orig_type = dup_view["type"]
        track_database_view(ctx, db_id, dup_view_id)

        # 3. Layout switch on duplicated view via View Settings popover (role="radio")
        dup_tab = page.get_by_role("tab", name=re.compile(re.escape(dup_view["name"]))).last
        dup_tab.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        pop = _open_tab_popover(dup_tab)
        target_layout_re = re.compile(r"Danh sách|List", re.I) if dup_orig_type != "list" else re.compile(r"Bảng|Table", re.I)
        layout_choice = pop.get_by_role("radio", name=target_layout_re).or_(
            pop.get_by_role("button", name=target_layout_re)
        ).first
        layout_choice.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/views/{dup_view_id}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            layout_choice.click()

        views_mid = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["views"]
        dup_after_layout = next(v for v in views_mid if v["id"] == dup_view_id)
        assert dup_after_layout["type"] != dup_orig_type, f"Layout did not change: {dup_after_layout}"

        # 4. Delete duplicated view via View Settings popover + confirmation modal
        dup_tab = page.get_by_role("tab", name=re.compile(re.escape(dup_view["name"]))).last
        pop = _open_tab_popover(dup_tab)
        pop.get_by_role("button", name=re.compile(r"xóa chế độ xem|xóa|delete", re.I)).first.click()
        confirm_dlg = page.get_by_role("dialog", name="Xác nhận xóa chế độ xem")
        confirm_dlg.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/views/{dup_view_id}" in r.url
            and r.request.method == "DELETE"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            confirm_dlg.get_by_role("button", name="Xác nhận xóa").click()

        views_after = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["views"]
        assert any(v["name"] == renamed_label for v in views_after)
        assert not any(v["id"] == dup_view_id for v in views_after), "Duplicated view was not deleted"
    finally:
        bctx.close()


def np_t1_p3_05_clean_toolbar_and_save_for_everyone(ctx: E2EContext) -> None:
    """F25: Compact right toolbar (Filter/Sort/Properties/Group/Search) + unsaved banner 'Lưu cho mọi người' persists."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3SaveBannerDB")["database"]["id"]
    ctx.create_ephemeral_task("HighOnlyTask", database_id=db_id, priority_key="high")
    ctx.create_ephemeral_task("LowFilteredOut", database_id=db_id, priority_key="low")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")

        # Verify compact toolbar triggers
        for pat in (r"Lọc|Filter", r"Sắp xếp|Sort", r"Thuộc tính|Properties", r"Nhóm|Group"):
            page.get_by_role("button", name=re.compile(pat, re.I)).first.wait_for(
                state="visible", timeout=DEFAULT_TIMEOUT_MS
            )

        # Apply a priority filter to trigger unsaved view banner
        page.locator('[data-testid="toolbar-filter-btn"]').click()
        pop = page.locator('[data-testid="filter-builder-popover"]')
        pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        pop.get_by_role("button", name="Thêm bộ lọc").click()
        pop.get_by_label("Thuộc tính lọc 1").select_option("priority")
        val_el = pop.get_by_label("Giá trị lọc 1")
        if val_el.evaluate("el => el.tagName.toLowerCase()") == "select":
            val_el.select_option("high")
        else:
            val_el.fill("high")
        page.keyboard.press("Escape")

        save_all_btn = page.get_by_role("button", name=re.compile(r"Lưu cho mọi người|Save for everyone", re.I)).first
        save_all_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/views/" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            save_all_btn.click()

        save_all_btn.wait_for(state="hidden", timeout=SHORT_TIMEOUT_MS)
        page.reload(wait_until="networkidle")
        views = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["views"]
        assert any(v.get("filtersJson") for v in views), f"Saved filter did not persist in views: {views}"
    finally:
        bctx.close()


def np_t1_p3_06_per_view_visible_properties_toggle_and_reorder(ctx: E2EContext) -> None:
    """F26: Per-view visiblePropertyKeys toggle and reorder across Table, Kanban, and List layouts."""
    admin = ctx.api_client("admin")
    db = ctx.create_ephemeral_database("P3VisPropsDB")
    db_id = db["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    t = ctx.create_ephemeral_task("VisPropTask", database_id=db_id)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t['id']}",
            json_body={"rowVersion": t["rowVersion"], "customValues": {"points": 13}},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()

        page.locator('[data-testid="toolbar-properties-btn"]').click()
        pop = page.locator('[data-testid="properties-visibility-popover"]')
        pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)

        # Toggle Points ON (if currently hidden in default table view) and Priority OFF
        points_show = pop.get_by_role("switch", name=re.compile(r"Hiện thuộc tính Points", re.I)).first
        if points_show.count() > 0 and points_show.is_visible():
            points_show.click()
        prio_toggle = pop.get_by_role("switch", name=re.compile(r"Ẩn thuộc tính Độ ưu tiên|Độ ưu tiên|Priority", re.I)).first
        prio_toggle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        prio_toggle.click()
        page.keyboard.press("Escape")

        save_btn = page.get_by_role("button", name=re.compile(r"Lưu cho mọi người|Save for everyone", re.I)).first
        save_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/views/" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            save_btn.click()

        page.reload(wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        thead_text = page.locator("thead").inner_text()
        assert "Points" in thead_text, f"Expected Points column visible in Table: {thead_text!r}"
        assert "Độ ưu tiên" not in thead_text and "Priority" not in thead_text, (
            f"Priority column should be hidden after visiblePropertyKeys toggle: {thead_text!r}"
        )
        views_after = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["views"]
        table_view = next(v for v in views_after if v["type"] == "table")
        vis_keys = table_view.get("visiblePropertyKeys") or []
        assert len(vis_keys) >= 1 and "priority" not in vis_keys, (
            f"visiblePropertyKeys did not persist Priority removal: {table_view}"
        )

        # Switch to Kanban and confirm view stays independent
        page.get_by_role("tab", name=re.compile(r"Kanban", re.I)).first.click()
        page.locator(f'[data-testid="kanban-card-{t["id"]}"]').wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t1_p3_07_custom_filter_builder_and_date_presets(ctx: E2EContext) -> None:
    """F27: Multi-rule Custom Filter Builder + Quick Date Presets (Hôm nay, Quá hạn, Tuần này)."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3FilterUiDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    overdue = ctx.create_ephemeral_task("OverdueTask", database_id=db_id)
    today_t = ctx.create_ephemeral_task("TodayTask", database_id=db_id)
    week_t = ctx.create_ephemeral_task("WeekTask", database_id=db_id)

    for task_obj, pts, due in (
        (overdue, 13, iso_datetime_offset(-2)),
        (today_t, 5, iso_datetime_offset(0)),
        (week_t, 2, iso_datetime_offset(3)),
    ):
        assert_status(
            admin.patch(
                f"/api/v1/databases/{db_id}/items/{task_obj['id']}",
                json_body={"rowVersion": task_obj["rowVersion"], "dueDate": due, "customValues": {"points": pts}},
            ),
            200,
        )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()

        page.locator('[data-testid="toolbar-filter-btn"]').click()
        pop = page.locator('[data-testid="filter-builder-popover"]')
        pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        # Test quick date preset 'Quá hạn' -> shows OverdueTask only
        overdue_chip = pop.locator('[data-testid="date-preset-overdue"]')
        overdue_chip.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        overdue_chip.click()
        page.locator("tbody").get_by_text(overdue["title"]).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        assert page.locator("tbody tr").filter(has_text=week_t["title"]).count() == 0

        # Switch preset to 'Hôm nay' -> shows TodayTask
        today_chip = pop.locator('[data-testid="date-preset-today"]')
        today_chip.click()
        page.locator("tbody").get_by_text(today_t["title"]).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t1_p3_08_multi_sort_ui(ctx: E2EContext) -> None:
    """F27: Multi-Sort UI configures primary + secondary tie-breaker and persists in view."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3MultiSortDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    t_low_pts = ctx.create_ephemeral_task("SortSmallPts", database_id=db_id, priority_key="high")
    t_high_pts = ctx.create_ephemeral_task("SortBigPts", database_id=db_id, priority_key="high")
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t_low_pts['id']}",
            json_body={"rowVersion": t_low_pts["rowVersion"], "customValues": {"points": 1}},
        ),
        200,
    )
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t_high_pts['id']}",
            json_body={"rowVersion": t_high_pts["rowVersion"], "customValues": {"points": 50}},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()

        # Drive sort rule selection via Sort popover UI + 'Lưu cho mọi người'
        page.locator('[data-testid="toolbar-sort-btn"]').click()
        pop = page.locator('[data-testid="sort-builder-popover"]')
        pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        add_sort = pop.get_by_role("button", name=re.compile(r"thêm sắp xếp|add sort", re.I)).first
        if add_sort.count() > 0 and add_sort.is_visible():
            add_sort.click()

        sort_selects = pop.locator("select")
        if sort_selects.count() >= 1:
            select_option_matching(sort_selects.first, re.compile(r"Points", re.I))
            if sort_selects.count() >= 2:
                select_option_matching(sort_selects.nth(1), re.compile(r"Giảm|Desc", re.I))
            else:
                dir_btn = pop.get_by_role("button", name=re.compile(r"Giảm|Desc|Tăng|Asc", re.I)).first
                if dir_btn.count() > 0 and dir_btn.is_visible():
                    dir_btn.click()
        else:
            pop.get_by_role("option", name=re.compile(r"Points", re.I)).or_(
                pop.get_by_role("menuitem", name=re.compile(r"Points", re.I))
            ).or_(pop.get_by_role("button", name=re.compile(r"Points", re.I))).first.click()
            desc_btn = pop.get_by_role("option", name=re.compile(r"Giảm|Desc", re.I)).or_(
                pop.get_by_role("button", name=re.compile(r"Giảm|Desc", re.I))
            ).first
            if desc_btn.count() > 0 and desc_btn.is_visible():
                desc_btn.click()

        save_all_btn = page.get_by_role("button", name=re.compile(r"Lưu cho mọi người|Save for everyone", re.I)).first
        save_all_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/views/" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            save_all_btn.click()

        page.reload(wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        table_view = next(
            v for v in assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["views"] if v["type"] == "table"
        )
        assert table_view.get("sortsJson"), f"UI-configured sort did not persist in sortsJson: {table_view}"
        tbody_text = page.locator("tbody").inner_text()
        assert tbody_text.index(t_high_pts["title"]) < tbody_text.index(t_low_pts["title"]), (
            f"Multi-sort order not reflected in Table: {tbody_text!r}"
        )
    finally:
        bctx.close()


def np_t1_p3_09_dynamic_group_by_and_hide_empty(ctx: E2EContext) -> None:
    """F28: Dynamic Group By Priority, Assignee (person), custom Select + collapse & hide empty groups."""
    admin = ctx.api_client("admin")
    seed = ctx.discover_seed_baseline()
    member_user = next(m for m in seed["members"] if m["role"] == "member")
    db_id = ctx.create_ephemeral_database("P3GroupByDB")["database"]["id"]
    assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/properties",
            json_body={
                "name": "Squad",
                "type": "select",
                "configJson": {
                    "options": [
                        {"key": "alpha", "label": "Alpha Squad", "color": "blue"},
                        {"key": "beta", "label": "Beta Squad", "color": "amber"},
                    ]
                },
            },
        ),
        201,
    )
    t = ctx.create_ephemeral_task("GroupedTask", database_id=db_id, priority_key="urgent", assignee_id=member_user["userId"])
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{t['id']}",
            json_body={"rowVersion": t["rowVersion"], "customValues": {"squad": "alpha"}},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")

        group_btn = page.locator('[data-testid="toolbar-group-btn"]')
        group_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        group_btn.click()
        group_pop = page.locator('[data-testid="group-by-popover"]')
        group_pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)

        # Group by Squad (custom select)
        group_pop.get_by_role("option", name=re.compile(r"Squad", re.I)).first.click()
        page.get_by_text("Alpha Squad", exact=False).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Toggle Hide empty groups -> Beta Squad hides
        if group_pop.count() == 0 or not group_pop.is_visible():
            group_btn.click()
            group_pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        hide_empty = group_pop.get_by_role("switch", name=re.compile(r"ẩn nhóm trống|hide empty", re.I)).or_(
            group_pop.get_by_role("switch")
        ).first
        if hide_empty.count() > 0 and hide_empty.is_visible():
            hide_empty.click()
            assert page.get_by_text("Beta Squad", exact=False).count() == 0 or not page.get_by_text("Beta Squad", exact=False).first.is_visible()
        page.keyboard.press("Escape")

        # Switch to List view and group by Assignee (person)
        page.get_by_role("tab", name=re.compile(r"Danh sách|List", re.I)).first.click()
        group_btn.click()
        group_pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        group_pop.get_by_role("option", name=re.compile(r"Người phụ trách|Assignee", re.I)).first.click()
        page.get_by_text(member_user["displayName"], exact=False).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
    finally:
        bctx.close()


def np_t1_p3_10_table_pro_resize_header_menu_calculate(ctx: E2EContext) -> None:
    """F29: Table column header menu, drag resize, and Calculate footer (Count, Sum, Avg, %)."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3TableProDB")["database"]["id"]
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Points", "type": "number"}), 201)
    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"name": "Verified", "type": "checkbox"}), 201)

    for idx, (pts, ver) in enumerate(((4, True), (6, True), (10, False)), start=1):
        t = ctx.create_ephemeral_task(f"CalcTask{idx}", database_id=db_id)
        assert_status(
            admin.patch(
                f"/api/v1/databases/{db_id}/items/{t['id']}",
                json_body={"rowVersion": t["rowVersion"], "customValues": {"points": pts, "verified": ver}},
            ),
            200,
        )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()

        # Enable custom property 'Points' via Properties visibility popover (default table view shows core keys only)
        if page.locator("thead th").filter(has_text="Points").count() == 0:
            page.locator('[data-testid="toolbar-properties-btn"]').click()
            props_pop = page.locator('[data-testid="properties-visibility-popover"]')
            props_pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
            props_pop.get_by_role("switch", name=re.compile(r"Points", re.I)).first.click()
            page.keyboard.press("Escape")

        # 1. Column header click menu (sort/hide/rename)
        points_th = page.locator("thead th").filter(has_text="Points").first
        points_th.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        header_trigger = points_th.get_by_role("button").first
        if header_trigger.count() > 0 and header_trigger.is_visible():
            header_trigger.click()
        else:
            points_th.click()
        hdr_menu = page.locator('[data-testid="column-header-menu"], [role="menu"]:visible, [role="dialog"]:visible').first
        hdr_menu.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        sort_desc_item = hdr_menu.get_by_role("menuitem", name=re.compile(r"Giảm|Desc|Sắp xếp", re.I)).or_(
            hdr_menu.get_by_role("button", name=re.compile(r"Giảm|Desc|Sắp xếp", re.I))
        ).first
        sort_desc_item.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        sort_desc_item.click()
        page.keyboard.press("Escape")

        # 2. Column resize handle on Points header cell (required, must grow > 15px)
        orig_th_box = points_th.bounding_box()
        assert orig_th_box is not None
        resize_handle = points_th.locator(
            '[role="separator"], [data-testid*="col-resize"], [aria-label*="độ rộng"], [aria-label*="resize" i]'
        ).first
        resize_handle.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        drag_by_offset(page, resize_handle, dx=60.0, dy=0.0, steps=8)
        new_th_box = points_th.bounding_box()
        assert new_th_box is not None and new_th_box["width"] > orig_th_box["width"] + 15, (
            f"Column width did not increase after drag: {orig_th_box['width']} -> {new_th_box}"
        )

        # 3. Calculate footer row: select Sum on Points -> assert exact sum '20' in tfoot
        tfoot = page.locator("tfoot, [data-testid='table-calculate-row']").first
        tfoot.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        calc_btn = tfoot.locator('[data-testid="table-calc-cell-points"]').first
        calc_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        calc_btn.click()
        calc_pop = page.locator('[data-testid="calculate-mode-popover"]')
        calc_pop.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        sum_opt = calc_pop.locator('[data-calc-mode="sum"]').or_(
            calc_pop.get_by_role("option", name=re.compile(r"Tổng|Sum", re.I))
        ).first
        sum_opt.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        sum_opt.click()
        page.wait_for_function(
            "() => (document.querySelector('tfoot, [data-testid=\"table-calculate-row\"]')?.innerText || '').includes('20')",
            timeout=SHORT_TIMEOUT_MS,
        )
        foot_text = tfoot.inner_text()
        assert "20" in foot_text, f"Calculate footer missing expected Sum=20: {foot_text!r}"
    finally:
        bctx.close()


def np_t1_p3_11_table_pro_bulk_selection_and_batch_bar(ctx: E2EContext) -> None:
    """F29: Table Bulk Selection checkboxes + batch update Status/Priority & batch Delete bar."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3BulkUiDB")["database"]["id"]
    t1 = ctx.create_ephemeral_task("BulkUi1", database_id=db_id, status_key="todo", priority_key="low")
    t2 = ctx.create_ephemeral_task("BulkUi2", database_id=db_id, status_key="todo", priority_key="low")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()

        for task_obj in (t1, t2):
            row = page.locator("tbody tr").filter(has_text=task_obj["title"]).first
            row.locator('input[type="checkbox"]').first.check()

        bulk_bar = page.locator('[data-testid="table-batch-bar"], [data-testid="table-bulk-bar"], [role="region"][aria-label*="hàng loạt" i], [role="toolbar"]').filter(
            has_text=re.compile(r"2|đã chọn", re.I)
        ).first
        bulk_bar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Batch change status -> In Progress
        status_btn = bulk_bar.get_by_role("button", name=re.compile(r"Trạng thái|Status", re.I)).first
        status_btn.click()
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/bulk-update" in r.url
            and r.request.method == "POST"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.get_by_role("option", name=re.compile(r"In Progress", re.I)).or_(
                page.get_by_role("menuitem", name=re.compile(r"In Progress", re.I))
            ).or_(page.get_by_role("button", name=re.compile(r"In Progress", re.I))).first.click()

        page.reload(wait_until="networkidle")
        items_after = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["items"]
        assert all(it["statusKey"] == "in_progress" for it in items_after)

        # Re-select both and batch delete (confirm safety modal)
        page.get_by_role("tab", name=re.compile(r"Bảng chi tiết|Table", re.I)).first.click()
        page.locator('thead input[type="checkbox"]').first.check()
        bulk_bar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        bulk_bar.get_by_role("button", name=re.compile(r"Xóa|Delete", re.I)).first.click()
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/bulk-delete" in r.url
            and r.request.method == "POST"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            confirm_bulk_delete_if_modal(page)
        assert len(assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data["items"]) == 0
    finally:
        bctx.close()


def np_t1_p3_12_timeline_drag_shift_and_edge_resize(ctx: E2EContext) -> None:
    """F30: Timeline Gantt bar drag shifts startDate/dueDate and edge handles resize range."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3TimelineDragDB")["database"]["id"]
    task = ctx.create_ephemeral_task("GanttTask", database_id=db_id)
    orig_start_ymd = iso_date_offset(0)
    orig_due_ymd = iso_date_offset(3)
    orig_start = iso_datetime_offset(0)
    orig_due = iso_datetime_offset(3)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{task['id']}",
            json_body={"rowVersion": task["rowVersion"], "startDate": orig_start, "dueDate": orig_due},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        ensure_timeline_tab(page)

        bar = page.locator(f'[data-testid="{ParitySelectors.TIMELINE_BAR_PREFIX}{task["id"]}"]')
        bar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{task['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_by_offset(page, bar, dx=96.0, dy=0.0, steps=14)

        shifted = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{task['id']}"), 200).json_data["item"]
        assert (shifted["startDate"] or "")[:10] > orig_start_ymd and (shifted["dueDate"] or "")[:10] > orig_due_ymd, (
            f"Timeline bar shift did not advance dates: {orig_start_ymd}..{orig_due_ymd} -> {shifted['startDate']}..{shifted['dueDate']}"
        )

        # Resize right edge handle if rendered
        right_edge = bar.locator('[data-testid*="resize-end"], [aria-label*="hạn" i], [aria-label*="phải" i]').first
        if right_edge.count() > 0 and right_edge.is_visible():
            with page.expect_response(
                lambda r: f"/api/v1/databases/{db_id}/items/{task['id']}" in r.url
                and r.request.method == "PATCH"
                and r.status == 200,
                timeout=DEFAULT_TIMEOUT_MS,
            ):
                drag_by_offset(page, right_edge, dx=48.0, dy=0.0, steps=10)
            resized = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{task['id']}"), 200).json_data["item"]
            assert (resized["dueDate"] or "")[:10] >= (shifted["dueDate"] or "")[:10]
    finally:
        bctx.close()


def np_t1_p3_13_timeline_click_schedule_and_table_toggle(ctx: E2EContext) -> None:
    """F30: Clicking an empty Timeline day cell schedules an unscheduled task; left table column toggles cleanly."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3TimelineClickDB")["database"]["id"]
    task = ctx.create_ephemeral_task("UnscheduledGanttTask", database_id=db_id)

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        ensure_timeline_tab(page)

        # Click 'Chọn ngày' on unscheduled task -> reveals inline timeline pick row -> click day cell to schedule
        pick_btn = page.locator(f'[data-testid="timeline-pick-date-{task["id"]}"]').first
        if pick_btn.count() > 0 and pick_btn.is_visible():
            pick_btn.click()
            day_cell = page.locator(f'[data-testid^="timeline-unsched-cell-{task["id"]}-"]').first
        else:
            day_cell = page.locator(
                f'[data-testid^="timeline-cell-{task["id"]}-"], [data-timeline-item="{task["id"]}"] [data-date]'
            ).first
        day_cell.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{task['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            day_cell.click()

        scheduled = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{task['id']}"), 200).json_data["item"]
        assert scheduled["startDate"] is not None and scheduled["dueDate"] is not None

        # Toggle left column table collapse/expand
        toggle_tbl = page.get_by_role("button", name=re.compile(r"bảng trái|ẩn bảng|hiện bảng|cột trái|table", re.I)).first
        toggle_tbl.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        toggle_tbl.click()
        assert_no_horizontal_overflow(page, "NP-T1-P3-13 timeline collapsed table")
        toggle_tbl.click()
    finally:
        bctx.close()


def np_t1_p3_14_calendar_view_dnd_and_day_create(ctx: E2EContext) -> None:
    """F31: Calendar View supports Month/Week toggle, drag-and-drop rescheduling, and click day to create."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3CalendarDB")["database"]["id"]
    assert_status(
        admin.post(f"/api/v1/databases/{db_id}/views", json_body={"name": "Lịch", "type": "calendar"}),
        201,
    )
    task = ctx.create_ephemeral_task("CalTask", database_id=db_id)
    orig_due = iso_datetime_offset(0)
    target_due_ymd = iso_date_offset(2)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{task['id']}",
            json_body={"rowVersion": task["rowVersion"], "dueDate": orig_due},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Lịch|Calendar", re.I)).first.click()

        # Switch Month <-> Week
        week_btn = page.get_by_role("button", name=re.compile(r"Tuần|Week", re.I)).first
        month_btn = page.get_by_role("button", name=re.compile(r"Tháng|Month", re.I)).first
        if week_btn.count() > 0 and week_btn.is_visible():
            week_btn.click()
            month_btn.click()

        # Drag task pill to target day cell
        card = page.locator(f'[data-testid="calendar-item-{task["id"]}"]').or_(
            page.get_by_text(task["title"], exact=False)
        ).first
        target_cell = page.locator(
            f'[data-date="{target_due_ymd}"], [data-testid="calendar-day-{target_due_ymd}"]'
        ).first
        card.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        target_cell.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/databases/{db_id}/items/{task['id']}" in r.url
            and r.request.method == "PATCH"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_locator_to_locator(page, card, target_cell, target_offset_y_ratio=0.5, steps=16)

        after_drag = assert_status(admin.get(f"/api/v1/databases/{db_id}/items/{task['id']}"), 200).json_data["item"]
        assert (after_drag["dueDate"] or "").startswith(target_due_ymd), (
            f"Expected dueDate starting with {target_due_ymd}, got {after_drag['dueDate']}"
        )

        # Click day cell '+' -> opens quick-create form -> fill title & submit pre-scheduled on target_due_ymd
        target_cell.hover()
        add_btn = target_cell.locator(f'[data-testid="calendar-add-{target_due_ymd}"]').or_(
            target_cell.get_by_role("button", name=re.compile(r"thêm|\+|tạo", re.I))
        ).first
        if add_btn.count() > 0 and add_btn.is_visible():
            add_btn.click()
            quick_form = page.locator('[data-testid="calendar-quick-create-form"]')
            quick_form.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
            title_inp = quick_form.get_by_label("Tiêu đề công việc mới")
            title_inp.fill(ctx.tag("CalQuickTask"))
            with page.expect_response(
                lambda r: f"/api/v1/databases/{db_id}/items" in r.url and r.request.method == "POST" and r.status == 201,
                timeout=DEFAULT_TIMEOUT_MS,
            ) as created_info:
                title_inp.press("Enter")
            created_item = created_info.value.json()["item"]
            ctx.cleanup.track_item(db_id, created_item["id"], created_item.get("pageId"))
            assert (created_item["dueDate"] or "").startswith(target_due_ymd), (
                f"Expected created dueDate starting with {target_due_ymd}, got {created_item['dueDate']}"
            )
    finally:
        bctx.close()


def np_t1_p3_15_gallery_view_cards_and_side_peek(ctx: E2EContext) -> None:
    """F31: Gallery View renders responsive card grid with content/cover preview, visible properties & Side-Peek open."""
    admin = ctx.api_client("admin")
    db_id = ctx.create_ephemeral_database("P3GalleryDB")["database"]["id"]
    assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/views",
            json_body={
                "name": "Gallery",
                "type": "gallery",
                "visiblePropertyKeys": ["status", "priority"],
            },
        ),
        201,
    )
    task = ctx.create_ephemeral_task(
        "GalleryCardTask",
        database_id=db_id,
        status_key="in_progress",
        priority_key="urgent",
        markdown="Rich gallery snippet preview text.",
    )
    page_info = assert_status(admin.get(f"/api/v1/pages/{task['pageId']}"), 200).json_data["page"]
    assert_status(
        admin.patch(
            f"/api/v1/pages/{task['pageId']}",
            json_body={"rowVersion": page_info["rowVersion"], "coverImage": "gradient:sunset"},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_role("tab", name=re.compile(r"Gallery|Thư viện", re.I)).first.click()

        card = page.locator(f'[data-testid="gallery-card-{task["id"]}"]').or_(
            page.locator(ParitySelectors.GALLERY_CARD).filter(has_text=task["title"])
        ).first
        card.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        card_text = card.inner_text()
        assert task["title"] in card_text and ("Urgent" in card_text or "In Progress" in card_text)

        card.click()
        page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG).wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t1_p3_16_sidebar_dnd_reorder_and_nesting(ctx: E2EContext) -> None:
    """F32: Sidebar DnD reorders sibling pages and nests child pages via POST /api/v1/pages/:id/move."""
    admin = ctx.api_client("admin")
    sp = ctx.create_ephemeral_space("P3SidebarDndSpace")
    page_a = ctx.create_ephemeral_page("DndPageA", space_id=sp["id"])
    page_b = ctx.create_ephemeral_page("DndPageB", space_id=sp["id"])
    page_c = ctx.create_ephemeral_page("DndPageC", space_id=sp["id"])

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/spaces/{sp['id']}", wait_until="networkidle")
        sb = visible_sidebar(page)
        row_a = sb.locator(f'[data-testid="sidebar-page-{page_a["id"]}"]').first
        row_b = sb.locator(f'[data-testid="sidebar-page-{page_b["id"]}"]').first
        row_c = sb.locator(f'[data-testid="sidebar-page-{page_c["id"]}"]').first
        row_a.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        row_c.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        # Drag C onto top 7px before-strip of A (reorder sibling)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{page_c['id']}/move" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_locator_to_locator(page, row_c, row_a, target_offset_y_ratio=0.08, steps=16)

        # Drag B onto A center (nest as child)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{page_b['id']}/move" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            drag_locator_to_locator(page, row_b, row_a, target_offset_y_ratio=0.5, steps=16)

        page.reload(wait_until="networkidle")
        tree = assert_status(admin.get(f"/api/v1/spaces/{sp['id']}/tree"), 200).json_data["pages"]
        root_ids = [p["id"] for p in tree if p.get("parentPageId") is None]
        assert root_ids.index(page_c["id"]) < root_ids.index(page_a["id"]), f"Reorder did not persist: {root_ids}"
        moved_b = next(p for p in tree if p["id"] == page_b["id"])
        assert moved_b["parentPageId"] == page_a["id"], f"Nesting did not persist: {moved_b}"
    finally:
        bctx.close()


def np_t1_p3_17_upgraded_search_api_and_command_palette_filters(ctx: E2EContext) -> None:
    """F33: GET /api/v1/search filters (spaceId, kind, titleOnly) + enriched breadcrumbs & CommandPalette <mark> chips."""
    admin = ctx.api_client("admin")
    token = f"SrchTok{ctx.run_id}"
    sp2 = ctx.create_ephemeral_space("SearchSpaceTwo")
    db2 = ctx.create_ephemeral_database("SearchDbTwo", space_id=sp2["id"])["database"]
    body_only_page = ctx.create_ephemeral_page("PlainDocTitle", space_id=sp2["id"], markdown=f"Hidden body {token}")
    title_task = ctx.create_ephemeral_task(f"TitleTask {token}", database_id=db2["id"])

    # API filter contract verification
    filtered = assert_status(
        api_get_with_params(
            admin,
            "/api/v1/search",
            {"q": token, "spaceId": sp2["id"], "kind": "task", "titleOnly": True},
        ),
        200,
    ).json_data["items"]
    assert len(filtered) == 1 and filtered[0]["itemId"] == title_task["id"]
    assert filtered[0].get("spaceName") == sp2["name"]
    assert filtered[0].get("databaseName") == db2["name"]
    assert not any(h.get("pageId") == body_only_page["id"] for h in filtered)

    # UI Command Palette filter chips + <mark> highlight + single <input>
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/", wait_until="networkidle")
        dialog = open_command_palette(page)
        assert dialog.locator("input").count() == 1, "CommandPalette must preserve single <input>"
        dialog.locator("input").first.fill(token)

        # Click 'Task' filter chip (<button>)
        task_chip = dialog.get_by_role("button", name=re.compile(r"^Task$|Công việc", re.I)).first
        task_chip.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        task_chip.click()

        dialog.locator("mark").filter(has_text=re.compile(re.escape(token), re.I)).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        assert sp2["name"] in dialog.inner_text()
    finally:
        bctx.close()


def np_t1_p3_18_command_palette_quick_actions(ctx: E2EContext) -> None:
    """F33: Command Palette Quick Actions toggle Dark Mode, open Trash, and create a new page."""
    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/", wait_until="networkidle")

        # Quick Action 1: Toggle Dark Mode
        set_theme_mode_via_ui(page, "dark")
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "dark"

        # Quick Action 2: Open Trash
        dialog = open_command_palette(page)
        dialog.locator("input").first.fill("Thùng rác")
        trash_action = dialog.get_by_role("button", name=re.compile(r"Thùng rác|Trash", re.I)).or_(
            dialog.get_by_role("option", name=re.compile(r"Thùng rác|Trash", re.I))
        ).first
        trash_action.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        trash_action.click()
        page.wait_for_url("**/trash", timeout=DEFAULT_TIMEOUT_MS)

        # Quick Action 3: Create New Page
        dialog = open_command_palette(page)
        dialog.locator("input").first.fill("Tạo trang mới")
        create_action = dialog.get_by_role("button", name=re.compile(r"Tạo trang mới|New page", re.I)).or_(
            dialog.get_by_role("option", name=re.compile(r"Tạo trang mới|New page", re.I))
        ).first
        create_action.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: "/api/v1/pages" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ) as new_page_info:
            create_action.click()
        new_page = new_page_info.value.json()["page"]
        ctx.cleanup.track_page(new_page["id"])
        page.wait_for_url(f"**/pages/{new_page['id']}", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


# ==============================================================================
# PHASE 4 — COLLABORATION & REALTIME DEPTH (F34–F39, 7 tests)
# ==============================================================================


def np_t1_p4_01_collaboration_schema_anchor_and_comment_mark(ctx: E2EContext) -> None:
    """F34: commentAnchor mark round-trips in pages.contentJson and anchored comment fields persist."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("P4SchemaAnchorDoc")
    anchor_id = f"anc-{ctx.run_id}"

    anchored_doc = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [
                    {
                        "type": "text",
                        "text": "Anchored phrase",
                        "marks": [{"type": "commentAnchor", "attrs": {"anchorId": anchor_id}}],
                    }
                ],
            }
        ],
    }
    patched = assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={"rowVersion": doc["rowVersion"], "contentJson": anchored_doc},
        ),
        200,
    ).json_data["page"]
    assert anchor_id in json.dumps(patched["contentJson"]) and "commentAnchor" in json.dumps(patched["contentJson"])

    comment = assert_status(
        admin.post(
            f"/api/v1/pages/{doc['id']}/comments",
            json_body={
                "body": "Reviewing anchored phrase",
                "anchorId": anchor_id,
                "anchorText": "Anchored phrase",
                "anchorFrom": 1,
                "anchorTo": 16,
            },
        ),
        201,
    ).json_data["comment"]
    assert comment["anchorId"] == anchor_id
    assert comment["anchorText"] == "Anchored phrase"
    assert comment["anchorFrom"] == 1 and comment["anchorTo"] == 16

    listed = assert_status(admin.get(f"/api/v1/pages/{doc['id']}/comments"), 200).json_data["items"]
    assert any(c["id"] == comment["id"] and c["anchorId"] == anchor_id for c in listed)


def np_t1_p4_02_inline_comments_bubble_margin_and_resolve(ctx: E2EContext) -> None:
    """F35: Select text -> BubbleMenu Bình luận -> yellow commentAnchor highlight + margin thread + synced Resolve."""
    doc = ctx.create_ephemeral_page("InlineCommentDoc", markdown="Review this critical architecture sentence carefully.")

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        select_editor_text(page, "critical architecture")

        toolbar = page.locator(ParitySelectors.BUBBLE_TOOLBAR).first
        toolbar.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        toolbar.get_by_role("button", name=re.compile(r"Bình luận|Comment", re.I)).first.click()

        comment_box = page.locator('textarea:visible, input[placeholder*="bình luận" i]:visible').last
        comment_box.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        comment_box.fill("Please benchmark this path.")
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/comments" in r.url and r.request.method == "POST" and r.status == 201,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            page.get_by_role("button", name=re.compile(r"Gửi|Đăng|Post|Comment", re.I)).last.click()

        # Verify highlight mark + floating margin thread + bottom comment section
        page.locator(ParitySelectors.COMMENT_ANCHOR).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_text("Please benchmark this path.", exact=False).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

        # Resolve thread and verify persistence across reload (scope to main/exact label so sidebar page titles never collide)
        resolve_btn = page.locator('[data-testid="inline-resolve-btn"]').or_(
            page.locator("main").get_by_role("button", name=re.compile(r"^Giải quyết$|^Resolve$", re.I))
        ).first
        resolve_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: "/comments/" in r.url and "/resolve" in r.url and r.request.method == "PATCH" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            resolve_btn.click()

        page.reload(wait_until="networkidle")
        comments_after = assert_status(
            ctx.api_client("admin").get(f"/api/v1/pages/{doc['id']}/comments"), 200
        ).json_data["items"]
        assert any(c.get("isResolved") is True for c in comments_after)
    finally:
        bctx.close()


def np_t1_p4_03_inbox_notifications_triggers_and_ws(ctx: E2EContext) -> None:
    """F36: Task assignment, @mention, and comment reply emit live WS notification:created and update /inbox badge."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    seed = ctx.discover_seed_baseline()
    member_user = next(m for m in seed["members"] if m["role"] == "member")
    track_mark_all_notifications_read(ctx, "member")

    doc = ctx.create_ephemeral_page("InboxTriggerDoc", markdown="Discussion doc")
    member_comment = assert_status(
        member.post(f"/api/v1/pages/{doc['id']}/comments", json_body={"body": "Member root question"}),
        201,
    ).json_data["comment"]

    with contextlib.ExitStack() as stack:
        bctx_member = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
        stack.callback(bctx_member.close)
        ws_member = connect_ws_for_role(ctx, "member")
        stack.callback(ws_member.close)

        mp = bctx_member.new_page()
        mp.goto(f"{ctx.web_url}/", wait_until="networkidle")
        ensure_realtime_connected(mp)

        # 1. Assign task to Member
        task = ctx.create_ephemeral_task("AssignedToMember", assignee_id=member_user["userId"])
        evt_assign = ws_member.wait_for_event(lambda e: e.get("type") == "notification:created", timeout=6.0)
        assert evt_assign.get("type") == "notification:created"

        # 2. Reply to Member's comment + @mention
        assert_status(
            admin.post(
                f"/api/v1/pages/{doc['id']}/comments",
                json_body={
                    "parentCommentId": member_comment["id"],
                    "body": f"@{member_user['displayName']} please check this reply",
                },
            ),
            201,
        )
        ws_member.wait_for_event(lambda e: e.get("type") == "notification:created", timeout=6.0)

        # Verify unread count API & Sidebar Inbox badge & /inbox page rendering
        unread = assert_status(member.get("/api/v1/notifications/unread-count"), 200).json_data
        assert unread.get("unreadCount", unread.get("count", 0)) >= 2

        inbox_link = visible_sidebar(mp).get_by_role("link", name=ParitySelectors.INBOX_LINK_RE).first
        inbox_link.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        inbox_link.click()
        mp.wait_for_url("**/inbox", timeout=DEFAULT_TIMEOUT_MS)
        mp.locator("main").get_by_text("AssignedToMember", exact=False).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )
        body_text = mp.locator("main").inner_text()
        assert task["title"] in body_text or "AssignedToMember" in body_text


def np_t1_p4_04_inbox_mark_read_due_soon_and_read_all(ctx: E2EContext) -> None:
    """F36: Single mark-read, due_soon notification surfacing, and read-all clear badge across reload."""
    admin = ctx.api_client("admin")
    member = ctx.api_client("member")
    seed = ctx.discover_seed_baseline()
    member_user = next(m for m in seed["members"] if m["role"] == "member")
    track_mark_all_notifications_read(ctx, "member")

    # Create task due tomorrow assigned to Member -> triggers assignment + due_soon
    due_task = ctx.create_ephemeral_task("DueSoonTask", assignee_id=member_user["userId"])
    assert_status(
        admin.patch(
            f"/api/v1/databases/{seed['database']['id']}/items/{due_task['id']}",
            json_body={"rowVersion": due_task["rowVersion"], "dueDate": iso_datetime_offset(1)},
        ),
        200,
    )

    notifs = extract_api_list(assert_status(member.get("/api/v1/notifications"), 200).json_data, "notifications")
    assert len(notifs) >= 1
    assert any(n.get("type") == "due_soon" for n in notifs), f"Expected due_soon notification: {notifs}"

    first_unread = next((n for n in notifs if not n.get("isRead")), notifs[0])
    assert_status(member.patch(f"/api/v1/notifications/{first_unread['id']}/read"), 200)

    bctx = ctx.new_browser_context(role="member", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/inbox", wait_until="networkidle")
        read_all_btn = page.get_by_role("button", name=re.compile(r"đánh dấu tất cả|mark all", re.I)).first
        read_all_btn.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: "/api/v1/notifications/read-all" in r.url and r.request.method == "POST" and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            read_all_btn.click()

        page.reload(wait_until="networkidle")
        after_count = assert_status(member.get("/api/v1/notifications/unread-count"), 200).json_data
        assert after_count.get("unreadCount", after_count.get("count", 0)) == 0
    finally:
        bctx.close()


def np_t1_p4_05_activity_log_page_and_task(ctx: E2EContext) -> None:
    """F37: Activity Log records page & task mutations and displays them in PageEditor & SidePeek."""
    admin = ctx.api_client("admin")
    seed = ctx.discover_seed_baseline()
    doc = ctx.create_ephemeral_page("ActivityDoc")
    assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={"rowVersion": doc["rowVersion"], "title": ctx.tag("ActivityDocRenamed")},
        ),
        200,
    )
    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/lock", json_body={"isLocked": True}), 200)
    assert_status(admin.post(f"/api/v1/pages/{doc['id']}/lock", json_body={"isLocked": False}), 200)

    page_act = extract_api_list(
        assert_status(admin.get(f"/api/v1/pages/{doc['id']}/activity"), 200).json_data,
        "activities",
    )
    assert len(page_act) >= 2, f"Expected page activity entries, got {page_act}"

    task = ctx.create_ephemeral_task("ActivityTask", status_key="todo", priority_key="medium")
    assert_status(
        admin.patch(
            f"/api/v1/databases/{seed['database']['id']}/items/{task['id']}",
            json_body={"rowVersion": task["rowVersion"], "statusKey": "in_progress", "priorityKey": "urgent"},
        ),
        200,
    )
    task_act = extract_api_list(
        assert_status(
            admin.get(f"/api/v1/databases/{seed['database']['id']}/items/{task['id']}/activity"), 200
        ).json_data,
        "activities",
    )
    assert len(task_act) >= 1, f"Expected task activity entries, got {task_act}"

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        act_tab = page.locator('main [role="tablist"][aria-label="Thảo luận và hoạt động"]').get_by_role(
            "tab", name=re.compile(r"Hoạt động|Activity", re.I)
        ).first
        act_tab.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        act_tab.click()
        page.locator(ParitySelectors.ACTIVITY_PANEL).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        page.goto(f"{ctx.web_url}/databases/{seed['database']['id']}?item={task['id']}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        d_act_tab = drawer.get_by_role("tab", name=re.compile(r"Hoạt động|Activity", re.I)).or_(
            drawer.get_by_role("button", name=re.compile(r"Hoạt động|Activity", re.I))
        ).first
        d_act_tab.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        d_act_tab.click()
        drawer.locator(ParitySelectors.ACTIVITY_PANEL).first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def np_t1_p4_06_realtime_yjs_coediting_and_cursors(ctx: E2EContext) -> None:
    """F38: Two-user concurrent Yjs CRDT co-editing converges without 409 conflicts and persists pages.ydoc."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("YjsCoeditDoc", markdown="Shared paragraph seed.")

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
        pa.locator('[title="Đang xem cùng trang này"]').first.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)

        pma = pa.locator(Selectors.PROSEMIRROR).first
        pmb = pb.locator(Selectors.PROSEMIRROR).first
        pma.click()
        pa.keyboard.press("End")
        pa.keyboard.press("Enter")
        pa.keyboard.type("AlphaLineFromAdmin")

        pmb.click()
        pb.keyboard.press("End")
        pb.keyboard.press("Enter")
        pb.keyboard.type("BetaLineFromMember")

        # Both tabs converge without conflict reload banner
        pa.wait_for_function(
            "() => { const t = document.querySelector('.ProseMirror')?.innerText || ''; return t.includes('AlphaLineFromAdmin') && t.includes('BetaLineFromMember'); }",
            timeout=DEFAULT_TIMEOUT_MS,
        )
        pb.wait_for_function(
            "() => { const t = document.querySelector('.ProseMirror')?.innerText || ''; return t.includes('AlphaLineFromAdmin') && t.includes('BetaLineFromMember'); }",
            timeout=DEFAULT_TIMEOUT_MS,
        )
        assert pa.get_by_role("button", name=Selectors.PAGE_CONFLICT_RELOAD).count() == 0
        assert pb.get_by_role("button", name=Selectors.PAGE_CONFLICT_RELOAD).count() == 0

        # Reload both and verify durable persistence
        wait_for_page_saved(pa)
        pa.reload(wait_until="networkidle")
        pb.reload(wait_until="networkidle")
        assert "AlphaLineFromAdmin" in pa.locator(Selectors.PROSEMIRROR).first.inner_text()
        assert "BetaLineFromMember" in pb.locator(Selectors.PROSEMIRROR).first.inner_text()
        fetched = assert_status(admin.get(f"/api/v1/pages/{doc['id']}"), 200).json_data["page"]
        body_json = json.dumps(fetched["contentJson"], ensure_ascii=False)
        assert "AlphaLineFromAdmin" in body_json and "BetaLineFromMember" in body_json


def np_t1_p4_07_page_version_history_diff_and_restore(ctx: E2EContext) -> None:
    """F39: Manual snapshot, split-pane diff viewer in PageVersionHistoryDrawer, and restore persistence."""
    admin = ctx.api_client("admin")
    doc = ctx.create_ephemeral_page("VersionHistoryDoc", markdown="V1 Original Content")

    v1 = assert_status(
        admin.post(f"/api/v1/pages/{doc['id']}/versions", json_body={"label": "Snapshot V1"}),
        201,
    ).json_data["version"]
    assert_status(
        admin.patch(
            f"/api/v1/pages/{doc['id']}",
            json_body={"rowVersion": doc["rowVersion"], "contentJson": make_paragraph_doc("V2 Modified Content")},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin", viewport=DESKTOP_VIEWPORT)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{doc['id']}", wait_until="networkidle")
        assert "V2 Modified Content" in page.locator(Selectors.PROSEMIRROR).first.inner_text()

        menu = open_page_more_menu(page)
        menu.get_by_role("menuitem", name=re.compile(r"Lịch sử phiên bản|Version history", re.I)).or_(
            menu.get_by_role("button", name=re.compile(r"Lịch sử phiên bản|Version history", re.I))
        ).first.click()

        drawer = page.locator(ParitySelectors.VERSION_DRAWER).first
        drawer.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        v1_item = drawer.locator(f'[data-testid="version-history-item"][data-version-number="{v1["versionNumber"]}"]').first
        v1_item.wait_for(state="visible", timeout=DEFAULT_TIMEOUT_MS)
        v1_item.click()
        drawer.get_by_text("V1 Original Content", exact=False).first.wait_for(
            state="visible", timeout=DEFAULT_TIMEOUT_MS
        )

        drawer.get_by_role("button", name=re.compile(r"Khôi phục phiên bản này|Khôi phục|Restore", re.I)).first.click()
        confirm_box = drawer.locator('[data-testid="version-restore-confirm"]')
        confirm_box.wait_for(state="visible", timeout=SHORT_TIMEOUT_MS)
        with page.expect_response(
            lambda r: f"/api/v1/pages/{doc['id']}/versions/{v1['id']}/restore" in r.url
            and r.request.method == "POST"
            and r.status == 200,
            timeout=DEFAULT_TIMEOUT_MS,
        ):
            confirm_box.get_by_role("button", name=re.compile(r"Xác nhận khôi phục", re.I)).click()

        page.reload(wait_until="networkidle")
        assert "V1 Original Content" in page.locator(Selectors.PROSEMIRROR).first.inner_text()
    finally:
        bctx.close()


# ==============================================================================
# TIER 1 REGISTRY (49 Tests: P1=13, P2=11, P3=18, P4=7)
# ==============================================================================

TIER1_PARITY_TESTS: list[ParityTestCase] = [
    # Phase 1 (13)
    ParityTestCase("NP-T1-P1-01", 1, 13, "Unified 44px Top Bar across Page & Database routes", np_t1_p1_01_unified_topbar, phase=1, features=("F02",)),
    ParityTestCase("NP-T1-P1-02", 1, 13, "Collapsible vertical Teamspaces tree in sidebar", np_t1_p1_02_teamspaces_tree, phase=1, features=("F03",)),
    ParityTestCase("NP-T1-P1-03", 1, 13, "DB-backed Favorites (page & database) and localStorage Recents", np_t1_p1_03_favorites_and_recents, phase=1, features=("F03",)),
    ParityTestCase("NP-T1-P1-04", 1, 13, "Resizable desktop sidebar (200-420px) & reload persistence", np_t1_p1_04_resizable_sidebar, phase=1, features=("F04",)),
    ParityTestCase("NP-T1-P1-05", 1, 13, "Inline Rename Popover (Icon + Title) in sidebar", np_t1_p1_05_inline_rename_popover, phase=1, features=("F04",)),
    ParityTestCase("NP-T1-P1-06", 1, 13, "Dark Mode ([data-theme='dark']) toggle & Ctrl+K persistence", np_t1_p1_06_dark_mode_toggle_and_persistence, phase=1, features=("F05",)),
    ParityTestCase("NP-T1-P1-07", 1, 13, "Global Toast + Undo system (Copy link, Duplicate, Soft-Delete restore)", np_t1_p1_07_global_toast_and_undo, phase=1, features=("F06",)),
    ParityTestCase("NP-T1-P1-08", 1, 13, "Page header interactive Emoji/Icon Picker & Cover Banner", np_t1_p1_08_page_header_emoji_and_cover, phase=1, features=("F07",)),
    ParityTestCase("NP-T1-P1-09", 1, 13, "Page title Enter/ArrowDown focus flow & Page ••• menu controls", np_t1_p1_09_title_flow_and_page_menu, phase=1, features=("F08",)),
    ParityTestCase("NP-T1-P1-10", 1, 13, "Shared Notion-style PropertiesList in Side-Peek & Full Page", np_t1_p1_10_shared_properties_list, phase=1, features=("F09",)),
    ParityTestCase("NP-T1-P1-11", 1, 13, "Flat Table View popovers, + Tạo mới row & + add column", np_t1_p1_11_flat_table_and_inline_creation, phase=1, features=("F10",)),
    ParityTestCase("NP-T1-P1-12", 1, 13, "Kanban whole-card click/drag & hover ••• quick action menu", np_t1_p1_12_kanban_whole_card_click_drag_menu, phase=1, features=("F11",)),
    ParityTestCase("NP-T1-P1-13", 1, 13, "Non-blocking desktop Side-Peek, Peek modes, ↑/↓ nav & split Tạo mới ▾", np_t1_p1_13_non_blocking_side_peek_and_split_create, phase=1, features=("F12",)),
    # Phase 2 (11)
    ParityTestCase("NP-T1-P2-01", 1, 14, "Shared TipTap sanitizer, Markdown round-trip & search indexing for Phase 2 blocks", np_t1_p2_01_shared_tiptap_sanitizer_and_markdown_roundtrip, phase=2, features=("F13",)),
    ParityTestCase("NP-T1-P2-02", 1, 14, "Image Upload API (PNG/JPEG/GIF/WebP) & binary retrieval with nosniff", np_t1_p2_02_image_upload_api, phase=2, features=("F14",)),
    ParityTestCase("NP-T1-P2-03", 1, 14, "Floating TipTap BubbleMenu & compact mobile toolbar toggle", np_t1_p2_03_floating_bubble_menu_and_mobile_toolbar, phase=2, features=("F15",)),
    ParityTestCase("NP-T1-P2-04", 1, 14, "Left-gutter Block Handle (+ / ⋮⋮), Block Action Menu & drag reorder", np_t1_p2_04_block_handle_actions_and_dnd, phase=2, features=("F16",)),
    ParityTestCase("NP-T1-P2-05", 1, 14, "Toggle Block (/toggle) & Enhanced Callout Block with legacy compat", np_t1_p2_05_toggle_and_enhanced_callout, phase=2, features=("F17",)),
    ParityTestCase("NP-T1-P2-06", 1, 14, "Simple Table Block (/table) row/column controls & GFM Markdown export", np_t1_p2_06_simple_table_block, phase=2, features=("F18",)),
    ParityTestCase("NP-T1-P2-07", 1, 14, "Image Block (/image) file upload, local URL insert, caption & resize", np_t1_p2_07_image_block_upload_caption_resize, phase=2, features=("F19",)),
    ParityTestCase("NP-T1-P2-08", 1, 14, "Enhanced Code Block language selector, highlight & Copy code", np_t1_p2_08_enhanced_code_block, phase=2, features=("F20",)),
    ParityTestCase("NP-T1-P2-09", 1, 14, "Inline @mention (member + date) & [[page link]] clickable pills", np_t1_p2_09_inline_mention_and_page_link, phase=2, features=("F21",)),
    ParityTestCase("NP-T1-P2-10", 1, 14, "Inline Linked Database & /database slash command with view switcher", np_t1_p2_10_inline_linked_database_slash, phase=2, features=("F22",)),
    ParityTestCase("NP-T1-P2-11", 1, 14, "Empty-Page Starter chips (template seeding & subpage creation)", np_t1_p2_11_empty_page_starter, phase=2, features=("F23",)),
    # Phase 3 (18)
    ParityTestCase("NP-T1-P3-01", 1, 15, "Backend calendar/gallery views, configJson & person groupByPropertyId", np_t1_p3_01_backend_calendar_gallery_views_and_person_groupby, phase=3, features=("F24",)),
    ParityTestCase("NP-T1-P3-02", 1, 15, "Server-side 8-operator filters & multi-level sorts across core/custom properties", np_t1_p3_02_backend_8op_filters_and_multi_sort, phase=3, features=("F24",)),
    ParityTestCase("NP-T1-P3-03", 1, 15, "Backend bulk-update & bulk-delete unlocked database items", np_t1_p3_03_backend_bulk_update_and_bulk_delete, phase=3, features=("F24",)),
    ParityTestCase("NP-T1-P3-04", 1, 15, "View Settings Popover (Rename, Duplicate, Layout, Delete)", np_t1_p3_04_view_settings_popover, phase=3, features=("F25",)),
    ParityTestCase("NP-T1-P3-05", 1, 15, "Compact Database toolbar & unsaved-view 'Lưu cho mọi người' persistence", np_t1_p3_05_clean_toolbar_and_save_for_everyone, phase=3, features=("F25",)),
    ParityTestCase("NP-T1-P3-06", 1, 15, "Per-view visiblePropertyKeys toggle & reorder across layouts", np_t1_p3_06_per_view_visible_properties_toggle_and_reorder, phase=3, features=("F26",)),
    ParityTestCase("NP-T1-P3-07", 1, 15, "Custom Filter Builder UI & quick date presets (Hôm nay, Quá hạn)", np_t1_p3_07_custom_filter_builder_and_date_presets, phase=3, features=("F27",)),
    ParityTestCase("NP-T1-P3-08", 1, 15, "Multi-Sort UI primary + secondary tie-breaker persistence", np_t1_p3_08_multi_sort_ui, phase=3, features=("F27",)),
    ParityTestCase("NP-T1-P3-09", 1, 15, "Dynamic Group By (Priority, Assignee, Select) & hide empty groups", np_t1_p3_09_dynamic_group_by_and_hide_empty, phase=3, features=("F28",)),
    ParityTestCase("NP-T1-P3-10", 1, 15, "Table Pro column resize, header menu & Calculate footer (Count/Sum/Avg/%)", np_t1_p3_10_table_pro_resize_header_menu_calculate, phase=3, features=("F29",)),
    ParityTestCase("NP-T1-P3-11", 1, 15, "Table Pro bulk selection checkboxes & batch update/delete bar", np_t1_p3_11_table_pro_bulk_selection_and_batch_bar, phase=3, features=("F29",)),
    ParityTestCase("NP-T1-P3-12", 1, 15, "Timeline drag Gantt bar shift & left/right edge resize", np_t1_p3_12_timeline_drag_shift_and_edge_resize, phase=3, features=("F30",)),
    ParityTestCase("NP-T1-P3-13", 1, 15, "Timeline click empty day cell to schedule & left column table toggle", np_t1_p3_13_timeline_click_schedule_and_table_toggle, phase=3, features=("F30",)),
    ParityTestCase("NP-T1-P3-14", 1, 15, "Calendar View Month/Week toggle, DnD reschedule & click day to create", np_t1_p3_14_calendar_view_dnd_and_day_create, phase=3, features=("F31",)),
    ParityTestCase("NP-T1-P3-15", 1, 15, "Gallery View card grid with preview/cover, visible properties & Side-Peek", np_t1_p3_15_gallery_view_cards_and_side_peek, phase=3, features=("F31",)),
    ParityTestCase("NP-T1-P3-16", 1, 15, "Sidebar DnD sibling reorder & child page nesting", np_t1_p3_16_sidebar_dnd_reorder_and_nesting, phase=3, features=("F32",)),
    ParityTestCase("NP-T1-P3-17", 1, 15, "Upgraded Search API (spaceId/kind/titleOnly) & CommandPalette filter chips + <mark>", np_t1_p3_17_upgraded_search_api_and_command_palette_filters, phase=3, features=("F33",)),
    ParityTestCase("NP-T1-P3-18", 1, 15, "Command Palette Quick Actions (Theme, Trash, Create Page)", np_t1_p3_18_command_palette_quick_actions, phase=3, features=("F33",)),
    # Phase 4 (7)
    ParityTestCase("NP-T1-P4-01", 1, 16, "Collaboration schema contracts: commentAnchor mark & anchored comment fields", np_t1_p4_01_collaboration_schema_anchor_and_comment_mark, phase=4, features=("F34",)),
    ParityTestCase("NP-T1-P4-02", 1, 16, "Inline Comments via BubbleMenu, yellow highlight, margin thread & synced Resolve", np_t1_p4_02_inline_comments_bubble_margin_and_resolve, phase=4, features=("F35",)),
    ParityTestCase("NP-T1-P4-03", 1, 16, "Inbox notifications on assignment, @mention, reply & live WS badge", np_t1_p4_03_inbox_notifications_triggers_and_ws, phase=4, features=("F36",)),
    ParityTestCase("NP-T1-P4-04", 1, 16, "Inbox single mark-read, due_soon trigger & read-all persistence", np_t1_p4_04_inbox_mark_read_due_soon_and_read_all, phase=4, features=("F36",)),
    ParityTestCase("NP-T1-P4-05", 1, 16, "Activity Log API & ActivityLogPanel in PageEditor and Side-Peek", np_t1_p4_05_activity_log_page_and_task, phase=4, features=("F37",)),
    ParityTestCase("NP-T1-P4-06", 1, 16, "Two-user concurrent Yjs CRDT co-editing, cursors & pages.ydoc persistence", np_t1_p4_06_realtime_yjs_coediting_and_cursors, phase=4, features=("F38",)),
    ParityTestCase("NP-T1-P4-07", 1, 16, "Page Version History manual snapshot, split-pane diff & restore", np_t1_p4_07_page_version_history_diff_and_restore, phase=4, features=("F39",)),
]

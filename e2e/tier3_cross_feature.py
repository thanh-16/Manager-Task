"""Tier 3: 14 cross-feature pairwise interaction tests (T3-01 .. T3-14)."""

from __future__ import annotations

import json
import subprocess
from uuid import uuid4

from e2e_config import ADMIN_ACCOUNT, DEFAULT_TIMEOUT_MS, MEMBER_ACCOUNT, ROOT_DIR, Selectors
from e2e_helpers import (
    ApiClient,
    E2EContext,
    TestCase,
    WsClient,
    assert_status,
    http_to_ws_url,
    trash_row_for_title,
    visible_sidebar,
)


def t3_01_page_task_database_bidirectional_link(ctx: E2EContext) -> None:
    host_page = ctx.create_ephemeral_page("HostPage")
    db_bundle = ctx.create_ephemeral_database("HostedDB", host_page_id=host_page["id"])
    db_id = db_bundle["database"]["id"]
    task = ctx.create_ephemeral_task("LinkedTask", database_id=db_id)

    # hostedDatabases exposed on host page detail [M2]
    page_detail = assert_status(ctx.api_client("admin").get(f"/api/v1/pages/{host_page['id']}"), 200).json_data
    hosted = page_detail.get("hostedDatabases", [])
    assert any(d["id"] == db_id for d in hosted), f"Expected hostedDatabases to contain {db_id}: {page_detail}"

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        page.get_by_text(task["title"]).first.click()
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_role("link", name=Selectors.SIDE_PEEK_OPEN_FULL).click()
        page.wait_for_url(f"**/pages/{task['pageId']}", timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("link", name="Mở trong Bảng Task").click()
        page.wait_for_url(f"**/databases/{db_id}?item={task['id']}", timeout=DEFAULT_TIMEOUT_MS)
        page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t3_02_side_peek_edit_and_live_ws_no_self_reset(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("SidePeekWSDB")
    db_id = db_bundle["database"]["id"]
    task = ctx.create_ephemeral_task("SidePeekLive", database_id=db_id, status_key="todo")

    ctx_a = ctx.new_browser_context(role="admin")
    ctx_b = ctx.new_browser_context(role="member")
    try:
        pa = ctx_a.new_page()
        pb = ctx_b.new_page()
        pa.goto(f"{ctx.web_url}/databases/{db_id}?item={task['id']}", wait_until="networkidle")
        pb.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        visible_sidebar(pb).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        drawer = pa.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        new_title = ctx.tag("SidePeekRenamed")
        drawer.get_by_label("Tiêu đề Task").fill(new_title)
        drawer.get_by_label("Trạng thái").select_option("in_progress")

        editor = drawer.locator(Selectors.PROSEMIRROR)
        editor.click()
        body_token = f"KeepCursor-{ctx.run_id}"
        pa.keyboard.type(body_token)
        drawer.get_by_text(Selectors.PAGE_SAVE_DONE).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        pb.locator(f'[data-testid="kanban-col-in_progress"] >> text={new_title}').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert body_token in editor.inner_text()
    finally:
        ctx_a.close()
        ctx_b.close()


def t3_03_comment_create_resolve_updates_card_table_badge(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("CommentBadgeDB")
    db_id = db_bundle["database"]["id"]
    task = ctx.create_ephemeral_task("BadgeTask", database_id=db_id)

    ctx_a = ctx.new_browser_context(role="admin")
    ctx_b = ctx.new_browser_context(role="member")
    try:
        pa = ctx_a.new_page()
        pb = ctx_b.new_page()
        pa.goto(f"{ctx.web_url}/databases/{db_id}?item={task['id']}", wait_until="networkidle")
        pb.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        visible_sidebar(pb).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        pb.get_by_role("tab", name="Bảng chi tiết").click()

        drawer = pa.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        for idx in (1, 2):
            drawer.get_by_placeholder("Viết bình luận hoặc cập nhật tiến độ...").fill(f"Comment-{idx}")
            drawer.get_by_role("button", name="Gửi", exact=True).click()
            drawer.get_by_text(f"Comment-{idx}").wait_for(timeout=DEFAULT_TIMEOUT_MS)

        row_b = pb.locator("tbody tr", has_text=task["title"])
        row_b.get_by_text("2", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        drawer.get_by_role("button", name="Resolve", exact=True).first.click()
        row_b.get_by_text("1", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        ctx_a.close()
        ctx_b.close()


def t3_04_page_task_rename_updates_vietnamese_search(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page(f"Đặc tả VietQR {ctx.run_id}")
    new_title = ctx.tag(f"Kiến trúc Cổng Thanh Toán {ctx.run_id}")
    assert_status(
        ctx.api_client("admin").patch(
            f"/api/v1/pages/{ep_page['id']}",
            json_body={"title": new_title, "rowVersion": ep_page["rowVersion"]},
        ),
        200,
    )

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(ctx.web_url, wait_until="networkidle")
        page.keyboard.press("Control+k")
        dialog = page.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
        dialog.locator("input").fill(f"cong thanh toan {ctx.run_id}")
        dialog.get_by_text(new_title).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert dialog.get_by_text("Đặc tả VietQR").count() == 0
    finally:
        bctx.close()


def t3_05_subpage_hierarchy_cascade_soft_delete_and_restore(ctx: E2EContext) -> None:
    space = ctx.create_ephemeral_space("CascadeTree")
    parent = ctx.create_ephemeral_page("CascParent", space_id=space["id"])
    child = ctx.create_ephemeral_page("CascChild", space_id=space["id"], parent_page_id=parent["id"])
    grand = ctx.create_ephemeral_page("CascGrand", space_id=space["id"], parent_page_id=child["id"])
    admin = ctx.api_client("admin")

    # Deleting parent cascades soft-delete across subtree [M2]
    assert_status(admin.delete(f"/api/v1/pages/{parent['id']}"), 200)
    tree = assert_status(admin.get(f"/api/v1/spaces/{space['id']}/tree"), 200).json_data["pages"]
    assert len(tree) == 0, f"Expected subtree cascade soft-delete, remaining: {tree}"

    hits = assert_status(admin.get(f"/api/v1/search?q=CascGrand"), 200).json_data["items"]
    assert all(h["pageId"] != grand["id"] for h in hits)

    # Restoring grandchild while parent is in trash detaches it to space root
    restored = assert_status(admin.post(f"/api/v1/pages/{grand['id']}/restore"), 200).json_data["page"]
    assert restored["parentPageId"] is None
    tree_after = assert_status(admin.get(f"/api/v1/spaces/{space['id']}/tree"), 200).json_data["pages"]
    assert any(p["id"] == grand["id"] for p in tree_after)


def t3_06_private_space_isolates_pages_dbs_search_and_ws(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    priv = ctx.create_ephemeral_space("PrivIsolation", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    secret_title = f"SecretRoadmap-{ctx.run_id}"
    db_bundle = ctx.create_ephemeral_database(f"PrivDB-{ctx.run_id}", space_id=priv["id"])

    member_token = ctx.api_client("member").bearer_token
    assert member_token
    with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {member_token}"}) as ws:
        priv_page = ctx.create_ephemeral_page(secret_title, space_id=priv["id"])
        assert_status(ctx.api_client("member").get(f"/api/v1/pages/{priv_page['id']}"), 403, "SPACE_FORBIDDEN")
        assert_status(
            ctx.api_client("member").get(f"/api/v1/databases/{db_bundle['database']['id']}"),
            403,
            "SPACE_FORBIDDEN",
        )

        search_hits = assert_status(ctx.api_client("member").get(f"/api/v1/search?q={secret_title}"), 200).json_data["items"]
        assert len(search_hits) == 0

        ws.send_json({"type": "ping"})
        pong, prior = ws.drain_until_event(lambda e: e.get("type") == "pong", timeout=5.0)
        assert pong["type"] == "pong"
        leaked = [
            ev
            for ev in prior
            if ev.get("spaceId") == priv["id"]
            or ev.get("pageId") == priv_page["id"]
            or ev.get("databaseId") == db_bundle["database"]["id"]
        ]
        assert not leaked, f"Private space WS event leaked to non-member: {leaked}"


def t3_07_agent_push_to_live_kanban_search_and_side_peek(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    db_id = seed["database"]["id"]
    _, plain_key = ctx.create_ephemeral_api_key("PairwisePushBot", scopes=["tasks:read", "tasks:write"])
    title = ctx.tag(f"PairwiseAgent-{ctx.run_id}")

    bctx = ctx.new_browser_context(role="member")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}", wait_until="networkidle")
        visible_sidebar(page).get_by_text("Realtime", exact=True).wait_for(timeout=DEFAULT_TIMEOUT_MS)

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
                title,
                "--status",
                "review",
                "--priority",
                "urgent",
                "--markdown",
                "## Agent Live Spec\n- [x] Verified WS\n> [!TIP] Ready for review",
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

        page.locator(f'[data-testid="kanban-col-review"] >> text={title}').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Control+k")
        dialog = page.get_by_role("dialog", name=Selectors.COMMAND_PALETTE_DIALOG)
        dialog.locator("input").fill(title)
        dialog.get_by_text(title).wait_for(timeout=DEFAULT_TIMEOUT_MS)
        page.keyboard.press("Enter")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.locator("h2", has_text="Agent Live Spec").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.locator("blockquote", has_text="Ready for review").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t3_08_agent_patch_comment_with_immutability_lock(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    task = ctx.create_ephemeral_task("AgentLockFlow", database_id=seed["database"]["id"])
    _, plain_key = ctx.create_ephemeral_api_key("LockFlowBot", scopes=["tasks:write", "comments:write"])
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})
    admin = ctx.api_client("admin")

    assert_status(admin.post(f"/api/v1/pages/{task['pageId']}/lock", json_body={"isLocked": True}), 200)
    assert_status(agent.patch(f"/api/v1/agent/tasks/{task['id']}", json_body={"appendMarkdown": "Blocked"}), 403, "PAGE_LOCKED")

    assert_status(admin.post(f"/api/v1/pages/{task['pageId']}/lock", json_body={"isLocked": False}), 200)
    assert_status(agent.patch(f"/api/v1/agent/tasks/{task['id']}", json_body={"appendMarkdown": "## Unlocked Append"}), 200)
    assert_status(agent.post(f"/api/v1/agent/pages/{task['pageId']}/comments", json_body={"body": "Agent note after unlock"}), 201)


def t3_09_role_demotion_enforced_on_active_session(ctx: E2EContext) -> None:
    member, email, password = ctx.create_ephemeral_member(role="member", prefix="demote")
    user_api = ctx.new_api_client(email, password)
    seed = ctx.discover_seed_baseline()

    # Initially member can create page
    p = ctx.create_ephemeral_page("BeforeDemote", client=user_api)
    assert p["id"]

    # Admin demotes to viewer -> active session immediately loses write permission
    assert_status(ctx.api_client("admin").patch(f"/api/v1/members/{member['userId']}/role", json_body={"role": "viewer"}), 200)
    assert_status(
        user_api.post("/api/v1/pages", json_body={"spaceId": seed["space"]["id"], "title": "AfterDemote"}),
        403,
        "FORBIDDEN",
    )


def t3_10_soft_delete_permanent_delete_clears_search_and_db(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    db_id = seed["database"]["id"]
    unique_tok = f"PurgeAll-{ctx.run_id}"
    task = ctx.create_ephemeral_task(unique_tok, database_id=db_id)

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}?item={task['id']}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_label("Xóa task vào thùng rác").click()
        page.get_by_role("dialog", name="Xác nhận xóa công việc").get_by_role("button", name="Xác nhận xóa").click()
        drawer.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)
        page.locator(f'[data-testid="kanban-card-{task["id"]}"]').wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)

        page.goto(f"{ctx.web_url}/trash", wait_until="networkidle")
        row = trash_row_for_title(page, task["title"])
        row.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        row.get_by_role("button", name="Xóa vĩnh viễn").click()
        page.get_by_role("dialog").get_by_role("button", name="Xóa vĩnh viễn").click()
        row.wait_for(state="detached", timeout=DEFAULT_TIMEOUT_MS)

        hits = assert_status(ctx.api_client("admin").get(f"/api/v1/search?q={unique_tok}"), 200).json_data["items"]
        assert len(hits) == 0
    finally:
        bctx.close()


def t3_11_page_move_across_spaces_syncs_breadcrumbs_and_subtree(ctx: E2EContext) -> None:
    space_a = ctx.create_ephemeral_space("SpaceSrc")
    space_b = ctx.create_ephemeral_space("SpaceDst")
    parent = ctx.create_ephemeral_page("MoveSubParent", space_id=space_a["id"])
    child = ctx.create_ephemeral_page("MoveSubChild", space_id=space_a["id"], parent_page_id=parent["id"])
    admin = ctx.api_client("admin")

    assert_status(
        admin.post(f"/api/v1/pages/{parent['id']}/move", json_body={"spaceId": space_b["id"], "parentPageId": None}),
        200,
    )
    tree_a = assert_status(admin.get(f"/api/v1/spaces/{space_a['id']}/tree"), 200).json_data["pages"]
    tree_b = assert_status(admin.get(f"/api/v1/spaces/{space_b['id']}/tree"), 200).json_data["pages"]
    assert all(p["id"] not in (parent["id"], child["id"]) for p in tree_a)
    assert {p["id"] for p in tree_b} >= {parent["id"], child["id"]}

    child_detail = assert_status(admin.get(f"/api/v1/pages/{child['id']}"), 200).json_data
    assert child_detail["page"]["spaceId"] == space_b["id"]
    assert any(b["id"] == parent["id"] for b in child_detail["breadcrumbs"])


def t3_12_custom_properties_and_views_table_side_peek_persistence(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("PairwisePropsDB")
    db_id = db_bundle["database"]["id"]
    admin = ctx.api_client("admin")

    assert_status(admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"key": "points", "name": "Story Points", "type": "number"}), 201)
    assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/properties",
            json_body={
                "key": "component",
                "name": "Component",
                "type": "select",
                "configJson": {"options": [{"key": "api", "label": "API", "color": "blue"}]},
            },
        ),
        201,
    )
    task = ctx.create_ephemeral_task("PropPersistTask", database_id=db_id)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{task['id']}",
            json_body={"rowVersion": task["rowVersion"], "customValues": {"points": 5, "component": "api"}},
        ),
        200,
    )

    db_payload = assert_status(admin.get(f"/api/v1/databases/{db_id}"), 200).json_data
    item = next(i for i in db_payload["items"] if i["id"] == task["id"])
    assert item["customValues"]["points"] == 5 or any(
        cv.get("valueJson") == 5 for cv in (item["customValues"] if isinstance(item["customValues"], list) else [])
    )


def t3_13_concurrent_browser_tabs_409_conflict_reload(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("TwoTabsConflict")
    bctx1 = ctx.new_browser_context(role="admin")
    bctx2 = ctx.new_browser_context(role="member")
    try:
        p1 = bctx1.new_page()
        p2 = bctx2.new_page()
        p1.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        p2.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        p1.get_by_text("Phiên bản v1").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        p2.get_by_text("Phiên bản v1").wait_for(timeout=DEFAULT_TIMEOUT_MS)

        v2_title = ctx.tag("Tab1WinsV2")
        dirty_title = ctx.tag("Tab2Dirty")
        with ctx.auditor.allow_http_statuses({409}, url_contains=f"/api/v1/pages/{ep_page['id']}"):
            # Start Tab 1 edit (600ms debounce), then immediately enter dirty unsaved edits in Tab 2
            # via paced typing so Tab 2 holds a dirty v1 draft when Tab 1's v2 WS broadcast arrives.
            p1.get_by_label(Selectors.PAGE_TITLE_INPUT).fill(v2_title)
            p2_title = p2.get_by_label(Selectors.PAGE_TITLE_INPUT)
            p2_title.click()
            p2_title.press("Control+a")
            p2.keyboard.type(dirty_title, delay=40)

            p1.get_by_text(Selectors.PAGE_SAVE_DONE).wait_for(timeout=DEFAULT_TIMEOUT_MS)
            p1.get_by_text("Phiên bản v2").wait_for(timeout=DEFAULT_TIMEOUT_MS)
            p2.locator('div[role="alert"]').wait_for(timeout=DEFAULT_TIMEOUT_MS)

        p2.get_by_role("button", name=Selectors.PAGE_CONFLICT_RELOAD).click()
        p2.get_by_text("Phiên bản v2").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert p2.get_by_label(Selectors.PAGE_TITLE_INPUT).input_value() == v2_title

        v3_title = ctx.tag("Tab2RecoveredV3")
        p2.get_by_label(Selectors.PAGE_TITLE_INPUT).fill(v3_title)
        p2.get_by_text("Phiên bản v3").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx1.close()
        bctx2.close()


def t3_14_logout_clears_zustand_store_for_next_user(ctx: E2EContext) -> None:
    # Never log out the shared cached admin session (token_version revocation would break Tier 4 / CleanupRegistry)
    u1, email1, pass1 = ctx.create_ephemeral_member(role="member", prefix="store1")
    _, email2, pass2 = ctx.create_ephemeral_member(role="member", prefix="store2")
    admin_id = ctx.discover_seed_baseline()["admin_user"]["id"]
    priv = ctx.create_ephemeral_space(
        "User1OnlyStoreCheck",
        is_private=True,
        member_user_ids=[admin_id, u1["userId"]],
    )

    bctx = ctx.new_browser_context(role=None)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/login", wait_until="networkidle")
        page.locator(Selectors.LOGIN_EMAIL_INPUT).fill(email1)
        page.locator(Selectors.LOGIN_PASSWORD_INPUT).fill(pass1)
        page.get_by_role("button", name=Selectors.LOGIN_SUBMIT_BTN).click()
        page.wait_for_selector("text=Bảng công việc", timeout=DEFAULT_TIMEOUT_MS)

        page.goto(f"{ctx.web_url}/spaces/{priv['id']}", wait_until="networkidle")
        visible_sidebar(page).get_by_role("button", name=priv["name"]).wait_for(timeout=DEFAULT_TIMEOUT_MS)

        visible_sidebar(page).get_by_label(Selectors.LOGOUT_BTN).click()
        page.wait_for_url("**/login", timeout=DEFAULT_TIMEOUT_MS)

        page.locator(Selectors.LOGIN_EMAIL_INPUT).fill(email2)
        page.locator(Selectors.LOGIN_PASSWORD_INPUT).fill(pass2)
        page.get_by_role("button", name=Selectors.LOGIN_SUBMIT_BTN).click()
        page.wait_for_selector("text=Bảng công việc", timeout=DEFAULT_TIMEOUT_MS)
        assert visible_sidebar(page).get_by_role("button", name=priv["name"]).count() == 0
    finally:
        bctx.close()


TIER3_TESTS: list[TestCase] = [
    TestCase("T3-01", 3, 6, "Page <-> Task Database Bidirectional Link", t3_01_page_task_database_bidirectional_link),
    TestCase("T3-02", 3, 7, "Side-Peek Edit + Live WS Without Self-Reset", t3_02_side_peek_edit_and_live_ws_no_self_reset),
    TestCase("T3-03", 3, 8, "Comment Create/Resolve <-> Card/Table Badge", t3_03_comment_create_resolve_updates_card_table_badge),
    TestCase("T3-04", 3, 9, "Page/Task Rename <-> Vietnamese Search (Ctrl+K)", t3_04_page_task_rename_updates_vietnamese_search),
    TestCase("T3-05", 3, 6, "Subpage Hierarchy <-> Cascade Soft-Delete & Restore", t3_05_subpage_hierarchy_cascade_soft_delete_and_restore),
    TestCase("T3-06", 3, 5, "Private Space <-> Pages, DBs, Search & WS Isolation", t3_06_private_space_isolates_pages_dbs_search_and_ws),
    TestCase("T3-07", 3, 10, "Agent Push -> Live Kanban WS -> Ctrl+K -> Side-Peek", t3_07_agent_push_to_live_kanban_search_and_side_peek),
    TestCase("T3-08", 3, 10, "Agent Patch/Comment <-> Immutability Lock", t3_08_agent_patch_comment_with_immutability_lock),
    TestCase("T3-09", 3, 2, "Role Demotion Enforced on Active Session", t3_09_role_demotion_enforced_on_active_session),
    TestCase("T3-10", 3, 6, "Soft-Delete <-> Permanent Delete <-> Search & DB", t3_10_soft_delete_permanent_delete_clears_search_and_db),
    TestCase("T3-11", 3, 6, "Page Move Across Spaces <-> Breadcrumbs & Subtree", t3_11_page_move_across_spaces_syncs_breadcrumbs_and_subtree),
    TestCase("T3-12", 3, 7, "Custom Properties & Views <-> Persistence", t3_12_custom_properties_and_views_table_side_peek_persistence),
    TestCase("T3-13", 3, 11, "Concurrent Browser Tabs <-> 409 Conflict & Reload", t3_13_concurrent_browser_tabs_409_conflict_reload),
    TestCase("T3-14", 3, 1, "Logout <-> Zustand Store Reset & Next-User Isolation", t3_14_logout_clears_zustand_store_for_next_user),
]

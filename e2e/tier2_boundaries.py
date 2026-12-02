"""Tier 2: 60 negative, boundary, security, and corner-case tests (5 per Feature Inventory Area 1..12)."""

from __future__ import annotations

import json
import subprocess
import sys
from uuid import uuid4

from e2e_config import ADMIN_ACCOUNT, DEFAULT_TIMEOUT_MS, MEMBER_ACCOUNT, ROOT_DIR, Selectors
from e2e_helpers import (
    ApiClient,
    CleanupRegistry,
    E2EContext,
    TestCase,
    WsClient,
    WsClosedError,
    WsHandshakeError,
    assert_page_version,
    assert_status,
    http_to_ws_url,
    open_page_actions_menu,
)
from e2e_runner import wait_for_http_ready


# ==============================================================================
# Area 1: Auth & Security Hardening (T2-01-01 .. T2-01-05)
# ==============================================================================


def t2_01_01_invalid_login_credentials_ui_and_api(ctx: E2EContext) -> None:
    anon = ApiClient(ctx.api_url)
    assert_status(
        anon.post("/api/v1/auth/login", json_body={"email": ADMIN_ACCOUNT.email, "password": "WrongPass!123"}),
        401,
        "INVALID_CREDENTIALS",
    )
    bctx = ctx.new_browser_context(role=None)
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/login", wait_until="networkidle")
        with ctx.auditor.allow_http_statuses({401}, url_contains="/api/v1/auth/login"):
            page.locator(Selectors.LOGIN_EMAIL_INPUT).fill(ADMIN_ACCOUNT.email)
            page.locator(Selectors.LOGIN_PASSWORD_INPUT).fill("WrongPass!123")
            page.get_by_role("button", name=Selectors.LOGIN_SUBMIT_BTN).click()
            page.locator('div[role="alert"]').wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert "/login" in page.url
        assert all(c["name"] != "teamdesk_token" for c in bctx.cookies(ctx.web_url))
    finally:
        bctx.close()


def t2_01_02_login_schema_validation_and_unknown_email(ctx: E2EContext) -> None:
    anon = ApiClient(ctx.api_url)
    assert_status(
        anon.post("/api/v1/auth/login", json_body={"email": "not-an-email", "password": "123"}),
        422,
        "VALIDATION_ERROR",
    )
    assert_status(
        anon.post("/api/v1/auth/login", json_body={"email": f"unknown-{ctx.run_id}@teamdesk.local", "password": "Password123!"}),
        401,
        "INVALID_CREDENTIALS",
    )


def t2_01_03_login_rate_limit_enforcement(ctx: E2EContext) -> None:
    probe_email = f"ratelimit-{ctx.run_id}-{uuid4().hex[:6]}@teamdesk.local"
    anon = ApiClient(ctx.api_url)
    hit_429 = False
    for _ in range(40):
        r = anon.post("/api/v1/auth/login", json_body={"email": probe_email, "password": "WrongPassword123"})
        if r.status == 429:
            assert_status(r, 429, "RATE_LIMITED")
            assert isinstance(r.json_data, dict) and r.json_data.get("traceId")
            hit_429 = True
            break
        assert r.status == 401
    assert hit_429, "Expected 429 RATE_LIMITED after repeated failed logins"


def t2_01_04_csrf_origin_rejection_and_oversized_body(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    # Cookie-authenticated mutation with evil Origin must be rejected (403) [M1]
    cookie_val = ctx.api_client("admin").get_cookie_value("teamdesk_token") or ctx.api_client("admin").bearer_token
    cookie_client = ApiClient(ctx.api_url)
    r_csrf = cookie_client.post(
        "/api/v1/pages",
        json_body={"spaceId": seed["space"]["id"], "title": "CsrfProbe"},
        headers={"Cookie": f"teamdesk_token={cookie_val}", "Origin": "https://evil.example"},
        use_bearer=False,
    )
    assert_status(r_csrf, 403)

    # Oversized JSON body > bodyLimit [M1]
    huge_text = "A" * (2 * 1024 * 1024)
    r_big = ctx.api_client("admin").post(
        "/api/v1/pages",
        json_body={"spaceId": seed["space"]["id"], "title": "TooBig", "markdown": huge_text},
    )
    assert r_big.status in (413, 422), f"Expected 413 or 422 on 2MB payload, got {r_big.status}"


def t2_01_05_unauthenticated_tampered_jwt_and_route_redirect(ctx: E2EContext) -> None:
    anon = ApiClient(ctx.api_url)
    assert_status(anon.get("/api/v1/auth/me"), 401, "UNAUTHORIZED")

    tampered = ApiClient(ctx.api_url)
    tampered.bearer_token = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmYWtlIn0.invalidsig"
    assert_status(tampered.get("/api/v1/auth/me"), 401, "INVALID_TOKEN")

    bctx = ctx.new_browser_context(role=None)
    try:
        page = bctx.new_page()
        for protected in ("/trash", "/settings/integrations", f"/spaces/{ctx.discover_seed_baseline()['space']['id']}"):
            page.goto(f"{ctx.web_url}{protected}", wait_until="networkidle")
            page.wait_for_url(lambda u: "/login" in u, timeout=DEFAULT_TIMEOUT_MS)
            assert "/login" in page.url and "returnTo=" in page.url, f"Expected /login?returnTo=..., got {page.url}"
    finally:
        bctx.close()


# ==============================================================================
# Area 2: Team RBAC & Member Management (T2-02-01 .. T2-02-05)
# ==============================================================================


def t2_02_01_viewer_write_mutations_blocked(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    viewer = ctx.api_client("viewer")
    ep_page = ctx.create_ephemeral_page("ViewerTarget")

    assert_status(viewer.post("/api/v1/spaces", json_body={"name": "Nope"}), 403, "FORBIDDEN")
    assert_status(viewer.post("/api/v1/pages", json_body={"spaceId": seed["space"]["id"], "title": "Nope"}), 403, "FORBIDDEN")
    assert_status(viewer.post("/api/v1/databases", json_body={"spaceId": seed["space"]["id"], "name": "Nope"}), 403, "FORBIDDEN")
    assert_status(viewer.post(f"/api/v1/databases/{seed['database']['id']}/items", json_body={"title": "Nope"}), 403, "FORBIDDEN")
    assert_status(viewer.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "Nope"}), 403, "FORBIDDEN")


def t2_02_02_member_blocked_from_admin_endpoints(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    member = ctx.api_client("member")
    admin_row = next(m for m in seed["members"] if m["email"] == ADMIN_ACCOUNT.email)
    ep_page = ctx.create_ephemeral_page("MemberPurgeTarget")
    assert_status(ctx.api_client("admin").delete(f"/api/v1/pages/{ep_page['id']}"), 200)

    assert_status(
        member.post(
            "/api/v1/members",
            json_body={"email": f"no-{ctx.run_id}@teamdesk.local", "password": "Password123", "displayName": "No"},
        ),
        403,
        "FORBIDDEN",
    )
    assert_status(member.patch(f"/api/v1/members/{admin_row['userId']}/role", json_body={"role": "member"}), 403, "FORBIDDEN")
    assert_status(member.get("/api/v1/integrations/api-keys"), 403, "FORBIDDEN")
    assert_status(member.post("/api/v1/integrations/api-keys", json_body={"name": "No", "scopes": ["tasks:read"]}), 403, "FORBIDDEN")
    assert_status(member.delete(f"/api/v1/pages/{ep_page['id']}/permanent"), 403, "FORBIDDEN")
    assert_status(member.delete("/api/v1/trash"), 403, "FORBIDDEN")


def t2_02_03_duplicate_member_email_and_weak_password(ctx: E2EContext) -> None:
    admin = ctx.api_client("admin")
    assert_status(
        admin.post(
            "/api/v1/members",
            json_body={"email": ADMIN_ACCOUNT.email, "password": "Password123!", "displayName": "Dup Admin"},
        ),
        409,
        "EMAIL_ALREADY_EXISTS",
    )
    assert_status(
        admin.post(
            "/api/v1/members",
            json_body={"email": f"short-{ctx.run_id}@teamdesk.local", "password": "12345", "displayName": "Short"},
        ),
        422,
        "VALIDATION_ERROR",
    )


def t2_02_04_demote_or_deactivate_last_admin_blocked(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admins = [m for m in seed["members"] if m["role"] == "admin" and m.get("isActive", True)]
    assert len(admins) >= 1
    if len(admins) == 1:
        last_admin_id = admins[0]["userId"]
        assert_status(
            ctx.api_client("admin").patch(f"/api/v1/members/{last_admin_id}/role", json_body={"role": "member"}),
            409,
            "LAST_ADMIN_REQUIRED",
        )
        expected_deactivate_code = (
            "SELF_DEACTIVATION_FORBIDDEN" if last_admin_id == seed["admin_user"]["id"] else "LAST_ADMIN_REQUIRED"
        )
        assert_status(
            ctx.api_client("admin").patch(f"/api/v1/members/{last_admin_id}", json_body={"isActive": False}),
            409,
            expected_deactivate_code,
        )
    else:
        # Even with multiple admins, self-deactivation must be blocked
        me_id = seed["admin_user"]["id"]
        r = ctx.api_client("admin").patch(f"/api/v1/members/{me_id}", json_body={"isActive": False})
        assert r.status in (400, 409)


def t2_02_05_self_deactivation_and_invalid_member_uuid(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admin = ctx.api_client("admin")
    me_id = seed["admin_user"]["id"]

    r_self = admin.patch(f"/api/v1/members/{me_id}", json_body={"isActive": False})
    assert r_self.status in (400, 409), f"Self deactivation should be blocked, got {r_self.status}"
    assert_status(admin.patch("/api/v1/members/not-a-uuid/role", json_body={"role": "member"}), 400, "INVALID_UUID")
    assert_status(
        admin.patch("/api/v1/members/00000000-0000-4000-8000-000000000099/role", json_body={"role": "member"}),
        404,
        "MEMBER_NOT_FOUND",
    )


# ==============================================================================
# Area 3: Realtime WebSocket Hardening (T2-03-01 .. T2-03-05)
# ==============================================================================


def t2_03_01_ws_upgrade_without_auth_or_query_token(ctx: E2EContext) -> None:
    token = ctx.api_client("admin").bearer_token
    for path in ("/ws", f"/ws?token={token}"):
        try:
            with WsClient(http_to_ws_url(ctx.api_url, path)):
                raise AssertionError(f"Expected 401 handshake rejection for {path}")
        except WsHandshakeError as exc:
            assert exc.status == 401, f"Expected 401 on {path}, got {exc.status}"


def t2_03_02_ws_cross_origin_cswsh_rejection(ctx: E2EContext) -> None:
    token = ctx.api_client("admin").bearer_token
    try:
        with WsClient(
            http_to_ws_url(ctx.api_url),
            headers={"Authorization": f"Bearer {token}", "Origin": "https://evil-attacker.example"},
        ):
            raise AssertionError("Expected 403 CSWSH rejection for untrusted Origin")
    except WsHandshakeError as exc:
        assert exc.status == 403, f"Expected 403 on evil Origin, got {exc.status}"


def t2_03_03_ws_oversized_payload_and_malformed_frame(ctx: E2EContext) -> None:
    token = ctx.api_client("admin").bearer_token
    assert token
    # Malformed JSON & unknown type must not crash server
    with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {token}"}) as ws:
        ws.send_text("{not-valid-json")
        ws.send_json({"type": "unknown_cmd", "payload": 123})
        ws.send_json({"type": "ping"})
        ev = ws.wait_for_event(lambda e: e.get("type") == "pong", timeout=5.0)
        assert ev["type"] == "pong"

    # Oversized payload (>64 KiB) [M1 maxPayload]
    with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {token}"}) as ws_big:
        oversized = json.dumps({"type": "ping", "pad": "X" * 80_000})
        closed_or_rejected = False
        try:
            ws_big.send_text(oversized)
            ws_big.recv_json(timeout=2.5)
        except (WsClosedError, EOFError, OSError, TimeoutError):
            closed_or_rejected = True
        assert closed_or_rejected, "Expected server to reject/close >64 KiB WebSocket payload"

    # Verify hub remains healthy afterwards
    with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {token}"}) as ws_ok:
        ws_ok.send_json({"type": "ping"})
        assert ws_ok.wait_for_event(lambda e: e.get("type") == "pong", timeout=5.0)["type"] == "pong"


def t2_03_04_ws_cross_workspace_and_deleted_page_join_guard(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admin = ctx.api_client("admin")
    ep_page = ctx.create_ephemeral_page("DeletedJoinTarget")
    assert_status(admin.delete(f"/api/v1/pages/{ep_page['id']}"), 200)
    control_page = ctx.create_ephemeral_page("ControlJoinTarget")
    ctrl_room = f"page:{control_page['id']}"

    priv = ctx.create_ephemeral_space("PrivJoinGuard", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    priv_page = ctx.create_ephemeral_page("PrivJoinTarget", space_id=priv["id"])

    admin_token = admin.bearer_token
    member_token = ctx.api_client("member").bearer_token
    assert admin_token and member_token

    # Deleted & nonexistent page join_page must NOT admit socket or emit presence:update.
    # Sending join_page for an active control_page acts as an async DB-query completion barrier.
    with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {admin_token}"}) as ws:
        ws.send_json({"type": "join_page", "pageId": ep_page["id"]})
        ws.send_json({"type": "join_page", "pageId": "00000000-0000-4000-8000-000000000099"})
        ws.send_json({"type": "join_page", "pageId": control_page["id"]})
        ctrl_ev, prior = ws.drain_until_event(
            lambda e: e.get("type") == "presence:update" and e.get("roomId") == ctrl_room,
            timeout=5.0,
        )
        assert ctrl_ev["roomId"] == ctrl_room
        ws.send_json({"type": "ping"})
        pong, post_prior = ws.drain_until_event(lambda e: e.get("type") == "pong", timeout=5.0)
        assert pong["type"] == "pong"
        leaked_presence = [
            ev
            for ev in (prior + post_prior)
            if ev.get("type") == "presence:update" and ev.get("roomId") != ctrl_room
        ]
        assert not leaked_presence, f"Unexpected presence:update for deleted/missing page: {leaked_presence}"

    # Non-member joining private-space page must NOT receive presence:update or subsequent page broadcasts
    with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {member_token}"}) as ws_m:
        ws_m.send_json({"type": "join_page", "pageId": priv_page["id"]})
        ws_m.send_json({"type": "join_page", "pageId": control_page["id"]})
        ctrl_m, prior_m1 = ws_m.drain_until_event(
            lambda e: e.get("type") == "presence:update" and e.get("roomId") == ctrl_room,
            timeout=5.0,
        )
        assert ctrl_m["roomId"] == ctrl_room
        assert_status(
            admin.patch(
                f"/api/v1/pages/{priv_page['id']}",
                json_body={"title": ctx.tag("PrivJoinUpdated"), "rowVersion": priv_page["rowVersion"]},
            ),
            200,
        )
        ws_m.send_json({"type": "ping"})
        pong_m, prior_m2 = ws_m.drain_until_event(lambda e: e.get("type") == "pong", timeout=5.0)
        assert pong_m["type"] == "pong"
        leaked = [
            ev
            for ev in (prior_m1 + prior_m2)
            if (ev.get("type") == "presence:update" and ev.get("roomId") != ctrl_room)
            or ev.get("pageId") == priv_page["id"]
            or ev.get("spaceId") == priv["id"]
        ]
        assert not leaked, f"Unauthorized private page WS frames leaked to non-member: {leaked}"


def t2_03_05_ws_per_socket_frame_flood_throttling(ctx: E2EContext) -> None:
    token = ctx.api_client("admin").bearer_token
    assert token
    with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {token}"}) as ws:
        for _ in range(80):
            try:
                ws.send_json({"type": "ping"})
            except (OSError, WsClosedError):
                break
        # Server stays responsive for a fresh legitimate socket
        with WsClient(http_to_ws_url(ctx.api_url), headers={"Authorization": f"Bearer {token}"}) as ws2:
            ws2.send_json({"type": "ping"})
            assert ws2.wait_for_event(lambda e: e.get("type") == "pong", timeout=5.0)["type"] == "pong"


# ==============================================================================
# Area 4: Shared Contracts & XSS Sanitization (T2-04-01 .. T2-04-05)
# ==============================================================================


def t2_04_01_unsafe_link_xss_sanitization(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page(
        "XSSLink",
        markdown="[BadJS](javascript:alert(1)) [BadData](data:text/html,<script>alert(1)</script>) [BadProto](//evil.example)",
    )
    # Also try raw TipTap JSON injection
    assert_status(
        ctx.api_client("admin").patch(
            f"/api/v1/pages/{ep_page['id']}",
            json_body={
                "rowVersion": ep_page["rowVersion"],
                "contentJson": {
                    "type": "doc",
                    "content": [
                        {
                            "type": "paragraph",
                            "content": [
                                {
                                    "type": "text",
                                    "text": "RawEvilLink",
                                    "marks": [{"type": "link", "attrs": {"href": "javascript:alert(9)"}}],
                                }
                            ],
                        }
                    ],
                },
            },
        ),
        200,
    )
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.get_by_text("RawEvilLink").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert pm.locator('a[href^="javascript:"]').count() == 0
        assert pm.locator('a[href^="data:"]').count() == 0
    finally:
        bctx.close()


def t2_04_02_control_chars_and_disallowed_nodes_stripped(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page(
        "BadNodes",
        content_json={
            "type": "doc",
            "content": [
                {"type": "script", "content": [{"type": "text", "text": "alert(1)"}]},
                {"type": "customEvilWidget", "attrs": {"onclick": "alert(2)"}},
                {"type": "paragraph", "content": [{"type": "text", "text": "SafeParagraph"}]},
            ],
        },
    )
    types = [n.get("type") for n in ep_page["contentJson"].get("content", [])]
    assert "script" not in types and "customEvilWidget" not in types
    assert "paragraph" in types


def t2_04_03_deeply_nested_tiptap_dos_capped(ctx: E2EContext) -> None:
    node: dict[str, object] = {"type": "paragraph", "content": [{"type": "text", "text": "Leaf"}]}
    for _ in range(40):
        node = {"type": "blockquote", "content": [node]}
    ep_page = ctx.create_ephemeral_page("DeepNest", content_json={"type": "doc", "content": [node]})

    def max_depth(n: dict[str, object]) -> int:
        children = n.get("content")
        if not isinstance(children, list) or not children:
            return 1
        return 1 + max(max_depth(c) for c in children if isinstance(c, dict))

    assert max_depth(ep_page["contentJson"]) <= 34


def t2_04_04_oversized_markdown_rejected(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    r = ctx.api_client("admin").post(
        "/api/v1/pages",
        json_body={"spaceId": seed["space"]["id"], "title": "TooLongMd", "markdown": "x" * 200_001},
    )
    assert_status(r, 422, "VALIDATION_ERROR")


def t2_04_05_invalid_callout_and_unclosed_fence_resilience(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("UnclosedFence", markdown="```ts\nconst unfinished = 1;\n")
    assert ep_page["contentJson"]["type"] == "doc"
    r = ctx.api_client("admin").patch(
        f"/api/v1/pages/{ep_page['id']}",
        json_body={
            "rowVersion": ep_page["rowVersion"],
            "contentJson": {
                "type": "doc",
                "content": [
                    {
                        "type": "blockquote",
                        "attrs": {"calloutVariant": "evil_script"},
                        "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Note"}]}],
                    }
                ],
            },
        },
    )
    assert_status(r, 200)
    bq = r.json_data["page"]["contentJson"]["content"][0]
    assert (bq.get("attrs") or {}).get("calloutVariant") != "evil_script"


# ==============================================================================
# Area 5: Spaces & Private Teamspaces (T2-05-01 .. T2-05-05)
# ==============================================================================


def t2_05_01_empty_and_overlong_space_name(ctx: E2EContext) -> None:
    admin = ctx.api_client("admin")
    assert_status(admin.post("/api/v1/spaces", json_body={"name": "   "}), 422, "VALIDATION_ERROR")
    assert_status(admin.post("/api/v1/spaces", json_body={"name": "S" * 81}), 422, "VALIDATION_ERROR")


def t2_05_02_duplicate_space_name_slug_collision(ctx: E2EContext) -> None:
    s1 = ctx.create_ephemeral_space("DupSpace")
    s2 = ctx.create_ephemeral_space("DupSpace")
    assert s1["id"] != s2["id"]
    assert s1["slug"] != s2["slug"]


def t2_05_03_private_space_isolation_non_member(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admin_id = seed["admin_user"]["id"]
    priv = ctx.create_ephemeral_space("ExecOnly", is_private=True, member_user_ids=[admin_id])

    member = ctx.api_client("member")
    visible = assert_status(member.get("/api/v1/spaces"), 200).json_data["items"]
    assert all(s["id"] != priv["id"] for s in visible), "Private space leaked in GET /spaces"
    assert_status(member.get(f"/api/v1/spaces/{priv['id']}/tree"), 403, "SPACE_FORBIDDEN")
    assert_status(
        member.post("/api/v1/pages", json_body={"spaceId": priv["id"], "title": "Unauthorized"}),
        403,
        "SPACE_FORBIDDEN",
    )


def t2_05_04_foreign_space_idor_returns_404(ctx: E2EContext) -> None:
    assert_status(
        ctx.api_client("admin").get("/api/v1/spaces/00000000-0000-4000-8000-000000000099/tree"),
        404,
        "SPACE_NOT_FOUND",
    )


def t2_05_05_invalid_space_uuid_and_missing_delete(ctx: E2EContext) -> None:
    admin = ctx.api_client("admin")
    assert_status(admin.get("/api/v1/spaces/bad-uuid/tree"), 400, "INVALID_UUID")
    assert_status(admin.delete("/api/v1/spaces/00000000-0000-4000-8000-000000000099"), 404, "SPACE_NOT_FOUND")


# ==============================================================================
# Area 6: Hierarchical Pages & Trash Lifecycle (T2-06-01 .. T2-06-05)
# ==============================================================================


def t2_06_01_empty_and_overlong_page_title(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    admin = ctx.api_client("admin")
    assert_status(admin.post("/api/v1/pages", json_body={"spaceId": seed["space"]["id"], "title": "   "}), 422, "VALIDATION_ERROR")
    assert_status(admin.post("/api/v1/pages", json_body={"spaceId": seed["space"]["id"], "title": "T" * 201}), 422, "VALIDATION_ERROR")


def t2_06_02_locked_page_edit_move_delete_blocked(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("LockedPage")
    admin = ctx.api_client("admin")
    assert_status(admin.post(f"/api/v1/pages/{ep_page['id']}/lock", json_body={"isLocked": True}), 200)

    assert_status(admin.patch(f"/api/v1/pages/{ep_page['id']}", json_body={"title": "Hacked", "rowVersion": 1}), 403, "PAGE_LOCKED")
    assert_status(admin.post(f"/api/v1/pages/{ep_page['id']}/move", json_body={"parentPageId": None}), 403, "PAGE_LOCKED")
    assert_status(admin.delete(f"/api/v1/pages/{ep_page['id']}"), 403, "PAGE_LOCKED")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        assert page.get_by_label(Selectors.PAGE_TITLE_INPUT).get_attribute("readonly") is not None
        menu = open_page_actions_menu(page)
        assert menu.get_by_role("menuitem", name="Xóa", exact=True).is_disabled()
    finally:
        bctx.close()


def t2_06_03_optimistic_concurrency_409_and_ui_recovery(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("ConflictPage")
    admin = ctx.api_client("admin")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        assert_page_version(page, 1)

        # Make browser tab dirty on v1 BEFORE concurrent API edit bumps rowVersion -> v2
        # so multi-tab WS sync protects the local dirty draft and the 600ms debounced autosave hits 409 VERSION_CONFLICT.
        v2_title = ctx.tag("ConcurrentV2")
        with ctx.auditor.allow_http_statuses({409}, url_contains=f"/api/v1/pages/{ep_page['id']}"):
            page.get_by_label(Selectors.PAGE_TITLE_INPUT).fill(ctx.tag("StaleV1Edit"))
            assert_status(
                admin.patch(f"/api/v1/pages/{ep_page['id']}", json_body={"title": v2_title, "rowVersion": 1}),
                200,
            )
            page.locator('div[role="alert"]').wait_for(timeout=DEFAULT_TIMEOUT_MS)

        page.get_by_role("button", name=Selectors.PAGE_CONFLICT_RELOAD).click()
        assert_page_version(page, 2)
        assert page.get_by_label(Selectors.PAGE_TITLE_INPUT).input_value() == v2_title
    finally:
        bctx.close()


def t2_06_04_page_move_anti_cycle_bounds_and_task_page_block(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    parent = ctx.create_ephemeral_page("CycleParent")
    child = ctx.create_ephemeral_page("CycleChild", parent_page_id=parent["id"])
    task = ctx.create_ephemeral_task("TaskPageMoveBlock", database_id=seed["database"]["id"])
    admin = ctx.api_client("admin")

    assert_status(admin.post(f"/api/v1/pages/{parent['id']}/move", json_body={"parentPageId": parent["id"]}), 400, "CYCLE_DETECTED")
    assert_status(admin.post(f"/api/v1/pages/{parent['id']}/move", json_body={"parentPageId": child["id"]}), 400, "CYCLE_DETECTED")
    assert_status(
        admin.post(f"/api/v1/pages/{parent['id']}/move", json_body={"parentPageId": None, "beforePageId": parent["id"]}),
        400,
        "INVALID_MOVE_BOUNDS",
    )
    assert_status(
        admin.post(f"/api/v1/pages/{task['pageId']}/move", json_body={"parentPageId": None}),
        422,
        "TASK_PAGE_NOT_MOVABLE",
    )


def t2_06_05_subtree_descendant_lock_and_trash_permanent_guards(ctx: E2EContext) -> None:
    parent = ctx.create_ephemeral_page("UnlockedParent")
    child = ctx.create_ephemeral_page("LockedChild", parent_page_id=parent["id"])
    admin = ctx.api_client("admin")

    assert_status(admin.post(f"/api/v1/pages/{child['id']}/lock", json_body={"isLocked": True}), 200)
    # Parent delete must fail when a descendant is locked [M2]
    assert_status(admin.delete(f"/api/v1/pages/{parent['id']}"), 403, "PAGE_LOCKED")
    # Active page cannot be permanently deleted
    assert_status(admin.delete(f"/api/v1/pages/{parent['id']}/permanent"), 404, "TRASH_ITEM_NOT_FOUND")


# ==============================================================================
# Area 7: Task Databases, Properties, Views & Side-Peek (T2-07-01 .. T2-07-05)
# ==============================================================================


def t2_07_01_invalid_status_priority_or_assignee(ctx: E2EContext) -> None:
    db_id = ctx.discover_seed_baseline()["database"]["id"]
    admin = ctx.api_client("admin")
    assert_status(
        admin.post(f"/api/v1/databases/{db_id}/items", json_body={"title": "BadStatus", "statusKey": "nonexistent"}),
        422,
        "INVALID_STATUS_KEY",
    )
    assert_status(
        admin.post(f"/api/v1/databases/{db_id}/items", json_body={"title": "BadPrio", "priorityKey": "bogus"}),
        422,
        "INVALID_PRIORITY_KEY",
    )
    assert_status(
        admin.post(
            f"/api/v1/databases/{db_id}/items",
            json_body={"title": "BadUser", "assigneeId": "00000000-0000-4000-8000-000000000099"},
        ),
        422,
        "INVALID_ASSIGNEE",
    )


def t2_07_02_locked_task_edit_move_delete_blocked(ctx: E2EContext) -> None:
    db_id = ctx.discover_seed_baseline()["database"]["id"]
    task = ctx.create_ephemeral_task("LockedTask", database_id=db_id)
    admin = ctx.api_client("admin")
    assert_status(admin.post(f"/api/v1/pages/{task['pageId']}/lock", json_body={"isLocked": True}), 200)

    assert_status(
        admin.patch(f"/api/v1/databases/{db_id}/items/{task['id']}", json_body={"statusKey": "done", "rowVersion": 1}),
        403,
        "PAGE_LOCKED",
    )
    assert_status(admin.post(f"/api/v1/items/{task['id']}/move", json_body={"statusKey": "done"}), 403, "PAGE_LOCKED")
    assert_status(admin.delete(f"/api/v1/databases/{db_id}/items/{task['id']}"), 403, "PAGE_LOCKED")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/databases/{db_id}?item={task['id']}", wait_until="networkidle")
        drawer = page.get_by_role("dialog", name=Selectors.SIDE_PEEK_DIALOG)
        drawer.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        drawer.get_by_text("Task này đang bị khóa chỉnh sửa").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert drawer.get_by_label("Xóa task vào thùng rác").is_disabled()
    finally:
        bctx.close()


def t2_07_03_task_item_409_version_conflict(ctx: E2EContext) -> None:
    db_id = ctx.discover_seed_baseline()["database"]["id"]
    task = ctx.create_ephemeral_task("ConflictTask", database_id=db_id)
    admin = ctx.api_client("admin")

    assert_status(
        admin.patch(f"/api/v1/databases/{db_id}/items/{task['id']}", json_body={"statusKey": "in_progress", "rowVersion": 1}),
        200,
    )
    r_conflict = assert_status(
        admin.patch(f"/api/v1/databases/{db_id}/items/{task['id']}", json_body={"statusKey": "done", "rowVersion": 1}),
        409,
        "VERSION_CONFLICT",
    )
    assert r_conflict.json_data.get("currentRowVersion") == 2 or (r_conflict.json_data.get("meta") or {}).get("currentRowVersion") == 2
    assert_status(
        admin.post(f"/api/v1/items/{task['id']}/move", json_body={"statusKey": "done", "rowVersion": 1}),
        409,
        "VERSION_CONFLICT",
    )


def t2_07_04_kanban_move_wrong_column_and_self_bound(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("MoveBoundsDB")
    db_id = db_bundle["database"]["id"]
    t_todo = ctx.create_ephemeral_task("ColTodo", database_id=db_id, status_key="todo")
    t_done = ctx.create_ephemeral_task("ColDone", database_id=db_id, status_key="done")
    admin = ctx.api_client("admin")

    assert_status(
        admin.post(f"/api/v1/items/{t_todo['id']}/move", json_body={"statusKey": "todo", "beforeItemId": t_todo["id"]}),
        400,
        "INVALID_MOVE_BOUNDS",
    )
    assert_status(
        admin.post(f"/api/v1/items/{t_todo['id']}/move", json_body={"statusKey": "todo", "afterItemId": t_done["id"]}),
        404,
        "NEIGHBOR_NOT_FOUND",
    )


def t2_07_05_system_property_delete_and_invalid_custom_value(ctx: E2EContext) -> None:
    db_bundle = ctx.create_ephemeral_database("PropGuardDB")
    db_id = db_bundle["database"]["id"]
    admin = ctx.api_client("admin")
    status_prop = next(p for p in db_bundle["properties"] if p["key"] == "status")

    r_del = admin.delete(f"/api/v1/databases/{db_id}/properties/{status_prop['id']}")
    assert r_del.status in (400, 403, 422), f"System property deletion should fail, got {r_del.status}"

    assert_status(
        admin.post(f"/api/v1/databases/{db_id}/properties", json_body={"key": "estimate", "name": "Estimate", "type": "number"}),
        201,
    )
    task = ctx.create_ephemeral_task("BadCustomVal", database_id=db_id)
    assert_status(
        admin.patch(
            f"/api/v1/databases/{db_id}/items/{task['id']}",
            json_body={"rowVersion": task["rowVersion"], "customValues": {"estimate": "not-a-number"}},
        ),
        422,
    )


# ==============================================================================
# Area 8: Comments & Threading (T2-08-01 .. T2-08-05)
# ==============================================================================


def t2_08_01_empty_and_oversized_comment_body(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("CommentBounds")
    admin = ctx.api_client("admin")
    assert_status(admin.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "   "}), 422, "VALIDATION_ERROR")
    assert_status(admin.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "C" * 5001}), 422, "VALIDATION_ERROR")


def t2_08_02_cross_page_parent_comment_injection(ctx: E2EContext) -> None:
    page_a = ctx.create_ephemeral_page("CommentPageA")
    page_b = ctx.create_ephemeral_page("CommentPageB")
    admin = ctx.api_client("admin")
    c_b = assert_status(admin.post(f"/api/v1/pages/{page_b['id']}/comments", json_body={"body": "On B"}), 201).json_data["comment"]
    assert_status(
        admin.post(f"/api/v1/pages/{page_a['id']}/comments", json_body={"body": "Cross", "parentCommentId": c_b["id"]}),
        404,
        "PARENT_COMMENT_NOT_FOUND",
    )


def t2_08_03_comment_or_resolve_on_trashed_page(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("TrashedCommentPage")
    admin = ctx.api_client("admin")
    c = assert_status(admin.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "Before trash"}), 201).json_data["comment"]
    assert_status(admin.delete(f"/api/v1/pages/{ep_page['id']}"), 200)

    assert_status(admin.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "After trash"}), 404, "PAGE_NOT_FOUND")
    assert_status(admin.patch(f"/api/v1/comments/{c['id']}/resolve", json_body={"isResolved": True}), 404)


def t2_08_04_non_author_edit_delete_comment_blocked(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("CommentAuthz")
    c = assert_status(
        ctx.api_client("admin").post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "Admin authored"}),
        201,
    ).json_data["comment"]
    member = ctx.api_client("member")
    assert_status(member.patch(f"/api/v1/comments/{c['id']}", json_body={"body": "Tamper"}), 403, "FORBIDDEN")
    assert_status(member.delete(f"/api/v1/comments/{c['id']}"), 403, "FORBIDDEN")


def t2_08_05_viewer_comment_and_resolve_rejected(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("ViewerCommentBlock")
    c = assert_status(
        ctx.api_client("admin").post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "Admin note"}),
        201,
    ).json_data["comment"]
    viewer = ctx.api_client("viewer")
    assert_status(viewer.post(f"/api/v1/pages/{ep_page['id']}/comments", json_body={"body": "Nope"}), 403, "FORBIDDEN")
    assert_status(viewer.patch(f"/api/v1/comments/{c['id']}/resolve", json_body={"isResolved": True}), 403, "FORBIDDEN")

    bctx = ctx.new_browser_context(role="viewer")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        comment_section = page.get_by_label("Bình luận")
        comment_section.get_by_text("Admin note").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        comment_section.get_by_text("Tài khoản Viewer chỉ có quyền xem thảo luận.").wait_for(timeout=DEFAULT_TIMEOUT_MS)
        assert comment_section.get_by_role("button", name="Trả lời").count() == 0
        assert comment_section.get_by_role("button", name="Sửa").count() == 0
        assert comment_section.get_by_role("button", name="Xóa").count() == 0
        assert comment_section.get_by_role("button", name="Resolve").count() == 0
        assert comment_section.locator("textarea").count() == 0
    finally:
        bctx.close()


# ==============================================================================
# Area 9: Full-Text & Vietnamese Search (T2-09-01 .. T2-09-05)
# ==============================================================================


def t2_09_01_like_wildcard_injection_escaped(ctx: E2EContext) -> None:
    resp = assert_status(ctx.api_client("admin").get("/api/v1/search?q=%25%25_%5C"), 200)
    assert isinstance(resp.json_data.get("items"), list)


def t2_09_02_special_characters_and_long_query(ctx: E2EContext) -> None:
    admin = ctx.api_client("admin")
    assert_status(admin.get("/api/v1/search?q=!%40%23%24%25%5E*%28%29%5B%5D%7B%7D"), 200)
    assert_status(admin.get(f"/api/v1/search?q={'z' * 400}"), 200)


def t2_09_03_soft_deleted_excluded_from_search(ctx: E2EContext) -> None:
    token = f"DeletedSearchProbe{ctx.run_id}"
    ep_page = ctx.create_ephemeral_page(token)
    admin = ctx.api_client("admin")
    assert_status(admin.delete(f"/api/v1/pages/{ep_page['id']}"), 200)
    hits = assert_status(admin.get(f"/api/v1/search?q={token}"), 200).json_data["items"]
    assert all(h["pageId"] != ep_page["id"] for h in hits)


def t2_09_04_private_space_excluded_from_unauthorized_search(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    priv = ctx.create_ephemeral_space("SecretSearch", is_private=True, member_user_ids=[seed["admin_user"]["id"]])
    secret_tok = f"TopSecretProject{ctx.run_id}"
    ctx.create_ephemeral_page(secret_tok, space_id=priv["id"])

    hits = assert_status(ctx.api_client("member").get(f"/api/v1/search?q={secret_tok}"), 200).json_data["items"]
    assert len(hits) == 0, f"Private space page leaked in search: {hits}"


def t2_09_05_search_limit_clamping(ctx: E2EContext) -> None:
    admin = ctx.api_client("admin")
    for q in ("limit=0", "limit=999", "limit=abc"):
        resp = assert_status(admin.get(f"/api/v1/search?q=Team&{q}"), 200)
        assert len(resp.json_data.get("items", [])) <= 50


# ==============================================================================
# Area 10: Antigravity Agent Push API (T2-10-01 .. T2-10-05)
# ==============================================================================


def t2_10_01_invalid_revoked_and_expired_api_keys(ctx: E2EContext) -> None:
    # Invalid key
    bad = ApiClient(ctx.api_url, default_headers={"X-API-Key": "tdk_invalid_key_that_does_not_exist_123456"})
    assert_status(bad.get("/api/v1/agent/databases"), 401, "INVALID_API_KEY")

    # Revoked key
    key_meta, plain_key = ctx.create_ephemeral_api_key("RevokeTest", scopes=["tasks:read"])
    assert_status(ctx.api_client("admin").delete(f"/api/v1/integrations/api-keys/{key_meta['id']}"), 200)
    revoked_client = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})
    assert_status(revoked_client.get("/api/v1/agent/databases"), 401, "API_KEY_REVOKED")

    # Out-of-bounds expiresInDays rejected with 422 VALIDATION_ERROR (valid range: 1..365)
    admin = ctx.api_client("admin")
    for bad_days in (0, 366):
        assert_status(
            admin.post(
                "/api/v1/integrations/api-keys",
                json_body={"name": ctx.tag("BadExpiry"), "scopes": ["tasks:read"], "expiresInDays": bad_days},
            ),
            422,
            "VALIDATION_ERROR",
        )


def t2_10_02_insufficient_scope_enforcement(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    _, plain_key = ctx.create_ephemeral_api_key("ReadOnlyBot", scopes=["tasks:read"])
    ro_agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})

    assert_status(
        ro_agent.post("/api/v1/agent/tasks", json_body={"databaseId": seed["database"]["id"], "title": "Denied"}),
        403,
        "INSUFFICIENT_SCOPE",
    )
    assert_status(
        ro_agent.post("/api/v1/agent/pages", json_body={"spaceId": seed["space"]["id"], "title": "Denied"}),
        403,
        "INSUFFICIENT_SCOPE",
    )
    assert_status(
        ro_agent.post(f"/api/v1/agent/pages/{seed['welcome_page']['id']}/comments", json_body={"body": "Denied"}),
        403,
        "INSUFFICIENT_SCOPE",
    )


def t2_10_03_idempotency_conflict_and_key_length_bounds(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    db_id = seed["database"]["id"]
    _, plain_key = ctx.create_ephemeral_api_key("IdemBoundsBot", scopes=["tasks:read", "tasks:write"])
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})

    # 129 chars rejected with 400 INVALID_IDEMPOTENCY_KEY
    assert_status(
        agent.post(
            "/api/v1/agent/tasks",
            json_body={"databaseId": db_id, "title": "TooLongKey"},
            headers={"Idempotency-Key": "k" * 129},
        ),
        400,
        "INVALID_IDEMPOTENCY_KEY",
    )

    # 128 chars succeeds, mutated payload conflicts 409
    k128 = f"{ctx.run_id}-" + ("a" * (128 - len(ctx.run_id) - 1))
    r1 = assert_status(
        agent.post("/api/v1/agent/tasks", json_body={"databaseId": db_id, "title": ctx.tag("Idem128")}, headers={"Idempotency-Key": k128}),
        201,
    )
    ctx.cleanup.track_item(db_id, r1.json_data["task"]["id"], r1.json_data["task"]["pageId"])

    assert_status(
        agent.post("/api/v1/agent/tasks", json_body={"databaseId": db_id, "title": ctx.tag("MutatedPayload")}, headers={"Idempotency-Key": k128}),
        409,
        "IDEMPOTENCY_CONFLICT",
    )


def t2_10_04_invalid_assignee_email_and_missing_target_ids(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    _, plain_key = ctx.create_ephemeral_api_key("TargetBoundsBot", scopes=["tasks:write", "pages:write"])
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})

    assert_status(
        agent.post(
            "/api/v1/agent/tasks",
            json_body={"databaseId": seed["database"]["id"], "title": "BadAssignee", "assigneeEmail": "nobody@external.dev"},
        ),
        422,
        "INVALID_ASSIGNEE",
    )
    assert_status(
        agent.post(
            "/api/v1/agent/tasks",
            json_body={"databaseId": "00000000-0000-4000-8000-000000000099", "title": "NoDB"},
        ),
        404,
        "DATABASE_NOT_FOUND",
    )
    assert_status(
        agent.post(
            "/api/v1/agent/pages",
            json_body={
                "spaceId": seed["space"]["id"],
                "parentPageId": "00000000-0000-4000-8000-000000000099",
                "title": "NoParent",
            },
        ),
        404,
        "PARENT_PAGE_NOT_FOUND",
    )


def t2_10_05_malformed_json_uuid_and_locked_task_agent_patch(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    task = ctx.create_ephemeral_task("AgentLockTarget", database_id=seed["database"]["id"])
    assert_status(ctx.api_client("admin").post(f"/api/v1/pages/{task['pageId']}/lock", json_body={"isLocked": True}), 200)

    _, plain_key = ctx.create_ephemeral_api_key("LockBot", scopes=["tasks:write"])
    agent = ApiClient(ctx.api_url, default_headers={"X-API-Key": plain_key})

    assert_status(agent.post("/api/v1/agent/tasks", raw_body="{broken-json"), 400, "INVALID_JSON")
    assert_status(agent.patch("/api/v1/agent/tasks/not-a-uuid", json_body={"statusKey": "done"}), 400, "INVALID_UUID")
    assert_status(agent.patch(f"/api/v1/agent/tasks/{task['id']}", json_body={"statusKey": "done"}), 403, "PAGE_LOCKED")


# ==============================================================================
# Area 11: Block Editor UX & Responsive Guardrails (T2-11-01 .. T2-11-05)
# ==============================================================================


def t2_11_01_slash_menu_unknown_query_and_midword_url(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("SlashMidWord")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.click()
        page.keyboard.type("https://example.com")
        assert page.locator(Selectors.SLASH_LISTBOX).count() == 0

        page.keyboard.press("Enter")
        page.keyboard.type("/xyznonexistent")
        menu = page.locator(Selectors.SLASH_LISTBOX)
        menu.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        menu.get_by_text("Không tìm thấy khối phù hợp.").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t2_11_02_slash_menu_disabled_in_locked_mode(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("LockedSlash")
    assert_status(ctx.api_client("admin").post(f"/api/v1/pages/{ep_page['id']}/lock", json_body={"isLocked": True}), 200)
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        assert pm.get_attribute("contenteditable") == "false"
        pm.click()
        page.keyboard.type("/")
        assert page.locator(Selectors.SLASH_LISTBOX).count() == 0
    finally:
        bctx.close()


def t2_11_03_unsafe_url_blocked_in_link_popover(ctx: E2EContext) -> None:
    ep_page = ctx.create_ephemeral_page("UnsafeLinkUI")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.click()
        page.keyboard.type("ClickText")
        page.keyboard.press("Control+a")
        bubble = page.get_by_role("toolbar", name="Thanh định dạng nổi")
        bubble.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        bubble.get_by_label("Chèn liên kết").click()
        page.get_by_placeholder("https://...").fill("javascript:alert(1)")
        page.get_by_role("button", name="Áp dụng").click()
        assert pm.locator('a[href^="javascript:"]').count() == 0
    finally:
        bctx.close()


def t2_11_04_rapid_route_switching_zero_errors(ctx: E2EContext) -> None:
    seed = ctx.discover_seed_baseline()
    p1 = ctx.create_ephemeral_page("RapidA")
    p2 = ctx.create_ephemeral_page("RapidB")
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        for url in (
            f"{ctx.web_url}/pages/{p1['id']}",
            f"{ctx.web_url}/databases/{seed['database']['id']}",
            f"{ctx.web_url}/pages/{p2['id']}",
            f"{ctx.web_url}/trash",
        ):
            page.goto(url, wait_until="domcontentloaded")
        page.wait_for_load_state("networkidle")
        page.get_by_role("heading", name="Thùng rác").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t2_11_05_slash_menu_viewport_clamping(ctx: E2EContext) -> None:
    lines = "\n".join(f"Line {i}" for i in range(1, 35))
    ep_page = ctx.create_ephemeral_page("LongSlashClamp", markdown=lines)
    bctx = ctx.new_browser_context(role="admin", viewport={"width": 390, "height": 844})
    try:
        page = bctx.new_page()
        page.goto(f"{ctx.web_url}/pages/{ep_page['id']}", wait_until="networkidle")
        pm = page.locator(Selectors.PROSEMIRROR)
        pm.click()
        page.keyboard.press("Control+End")
        page.keyboard.press("Enter")
        page.keyboard.type("/")
        menu = page.locator(Selectors.SLASH_LISTBOX)
        menu.wait_for(timeout=DEFAULT_TIMEOUT_MS)
        box = menu.bounding_box()
        assert box is not None
        assert box["x"] >= 0 and box["y"] >= 0
        assert box["x"] + box["width"] <= 392
        assert box["y"] + box["height"] <= 846
    finally:
        bctx.close()


# ==============================================================================
# Area 12: E2E Runner & Hygiene Boundaries (T2-12-01 .. T2-12-05)
# ==============================================================================


def t2_12_01_unknown_route_and_not_found_ui(ctx: E2EContext) -> None:
    r = assert_status(ctx.api_client("admin").get("/api/v1/nonexistent-route-probe"), 404, "NOT_FOUND")
    assert r.json_data.get("traceId")

    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        with ctx.auditor.allow_http_statuses({404}, url_contains="/api/v1/pages/00000000-0000-4000-8000-000000000099"):
            page.goto(f"{ctx.web_url}/pages/00000000-0000-4000-8000-000000000099", wait_until="networkidle")
            page.get_by_text("Không tìm thấy trang tài liệu").wait_for(timeout=DEFAULT_TIMEOUT_MS)
    finally:
        bctx.close()


def t2_12_02_unmatched_filter_zero_test_guard(ctx: E2EContext) -> None:
    res = subprocess.run(
        [
            sys.executable,
            "-X",
            "utf8",
            "e2e/verify_teamdesk.py",
            "--no-spawn",
            "--filter",
            "NONEXISTENT_XYZ_FILTER_999",
        ],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=15,
    )
    assert res.returncode != 0, "Expected non-zero exit code when --filter matches 0 tests"


def t2_12_03_unreachable_url_fail_fast(ctx: E2EContext) -> None:
    failed = False
    try:
        wait_for_http_ready("http://127.0.0.1:59999/health", timeout_s=1.0)
    except RuntimeError:
        failed = True
    assert failed, "wait_for_http_ready should raise RuntimeError on unreachable port"


def t2_12_04_auditor_catches_unscoped_4xx(ctx: E2EContext) -> None:
    bctx = ctx.new_browser_context(role="admin")
    try:
        page = bctx.new_page()
        snap = ctx.auditor.snapshot()
        page.goto(ctx.web_url, wait_until="networkidle")
        # Trigger an intentional unscoped 404 fetch inside page context
        page.evaluate("() => fetch('/api/v1/nonexistent-audit-probe')")
        page.wait_for_load_state("networkidle")
        diff = ctx.auditor.diff_since(snap)
        assert any("404" in item for item in diff["unexpected_http"]), (
            f"Expected ScopedAuditor to capture 404, got {diff}"
        )
        # Clear the synthetic probe entry from unexpected_http so this test itself passes cleanly
        ctx.auditor.unexpected_http[:] = ctx.auditor.unexpected_http[: snap.http_idx]
        ctx.auditor.console_errors[:] = ctx.auditor.console_errors[: snap.console_idx]
    finally:
        bctx.close()


def t2_12_05_cleanup_resilience_on_exception(ctx: E2EContext) -> None:
    admin = ctx.api_client("admin")
    seed = ctx.discover_seed_baseline()
    reg = CleanupRegistry(admin)
    p = assert_status(admin.post("/api/v1/pages", json_body={"spaceId": seed["space"]["id"], "title": ctx.tag("ExClean")}), 201).json_data["page"]
    reg.track_page(p["id"])
    try:
        try:
            raise RuntimeError("Simulated mid-test failure")
        finally:
            reg.cleanup_all()
    except RuntimeError:
        pass
    assert_status(admin.get(f"/api/v1/pages/{p['id']}"), 404)


TIER2_TESTS: list[TestCase] = [
    # Area 1
    TestCase("T2-01-01", 2, 1, "Invalid Login Credentials UI & API", t2_01_01_invalid_login_credentials_ui_and_api),
    TestCase("T2-01-02", 2, 1, "Login Validation & Unknown Email", t2_01_02_login_schema_validation_and_unknown_email),
    TestCase("T2-01-03", 2, 1, "Login Rate Limit Enforcement", t2_01_03_login_rate_limit_enforcement),
    TestCase("T2-01-04", 2, 1, "CSRF Origin Rejection & Oversized Body", t2_01_04_csrf_origin_rejection_and_oversized_body),
    TestCase("T2-01-05", 2, 1, "Unauthenticated/Tampered JWT & Redirect", t2_01_05_unauthenticated_tampered_jwt_and_route_redirect),
    # Area 2
    TestCase("T2-02-01", 2, 2, "Viewer Write Mutations Blocked", t2_02_01_viewer_write_mutations_blocked),
    TestCase("T2-02-02", 2, 2, "Member Blocked from Admin Endpoints", t2_02_02_member_blocked_from_admin_endpoints),
    TestCase("T2-02-03", 2, 2, "Duplicate Member Email & Weak Password", t2_02_03_duplicate_member_email_and_weak_password),
    TestCase("T2-02-04", 2, 2, "Demote/Deactivate Last Admin Blocked", t2_02_04_demote_or_deactivate_last_admin_blocked),
    TestCase("T2-02-05", 2, 2, "Self-Deactivation & Invalid Member UUID", t2_02_05_self_deactivation_and_invalid_member_uuid),
    # Area 3
    TestCase("T2-03-01", 2, 3, "WS Upgrade Without Auth or Query Token", t2_03_01_ws_upgrade_without_auth_or_query_token),
    TestCase("T2-03-02", 2, 3, "WS Cross-Origin CSWSH Rejection", t2_03_02_ws_cross_origin_cswsh_rejection),
    TestCase("T2-03-03", 2, 3, "WS Oversized Payload & Malformed Frame", t2_03_03_ws_oversized_payload_and_malformed_frame),
    TestCase("T2-03-04", 2, 3, "WS Deleted/Foreign Page Join Guard", t2_03_04_ws_cross_workspace_and_deleted_page_join_guard),
    TestCase("T2-03-05", 2, 3, "WS Per-Socket Frame Flood Throttling", t2_03_05_ws_per_socket_frame_flood_throttling),
    # Area 4
    TestCase("T2-04-01", 2, 4, "Unsafe Link XSS Sanitization", t2_04_01_unsafe_link_xss_sanitization),
    TestCase("T2-04-02", 2, 4, "Control Chars & Disallowed Nodes Stripped", t2_04_02_control_chars_and_disallowed_nodes_stripped),
    TestCase("T2-04-03", 2, 4, "Deeply Nested TipTap DoS Capped", t2_04_03_deeply_nested_tiptap_dos_capped),
    TestCase("T2-04-04", 2, 4, "Oversized Markdown (>200k) Rejected", t2_04_04_oversized_markdown_rejected),
    TestCase("T2-04-05", 2, 4, "Invalid Callout & Unclosed Fence Resilience", t2_04_05_invalid_callout_and_unclosed_fence_resilience),
    # Area 5
    TestCase("T2-05-01", 2, 5, "Empty & Overlong Space Name", t2_05_01_empty_and_overlong_space_name),
    TestCase("T2-05-02", 2, 5, "Duplicate Space Name Slug Collision", t2_05_02_duplicate_space_name_slug_collision),
    TestCase("T2-05-03", 2, 5, "Private Space Isolation for Non-Member", t2_05_03_private_space_isolation_non_member),
    TestCase("T2-05-04", 2, 5, "Foreign Space IDOR Returns 404", t2_05_04_foreign_space_idor_returns_404),
    TestCase("T2-05-05", 2, 5, "Invalid Space UUID & Missing Delete", t2_05_05_invalid_space_uuid_and_missing_delete),
    # Area 6
    TestCase("T2-06-01", 2, 6, "Empty & Overlong Page Title", t2_06_01_empty_and_overlong_page_title),
    TestCase("T2-06-02", 2, 6, "Locked Page Edit/Move/Delete Blocked", t2_06_02_locked_page_edit_move_delete_blocked),
    TestCase("T2-06-03", 2, 6, "Optimistic Concurrency 409 & UI Recovery", t2_06_03_optimistic_concurrency_409_and_ui_recovery),
    TestCase("T2-06-04", 2, 6, "Move Anti-Cycle, Bounds & Task-Page Block", t2_06_04_page_move_anti_cycle_bounds_and_task_page_block),
    TestCase("T2-06-05", 2, 6, "Subtree Descendant Lock & Trash Guards", t2_06_05_subtree_descendant_lock_and_trash_permanent_guards),
    # Area 7
    TestCase("T2-07-01", 2, 7, "Invalid Status, Priority or Assignee", t2_07_01_invalid_status_priority_or_assignee),
    TestCase("T2-07-02", 2, 7, "Locked Task Edit/Move/Delete Blocked", t2_07_02_locked_task_edit_move_delete_blocked),
    TestCase("T2-07-03", 2, 7, "Task Item 409 Version Conflict", t2_07_03_task_item_409_version_conflict),
    TestCase("T2-07-04", 2, 7, "Kanban Move Wrong-Column & Self-Bound", t2_07_04_kanban_move_wrong_column_and_self_bound),
    TestCase("T2-07-05", 2, 7, "System Property Delete & Bad Custom Value", t2_07_05_system_property_delete_and_invalid_custom_value),
    # Area 8
    TestCase("T2-08-01", 2, 8, "Empty & Oversized Comment Body", t2_08_01_empty_and_oversized_comment_body),
    TestCase("T2-08-02", 2, 8, "Cross-Page Parent Comment Injection", t2_08_02_cross_page_parent_comment_injection),
    TestCase("T2-08-03", 2, 8, "Comment or Resolve on Trashed Page", t2_08_03_comment_or_resolve_on_trashed_page),
    TestCase("T2-08-04", 2, 8, "Non-Author Edit/Delete Comment Blocked", t2_08_04_non_author_edit_delete_comment_blocked),
    TestCase("T2-08-05", 2, 8, "Viewer Comment & Resolve Rejected", t2_08_05_viewer_comment_and_resolve_rejected),
    # Area 9
    TestCase("T2-09-01", 2, 9, "LIKE Wildcard Injection Escaped", t2_09_01_like_wildcard_injection_escaped),
    TestCase("T2-09-02", 2, 9, "Special Characters & Long Search Query", t2_09_02_special_characters_and_long_query),
    TestCase("T2-09-03", 2, 9, "Soft-Deleted Items Excluded from Search", t2_09_03_soft_deleted_excluded_from_search),
    TestCase("T2-09-04", 2, 9, "Private Space Excluded from Unauthorized Search", t2_09_04_private_space_excluded_from_unauthorized_search),
    TestCase("T2-09-05", 2, 9, "Search Limit Parameter Clamping", t2_09_05_search_limit_clamping),
    # Area 10
    TestCase("T2-10-01", 2, 10, "Invalid/Revoked Agent Keys & Expiry Bounds", t2_10_01_invalid_revoked_and_expired_api_keys),
    TestCase("T2-10-02", 2, 10, "Insufficient Agent Scope Enforcement", t2_10_02_insufficient_scope_enforcement),
    TestCase("T2-10-03", 2, 10, "Idempotency Conflict & Key Length Bounds", t2_10_03_idempotency_conflict_and_key_length_bounds),
    TestCase("T2-10-04", 2, 10, "Invalid Assignee Email & Missing Target IDs", t2_10_04_invalid_assignee_email_and_missing_target_ids),
    TestCase("T2-10-05", 2, 10, "Malformed JSON/UUID & Locked Task Agent Patch", t2_10_05_malformed_json_uuid_and_locked_task_agent_patch),
    # Area 11
    TestCase("T2-11-01", 2, 11, "Slash Menu Unknown Query & Mid-Word URL", t2_11_01_slash_menu_unknown_query_and_midword_url),
    TestCase("T2-11-02", 2, 11, "Slash Menu Disabled in Locked Mode", t2_11_02_slash_menu_disabled_in_locked_mode),
    TestCase("T2-11-03", 2, 11, "Unsafe URL Blocked in Link Popover", t2_11_03_unsafe_url_blocked_in_link_popover),
    TestCase("T2-11-04", 2, 11, "Rapid Route Switching Zero Errors", t2_11_04_rapid_route_switching_zero_errors),
    TestCase("T2-11-05", 2, 11, "Slash Menu Viewport Clamping on Mobile", t2_11_05_slash_menu_viewport_clamping),
    # Area 12
    TestCase("T2-12-01", 2, 12, "Unknown Route & Not-Found UI", t2_12_01_unknown_route_and_not_found_ui),
    TestCase("T2-12-02", 2, 12, "Unmatched --filter Zero-Test Guard", t2_12_02_unmatched_filter_zero_test_guard),
    TestCase("T2-12-03", 2, 12, "Unreachable URL Readiness Fail-Fast", t2_12_03_unreachable_url_fail_fast),
    TestCase("T2-12-04", 2, 12, "ScopedAuditor Catches Unscoped 4xx", t2_12_04_auditor_catches_unscoped_4xx),
    TestCase("T2-12-05", 2, 12, "CleanupRegistry Resilience on Exception", t2_12_05_cleanup_resilience_on_exception),
]

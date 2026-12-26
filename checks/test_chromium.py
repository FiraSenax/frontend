"""Use the fork's real browser helpers with Core's isolated test server."""

import asyncio
import json
import os
from collections.abc import AsyncIterator, Awaitable, Callable
from itertools import count
from pathlib import Path
from typing import Any

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.auth import STEP_UP_VALIDITY
from homeassistant.auth.models import User
from homeassistant.auth.providers.homeassistant import async_get_provider
from homeassistant.auth.providers.webauthn import WebAuthnProvider
from homeassistant.core import HomeAssistant
from homeassistant.setup import async_setup_component
from pytest_homeassistant.common import CLIENT_ID, CLIENT_REDIRECT_URI
from pytest_homeassistant.typing import ClientSessionGenerator
from tests.components.config.test_auth_provider_webauthn import ORIGIN, _connect_user

type BrowserCall = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


@pytest.fixture
async def chromium() -> AsyncIterator[BrowserCall]:
    """Keep the virtual credential in one disposable browser for the whole test."""
    process = await asyncio.create_subprocess_exec(
        "node",
        str(Path(__file__).with_name("virtual-authenticator.mjs")),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
    )
    assert process.stdout and process.stdin

    async def read_message() -> dict[str, Any]:
        line = await asyncio.wait_for(process.stdout.readline(), timeout=90)
        assert line, "Chromium helper exited before returning its result"
        return json.loads(line)

    async def call(method: str, options: dict[str, Any]) -> dict[str, Any]:
        request = json.dumps({"method": method, "options": options})
        process.stdin.write(request.encode() + b"\n")
        await process.stdin.drain()
        return await read_message()

    try:
        assert (await read_message())["version"]
        yield call
    finally:
        if process.returncode is None:
            process.stdin.write(b"close\n")
        process.stdin.close()
        try:
            assert await asyncio.wait_for(process.wait(), timeout=65) == 0
        except TimeoutError:
            process.kill()
            await process.wait()
            raise


@pytest.mark.usefixtures("socket_enabled")
async def test_passkey_in_chromium(
    hass: HomeAssistant,
    aiohttp_client: ClientSessionGenerator,
    webauthn_account: tuple[WebAuthnProvider, User],
    chromium: BrowserCall,
) -> None:
    """Register, log in, exchange the code, and re-confirm with the same passkey."""
    _, user = webauthn_account
    assert await async_setup_component(hass, "auth", {})
    ws = await _connect_user(hass, aiohttp_client, user, {"Origin": ORIGIN})
    ids = count(1)

    async def command(kind: str, **data: Any) -> Any:
        request_id = next(ids)
        await ws.send_json({"id": request_id, "type": kind, **data})
        response = await ws.receive_json()
        assert response["id"] == request_id
        assert response["success"], response.get("error")
        return response.get("result")

    prefix = "config/auth_provider/webauthn/"
    options = await command(prefix + "register")
    registration = await chromium("create", options)
    await command(prefix + "register_verify", credential=registration, name="Test")
    [unused] = await command(prefix + "list")
    assert unused["last_used_at"] is None
    assert unused["credential_id"] == registration["id"]

    client = await aiohttp_client(hass.http.app)
    handler = ["webauthn", None]
    resp = await client.post(
        "/auth/login_flow",
        headers={"Origin": ORIGIN},
        json={
            "client_id": CLIENT_ID,
            "handler": handler,
            "redirect_uri": CLIENT_REDIRECT_URI,
        },
    )
    assert resp.status == 200
    step = await resp.json()
    options = json.loads(step["description_placeholders"]["webauthn_options"])
    assertion = await chromium("get", options)
    resp = await client.post(
        f"/auth/login_flow/{step['flow_id']}",
        headers={"Origin": ORIGIN},
        json={
            "client_id": CLIENT_ID,
            "authentication_credential": json.dumps(assertion),
        },
    )
    login = await resp.json()
    assert login["type"] == "create_entry"
    resp = await client.post(
        "/auth/token",
        data={
            "grant_type": "authorization_code",
            "client_id": CLIENT_ID,
            "code": login["result"],
        },
    )
    assert resp.status == 200
    token = hass.auth.async_get_refresh_token_by_token(
        (await resp.json())["refresh_token"]
    )
    assert token is not None and token.user is user
    [used] = await command(prefix + "list")
    assert used["last_used_at"] >= used["created_at"]

    status = await command("auth/step_up/status")
    assert status["expires_at"] is None
    assert status["handlers"] == [handler]
    options = await command("auth/step_up/start", handler=handler)
    proof = await chromium("get", options)
    await command(
        "auth/step_up", handler=handler, data={"authentication_credential": proof}
    )
    assert (await command("auth/step_up/status"))["expires_at"] is not None
    await ws.close()

    if os.environ.get("PASSKEY_LOGIN_PAGE") == "1":
        login_page = await chromium(
            "login",
            {
                "server": str(client.make_url("/")),
                "client": CLIENT_ID,
                "callback": CLIENT_REDIRECT_URI,
            },
        )
        response = await client.post(
            "/auth/token",
            data={
                "grant_type": "authorization_code",
                "client_id": CLIENT_ID,
                "code": login_page["code"],
            },
        )
        assert response.status == 200
        ui_token = hass.auth.async_get_refresh_token_by_token(
            (await response.json())["refresh_token"]
        )
        assert ui_token is not None and ui_token.user is user
        assert ui_token.credential is not None
        assert ui_token.credential.auth_provider_type == "webauthn"


@pytest.mark.usefixtures("socket_enabled")
@pytest.mark.parametrize(
    "password",
    [pytest.param("local-test-password", id="password"), pytest.param("", id="empty")],
)
async def test_profile_in_chromium(
    hass: HomeAssistant,
    aiohttp_client: ClientSessionGenerator,
    webauthn_account: tuple[WebAuthnProvider, User],
    chromium: BrowserCall,
    freezer: FrozenDateTimeFactory,
    password: str,
) -> None:
    """Keep passkey usage in sync even if a second enrollment is canceled."""
    provider, user = webauthn_account
    assert await async_setup_component(hass, "auth", {})
    assert await async_setup_component(hass, "websocket_api", {})
    client = await aiohttp_client(hass.http.app)
    passwords = async_get_provider(hass)
    username = "alice"
    await passwords.async_add_auth(username, password)
    credentials = await passwords.async_get_or_create_credentials(
        {"username": username}
    )
    await hass.auth.async_link_user(user, credentials)
    session = await hass.auth.async_create_refresh_token(
        user, CLIENT_ID, credential=credentials
    )
    freezer.tick(STEP_UP_VALIDITY)
    assert not hass.auth.async_has_step_up(session.id)

    prefix = "config/auth_provider/webauthn/"
    added = await chromium(
        "profile_add",
        {
            "server": str(client.make_url("/")),
            "token": hass.auth.async_create_access_token(session),
            "password": password,
        },
    )
    assert [prefix + "register", "step_up_required"] in added["events"]
    assert ["homeassistant", "ok"] in added["events"]
    assert [prefix + "register_verify", "ok"] in added["events"]
    assert [prefix + "rename", "ok"] in added["events"]
    [key] = provider.async_list_credentials(user)
    assert key.name == "Office"
    assert key.last_used_at is None

    freezer.tick(STEP_UP_VALIDITY)
    assert not hass.auth.async_has_step_up(session.id)
    canceled = await chromium("profile_cancel_add", {})
    events = canceled["events"]
    assert [prefix + "register", "step_up_required"] in events
    assert ["webauthn", "ok"] in events
    assert [prefix + "register", "ok"] in events
    assert prefix + "register_verify" not in [method for method, _ in events]
    [used] = provider.async_list_credentials(user)
    assert used.credential_id == key.credential_id
    assert used.last_used_at is not None
    assert used.last_used_at >= key.created_at

    freezer.tick(STEP_UP_VALIDITY)
    assert not hass.auth.async_has_step_up(session.id)
    removed = await chromium("profile_remove", {})
    assert [prefix + "delete", "step_up_required"] in removed["events"]
    assert ["webauthn", "ok"] in removed["events"]
    assert [prefix + "delete", "ok"] in removed["events"]
    assert provider.async_list_credentials(user) == []

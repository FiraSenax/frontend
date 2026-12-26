"""Verify passkey management alongside Home Assistant password sign-in."""

from itertools import count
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
from tests.auth.providers.webauthn_authenticator import SoftwareAuthenticator
from tests.components.config.test_auth_provider_webauthn import ORIGIN, _connect_user
from tests.components.config.test_auth_provider_webauthn import (
    authenticator as authenticator,  # noqa: PLC0414 - expose Core's pytest fixture
)


@pytest.mark.usefixtures("socket_enabled")
async def test_manage_passkey_with_password_step_up(
    hass: HomeAssistant,
    aiohttp_client: ClientSessionGenerator,
    webauthn_account: tuple[WebAuthnProvider, User],
    authenticator: SoftwareAuthenticator,
    freezer: FrozenDateTimeFactory,
) -> None:
    """Re-confirm by password for enrollment and removal, then sign in again."""
    _, user = webauthn_account
    assert await async_setup_component(hass, "auth", {})
    password_provider = async_get_provider(hass)
    username, password = "alice", "local-test-password"
    await password_provider.async_add_auth(username, password)
    credentials = await password_provider.async_get_or_create_credentials(
        {"username": username}
    )
    await hass.auth.async_link_user(user, credentials)
    ws = await _connect_user(
        hass, aiohttp_client, user, {"Origin": ORIGIN}, credential=credentials
    )
    ids = count(1)
    handler = ["homeassistant", None]
    prefix = "config/auth_provider/webauthn/"

    async def command(kind: str, **data: object) -> Any:
        message_id = next(ids)
        await ws.send_json({"id": message_id, "type": kind, **data})
        response = await ws.receive_json()
        assert response["id"] == message_id
        assert response["success"], response.get("error")
        return response["result"]

    async def confirm_password() -> None:
        freezer.tick(STEP_UP_VALIDITY)
        status = await command("auth/step_up/status")
        assert status["expires_at"] is None
        assert handler in status["handlers"]
        assert await command("auth/step_up/start", handler=handler) == {}
        await command("auth/step_up", handler=handler, data={"password": password})
        assert (await command("auth/step_up/status"))["expires_at"] is not None

    await confirm_password()
    options = await command(prefix + "register")
    await command(
        prefix + "register_verify",
        credential=authenticator.create(options, ORIGIN),
        name="Laptop",
    )
    [original] = await command(prefix + "list")
    assert original["credential_id"] == authenticator.id
    assert original["name"] == "Laptop"
    assert original["last_used_at"] is None
    assert ["webauthn", None] in (await command("auth/step_up/status"))["handlers"]

    await command(prefix + "rename", credential_id=authenticator.id, name="Office")
    assert await command(prefix + "list") == [{**original, "name": "Office"}]

    await confirm_password()
    await command(prefix + "delete", credential_id=authenticator.id)
    assert await command(prefix + "list") == []
    assert (await command("auth/step_up/status"))["handlers"] == [handler]
    await ws.close()

    client = await aiohttp_client(hass.http.app)
    response = await client.post(
        "/auth/login_flow",
        headers={"Origin": ORIGIN},
        json={
            "client_id": CLIENT_ID,
            "handler": handler,
            "redirect_uri": CLIENT_REDIRECT_URI,
        },
    )
    assert response.status == 200
    step = await response.json()
    response = await client.post(
        f"/auth/login_flow/{step['flow_id']}",
        headers={"Origin": ORIGIN},
        json={"client_id": CLIENT_ID, "username": username, "password": password},
    )
    login = await response.json()
    assert login["type"] == "create_entry"
    response = await client.post(
        "/auth/token",
        data={
            "grant_type": "authorization_code",
            "client_id": CLIENT_ID,
            "code": login["result"],
        },
    )
    assert response.status == 200
    session = hass.auth.async_get_refresh_token_by_token(
        (await response.json())["refresh_token"]
    )
    assert session is not None
    assert session.user is user
    assert session.credential is credentials

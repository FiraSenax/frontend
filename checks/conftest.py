"""Use the same isolated account as the Core configuration tests."""

from tests.components.config.test_auth_provider_webauthn import (
    webauthn_account as webauthn_account,  # noqa: PLC0414 - expose Core's fixture
)

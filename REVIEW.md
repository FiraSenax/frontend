# Home Assistant passkey review

This is a local contribution for two specific development branches. The WebAuthn provider and the original sign-in UI are Josef Zweck’s work. This patch connects the profile to Core’s newer reauthentication API. It also handles a missing last-used timestamp, browser capability checks and repeated clicks.

## Which files to review

- [Small fix](passkey-never-used.patch) covers the timestamp and two regression tests.
- [Complete patch](passkeys-frontend.patch) includes the same fix, management changes, the step-up dialog, English translations and the frontend tests. Apply one patch only.
- [Browser checks](checks/test_chromium.py) exercise the two checkouts together. These checks and the [German supplement](translations/de.json) are separate from the frontend patch.
- [Sign-in page](docs/login.png), [profile](docs/profile.png) and [confirmation dialog](docs/confirmation.png) show the local test fixture. The authorization page requests access for Core's example client. The card and dialogs run in an isolated component host with the Home Assistant theme.

## Reproduce the full check

Use sibling directories named `core` and `frontend` next to `checks`. The two commits are [Core 146d8eb](https://github.com/zweckj/home-assistant-core/commit/146d8eb780648967782eab5a7560f148276332d5) and [frontend f6dd93f](https://github.com/zweckj/frontend/commit/f6dd93fb7fd3e6bd70fffa4fd9186b985b5a5be5). The patch applies to this frontend commit. A different branch may need a port.

Use the Core checkout's development environment with Python 3.14, uv, the local pytest-homeassistant package, test dependencies and generated translations. The standard Core setup includes many unrelated integrations. The local run used a smaller environment for the selected suites. Use Node 24, the checked-in Yarn release and the matching Playwright engines. The following commands assume clean checkouts and a prepared Core environment.

```sh
git -C frontend apply --check ../passkeys-frontend.patch
git -C frontend apply ../passkeys-frontend.patch
(
  cd frontend
  node .yarn/releases/yarn-4.18.0.cjs install --immutable
  node_modules/.bin/gulp gather-gallery-pages
  PLAYWRIGHT_BROWSERS_PATH="$PWD/../.local/browsers" node_modules/.bin/playwright install chromium webkit
)
./checks/run.sh build
./checks/run.sh core
./checks/run.sh frontend
./checks/run.sh login
./checks/run.sh dialog
./checks/run.sh engines
```

The modern build merges the German supplement into the ignored translation inputs in this checkout. `login` includes the checks from `browser` and exercises the compiled authorization page. Run `PASSKEY_PREVIEWS=1 ./checks/run.sh login` to recreate the three screenshots. Browser requests use an intercepted HTTPS test origin and a loopback Core test server. No production account or device is needed.

## Expected behavior

1. A fresh registration renders the creation time and a “never used” label. The first successful login replaces that label with the time of use.
2. On `step_up_required`, the card requests `auth/step_up/status`. It selects a handler offered by Core and preserves its provider ID. Only a previously refused registration start or deletion can be retried, at most once.
3. Confirmation uses `auth/step_up/start` followed by `auth/step_up`. The password or WebAuthn assertion belongs in the WebSocket request's `data` object. The HTTP login flow still uses the serialized assertion expected by Core.
4. Closing the dialog cancels the credential prompt and stops the action. An invalid password produces a fresh, focused field. Removing a passkey refreshes the profile and session list.

The Chromium profile test expires a password session’s confirmation window, enrolls a passkey with password confirmation and renames it. It then expires the window again and confirms deletion with the new passkey. Core validates both proofs. A separate dialog test supplies scripted responses to exercise errors and cancellation.

Chromium uses a virtual CTAP2 authenticator. The WebKit check covers API availability, URL handling and native JSON parsing with simulated credential prompts. Firefox failed to launch in this macOS environment. Physical keys, native Safari and Companion apps still need device tests.

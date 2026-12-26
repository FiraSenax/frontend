// Exercise the real dialog, Lit controls and WebAuthn on a local HTTPS origin.
// Only the HA context, WebSocket replies and protected action are simulated.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { componentBundle } from "./component-bundle.mjs";

const frontend = fileURLToPath(new URL("../frontend/", import.meta.url));
const source = await componentBundle(`
  export { makeDialogManager } from "./src/dialogs/make-dialog-manager";
  export { withStepUp } from "./src/dialogs/step-up/show-dialog-step-up";
  export { createWebAuthnCredential } from "./src/util/webauthn";
  export { internationalizationContext } from "./src/data/context";
`);

process.env.PLAYWRIGHT_BROWSERS_PATH = fileURLToPath(
  new URL("../.local/browsers", import.meta.url),
);
const { chromium } =
  await import("../frontend/node_modules/playwright/index.mjs");
const origin = "https://ha.example.com";
const { ui } = JSON.parse(
  await readFile(frontend + "src/translations/en.json", "utf8"),
);
const labels = ui.dialogs.step_up;
const challenge = randomBytes(32).toString("base64url");
const browser = await chromium.launch({ headless: true, timeout: 120_000 });
try {
  const page = await browser.newPage({
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error);
  });
  await page.route("**/*", (route) => route.abort());
  await page.route(origin + "/**", (route) => {
    switch (route.request().url()) {
      case origin + "/":
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><html lang="en"><body><main></main></body></html>',
        });
      case origin + "/dialog.js":
        return route.fulfill({ contentType: "text/javascript", body: source });
      default:
        return route.abort();
    }
  });
  const session = await page.context().newCDPSession(page);
  await session.send("WebAuthn.enable");
  await session.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto(origin);
  const credentialId = await page.evaluate(
    async ({ common, labels, challenge, creationChallenge }) => {
      const {
        makeDialogManager,
        withStepUp,
        createWebAuthnCredential,
        internationalizationContext,
      } = await import("/dialog.js");
      const host = document.querySelector("main");
      host.attachShadow({ mode: "open" });
      const messages = { ui: { common, dialogs: { step_up: labels } } };
      host.addEventListener("context-request", (event) => {
        if (event.context !== internationalizationContext) return;
        event.stopPropagation();
        event.callback({
          language: "en",
          localize: (key, vars) => {
            const label = key
              .split(".")
              .reduce((o, name) => o?.[name], messages);
            return label?.replace("{domain}", vars?.domain) ?? key;
          },
        });
      });
      makeDialogManager(host);
      const credential = await createWebAuthnCredential({
        challenge: creationChallenge,
        rp: { id: location.hostname, name: "Local dialog test" },
        user: { id: "AQID", name: "test", displayName: "Test" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "required",
        },
      });

      window.openStepUp = (methods) => {
        const state = (window.result = {
          attempts: 0,
          starts: [],
          submissions: [],
        });
        const callWS = async ({ type, handler, data }) => {
          if (type === "auth/step_up/status")
            return {
              expires_at: null,
              handlers: methods.map((method) => [method, null]),
            };
          if (type === "auth/step_up/start") {
            state.starts.push(handler);
            return handler[0] === "homeassistant"
              ? {}
              : {
                  rpId: location.hostname,
                  challenge,
                  allowCredentials: [{ type: "public-key", id: credential.id }],
                  userVerification: "required",
                };
          }
          if (type !== "auth/step_up")
            throw new Error("Unexpected command " + type);
          state.submissions.push(handler);
          if (handler[0] === "homeassistant") {
            if (data.password !== "local-test-value")
              throw { code: "invalid_step_up" };
          } else {
            state.assertion = data.authentication_credential;
            if (state.assertion?.id !== credential.id)
              throw { code: "invalid_step_up" };
          }
          state.verified = true;
          return null;
        };
        withStepUp(host, callWS, async () => {
          state.attempts++;
          if (!state.verified) throw { code: "step_up_required" };
          return "confirmed";
        }).then(
          (value) => {
            state.outcome = value;
          },
          (error) => {
            state.outcome = error.name;
          },
        );
      };
      return credential.id;
    },
    {
      common: ui.common,
      labels,
      challenge,
      creationChallenge: randomBytes(32).toString("base64url"),
    },
  );

  const dialog = page.locator("dialog-step-up");
  const primary = dialog.locator('ha-button[slot="primaryAction"]');
  const secondary = dialog.locator('ha-button[slot="secondaryAction"]');
  const passwordInput = 'ha-input input[type="password"]';
  const password = dialog.locator(passwordInput);
  async function open(methods) {
    await page.evaluate((methods) => window.openStepUp(methods), methods);
    await secondary.waitFor({ state: "visible" });
  }
  async function finish(expected, handlers) {
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(
      () => window.result.outcome && !history.state?.dialog,
    );
    const result = await page.evaluate(() => window.result);
    assert.equal(result.outcome, expected);
    assert.equal(result.attempts, expected === "confirmed" ? 2 : 1);
    assert.deepEqual(
      result.starts,
      handlers.map((type) => [type, null]),
    );
    assert.deepEqual(result.submissions, result.starts);
    return result;
  }

  await open(["webauthn", "homeassistant"]);
  await dialog
    .locator("ha-button")
    .filter({ hasText: labels.switch_password })
    .click();
  await dialog.locator(passwordInput + ":focus").waitFor();
  await password.fill("incorrect-test-value");
  await password.press("Enter");
  await dialog
    .locator("ha-alert")
    .filter({ hasText: labels.wrong_password })
    .waitFor();
  // Wait for the nested Lit controls to apply the reset, not only the alert.
  await dialog.locator(passwordInput + ":focus").waitFor();
  const cleared = await password.evaluate(async (input) => {
    const wa = input.getRootNode().host;
    const ha = wa.getRootNode().host;
    await ha.updateComplete;
    await wa.updateComplete;
    return { native: !input.value, wa: !wa.value, ha: !ha.value };
  });
  assert.deepEqual(
    cleared,
    { native: true, wa: true, ha: true },
    "Password not cleared after rejection",
  );
  assert.equal(await primary.evaluate((button) => button.disabled), false);
  await password.fill("local-test-value");
  await primary.click();
  await finish("confirmed", ["homeassistant", "homeassistant"]);

  await open(["homeassistant"]);
  await password.waitFor();
  await secondary.click();
  await finish("AbortError", []);

  await open(["homeassistant"]);
  await password.waitFor();
  assert.deepEqual(await page.evaluate(() => window.result.starts), []);
  await primary.click();
  await dialog
    .locator("ha-alert")
    .filter({ hasText: labels.wrong_password })
    .waitFor();
  await secondary.click();
  await finish("AbortError", ["homeassistant"]);

  await open([]);
  assert.equal(await primary.count(), 0);
  await secondary.click();
  await finish("AbortError", []);

  await open(["webauthn", "homeassistant"]);
  await primary.click();
  const { assertion } = await finish("confirmed", ["webauthn"]);
  assert.equal(assertion.id, credentialId);
  assert.equal(assertion.type, "public-key");
  assert.ok(assertion.response.signature);
  assert.ok(assertion.response.authenticatorData);
  const clientData = JSON.parse(
    Buffer.from(assertion.response.clientDataJSON, "base64url"),
  );
  assert.equal(clientData.type, "webauthn.get");
  assert.equal(clientData.origin, origin);
  assert.equal(clientData.challenge, challenge);
  assert.deepEqual(errors, []);
  console.log(
    `Chromium ${browser.version()} — step-up dialog passed: password fallback and retry, empty password rejection, cancel, no method, virtual passkey`,
  );
} finally {
  await browser.close();
}

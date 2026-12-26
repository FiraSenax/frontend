// The caller owns the isolated page, the virtual authenticator and the Core
// connection. Keep the card, dialogs and their WebSocket commands unmodified.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { componentBundle } from "./component-bundle.mjs";

const origin = "https://ha.example.com/";
const messages = JSON.parse(
  await readFile(new URL("../translations/de.json", import.meta.url), "utf8"),
);
const passkeys = messages.ui.panel.profile.passkeys;
const stepUp = messages.ui.dialogs.step_up;
const source = await componentBundle(`
  import "./src/resources/append-ha-style";
  import "./src/panels/profile/ha-passkeys-card";
  export { makeDialogManager } from "./src/dialogs/make-dialog-manager";
  export { internationalizationContext } from "./src/data/context";
`);
const primary = 'ha-button[slot="primaryAction"]';

async function mountProfile(page) {
  assert.equal(page.url(), origin);
  await page.setViewportSize({ width: 850, height: 540 });
  await page.addStyleTag({
    content: `
    body { font: 16px Roboto, sans-serif; margin: 0; padding: 32px;
      color: var(--primary-text-color); background: var(--primary-background-color); }
  `,
  });
  await page.route(/\/static\/fonts\/roboto\/[\w-]+\.woff2$/, async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    const file = new URL(
      "../frontend/hass_frontend/static/fonts/roboto/" + name,
      import.meta.url,
    );
    return route
      .fulfill({ path: fileURLToPath(file) })
      .catch(() => route.abort());
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(origin + "profile-components.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: source }),
  );
  await page.evaluate(async (messages) => {
    const { makeDialogManager, internationalizationContext } =
      await import("/profile-components.js");
    const host = document.createElement("main");
    document.documentElement.lang = "de";
    document.body.append(host);
    const root = host.attachShadow({ mode: "open" });
    const hass = {
      language: "de",
      locale: { language: "de" },
      localize: (key, vars) => {
        const text = key.split(".").reduce((o, name) => o?.[name], messages);
        return (
          text?.replace(
            /\{(\w+)\}/g,
            (_, name) => vars?.[name] ?? "{" + name + "}",
          ) ?? key
        );
      },
      callWS: async (message) => {
        try {
          return await window.callCore(message);
        } catch (error) {
          let details;
          try {
            details = JSON.parse(error.message);
          } catch {
            throw error;
          }
          throw details;
        }
      },
    };
    host.addEventListener("context-request", (event) => {
      if (event.context === internationalizationContext) {
        event.stopPropagation();
        event.callback(hass);
      }
    });
    // The legacy generic prompt uses provideHass; the step-up dialog uses Lit context.
    host.provideHass = (element) => {
      element.hass = hass;
    };
    makeDialogManager(host);
    const card = document.createElement("ha-passkeys-card");
    card.hass = hass;
    root.append(card);
  }, messages);
}

async function enterName(page, name) {
  const box = page.locator("dialog-box");
  await box.locator('ha-input input[type="text"]').fill(name);
  await box.locator(primary).click();
}

function row(card, name) {
  return card.locator("ha-settings-row").filter({ hasText: name });
}

async function idle(page, card) {
  await card.locator(".card-actions ha-button:not([disabled])").waitFor();
  await page.waitForFunction(() => !history.state?.dialog);
  assert.equal(await card.locator('ha-alert[alert-type="error"]').count(), 0);
}

async function startRegistration(page, card, name) {
  await card
    .locator(".card-actions ha-button")
    .filter({ hasText: passkeys.add })
    .click();
  await enterName(page, name);
}

async function continueRegistration(page, completed) {
  // A slow Core response can consume the initial activation. Use the same
  // extra user gesture as an interactive browser in that case.
  const resume = page
    .locator("dialog-box")
    .getByText(passkeys.continue_registration);
  await resume.or(completed).first().waitFor();
  if (await resume.isVisible()) {
    await page.locator("dialog-box").locator(primary).click();
  }
  await completed.waitFor();
}

export async function addFromProfile(page, { password }) {
  await mountProfile(page);
  const card = page.locator("ha-passkeys-card");
  await card.getByText(passkeys.empty_state).waitFor();
  await startRegistration(page, card, "Laptop");
  const dialog = page.locator("dialog-step-up");
  const input = dialog.locator('ha-input input[type="password"]');
  await input.waitFor();
  if (password) await input.fill(password);
  assert.equal(await input.inputValue(), password);
  await dialog.locator(primary).filter({ hasText: stepUp.verify }).click();
  await dialog.waitFor({ state: "detached" });
  const laptop = row(card, "Laptop");
  await continueRegistration(page, laptop);
  await idle(page, card);
  assert.match(await laptop.textContent(), /noch nie verwendet/);
  await laptop
    .locator('ha-icon-button ha-button[aria-label="Umbenennen"]')
    .click();
  await enterName(page, "Office");
  await row(card, "Office").waitFor();
  await idle(page, card);
  assert.equal(await laptop.count(), 0);
  assert.equal(await card.locator("ha-settings-row").count(), 1);
  if (process.env.PASSKEY_PREVIEWS === "1") {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: fileURLToPath(new URL("../docs/profile.png", import.meta.url)),
      animations: "disabled",
      fullPage: true,
    });
  }
  return { name: "Office", neverUsed: true };
}

async function confirmWithPasskey(page) {
  const dialog = page.locator("dialog-step-up");
  await dialog.locator(primary).filter({ hasText: stepUp.use_passkey }).click();
  await dialog.waitFor({ state: "detached" });
}

export async function cancelAddFromProfile(page) {
  assert.equal(page.url(), origin);
  const card = page.locator("ha-passkeys-card");
  const office = row(card, "Office");
  assert.match(await office.textContent(), /noch nie verwendet/);
  await startRegistration(page, card, "Second");
  if (process.env.PASSKEY_PREVIEWS === "1") {
    await page.locator("dialog-step-up").locator(primary).waitFor();
    await page.screenshot({
      path: fileURLToPath(new URL("../docs/confirmation.png", import.meta.url)),
      animations: "disabled",
    });
  }
  // Only dismiss the second creation prompt. The step-up still uses Chromium's
  // virtual authenticator and Core verifies its assertion.
  await page.evaluate(() => {
    navigator.credentials.create = async () => {
      delete navigator.credentials.create;
      document.body.dataset.creationCanceled = "true";
      throw new DOMException("Canceled", "NotAllowedError");
    };
  });
  await confirmWithPasskey(page);
  await continueRegistration(
    page,
    page.locator("body[data-creation-canceled]"),
  );
  await idle(page, card);
  await office.filter({ hasText: /zuletzt verwendet/ }).waitFor();
  assert.doesNotMatch(await office.textContent(), /noch nie verwendet/);
  assert.equal(await card.locator("ha-settings-row").count(), 1);
}

export async function removeFromProfile(page) {
  assert.equal(page.url(), origin);
  const card = page.locator("ha-passkeys-card");
  const office = row(card, "Office");
  await office
    .locator('ha-icon-button ha-button[aria-label="Löschen"]')
    .click();
  const box = page.locator("dialog-box");
  await box.getByText(passkeys.confirm_delete_title).waitFor();
  await box.locator(primary).click();
  await confirmWithPasskey(page);
  await card.getByText(passkeys.empty_state).waitFor();
  await idle(page, card);
  assert.equal(await card.locator("ha-settings-row").count(), 0);
  return { deleted: true };
}

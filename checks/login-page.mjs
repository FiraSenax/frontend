// Exercise the built HA login page using the same virtual passkey as the
// registration test. Requests stay on disk or on Core's local test server.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const directory = new URL("../frontend/hass_frontend/", import.meta.url);

export async function loginPage(page, { server, client, callback }) {
  const local = new URL(server);
  assert(["127.0.0.1", "localhost", "[::1]"].includes(local.hostname));
  const origin = new URL(page.url()).origin;
  const redirect = new URL(callback);
  const target = new URL("/auth/authorize", origin);
  target.search = new URLSearchParams({
    client_id: client,
    redirect_uri: callback,
    state: "local-login",
  }).toString();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.unrouteAll();
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin === redirect.origin && path === redirect.pathname) {
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html>",
      });
    }
    if (url.origin !== origin) return route.abort();
    if (/^\/auth\/(providers|login_flow(\/[\w-]+)?)$/.test(path)) {
      const response = await page.request.fetch(new URL(path, local).href, {
        method: req.method(),
        headers: { Origin: origin, "Content-Type": "application/json" },
        data: req.postDataBuffer() ?? undefined,
        maxRedirects: 0,
      });
      return route.fulfill({ response });
    }
    const asset = path === target.pathname ? "/authorize.html" : path;
    if (
      asset !== "/authorize.html" &&
      !/^\/(frontend_latest|static)\//.test(asset)
    )
      return route.abort();
    const file = new URL("." + asset, directory);
    if (!file.href.startsWith(directory.href)) return route.abort();
    return route
      .fulfill({ path: fileURLToPath(file) })
      .catch(() => route.abort());
  });
  page.setDefaultTimeout(20_000);
  await page.setViewportSize({ width: 720, height: 800 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await page.goto(target.href);
    const button = page
      .locator("ha-pick-auth-provider ha-list-item")
      .filter({ hasText: /Passkey/i });
    await button.waitFor();
    assert.match(await button.innerText(), /Mit Passkey anmelden/i);
    await page.getByText("Willkommen zu Hause!", { exact: true }).waitFor();
    if (process.env.PASSKEY_PREVIEWS === "1") {
      await page
        .locator('ha-auth-form input[type="password"]')
        .first()
        .waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: fileURLToPath(new URL("../docs/login.png", import.meta.url)),
        animations: "disabled",
        fullPage: true,
      });
    }
    await button.click();
    await page.waitForURL(
      (url) =>
        url.origin === redirect.origin && url.pathname === redirect.pathname,
    );
    const result = new URL(page.url());
    assert.equal(result.searchParams.get("state"), "local-login");
    assert(result.searchParams.has("code"));
    assert.deepEqual(errors, []);
    return { code: result.searchParams.get("code") };
  } catch (error) {
    console.error("Login page errors:", errors);
    console.error(
      "Login form:",
      (await page.locator("ha-authorize").allTextContents())
        .join("")
        .replace(/\s+/g, " ")
        .slice(-450),
    );
    throw error;
  }
}

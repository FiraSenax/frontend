// Only the HTML document and the real frontend helper are served, both from
// memory. No account, authenticator, server or browser profile is required.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";

process.env.PLAYWRIGHT_BROWSERS_PATH = fileURLToPath(
  new URL("../.local/browsers", import.meta.url),
);
const playwright =
  await import("../frontend/node_modules/playwright/index.mjs");
const engines = ["chromium", "firefox", "webkit"];
const selected = process.argv.length > 2 ? process.argv.slice(2) : engines;
for (const name of selected) {
  assert(engines.includes(name), `Expected one of ${engines.join(", ")}`);
}
const source = stripTypeScriptTypes(
  await readFile(
    new URL("../frontend/src/util/webauthn.ts", import.meta.url),
    "utf8",
  ),
);
const origins = new Map([
  ["https://ha.example.com:8123", true],
  ["http://localhost:8123", false],
  ["https://192.0.2.1:8123", false],
  ["https://[2001:db8::1]:8123", false],
]);

async function check(engine) {
  const browser = await engine.launch({ headless: true, timeout: 300_000 });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.route("**/*", (route) => {
      const { origin, pathname } = new URL(route.request().url());
      if (!origins.has(origin)) return route.abort();
      if (pathname === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: "<!doctype html>",
        });
      }
      if (pathname === "/webauthn.js") {
        return route.fulfill({ contentType: "text/javascript", body: source });
      }
      return route.abort();
    });

    for (const [origin, allowed] of origins) {
      await page.goto(origin);
      const result = await page.evaluate(async () => {
        const api = await import("/webauthn.js");
        const pk = globalThis.PublicKeyCredential;
        const features = {
          create: typeof navigator.credentials?.create === "function",
          get: typeof navigator.credentials?.get === "function",
          parseCreation: typeof pk?.parseCreationOptionsFromJSON === "function",
          parseRequest: typeof pk?.parseRequestOptionsFromJSON === "function",
          serialize: typeof pk?.prototype.toJSON === "function",
        };
        const missing = Object.keys(features).filter((key) => !features[key]);
        const support = {
          missing,
          supported: api.isWebAuthnSupported(),
          originOK: api.isWebAuthnOriginSecure(),
          usable: api.isWebAuthnUsable(),
        };
        if (!support.usable || missing.length) return support;

        // Keep the native JSON parsers and intercept only the credential
        // prompts. Return the decoded bytes through the helpers' toJSON path.
        const bytes = (value) => [...new Uint8Array(value)];
        Object.defineProperty(navigator, "credentials", {
          value: {
            create: async ({ publicKey }) => ({
              toJSON: () => [
                bytes(publicKey.challenge),
                bytes(publicKey.user.id),
              ],
            }),
            get: async ({ publicKey }) => ({
              toJSON: () => [
                bytes(publicKey.challenge),
                bytes(publicKey.allowCredentials[0].id),
              ],
            }),
          },
        });
        const creation = await api.createWebAuthnCredential({
          challenge: "AQID",
          rp: { id: location.hostname, name: "Home Assistant" },
          user: { id: "BAUG", name: "test", displayName: "Test" },
          pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        });
        const request = await api.getWebAuthnCredential({
          challenge: "BwgJ",
          rpId: location.hostname,
          allowCredentials: [{ type: "public-key", id: "-_8" }],
        });
        return { ...support, creation, request };
      });
      assert.equal(result.originOK, allowed, origin);
      assert.equal(result.supported, result.missing.length === 0, origin);
      assert.equal(result.usable, allowed && result.supported, origin);
      if (result.usable) {
        assert.deepEqual(result.creation, [
          [1, 2, 3],
          [4, 5, 6],
        ]);
        assert.deepEqual(result.request, [
          [7, 8, 9],
          [251, 255],
        ]);
      }
      if (allowed) {
        const status = result.usable
          ? "native JSON parsing passed, credential prompts simulated"
          : "unavailable, missing " + result.missing.join(", ");
        process.stdout.write(
          `${engine.name()} ${browser.version()} — ${status}\n`,
        );
      }
    }
  } finally {
    await browser.close();
  }
}

for (const name of selected) {
  try {
    await check(playwright[name]);
  } catch (error) {
    process.stderr.write(`${name} — ${error.stack}\n`);
    process.exitCode = 1;
  }
}

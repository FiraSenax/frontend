// The HTTPS page, its helpers, and the optional built application login
// are fulfilled locally in a disposable Chromium profile.
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { createInterface } from "node:readline";
import { chromium } from "../frontend/node_modules/playwright/index.mjs";

const origin = "https://ha.example.com";
const source = await readFile(
  new URL("../frontend/src/util/webauthn.ts", import.meta.url),
  "utf8",
);
const browser = await chromium.launch({ headless: true });
let profile;
try {
  const page = await browser.newPage({
    locale: "de-DE",
    serviceWorkers: "block",
  });
  await page.route("**/*", (route) => {
    switch (route.request().url()) {
      case origin + "/":
        return route.fulfill({
          contentType: "text/html",
          body: "<!doctype html>",
        });
      case origin + "/webauthn.js":
        return route.fulfill({
          contentType: "text/javascript",
          body: stripTypeScriptTypes(source),
        });
      default:
        return route.abort();
    }
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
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
  const usable = await page.evaluate(async () => {
    const api = await import("/webauthn.js");
    return api.isWebAuthnUsable();
  });
  if (!usable) throw new Error("WebAuthn unavailable in the test browser");
  process.stdout.write(JSON.stringify({ version: browser.version() }) + "\n");
  for await (const line of createInterface({ input: process.stdin })) {
    if (line === "close") break;
    const request = JSON.parse(line);
    if (
      request.method === "profile_add" ||
      request.method === "profile_cancel_add" ||
      request.method === "profile_remove"
    ) {
      const { addFromProfile, cancelAddFromProfile, removeFromProfile } =
        await import("./profile-page.mjs");
      try {
        if (request.method === "profile_add") {
          const { connectProfile } = await import("./profile-connection.mjs");
          profile = await connectProfile(page, request.options);
          await addFromProfile(page, { password: request.options.password });
        } else if (request.method === "profile_cancel_add") {
          await cancelAddFromProfile(page);
        } else {
          await removeFromProfile(page);
        }
      } catch (error) {
        console.error("Profile commands:", profile?.events);
        throw error;
      }
      process.stdout.write(
        JSON.stringify({ events: profile.events.splice(0) }) + "\n",
      );
      continue;
    }
    if (request.method === "login") {
      const { loginPage } = await import("./login-page.mjs");
      const result = await loginPage(page, request.options);
      process.stdout.write(JSON.stringify(result) + "\n");
      continue;
    }
    const response = await page.evaluate(async ({ method, options }) => {
      const api = await import("/webauthn.js");
      if (method === "create") return api.createWebAuthnCredential(options);
      if (method === "get") return api.getWebAuthnCredential(options);
      throw new Error("Unsupported test operation");
    }, request);
    process.stdout.write(JSON.stringify(response) + "\n");
  }
} finally {
  profile?.close();
  await browser.close();
}

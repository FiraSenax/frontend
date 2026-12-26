// Adapt hass.callWS to the actual WebSocket server in the local pytest fixture.
// No token is exposed to the page. Only method names and status codes are recorded.
import assert from "node:assert/strict";
import { once } from "node:events";
import WebSocket from "../frontend/node_modules/ws/wrapper.mjs";

export async function connectProfile(page, { server, token }) {
  const local = new URL("/api/websocket", server);
  assert(["127.0.0.1", "localhost", "[::1]"].includes(local.hostname));
  assert.equal(local.protocol, "http:");
  local.protocol = "ws:";
  const socket = new WebSocket(local, { origin: new URL(page.url()).origin });
  const pending = new Map();
  const events = [];
  let id = 0;
  try {
    const [hello] = await once(socket, "message");
    assert.equal(JSON.parse(hello).type, "auth_required");
    socket.send(JSON.stringify({ type: "auth", access_token: token }));
    const [reply] = await once(socket, "message");
    assert.equal(JSON.parse(reply).type, "auth_ok");
    socket.on("message", (raw) => {
      const response = JSON.parse(raw);
      const entry = pending.get(response.id);
      if (!entry) return;
      pending.delete(response.id);
      events.push([entry.type, response.success ? "ok" : response.error.code]);
      if (response.success) entry.resolve(response.result);
      else entry.reject(new Error(JSON.stringify(response.error)));
    });
    socket.on("close", () => {
      for (const { reject } of pending.values())
        reject(new Error("Local test connection closed"));
      pending.clear();
    });
    await page.exposeFunction(
      "callCore",
      (message) =>
        new Promise((resolve, reject) => {
          if (socket.readyState !== WebSocket.OPEN)
            throw new Error("Local connection unavailable");
          id += 1;
          const type =
            message.type === "auth/step_up" ? message.handler[0] : message.type;
          pending.set(id, { type, resolve, reject });
          socket.send(JSON.stringify({ ...message, id }));
        }),
    );
    return { close: () => socket.close(), events };
  } catch (error) {
    socket.terminate();
    throw error;
  }
}

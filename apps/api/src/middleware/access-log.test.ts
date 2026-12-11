/**
 * The access line names who asked: time, the calling key's id prefix, the
 * client. Driven through the REAL usage middleware around the REAL access log
 * (the order `index.ts` mounts them in); the route enters the request context
 * the way every key-auth door does (`runWithCallingKey` + `runWithClientKey`),
 * so the key id reaches the line through the same seam it does in production.
 *
 * Pinned against a looser implementation:
 *   - the key id prefix comes from the door's slot (drop the slot hand-over in
 *     usage-telemetry.ts and the key reads `-`: the negative control);
 *   - the bearer secret never appears in a line;
 *   - a path capability is redacted on both lines.
 */
import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ApiUsageCounter,
  clientKeyForApiKey,
  runWithCallingKey,
  runWithClientKey,
} from "@synap/database";

let createUsageTelemetry: typeof import("./usage-telemetry.js").createUsageTelemetry;
let accessLog: typeof import("./access-log.js").accessLog;

beforeAll(async () => {
  process.env.DATABASE_URL ??=
    "postgresql://synap:test@localhost:5432/synap_test";
  ({ createUsageTelemetry } = await import("./usage-telemetry.js"));
  ({ accessLog } = await import("./access-log.js"));
});

const KEY_ID = "3f9a1c2e-0000-4000-8000-000000000001";
const BEARER = "synap_hub_live_access_log_test_secret_value";
const CONV = "claude-code:8c34a72b-b1c1-4c37-9c1f-02920b69ccb2";

function makeApp(now?: () => number) {
  const lines: string[] = [];
  const telemetry = createUsageTelemetry({
    counter: new ApiUsageCounter(),
    flush: async () => {},
  });
  const app = new Hono();
  app.use("*", telemetry.middleware);
  app.use("*", accessLog({ print: (l) => lines.push(l), now }));
  app.post("/mcp", (c) => {
    const bearer = (c.req.header("Authorization") ?? "").replace(
      /^Bearer /,
      ""
    );
    if (bearer !== BEARER) return c.json({ error: "no key" }, 401);
    const conversation = c.req.header("X-Synap-Conversation");
    return runWithCallingKey(KEY_ID, () =>
      runWithClientKey(clientKeyForApiKey({ id: KEY_ID }, conversation), () =>
        c.json({ ok: true })
      )
    );
  });
  app.get("/api/hub/calendar/feed/:token", (c) => c.text("BEGIN:VCALENDAR"));
  app.get("/health", (c) => c.json({ ok: true }));
  return { app, lines };
}

const ISO = String.raw`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z`;

describe("access log", () => {
  it("names the time, the key id prefix and the client; never the secret", async () => {
    const { app, lines } = makeApp();
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${BEARER}`,
        "X-Synap-Client": "synap-bridge/0.6.0",
      },
    });
    expect(res.status).toBe(200);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(new RegExp(`^${ISO} <-- POST /mcp$`));
    expect(lines[1]).toMatch(
      new RegExp(
        `^${ISO} --> POST /mcp 200 \\d+ms key=3f9a1c2e client=synap-bridge/0\\.6\\.0$`
      )
    );
    expect(lines.join("\n")).not.toContain(BEARER);
    expect(lines.join("\n")).not.toContain(KEY_ID);
  });

  it("falls back to the conversation's harness; a refused key and health read `-`", async () => {
    const { app, lines } = makeApp();
    await app.request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${BEARER}`,
        "X-Synap-Conversation": CONV,
      },
    });
    expect(lines[1]).toMatch(/ 200 \d+ms key=3f9a1c2e client=claude-code$/);

    await app.request("/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer synap_hub_live_not_a_key" },
    });
    expect(lines[3]).toMatch(/ --> POST \/mcp 401 \d+ms key=- client=-$/);

    await app.request("/health");
    expect(lines[5]).toMatch(/ --> GET \/health 200 \d+ms key=- client=-$/);
  });

  it("redacts a capability in the path on both lines", async () => {
    const { app, lines } = makeApp();
    await app.request("/api/hub/calendar/feed/feedtokensecret123.ics");
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l).not.toContain("feedtokensecret123");
      expect(l).toContain("/api/hub/calendar/feed/[redacted].ics");
    }
  });

  it("prints whole seconds from one second up", async () => {
    let t = Date.parse("2026-12-10T14:00:00.000Z");
    const now = () => {
      const v = t;
      t += 1500;
      return v;
    };
    const { app, lines } = makeApp(now);
    await app.request("/health");
    expect(lines).toEqual([
      "2026-12-10T14:00:00.000Z <-- GET /health",
      "2026-12-10T14:00:01.500Z --> GET /health 200 2s key=- client=-",
    ]);
  });
});

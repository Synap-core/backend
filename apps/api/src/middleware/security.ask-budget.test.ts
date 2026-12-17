/**
 * BEHAVIOURAL guard: an answer from `synap_ask` spends the AI budget.
 *
 * `synap_ask` declares `readOnlyHint`, but an answer (detail full or brief)
 * runs a model. Counted as a read it bought 3000 model calls per key per
 * 15 min (founder, 2026-10-27: "make it the right budget"). With
 * `detail: "sources"` no model runs: that stays a read. The Hub's answer door
 * (`/knowledge/answer`) is the AI budget too; its retrieval doors are reads.
 *
 * Negative control (re-run when touching this): in `security.ts`
 * `crudRequestKind`, return "write" where `classifyMcpBody` says "ai" — "an
 * answer from synap_ask stops at the AI budget, with a hint" must go RED.
 */

import { Hono, type MiddlewareHandler } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import {
  classifyMcpBody,
  classifyRateLimitPath,
  isCrudReadPath,
} from "./rate-limit-classes.js";

const AI_BUDGET = 2;
const WRITE_BUDGET = 3;
const READ_BUDGET = 6;
let rateLimitMiddleware: MiddlewareHandler;
/** The hook that imports ./security.js cold: see the note on it below. */
const IMPORT_TIMEOUT_MS = 60_000;

let n = 0;
/** A fresh key per test: the limiter's store is module-level. */
const nextKey = () =>
  `Bearer ${`synap_hub_ask_key_${(n += 1)}_`.padEnd(48, "z")}`;

function makeApp() {
  const app = new Hono();
  app.use("*", rateLimitMiddleware);
  app.post("/mcp", async (c) => {
    const body = (await c.req.json()) as { method?: string };
    return c.json({ method: body.method });
  });
  return app;
}

const ask = (app: Hono, key: string, args: Record<string, unknown>) => {
  const text = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "synap_ask", arguments: { query: "who is Ada?", ...args } },
  });
  return app.request("/mcp", {
    method: "POST",
    headers: {
      authorization: key,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(text)),
    },
    body: text,
  });
};

describe("synap_ask budget", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL ??=
      "postgresql://synap:test@localhost:5432/synap_test";
    const budgets = {
      RATE_LIMIT_AI_MAX: String(AI_BUDGET),
      RATE_LIMIT_CRUD_MAX: String(WRITE_BUDGET),
      RATE_LIMIT_CRUD_READ_MAX: String(READ_BUDGET),
      RATE_LIMIT_CRUD_IP_CEILING: "1000",
    };
    const previous = Object.fromEntries(
      Object.keys(budgets).map((k) => [k, process.env[k]])
    );
    Object.assign(process.env, budgets);
    ({ rateLimitMiddleware } = await import("./security.js"));
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    // The COLD import of ./security.js is the cost here, not the test: 26 s
    // on an idle devbox at main 6906d674, over 30 s under load (backend#1889's
    // CI and devbox, twice each), and backend#1888's run timed out at 30 s on
    // the first try, then passed on retry in 17-20 s. 60 s until the import
    // is slimmed (pod finding: "security.js cold import is 26 s").
  }, IMPORT_TIMEOUT_MS);

  it("an answer from synap_ask stops at the AI budget, with a hint", async () => {
    const app = makeApp();
    const key = nextKey();
    for (let i = 0; i < AI_BUDGET; i += 1) {
      expect((await ask(app, key, {})).status).toBe(200);
    }
    const limited = await ask(app, key, { detail: "brief" });
    expect(limited.status).toBe(429);
    const body = (await limited.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ class: "ai_interactive", limit: AI_BUDGET });
    expect(String(body.hint)).toMatch(/detail:'sources'/);
    expect(String(body.hint)).toMatch(/synap_get_entity/);
  });

  it("an answer from synap_ask through synap_call_tool stops at the same AI budget", async () => {
    const app = makeApp();
    const key = nextKey();
    const dispatched = () => {
      const text = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "synap_call_tool",
          arguments: { tool: "synap_ask", arguments: { query: "who is Ada?" } },
        },
      });
      return app.request("/mcp", {
        method: "POST",
        headers: {
          authorization: key,
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(text)),
        },
        body: text,
      });
    };
    for (let i = 0; i < AI_BUDGET; i += 1) {
      expect((await dispatched()).status).toBe(200);
    }
    const limited = await dispatched();
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ class: "ai_interactive" });
  });

  it("synap_ask with detail:'sources' is a read, past the AI budget", async () => {
    const app = makeApp();
    const key = nextKey();
    for (let i = 0; i < READ_BUDGET; i += 1) {
      expect((await ask(app, key, { detail: "sources" })).status).toBe(200);
    }
    const limited = await ask(app, key, { detail: "sources" });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ class: "crud_read" });
  });
});

describe("the Hub's knowledge doors", () => {
  it("the answer door is the AI budget; the retrieval doors are reads", () => {
    for (const p of [
      "/api/hub/knowledge/answer",
      "/api/hub-protocol/knowledge/answer",
    ]) {
      expect(classifyRateLimitPath(p, "POST")).toBe("ai_interactive");
    }
    for (const p of ["/api/hub/knowledge/search", "/api/hub/knowledge/ask"]) {
      expect(classifyRateLimitPath(p, "POST")).toBe("crud");
      expect(isCrudReadPath(p, "POST")).toBe(true);
    }
    expect(isCrudReadPath("/api/hub/entities", "POST")).toBe(false);
  });
});

describe("classifyMcpBody", () => {
  const readOnly = new Set(["synap_get_entity", "synap_ask"]);
  const call = (name: string, args: Record<string, unknown> = {}) => ({
    method: "tools/call",
    params: { name, arguments: args },
  });

  it("synap_ask: an answer is ai; sources or compare is a read", () => {
    expect(classifyMcpBody(call("synap_ask"), readOnly)).toBe("ai");
    expect(
      classifyMcpBody(call("synap_ask", { detail: "full" }), readOnly)
    ).toBe("ai");
    expect(
      classifyMcpBody(call("synap_ask", { detail: "sources" }), readOnly)
    ).toBe("read");
    expect(
      classifyMcpBody(call("synap_ask", { compare: true }), readOnly)
    ).toBe("read");
  });

  it("synap_call_tool spends what the tool it runs spends, never a way around the AI budget", () => {
    const dispatch = (tool: unknown, args?: unknown) =>
      call("synap_call_tool", { tool, arguments: args });
    // Negative control (re-run when touching this): drop the
    // `effectiveToolCall` unwrap in `mcpMessageKind` — the first two rows
    // read "write" and go RED.
    expect(
      classifyMcpBody(dispatch("synap_ask", { query: "q" }), readOnly)
    ).toBe("ai");
    expect(classifyMcpBody(dispatch("synap_get_entity", {}), readOnly)).toBe(
      "read"
    );
    expect(
      classifyMcpBody(dispatch("synap_ask", { detail: "sources" }), readOnly)
    ).toBe("read");
    expect(classifyMcpBody(dispatch("synap_create_entity", {}), readOnly)).toBe(
      "write"
    );
    // Unwrapped once: a dispatcher naming itself, or no tool, is a write.
    expect(
      classifyMcpBody(
        dispatch("synap_call_tool", { tool: "synap_get_entity" }),
        readOnly
      )
    ).toBe("write");
    expect(classifyMcpBody(dispatch(undefined), readOnly)).toBe("write");
  });

  it("a batch: any write is a write, else any ai is ai", () => {
    expect(
      classifyMcpBody([call("synap_get_entity"), call("synap_ask")], readOnly)
    ).toBe("ai");
    expect(
      classifyMcpBody(
        [call("synap_ask"), call("synap_create_entity")],
        readOnly
      )
    ).toBe("write");
  });
});

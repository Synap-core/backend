/**
 * `at` reaches the agent read through EVERY door (versions plan b24e4f1a,
 * Track 2 slice 2): Hub REST `GET /documents/{id}?at=` and MCP
 * `synap_get_document { at }` both hand it to the hub `getDocument`, which
 * resolves it (`read-document-at.pglite.test.ts` pins the reads). A door that
 * dropped `at` would serve the LATEST text, with its revision, to a caller
 * that asked for a release: the silent drop this pins.
 *
 * A read without `at` sends none, so its answer is the plain read's. A typed
 * miss answers 404 with its `code`, never a 500.
 *
 * Driven through the real route and the real MCP handler; only the hub tRPC
 * caller is stubbed.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  inputs: [] as Array<Record<string, unknown>>,
  fail: null as unknown,
}));

const PG_UUID_RE_FOR_TEST =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const caller = {
  documents: {
    getDocument: async (input: Record<string, unknown>) => {
      h.inputs.push(input);
      if (h.fail) throw h.fail;
      return {
        document: { id: input.documentId, type: "markdown", content: "x" },
      };
    },
  },
};

vi.mock("./_shared.js", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  hasScope: (scopes: string[], scope: string) => scopes.includes(scope),
  errCode: () => undefined,
  httpStatusForTrpcError: (err: { code?: string }) =>
    err?.code === "NOT_FOUND" ? 404 : 500,
  requireUuidParam: (
    c: {
      req: { param: (n: string) => string | undefined };
      json: (b: unknown, s: number) => unknown;
    },
    name: string
  ) => {
    const raw = c.req.param(name) ?? "";
    if (!PG_UUID_RE_FOR_TEST.test(raw)) {
      return c.json({ error: `${name} is not a valid id: ${raw}` }, 400);
    }
    return raw;
  },
  resolveActorId: async () => ({ ok: true }),
  resolveActingContext: async () => ({ ok: true }),
  getCaller: async () => caller,
}));
vi.mock("../confine-workspace.js", () => ({
  getConfinedWorkspace: (_c: unknown, ws: string | null) => ws,
}));
// No database: the MCP handler's author read (the untrusted fence) is not
// what this pins.
vi.mock("@synap/database", async (orig) => {
  const actual = await orig<typeof import("@synap/database")>();
  return { ...actual, db: {}, getDb: async () => ({}) };
});
vi.mock("../../../access/index.js", async (orig) => ({
  ...(await orig<typeof import("../../../access/index.js")>()),
  scopedDb: () => ({
    findMany: async () => [{ userId: "11111111-1111-4111-8111-111111111111" }],
  }),
}));

import { registerDocumentsRoutes } from "./documents.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { readHandlers } from "../../mcp/handlers/read.js";

const USER = "11111111-1111-4111-8111-111111111111";
const DOC = "66666666-6666-4666-8666-666666666666";

function get(path: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read"]);
    c.set("userId", USER);
    await next();
  });
  registerDocumentsRoutes(app);
  return app.request(path);
}

function mcp(args: Record<string, unknown>) {
  return readHandlers.synap_get_document!({
    toolName: "synap_get_document",
    args: { documentId: DOC, ...args },
    userId: USER,
    apiKeyScopes: ["mcp.read"],
    caller,
  } as never);
}

beforeEach(() => {
  h.inputs = [];
  h.fail = null;
});

describe("Hub REST GET /documents/{id} — at", () => {
  it("forwards `at` to the agent read", async () => {
    const res = await get(`/documents/${DOC}?userId=${USER}&at=released`);
    expect(res.status).toBe(200);
    expect(h.inputs).toEqual([
      { documentId: DOC, userId: USER, at: "released" },
    ]);
  });

  it("sends no `at` when none was asked: the plain read", async () => {
    await get(`/documents/${DOC}?userId=${USER}`);
    expect(h.inputs[0]).not.toHaveProperty("at");
  });

  it("a typed miss is 404 with its code", async () => {
    h.fail = Object.assign(new Error("This document has no release yet."), {
      code: "NOT_FOUND",
      cause: { reasonCode: "NO_RELEASE" },
    });
    const res = await get(`/documents/${DOC}?userId=${USER}&at=released`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "This document has no release yet.",
      code: "NO_RELEASE",
    });
  });

  it("an error with no typed code answers as it always did", async () => {
    h.fail = new Error("boom");
    const res = await get(`/documents/${DOC}?userId=${USER}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "boom" });
  });
});

describe("MCP synap_get_document — at", () => {
  it("forwards `at` to the agent read", async () => {
    await mcp({ at: "2" });
    expect(h.inputs).toEqual([{ userId: USER, documentId: DOC, at: "2" }]);
  });

  it("sends no `at` when none was asked", async () => {
    await mcp({});
    expect(h.inputs[0]).not.toHaveProperty("at");
  });

  it("the published tool schema offers `at`", () => {
    const manifest = JSON.parse(
      readFileSync(
        new URL("../../mcp/tools/mcp-tools.manifest.json", import.meta.url),
        "utf8"
      )
    ) as {
      tools: Array<{
        name: string;
        inputSchema: { properties: Record<string, unknown> };
      }>;
    };
    const tool = manifest.tools.find((t) => t.name === "synap_get_document");
    expect(Object.keys(tool!.inputSchema.properties)).toContain("at");
  });
});

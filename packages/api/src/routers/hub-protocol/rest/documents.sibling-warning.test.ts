/**
 * POST /documents names an existing document the new one is a version of, in
 * the receipt's `warnings`, and never refuses: its callers run unattended.
 *
 * Driven through the real route; the look-up (its own tests:
 * `services/document-siblings/`) and the tRPC callers are stubbed.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  DOC: "66666666-6666-4666-8666-666666666666",
  USER: "11111111-1111-4111-8111-111111111111",
  same: [] as Array<Record<string, unknown>>,
  lookedUp: [] as Array<Record<string, unknown>>,
  created: 0,
}));
const OLD = "77777777-7777-4777-8777-777777777777";

vi.mock(
  "../../../services/document-siblings/find-siblings.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    findDocumentSiblings: async (input: Record<string, unknown>) => {
      h.lookedUp.push(input);
      return { same: h.same, similar: [] };
    },
  })
);
vi.mock("./_shared.js", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
  hasScope: () => true,
  errCode: () => undefined,
  httpStatusForTrpcError: () => 500,
  requireUuidParam: () => h.DOC,
  verifyWorkspaceReadAccess: async () => true,
  resolveActorId: async () => ({ ok: true }),
  resolveActingContext: async () => ({
    ok: true as const,
    userId: h.USER,
    workspaceId: null,
    role: "owner",
  }),
  getCaller: async () => ({
    documents: {
      createDocument: async () => {
        h.created += 1;
        return { id: h.DOC, status: "created", ackState: "applied" };
      },
    },
  }),
}));
vi.mock("../utils.js", () => ({
  createHubProtocolCallerContext: async () => ({}),
}));

import { registerDocumentsRoutes } from "./documents.js";
import type { HubHono, HubVariables } from "./_shared.js";

async function post(body: Record<string, unknown> = {}) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.write"]);
    c.set("userId", h.USER);
    await next();
  });
  registerDocumentsRoutes(app);
  const res = await app.request("/documents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      userId: h.USER,
      title: "Studio plan v2",
      ...body,
    }),
  });
  return {
    http: res.status,
    body: (await res.json()) as { id?: string; warnings?: string[] },
  };
}

const sibling = (id: string) => ({
  id,
  title: "Studio plan",
  link: `/open/${id}`,
  currentVersion: 2,
});

beforeEach(() => {
  h.same = [];
  h.lookedUp = [];
  h.created = 0;
});

describe("POST /documents: a new version of an existing document", () => {
  it("is created, and the receipt names the existing one", async () => {
    h.same = [sibling(OLD)];
    const res = await post();
    expect(res.http).toBe(200);
    expect(h.created).toBe(1);
    expect(res.body.id).toBe(h.DOC);
    expect(res.body.warnings).toHaveLength(1);
    expect(res.body.warnings![0]).toContain(OLD);
    expect(res.body.warnings![0]).toContain("synap_update_document");
  });

  it("a retry answered with the first document is not its own sibling", async () => {
    h.same = [sibling(h.DOC)];
    expect((await post()).body.warnings).toBeUndefined();
  });

  it("no look-up for a page or a link; nothing said when nothing is close", async () => {
    await post({ type: "html", content: "<p>Plan</p>" });
    await post({ url: "https://example.test/plan" });
    expect(h.lookedUp).toHaveLength(0);
    expect((await post()).body.warnings).toBeUndefined();
    expect(h.lookedUp).toHaveLength(1);
  });
});

/**
 * `POST /capabilities/execute` answers a capability that does not exist here
 * with a 404 that carries `enhance`, the marketplace offer (founder, 17 Dec
 * 2026: "ANY AI gets that logic"), the same block MCP forwards.
 *
 * Drives the real route; only the ONE core (`executeCapability`) and the
 * acting-context resolution are stubbed, and the stubbed outcome is built by
 * the REAL producer (`capabilityNotFound`), so the seam from producer to wire
 * is what is asserted. Rows: a named verb → 404 with `enhance`; a skill named
 * by its id (no query) → 404 with no invented block.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ outcome: null as unknown }));

vi.mock(
  "../../../services/capabilities/execute-capability.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/capabilities/execute-capability.js")
    >()),
    executeCapability: vi.fn(async () => h.outcome),
  })
);

vi.mock("./_shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./_shared.js")>();
  return {
    ...actual,
    resolveActingContext: vi.fn(async () => ({
      ok: true,
      workspaceId: null,
      userId: "user-1",
    })),
  };
});

const { registerCapabilitiesExecuteRoutes } =
  await import("./capabilities-execute.js");
const { capabilityNotFound } =
  await import("../../../services/capabilities/execute-capability.js");

function app() {
  const a = new OpenAPIHono();
  a.use("*", async (c, next) => {
    c.set("scopes" as never, ["hub-protocol.write"] as never);
    await next();
  });
  registerCapabilitiesExecuteRoutes(a as never);
  return a;
}

async function run(body: Record<string, unknown>) {
  const res = await app().request("/capabilities/execute", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

beforeEach(() => {
  h.outcome = null;
});

describe("POST /capabilities/execute: a missing capability carries the marketplace offer", () => {
  it("a named verb that does not exist: 404 with enhance", async () => {
    h.outcome = capabilityNotFound({ verbId: "media.transcribe" });
    const r = await run({ verbId: "media.transcribe", parameters: {} });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({
      error: expect.stringContaining('"market.search"'),
      enhance: {
        limit: "capability",
        search: {
          verbId: "market.search",
          query: "media transcribe",
          kind: "capability",
        },
        install: { verbId: "market.install", proposes: true },
        suggestion: expect.stringContaining("market.install"),
      },
    });
  });

  it("a skill named by its id: 404, no invented block", async () => {
    h.outcome = capabilityNotFound({
      skillId: "00000000-0000-4000-8000-000000000001",
    });
    const r = await run({
      skillId: "00000000-0000-4000-8000-000000000001",
      parameters: {},
    });
    expect(r.status).toBe(404);
    expect(r.body).not.toHaveProperty("enhance");
  });
});

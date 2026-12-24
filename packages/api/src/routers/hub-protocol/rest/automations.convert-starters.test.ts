/**
 * `POST /automations/convert-starters`: the route that runs the one-shot
 * conversion of one-step starters into activators.
 *
 * The conversion service is replaced (its own suite runs it over real rows);
 * what is asserted here is the DOOR: dryRun is the default and is passed down,
 * a real run builds the governed deps as the caller (so an agent's run files
 * proposals), and a caller without the write scope is refused before anything
 * is read.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  convert: vi.fn(),
  identities: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../services/playbooks/convert-starters.js", () => ({
  convertStartersToActivators: h.convert,
}));
vi.mock("../convert-starters-door.js", () => ({
  starterConversionDeps: (identity: Record<string, unknown>) => {
    h.identities.push(identity);
    return { declareActivator: vi.fn(), archiveStarter: vi.fn() };
  },
}));

const { registerAutomationsRoutes } = await import("./automations.js");

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";

function post(scopes: string[], body?: unknown, agent?: string) {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    c.set("scopes" as never, scopes as never);
    c.set("userId" as never, USER as never);
    if (agent) c.set("agentUserId" as never, agent as never);
    await next();
  });
  registerAutomationsRoutes(app as never);
  return app.request("/automations/convert-starters", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

beforeEach(() => {
  h.convert.mockReset();
  h.convert.mockResolvedValue([]);
  h.identities.length = 0;
});

describe("POST /automations/convert-starters", () => {
  it("is a dry run by default: it reports and asks for no write", async () => {
    h.convert.mockResolvedValue([
      {
        automationId: "a1",
        automationName: "Weekdays",
        playbookId: "p1",
        status: "would_convert",
        activatorKey: "schedule:0 7 * * 1-5",
      },
    ]);
    const res = await post(["hub-protocol.write"]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      dryRun: true,
      outcomes: [{ status: "would_convert" }],
    });
    expect(h.convert).toHaveBeenCalledTimes(1);
    expect(h.convert.mock.calls[0]![0]).toMatchObject({ dryRun: true });
  });

  it("a real run is explicit and goes through the governed doors as the caller", async () => {
    const res = await post(["hub-protocol.write"], { dryRun: false }, AGENT);
    expect(res.status).toBe(200);
    expect((await res.json()) as { dryRun: boolean }).toMatchObject({
      dryRun: false,
    });
    expect(h.convert.mock.calls[0]![0]).toMatchObject({
      dryRun: false,
      userId: USER,
    });
    expect(h.identities[0]).toMatchObject({ userId: USER, agentUserId: AGENT });
  });

  it("refuses a caller without the write scope, before reading anything", async () => {
    const res = await post(["hub-protocol.read"], { dryRun: false });
    expect(res.status).toBe(403);
    expect(h.convert).not.toHaveBeenCalled();
  });

  it("refuses a body that is not a dryRun flag", async () => {
    const res = await post(["hub-protocol.write"], { dryRun: "no" });
    expect(res.status).toBe(400);
    expect(h.convert).not.toHaveBeenCalled();
  });
});

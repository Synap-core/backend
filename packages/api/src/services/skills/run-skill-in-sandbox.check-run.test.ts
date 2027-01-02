/**
 * A code verb run as a criterion's check reads through its bridges and does
 * nothing else. The REAL bridges (`buildSkillBridges`); the provider, the
 * network and the entity door are stood in, each recording what reached it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return { reached: [] as string[] };
});

vi.mock("isolated-vm", () => ({ default: {} }));
vi.mock("../../connectors/external-dispatch.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  triggerProviderAction: async (o: { method: string }) => {
    h.reached.push(`provider ${o.method}`);
    return { success: true, status: 200, body: {} };
  },
}));

import { runAsCheck } from "../capabilities/check-scope.js";
import { buildSkillBridges } from "./run-skill-in-sandbox.js";

const bridges = () =>
  buildSkillBridges({
    allowedHosts: ["api.example.com"],
    operatorUserId: "u-1",
    workspaceId: null,
    agentUserId: null,
    caller: {
      entities: {
        createEntity: async () => {
          h.reached.push("entity");
          return { status: "created", id: "e-1" };
        },
      },
    } as never,
    failureSink: {},
  }) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;

const post = JSON.stringify({ method: "post" });

beforeEach(() => {
  h.reached.length = 0;
});

describe("a code verb run as a check", () => {
  it("reads from its provider", async () => {
    await runAsCheck(() => bridges().callProvider!("acme", "GET", "/list"));
    expect(h.reached).toEqual(["provider GET"]);
  });

  it.each([
    {
      what: "a provider write",
      call: () => bridges().callProvider!("acme", "POST", "/list", {}),
    },
    {
      what: "a request that sends",
      call: () => bridges().hostFetch!("https://api.example.com/x", post),
    },
    {
      what: "a record",
      call: () =>
        bridges().proposeEntity!({ profileSlug: "note", title: "One" }),
    },
  ])("does not make $what", async ({ call }) => {
    await expect(runAsCheck(call)).rejects.toThrow("only reads");
    expect(h.reached).toEqual([]);
  });

  it("the same verb run by itself writes", async () => {
    await bridges().callProvider!("acme", "POST", "/list", {});
    await bridges().proposeEntity!({ profileSlug: "note", title: "One" });
    expect(h.reached).toEqual(["provider POST", "entity"]);
  });
});

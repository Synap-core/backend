/**
 * `automations.generateFlow` — free text → raw steps from the IS — was the
 * "generation without a grammar" path (research 81fb88da §2): what it handed
 * back was never checked, so an editor could hold steps the create and update
 * doors would refuse. It is deprecated for user text (`skills.parseRule` is the
 * door) and, until its last caller goes, held to the SAME node contract.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../utils/intelligence-routing.js")
  >()),
  getDefaultActiveService: async () => ({
    endpoint: "http://is.test",
    apiKey: "k",
  }),
}));

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { automationsRouter } from "./automations.js";
import type { Context } from "../types/context.js";

function caller() {
  return automationsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    workspaceId: "11111111-1111-4111-8111-111111111111",
  } as unknown as Context);
}

function isAnswers(flowDefinition: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ flowDefinition, name: "N", explanation: "E" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    )
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("generateFlow holds what it returns to the node contract", () => {
  it("returns steps the doors would accept", async () => {
    const flowDefinition = {
      nodes: [
        { id: "t", type: "trigger", position: { x: 0, y: 0 }, data: {} },
        {
          id: "s",
          type: "output",
          position: { x: 0, y: 150 },
          data: { outputType: "notification", config: { message: "hi" } },
        },
      ],
      edges: [{ id: "e1", source: "t", target: "s" }],
    };
    isAnswers(flowDefinition);
    await expect(caller().generateFlow({ prompt: "say hi" })).resolves.toEqual({
      flowDefinition,
      name: "N",
      explanation: "E",
    });
  });

  it("refuses steps the doors would refuse, naming why", async () => {
    isAnswers({
      nodes: [
        { id: "t", type: "trigger", position: { x: 0, y: 0 }, data: {} },
        // an output step with no output type: persists green, throws mid-run
        { id: "s", type: "output", position: { x: 0, y: 150 }, data: {} },
      ],
      edges: [{ id: "e1", source: "t", target: "s" }],
    });
    await expect(caller().generateFlow({ prompt: "say hi" })).rejects.toThrow(
      /The generated steps cannot run/
    );
  });

  it("refuses an answer with no steps at all", async () => {
    isAnswers(undefined);
    await expect(caller().generateFlow({ prompt: "x" })).rejects.toThrow(
      /no steps were generated/
    );
  });
});

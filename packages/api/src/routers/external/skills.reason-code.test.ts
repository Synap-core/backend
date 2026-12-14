/**
 * `POST /api/external/skills/:id/invoke` passes a refusal's CODE on as a
 * field (`reasonCode`) on both of its refusal branches: a verb's own refusal
 * (`kind:"error"`, `VerbRefusal.code`) and the gate's (`kind:"deny"`, a
 * person's "Never"). The code no longer rides in the sentence, so a door
 * that drops the field drops the code for good.
 *
 * Drives the real route; stubbed: the API-key middleware, the skill row read
 * and the ONE core (`executeCapability`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ outcome: null as unknown }));

vi.mock("./middleware.js", () => ({
  externalApiKeyAuth:
    () =>
    async (
      c: { set: (k: string, v: unknown) => void },
      next: () => Promise<void>
    ) => {
      c.set("userId", "user-1");
      await next();
    },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      query: {
        skills: {
          findFirst: async () => ({
            id: "s1",
            status: "active",
            scope: "pod",
            workspaceId: null,
            userId: "user-1",
            metadata: {},
          }),
        },
      },
    },
  };
});

vi.mock("../../services/capabilities/execute-capability.js", () => ({
  executeCapability: vi.fn(async () => h.outcome),
}));

const { externalSkillsApp } = await import("./skills.js");

async function invoke() {
  const res = await externalSkillsApp.request("/s1/invoke", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input: {} }),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

beforeEach(() => {
  h.outcome = null;
});

describe("external skills invoke: a refusal's code is a field", () => {
  it("a verb's refusal: the sentence and its code", async () => {
    h.outcome = {
      kind: "error",
      message: "The PDF engine is off on this pod, so nothing ran.",
      errorClass: "provider",
      reasonCode: "PDF_ENGINE_OFF",
    };
    expect(await invoke()).toEqual({
      status: 200,
      body: {
        success: false,
        error: "The PDF engine is off on this pod, so nothing ran.",
        reasonCode: "PDF_ENGINE_OFF",
      },
    });
  });

  it("the gate's refusal carries its code too", async () => {
    h.outcome = {
      kind: "deny",
      reason: "This person said never.",
      reasonCode: "DENIED_BY_RULE",
    };
    const out = await invoke();
    expect(out.status).toBe(403);
    expect(out.body).toMatchObject({ reasonCode: "DENIED_BY_RULE" });
  });
});

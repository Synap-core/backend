/**
 * Seam test — `skills.execute` (the person's own Run, the operator door) runs
 * a gate-approved skill through THE post-gate runner (`runResolvedSkill`),
 * the one the capability door and an approved proposal use, so the declared
 * outside media, the write-back and the proven mark run on this path too.
 * It never calls the skill door (`runSkill`) itself.
 *
 * Driven through the REAL router procedure; mocked at its seams: the gate
 * (`run`), the do-not-contact check (no recipient), the at-ask file check
 * (no files), the runner, and the database's metadata write.
 *
 * NOT covered here: what the runner does (its own suites: proven-at,
 * run-media, write-back, file-parameters).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  runResolvedSkill: vi.fn(),
  runSkill: vi.fn(),
  metadataSet: vi.fn(),
  countFails: false,
}));

vi.mock("@synap/database", async (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      update: () => ({
        set: (v: unknown) => {
          h.metadataSet(v);
          return {
            where: async () => {
              if (h.countFails) throw new Error("count failed");
            },
          };
        },
      }),
    },
  })
);
vi.mock("../services/capabilities/gate-capability-execution.js", () => ({
  gateCapabilityExecution: async () => ({ decision: "run" }),
}));
vi.mock("../services/capabilities/send-recipient-consent.js", () => ({
  refuseFlaggedCapabilityRecipient: async () => null,
}));
vi.mock(
  "../services/capabilities/file-parameters.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    checkPodFilesAtAsk: async () => ({ ok: true, files: [] }),
  })
);
vi.mock("../services/capabilities/execute-capability.js", () => ({
  runResolvedSkill: h.runResolvedSkill,
}));
// The one skill door: this procedure must reach it only through the runner.
vi.mock("../services/skills/run-skill.js", () => ({ runSkill: h.runSkill }));
// protectedProcedure's DB-backed middlewares (split-brain read-only guard, audit
// log) are not what this seam is about — pass through.
vi.mock("../middleware/read-only-guard.js", () => ({
  readOnlyGuardMiddleware: async (opts: { next: () => unknown }) => opts.next(),
}));
vi.mock("../middleware/audit-log.js", () => ({
  auditLogMiddleware: async (opts: { next: () => unknown }) => opts.next(),
}));

const { skillsRouter } = await import("./skills.js");

const SKILL = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "fal_generate_image",
  kind: "code",
  status: "active",
  approved: true,
  scope: "pod",
  userId: "owner-1",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  metadata: { media: { from: "images", kinds: ["image"] } },
  parameters: null,
  providerSpec: null,
  executionMode: "sync",
  intent: null,
  inputMap: null,
};

const caller = () =>
  skillsRouter.createCaller({
    authenticated: true,
    userId: "owner-1",
    db: {
      query: { skills: { findFirst: async () => SKILL } },
      // The live-source lock's column, read beside the row.
      select: () => ({
        from: () => ({ where: async () => [{ live: false }] }),
      }),
    },
  } as never);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("skills.execute — through the one post-gate runner", () => {
  it("hands the loaded skill row and the input to runResolvedSkill, never runSkill, and answers its result", async () => {
    h.runResolvedSkill.mockResolvedValueOnce({
      kind: "run",
      skillId: SKILL.id,
      result: {
        images: ["https://v3.fal.media/x.png"],
        heldMedia: { held: 1 },
      },
    });
    const out = await caller().execute({
      id: SKILL.id,
      input: { prompt: "a fox" },
    });

    expect(h.runResolvedSkill).toHaveBeenCalledTimes(1);
    const [row, parameters, ctx] = h.runResolvedSkill.mock.calls[0]!;
    // The row carries what the runner reads (`metadata.media`, the kind).
    expect(row).toMatchObject({
      id: SKILL.id,
      kind: "code",
      metadata: SKILL.metadata,
    });
    expect(parameters).toEqual({ prompt: "a fox" });
    // The person's own run: no agent, the skill's space.
    expect(ctx).toEqual({ userId: "owner-1", workspaceId: SKILL.workspaceId });
    expect(h.runSkill).not.toHaveBeenCalled();
    expect(out).toMatchObject({
      success: true,
      result: { heldMedia: { held: 1 } },
    });
    expect(typeof (out as { executionTimeMs: number }).executionTimeMs).toBe(
      "number"
    );
    // A delivered run counts on the skill.
    expect(h.metadataSet).toHaveBeenCalledTimes(1);
  });

  it("a run that is done stays a success when its count cannot be written", async () => {
    h.countFails = true;
    try {
      h.runResolvedSkill.mockResolvedValueOnce({
        kind: "run",
        skillId: SKILL.id,
        result: { ok: true },
      });
      const out = await caller().execute({ id: SKILL.id });
      expect(out).toMatchObject({ success: true });
    } finally {
      h.countFails = false;
    }
  });

  it("a failed run is an answer with its error and class, not a throw; nothing is counted", async () => {
    h.runResolvedSkill.mockResolvedValueOnce({
      kind: "error",
      message: "fal refused the key",
      errorClass: "auth",
    });
    const out = await caller().execute({ id: SKILL.id });
    expect(out).toMatchObject({
      success: false,
      error: "fal refused the key",
      errorClass: "auth",
    });
    expect(h.metadataSet).not.toHaveBeenCalled();
  });

  it("a refusal of the runner (deny / not found) is a tRPC error", async () => {
    h.runResolvedSkill.mockResolvedValueOnce({
      kind: "deny",
      reason: "no run-time connection pick for a code skill",
    });
    await expect(caller().execute({ id: SKILL.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    h.runResolvedSkill.mockResolvedValueOnce({
      kind: "not_found",
      message: "No builtin handler",
    });
    await expect(caller().execute({ id: SKILL.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

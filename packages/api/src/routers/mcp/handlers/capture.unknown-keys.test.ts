/**
 * `synap_capture` refuses a key its operations builder would drop, on the RAW
 * `entities[]` / `relations[]` items: the builder rebuilds both field by
 * field, so the plan validator never sees the key. Real handler; only the
 * DB-backed reads and the submit core are faked (the seam of
 * `capture.entity-naming.test.ts`).
 *
 * The REST half: `rest/capture-graph.validate.test.ts`.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ dryRun: vi.fn(), submit: vi.fn() }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    resolveProjectPlacement: async () => ({ projectId: null, rung: null }),
    resolveIdentity: async () => ({ crossKindCandidates: [], candidates: [] }),
  };
});
vi.mock("../../../services/capture-agent/submit-capture-graph.js", () => ({
  dryRunCaptureGraph: h.dryRun,
  submitCaptureGraph: h.submit,
}));

import { captureHandlers } from "./capture.js";
import type { McpToolContext } from "./shared.js";

const capture = async (args: Record<string, unknown>) => {
  const r = (await captureHandlers.synap_capture!({
    toolName: "synap_capture",
    args,
    userId: "user-owner",
    apiKeyScopes: ["mcp.read", "mcp.write"],
    workspaceAccessible: true,
  } as unknown as McpToolContext)) as { content: Array<{ text?: string }> };
  return JSON.parse(r.content[0]!.text!) as Record<string, unknown> & {
    problems?: string[];
  };
};

const two = [
  { ref: "a", profileSlug: "note", title: "Alpha" },
  { ref: "b", profileSlug: "note", title: "Beta" },
];
const edge = { sourceRef: "a", targetRef: "b", type: "relates_to" };

beforeEach(() => {
  h.dryRun.mockReset().mockResolvedValue({
    invalidEntities: [],
    unmodeledProperties: [],
    modeledFields: {},
    unresolvedProfiles: [],
    relationsFailed: [],
    entityCount: 2,
    relationCount: 1,
    planProblems: [],
  });
  h.submit.mockReset();
});

describe("synap_capture: a key the builder drops", () => {
  it.each([true, undefined])("is refused, validate: %s", async (validate) => {
    const out = await capture({
      ...(validate ? { validate } : {}),
      entities: [{ ...two[0], confidence: 0.9 }, two[1]],
      relations: [{ ...edge, metadata: { since: 2020 } }],
    });
    expect(out.problems).toEqual([
      expect.stringMatching(/^entities\[0\] "a": .*`confidence`/),
      expect.stringMatching(/^relations\[0\]: .*`metadata`/),
    ]);
    if (validate) expect(out.status).toBe("invalid");
    expect(h.dryRun).not.toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("refuses a field only the pod sets", async () => {
    const out = await capture({
      validate: true,
      projects: [{ ref: "p", name: "P", evidence: { counted: 99 } }],
    });
    expect(out.problems).toEqual([
      expect.stringMatching(/^projects\[0\] "p": `evidence` is set by the pod/),
    ]);
  });

  it("lets the same graph through without them, and says what it did not check", async () => {
    const out = await capture({
      validate: true,
      entities: two,
      relations: [edge],
    });
    expect(out).toMatchObject({ status: "valid", dryRun: true });
    expect((out.notChecked as string[]).join("\n")).toMatch(
      /each step's own door, run on approval/
    );
    expect(h.dryRun).toHaveBeenCalledTimes(1);
  });

  it("keeps `updateExisting`'s own refusal", async () => {
    const out = await capture({
      entities: [{ ...two[0], updateExisting: true }, two[1]],
      relations: [edge],
    });
    expect(out).toMatchObject({
      status: "denied",
      failure: { clause: "entities[].updateExisting" },
    });
  });
});

/**
 * The lock on a live source's verbs, through the REAL post-gate runner
 * (`runResolvedSkill`): the one place every run reaches (a direct run, an
 * approved proposal, `skills.execute`, an automation step, a playbook). A verb
 * a `mode: "live"` mapping names runs for the live read only; whoever else
 * asks, on every tier, gets the refusal and NOTHING reaches the provider or
 * the isolate.
 *
 * `liveSource` is the loader's column (`live-verbs.ts`; its SQL has its own
 * PGlite test). Here it is set the way a loader would set it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./execute-provider-verb.js", () => ({
  executeProviderVerb: vi.fn(async () => ({ items: [{ id: "p1" }] })),
}));
vi.mock("../skills/run-skill.js", () => ({
  runSkill: vi.fn(async () => ({ success: true, result: { items: [] } })),
}));
vi.mock("@synap/database", async (importActual) => {
  const actual = await importActual<typeof import("@synap/database")>();
  return { ...actual, getWorkspaceMembership: vi.fn() };
});

import {
  runResolvedSkill,
  type ResolvedSkillRow,
} from "./execute-capability.js";
import { executeProviderVerb } from "./execute-provider-verb.js";
import { runSkill } from "../skills/run-skill.js";

function row(overrides: Partial<ResolvedSkillRow>): ResolvedSkillRow {
  return {
    id: "s1",
    name: "acme_list_playlists",
    kind: "declarative",
    providerSpec: { tool: "acme", method: "GET", pathTemplate: "/x" } as never,
    metadata: null,
    parameters: null,
    executionMode: "sync",
    intent: null,
    inputMap: null,
    liveSource: true,
    ...overrides,
  };
}

const PERSON = { userId: "u1", workspaceId: null };
const CALLERS = {
  "a person's run": PERSON,
  "an agent": { ...PERSON, agentUserId: "agent-1", sessionId: "sess-1" },
  "an approved proposal's replay": {
    ...PERSON,
    provenance: { proposalId: "prop-1" },
  },
  "an automation step": {
    ...PERSON,
    automationRun: { sessionId: "s", agentUserId: null } as never,
  },
};

describe("a live source's verb through runResolvedSkill", () => {
  beforeEach(() => vi.clearAllMocks());

  for (const [who, ctx] of Object.entries(CALLERS)) {
    it(`refuses ${who}: the provider is never called`, async () => {
      const out = await runResolvedSkill(row({}), {}, ctx);
      expect(out).toMatchObject({ kind: "error", errorClass: "permission" });
      expect(executeProviderVerb).not.toHaveBeenCalled();
      expect(runSkill).not.toHaveBeenCalled();
    });
  }

  it("refuses a code skill of the same name too: the isolate never runs", async () => {
    const out = await runResolvedSkill(
      row({ kind: "code", providerSpec: null }),
      {},
      CALLERS["an agent"]
    );
    expect(out).toMatchObject({ kind: "error" });
    expect(runSkill).not.toHaveBeenCalled();
  });

  it("the live read runs it", async () => {
    const out = await runResolvedSkill(
      row({}),
      {},
      { ...PERSON, liveRead: true }
    );
    expect(out).toMatchObject({ kind: "run" });
    expect(executeProviderVerb).toHaveBeenCalledOnce();
  });

  it("any other verb runs as before", async () => {
    const out = await runResolvedSkill(
      row({ liveSource: false }),
      {},
      CALLERS["an agent"]
    );
    expect(out).toMatchObject({ kind: "run" });
    expect(executeProviderVerb).toHaveBeenCalledOnce();
  });
});

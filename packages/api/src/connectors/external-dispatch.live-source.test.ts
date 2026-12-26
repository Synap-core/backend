/**
 * A tool row that declares a LIVE kind is reached through its declarative
 * verbs only. A raw provider call (the tool-execute door, a `provider.action`
 * replay) and a code skill's bridge call (`verbAct`) would read the service
 * with the person's connection, so the dispatcher refuses them before the gate,
 * the credential or the broker: nothing is dispatched.
 *
 * Real door code; the tool read is stubbed, and so is everything after the
 * refusal (the test asserts none of it is reached).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const LIVE_TOOL = {
  id: "tool-music",
  name: "acme-music",
  approved: true,
  createdBy: "owner-1",
  credentialRef: "nango://acme-music",
  authBinding: "static",
  workspaceId: null,
  metadata: {
    sync: {
      enabled: true,
      kinds: { "record.playlist": { mapping: { mode: "live" } } },
    },
  },
};
let toolRows: unknown[] = [LIVE_TOOL];
/** Rows handed to the next reads, one list per read, before `toolRows`. */
let queue: unknown[][] = [];
const gate = vi.fn(async (_input: unknown) => ({ decision: "run" as const }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      select: () => ({
        from: () => ({
          where: () => {
            const rows = queue.shift() ?? toolRows;
            return {
              limit: async () => rows,
              then: (resolve: (v: unknown) => unknown) => resolve(rows),
            };
          },
        }),
      }),
    },
  };
});
vi.mock("../services/capabilities/gate-capability-execution.js", () => ({
  gateCapabilityExecution: (input: unknown) => gate(input),
}));
vi.mock("../services/capabilities/capability-registry.js", () => ({
  containerMemberKey: (kind: string, id: string) => `${kind}:${id}`,
  loadContainerRefs: async () => new Map(),
}));
vi.mock("../services/links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getCapabilityMemberParts: async () => [],
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async () => ({ id: "prop-1" }),
}));

const { triggerProviderAction } = await import("./external-dispatch.js");

const RAW = {
  userId: "owner-1",
  provider: LIVE_TOOL.credentialRef,
  method: "GET",
  path: "/v1/me/playlists",
};

describe("a raw call through a tool with a live kind", () => {
  beforeEach(() => {
    gate.mockClear();
    toolRows = [LIVE_TOOL];
    queue = [];
  });

  it("is refused before the gate: the tool-execute door and a proposal replay carry no verb", async () => {
    for (const input of [
      RAW,
      { ...RAW, alreadyApproved: true, sourceProposalId: "prop-9" },
      { ...RAW, agentUserId: "agent-1" },
    ]) {
      const out = await triggerProviderAction(input);
      expect(out).toMatchObject({ success: false, status: 403 });
      expect(out.error).toMatch(/only the person/i);
    }
    expect(gate).not.toHaveBeenCalled();
  });

  it("is refused for a code skill's bridge call (verbAct)", async () => {
    const out = await triggerProviderAction({
      ...RAW,
      verb: "some_code_verb",
      verbAct: { skillId: "skill-1", toolIds: [LIVE_TOOL.id] },
    });
    expect(out).toMatchObject({ success: false, status: 403 });
    expect(gate).not.toHaveBeenCalled();
  });

  it("is refused when it names a WAY's row: `sync` sits on the anchor", async () => {
    const way = {
      ...LIVE_TOOL,
      id: "tool-music-oauth",
      name: "acme-music-oauth",
      credentialRef: "nango://acme-music-oauth",
      methodOf: LIVE_TOOL.id,
      authMethod: "oauth",
      metadata: {},
    };
    // reads: the way row by its name, its anchor, the anchor's ways.
    queue = [[way], [LIVE_TOOL], [way]];
    const out = await triggerProviderAction({
      ...RAW,
      provider: "acme-music-oauth",
    });
    expect(out).toMatchObject({ success: false, status: 403 });
    expect(out.error).toMatch(/only the person/i);
    expect(gate).not.toHaveBeenCalled();
  });

  it("a tool with no live kind is not locked (control)", async () => {
    toolRows = [
      { ...LIVE_TOOL, metadata: { sync: { enabled: true, kinds: {} } } },
    ];
    const out = await triggerProviderAction(RAW).catch(() => undefined);
    // Whatever stopped it, it was not the lock.
    expect(out?.error ?? "").not.toMatch(/only the person/i);
  });
});

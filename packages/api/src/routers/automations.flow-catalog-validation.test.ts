/**
 * Catalog-reference validation at the automation persistence doors.
 *
 * The flow validator itself is pure; these tests prove the router supplies its
 * optional resolvers before an operator write or an AI creation proposal can
 * happen. DB rows are mocked because this is specifically a door-ordering and
 * resolver-wiring contract, not an integration test for Postgres.
 */
// No compiled start owns the automation under test: this file is not about the
// process-owns-starts guard (`automations.compiled-start-guard.pglite.test.ts`).
vi.mock("../services/playbooks/playbook-automation-links.js", async (orig) => ({
  ...(await orig<
    typeof import("../services/playbooks/playbook-automation-links.js")
  >()),
  readCompiledStartOwner: async () => null,
}));

import { beforeEach, describe, expect, it, vi } from "vitest";

// A body agentUserId from a key that is not an agent is attributed only to an
// agent of that key's person (hub-protocol/utils actingAgentUserId); these
// cases model the first-party IS naming its own persona.
vi.mock("./hub-protocol/agent-belongs-to.js", () => ({
  agentBelongsTo: async () => true,
}));

const h = vi.hoisted(() => ({
  selectResults: [] as Array<Array<{ id: string; name: string }>>,
  /**
   * Playbook rows the SCOPED read returns.
   *
   * Kept separate from `selectResults` because the two doors are no longer the
   * same door: skills still go through `database.select(...)`, while playbook
   * REFERENCES now resolve through `scopedDb(...).findMany(playbooks, …)` — the
   * canonical read door, so the validator and the THEN picker cannot disagree
   * about which playbooks exist (they did: the picker offered 22 at pod
   * altitude and the validator, narrowed to `workspace_id IS NULL`, accepted
   * none). A single shared queue would have hidden that split behind ordering.
   */
  playbookRows: [] as Array<{
    id: string;
    name: string;
    workspaceId?: string | null;
  }>,
  /** What the governance gate was asked (its workspace is the filing space). */
  permissionArgs: [] as Array<Record<string, unknown>>,
  insertValues: [] as Array<Record<string, unknown>>,
  starterDeletes: 0,
  updateSets: [] as Array<Record<string, unknown>>,
  permissionCalls: 0,
  /** Membership the REAL `assertWorkspaceWrite` resolves for the caller. */
  membership: { role: "owner" } as { role: string } | null,
  existing: {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    workspaceId: "11111111-1111-4111-8111-111111111111",
    createdBy: "user-1",
    version: 1,
    flowDefinition: { nodes: [], edges: [] },
    triggerType: "manual",
    triggerConfig: {},
    metadata: {},
  } as Record<string, unknown>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const readChain = {
    from: vi.fn(() => readChain),
    where: vi.fn(async () => h.selectResults.shift() ?? []),
    limit: vi.fn(async () => h.selectResults.shift() ?? []),
  };
  return {
    ...actual,
    // The owner door's users read is not this suite's subject (the journey
    // tests run the real one): the writer stands for itself.
    ownerAndActor: vi.fn(
      async (_db: unknown, ownerId: string, agentUserId?: string | null) => ({
        ownerId,
        agentUserId: agentUserId ?? null,
      })
    ),
    // Pinning the playbooks a person's flow starts is not this suite's
    // subject (`automations.playbook-pin.pglite.test.ts` runs the real one).
    pinAutomationPlaybooks: vi.fn(async () => undefined),
    // The visibility registry resolves `playbooks` through the MODULE-LEVEL
    // `db` (`query: () => db.query.playbooks`), not through `getDb()`, so the
    // getDb stub below cannot intercept the scoped playbook read. Overriding
    // `db.query.playbooks` is what keeps this suite off a real Postgres.
    db: {
      ...(actual.db as unknown as Record<string, unknown>),
      query: {
        ...((actual.db as unknown as { query?: Record<string, unknown> })
          .query ?? {}),
        playbooks: { findMany: vi.fn(async () => h.playbookRows) },
      },
    },
    // Feeds the REAL `assertWorkspaceWrite` (see below — it is deliberately NOT
    // mocked), so the write floor under `update` is exercised, not stubbed away.
    getWorkspaceMembership: vi.fn(async () => h.membership),
    getDb: vi.fn(async () => {
      const handle: Record<string, unknown> = {
        select: vi.fn(() => readChain),
        query: {
          automations: { findFirst: vi.fn(async () => h.existing) },
          // The floor's owner read for a caller with no member row (Q-A1):
          // the workspace belongs to someone else.
          workspaces: {
            findFirst: vi.fn(async () => ({ ownerId: "another-user" })),
          },
        },
        insert: vi.fn(() => ({
          values: vi.fn((values: Record<string, unknown>) => {
            h.insertValues.push(values);
            return {
              onConflictDoNothing: vi.fn(() => ({
                returning: vi.fn(async () => [{ id: "auto-1" }]),
              })),
            };
          }),
        })),
        update: vi.fn(() => ({
          set: vi.fn((values: Record<string, unknown>) => {
            h.updateSets.push(values);
            return { where: vi.fn(async () => undefined) };
          }),
        })),
        // A flow write that starts a playbook runs with its `starter` sync in
        // one transaction (`syncPlaybookRunStarters`).
        delete: vi.fn(() => ({
          where: vi.fn(async () => {
            h.starterDeletes += 1;
          }),
        })),
      };
      handle.transaction = vi.fn(
        async (fn: (tx: typeof handle) => Promise<unknown>) => fn(handle)
      );
      return handle;
    }),
  };
});

vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

// Whether a person is approving (0466's approval stamp) reads the users table
// through the module `db`, which this suite does not run. It is not this
// suite's subject: `automations.approved-flow-runs-as-owner.pglite.test.ts`
// runs the real reading. The writer here stands for a person.
vi.mock("../services/capabilities/skill-born-approved.js", async (orig) => ({
  ...(await orig<
    typeof import("../services/capabilities/skill-born-approved.js")
  >()),
  personIsApproving: vi.fn(async () => true),
}));

// `../utils/workspace-write-access.js` is deliberately NOT mocked.
//
// It is the ONLY authorization floor on `automations.update` (automations.ts:
// 1146 — there is no second gate behind it), and a no-op stub of it meant this
// file stayed green even if that call were deleted outright. The helper needs
// nothing but `getWorkspaceMembership`, which the `@synap/database` mock above
// supplies from `h.membership`, so running the real thing is strictly cheaper
// than reproducing its rule — and a reproduction can drift from the original
// silently, which is the failure mode being removed here.

vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: vi.fn(async (args: Record<string, unknown>) => {
    h.permissionCalls += 1;
    h.permissionArgs.push(args);
    return { granted: true };
  }),
}));

import { automationsRouter } from "./automations.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

function caller() {
  return automationsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    workspaceId: WORKSPACE_ID,
  } as never);
}

const UNKNOWN_REFERENCES_FLOW = {
  nodes: [
    {
      id: "capability-step",
      type: "capability",
      data: { verbId: "missing.verb" },
    },
    {
      id: "skill-step",
      type: "skill",
      data: { skillId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
    },
    {
      id: "playbook-step",
      type: "playbook_run",
      data: { playbookId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
    },
  ],
  edges: [],
};

/**
 * A flow whose ONLY unresolvable reference is the playbook.
 *
 * ⚠️ MEASURED HOLE this closes. `UNKNOWN_REFERENCES_FLOW` carries an unknown
 * verb, skill AND playbook, and the assertions below pin only `missing.verb` —
 * so the whole suite stayed GREEN with `playbookExists` mutated to `() => true`
 * (verified by mutating it and grepping the changed line). The playbook lane
 * was never guarded here; the skill error simply arrived first. A flow with
 * nothing else wrong is the input that tells the two rules apart.
 */
const UNKNOWN_PLAYBOOK_ONLY_FLOW = {
  nodes: [
    {
      id: "playbook-step",
      type: "playbook_run",
      data: { playbookId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
    },
  ],
  edges: [],
};

const VALID_DATA_CONTRACT = {
  version: 1 as const,
  mode: "react" as const,
  gets: [
    {
      id: "manual-input",
      label: "Manual request",
      nodeIds: ["capability-step"],
      origin: "manual" as const,
      event: "Operator starts the automation",
    },
  ],
  stores: [],
  reacts: [
    {
      id: "perform-capability",
      label: "Run the selected capability",
      nodeIds: ["capability-step"],
      kind: "process" as const,
    },
  ],
};

beforeEach(() => {
  h.selectResults.length = 0;
  h.playbookRows.length = 0;
  h.insertValues.length = 0;
  h.starterDeletes = 0;
  h.updateSets.length = 0;
  h.permissionCalls = 0;
  h.permissionArgs.length = 0;
  h.existing.metadata = {};
  h.existing.flowDefinition = { nodes: [], edges: [] };
  h.membership = { role: "owner" };
});

/**
 * `assertWorkspaceWrite` is the ONLY floor on `automations.update` — no second
 * gate stands behind it. These cases run the REAL helper (it is not mocked), so
 * deleting that call, or weakening its role set, turns them red. Previously the
 * helper was a no-op stub and the floor was untested at this door.
 */
describe("automations.update — the write floor is real", () => {
  it("FORBIDS a non-member and persists nothing", async () => {
    h.membership = null;

    await expect(
      caller().update({
        id: h.existing.id as string,
        name: "Renamed by an outsider",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.updateSets).toHaveLength(0);
  });

  it("FORBIDS a member whose role is below editor", async () => {
    h.membership = { role: "viewer" };

    await expect(
      caller().update({
        id: h.existing.id as string,
        name: "Renamed by a viewer",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.updateSets).toHaveLength(0);
  });

  it("allows an editor", async () => {
    h.membership = { role: "editor" };

    await caller().update({
      id: h.existing.id as string,
      name: "Renamed by an editor",
    });
    expect(h.updateSets).toHaveLength(1);
  });
});

describe("automations flow catalog validation", () => {
  it("rejects unknown capability verbs, skills, and playbooks before create writes or proposes", async () => {
    // One bounded skills lookup (raw select) and one bounded playbook lookup
    // (the scoped read door); neither returns a match for the three submitted
    // references.
    h.selectResults.push([]);
    h.playbookRows.length = 0;

    await expect(
      caller().create({
        workspaceId: WORKSPACE_ID,
        name: "Broken agent automation",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: UNKNOWN_REFERENCES_FLOW,
        agentUserId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        metadata: { dataContract: VALID_DATA_CONTRACT },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("missing.verb"),
    });

    expect(h.insertValues).toHaveLength(0);
    expect(h.permissionCalls).toBe(0);
  });

  it("rejects AI-authored creates without a truthful data contract before database work", async () => {
    await expect(
      caller().create({
        workspaceId: WORKSPACE_ID,
        name: "Opaque agent automation",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: { nodes: [{ id: "step-1" }], edges: [] },
        agentUserId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(h.selectResults).toHaveLength(0);
    expect(h.insertValues).toHaveLength(0);
    expect(h.permissionCalls).toBe(0);
  });

  it("rejects data-contract references that do not exist in the flow", async () => {
    await expect(
      caller().create({
        workspaceId: WORKSPACE_ID,
        name: "Untraceable agent automation",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: { nodes: [{ id: "step-1" }], edges: [] },
        source: "ai",
        metadata: {
          dataContract: {
            ...VALID_DATA_CONTRACT,
            gets: [
              {
                ...VALID_DATA_CONTRACT.gets[0],
                nodeIds: ["missing-step"],
              },
            ],
          },
        },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(h.selectResults).toHaveLength(0);
    expect(h.insertValues).toHaveLength(0);
    expect(h.permissionCalls).toBe(0);
  });

  it("rejects AI-authored contracts whose mode contradicts their sections", async () => {
    await expect(
      caller().create({
        workspaceId: WORKSPACE_ID,
        name: "Contradictory agent automation",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: {
          nodes: [{ id: "capability-step", type: "output", data: {} }],
          edges: [],
        },
        source: "ai",
        metadata: {
          dataContract: {
            ...VALID_DATA_CONTRACT,
            mode: "ingest",
          },
        },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(h.selectResults).toHaveLength(0);
    expect(h.insertValues).toHaveLength(0);
    expect(h.permissionCalls).toBe(0);
  });

  it("rejects an unknown PLAYBOOK on its own, with nothing else wrong", async () => {
    // The discriminating input. Without it, `playbookExists` could return a
    // constant `true` and every assertion in this file would still pass.
    h.selectResults.push([]);
    h.playbookRows.length = 0;

    await expect(
      caller().create({
        workspaceId: WORKSPACE_ID,
        name: "Playbook-only automation",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: UNKNOWN_PLAYBOOK_ONLY_FLOW,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
    });

    expect(h.insertValues).toHaveLength(0);
  });

  it("ACCEPTS that same playbook once the scoped read returns it", async () => {
    // The other half: proves the rejection above is about RESOLUTION, not about
    // playbook_run nodes being refused outright.
    h.selectResults.push([]);
    h.playbookRows.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "Existing playbook",
    });

    const result = await caller().create({
      // No `workspaceId` — same as the sibling accept case below. A
      // workspace-scoped create continues past validation into
      // `verifyPermission`, which this suite's db mock does not stand up; the
      // point here is the RESOLUTION outcome, not the permission path.
      name: "Playbook-only automation",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: UNKNOWN_PLAYBOOK_ONLY_FLOW,
    });

    expect(result.status).toBe("created");
  });

  it("rejects the same unknown references before update persists", async () => {
    h.selectResults.push([]);
    h.playbookRows.length = 0;

    await expect(
      caller().update({
        id: h.existing.id as string,
        flowDefinition: UNKNOWN_REFERENCES_FLOW,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("missing.verb"),
    });

    expect(h.updateSets).toHaveLength(0);
  });

  it("rejects a flow edit that would make the persisted data contract stale", async () => {
    h.existing.metadata = {
      ownerTag: "keep-me",
      dataContract: VALID_DATA_CONTRACT,
    };

    await expect(
      caller().update({
        id: h.existing.id as string,
        flowDefinition: {
          nodes: [
            {
              id: "new-trigger",
              type: "trigger",
              position: { x: 0, y: 0 },
              data: {
                triggerType: "manual",
                label: "On demand",
                config: {},
              },
            },
          ],
          edges: [],
        },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(h.updateSets).toHaveLength(0);
  });

  it("preserves a valid persisted contract across a compatible flow edit", async () => {
    h.existing.metadata = {
      ownerTag: "keep-me",
      dataContract: VALID_DATA_CONTRACT,
    };

    await caller().update({
      id: h.existing.id as string,
      flowDefinition: {
        nodes: [
          {
            id: "capability-step",
            type: "trigger",
            position: { x: 0, y: 0 },
            data: {
              triggerType: "manual",
              label: "On demand",
              config: {},
            },
          },
        ],
        edges: [],
      },
    });

    expect(h.updateSets).toHaveLength(1);
    expect(h.updateSets[0]).not.toHaveProperty("metadata");
  });

  it("rejects a metadata-only update with a mode-invalid data contract", async () => {
    await expect(
      caller().update({
        id: h.existing.id as string,
        metadata: {
          dataContract: {
            ...VALID_DATA_CONTRACT,
            mode: "ingest",
          },
        },
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(h.updateSets).toHaveLength(0);
  });

  it("cannot relabel AI provenance or drop its contract through metadata replacement", async () => {
    h.existing.flowDefinition = {
      nodes: [
        {
          id: "capability-step",
          type: "trigger",
          position: { x: 0, y: 0 },
          data: {
            triggerType: "manual",
            label: "On demand",
            config: {},
          },
        },
      ],
      edges: [],
    };
    h.existing.metadata = {
      createdVia: "ai",
      ownerTag: "keep-me",
      dataContract: VALID_DATA_CONTRACT,
    };

    await caller().update({
      id: h.existing.id as string,
      metadata: {
        createdVia: "manual",
        ownerTag: "changed",
      },
    });

    expect(h.updateSets[0]?.metadata).toEqual({
      createdVia: "ai",
      ownerTag: "changed",
      dataContract: VALID_DATA_CONTRACT,
    });
  });

  it("allows references returned by the scoped catalog lookups", async () => {
    h.selectResults.push([
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "missing.verb" },
    ]);
    h.playbookRows.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "Existing playbook",
    });

    const result = await caller().create({
      name: "Valid automation",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: UNKNOWN_REFERENCES_FLOW,
    });

    expect(result.status).toBe("created");
    // The automation, then the `starter` row of the playbook its flow starts
    // (the Process read's one link, `syncPlaybookRunStarters`).
    expect(h.insertValues).toHaveLength(2);
    expect(h.insertValues[1]).toEqual([
      {
        playbookId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        automationId: "auto-1",
        role: "starter",
      },
    ]);
  });

  // A payload that is VALID per the published MCP JSON Schema but breaks the
  // mode↔sections `.superRefine` (JSON Schema cannot express that rule). The old
  // message told the agent it had omitted the contract it had just sent, so it
  // would retry the identical shape forever. The rejection must name the rule
  // and must NOT claim the contract is absent.
  it("names the broken rule when an agent sends a present-but-invalid contract", async () => {
    let message = "";
    try {
      await caller().create({
        workspaceId: WORKSPACE_ID,
        name: "Mode mismatch",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: UNKNOWN_REFERENCES_FLOW,
        agentUserId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        metadata: {
          // `ingest` requires stores > 0 AND reacts === 0; this carries the
          // reverse, so it parses structurally and fails only the refinement.
          dataContract: { ...VALID_DATA_CONTRACT, mode: "ingest" as const },
        },
      });
      throw new Error("expected the create to reject");
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("mode");
    expect(message).not.toContain("require an explicit");
    expect(h.insertValues).toHaveLength(0);
  });
});

/**
 * A playbook runs only where it is usable (`usableInSpace`, the run door's
 * rule), so a POD-WIDE automation naming a space-scoped playbook fired
 * runs refused everywhere but there (ticket 6c15da33). Create now files it
 * where its playbooks run, or refuses with the fix.
 */
describe("a pod-wide automation naming a space-scoped playbook (6c15da33)", () => {
  const HOME = "22222222-2222-4222-8222-222222222222";
  const OTHER = "33333333-3333-4333-8333-333333333333";
  const AGENT = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const PLAYBOOK_CONTRACT = {
    ...VALID_DATA_CONTRACT,
    gets: [{ ...VALID_DATA_CONTRACT.gets[0], nodeIds: ["playbook-step"] }],
    reacts: [{ ...VALID_DATA_CONTRACT.reacts[0], nodeIds: ["playbook-step"] }],
  };

  it("is filed in the playbook's home: the gate and the row both get that space, and the reply says so", async () => {
    h.selectResults.push([]);
    h.playbookRows.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "Weekly radar",
      workspaceId: HOME,
    });

    const result = await caller().create({
      // No workspaceId: pod-wide as asked.
      name: "Radar every Monday",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: UNKNOWN_PLAYBOOK_ONLY_FLOW,
      agentUserId: AGENT,
      metadata: { dataContract: PLAYBOOK_CONTRACT },
    });

    expect(result.status).toBe("created");
    expect(result.message).toContain(`filed in space ${HOME}`);
    expect(h.permissionArgs[0]).toMatchObject({ workspaceId: HOME });
    expect(h.insertValues[0]).toMatchObject({ workspaceId: HOME });
  });

  it("CONTROL: a pod-wide playbook keeps the automation pod-wide", async () => {
    h.selectResults.push([]);
    h.playbookRows.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "Pod-wide radar",
      workspaceId: null,
    });

    const result = await caller().create({
      name: "Radar every Monday",
      triggerType: "manual",
      triggerConfig: {},
      flowDefinition: UNKNOWN_PLAYBOOK_ONLY_FLOW,
      agentUserId: AGENT,
      metadata: { dataContract: PLAYBOOK_CONTRACT },
    });

    expect(result.status).toBe("created");
    expect(result.message).not.toContain("filed in space");
    expect(h.permissionArgs[0]).toMatchObject({ workspaceId: null });
    expect(h.insertValues[0]?.workspaceId ?? null).toBeNull();
  });

  it("update refuses a playbook of another space, naming the fix, and moves nothing", async () => {
    h.selectResults.push([]);
    h.playbookRows.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "Weekly radar",
      workspaceId: OTHER,
    });

    await expect(
      caller().update({
        id: h.existing.id as string,
        flowDefinition: UNKNOWN_PLAYBOOK_ONLY_FLOW,
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining(
        `run it in space ${OTHER}, or move or share it`
      ),
    });
    expect(h.updateSets).toHaveLength(0);
  });

  it("CONTROL: update keeps a playbook of the automation's own space", async () => {
    h.selectResults.push([]);
    h.playbookRows.push({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "Weekly radar",
      workspaceId: h.existing.workspaceId as string,
    });

    await caller().update({
      id: h.existing.id as string,
      flowDefinition: UNKNOWN_PLAYBOOK_ONLY_FLOW,
    });
    expect(h.updateSets).toHaveLength(1);
    // The flow starts that playbook: its starter row, and the heal of any
    // other starter row of this automation.
    expect(h.insertValues).toEqual([
      [
        {
          playbookId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          automationId: h.existing.id,
          role: "starter",
        },
      ],
    ]);
    expect(h.starterDeletes).toBe(1);
  });

  it("playbooks of two spaces: refused with the fix, nothing filed", async () => {
    h.selectResults.push([]);
    h.playbookRows.push(
      {
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        name: "Weekly radar",
        workspaceId: HOME,
      },
      {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        name: "Monthly review",
        workspaceId: OTHER,
      }
    );

    await expect(
      caller().create({
        name: "Two spaces",
        triggerType: "manual",
        triggerConfig: {},
        flowDefinition: {
          nodes: [
            ...UNKNOWN_PLAYBOOK_ONLY_FLOW.nodes,
            {
              id: "playbook-step-2",
              type: "playbook_run",
              data: { playbookId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
            },
          ],
          edges: [],
        },
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("make one automation per space"),
    });
    expect(h.permissionCalls).toBe(0);
    expect(h.insertValues).toHaveLength(0);
  });
});

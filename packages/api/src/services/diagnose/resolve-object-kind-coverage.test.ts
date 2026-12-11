import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * TRIPWIRE — every handle `diagnose` claims to resolve actually resolves to a
 * non-null kind, including the two correlationId-based fallbacks.
 *
 * WHY THIS EXISTS: `resolveObjectKind` is an ORDERED probe (`PROBE_ORDER`)
 * across nine row-id kinds, plus two more fallbacks that key off
 * `proposals.correlationId` and `events.correlationId` when no row id matched.
 * `diagnose.test.ts` locks the PURE math (scorecard, global health) and
 * asserts `PROBE_ORDER`'s shape, but nothing exercised the probe function
 * itself — so a probe with a broken predicate, a wrong table, or a fallback
 * that silently stopped matching would ship green. The bug class this guards:
 * a minted handle (a correlationId handed back from a capability run, or a run
 * that never got a proposal) hits `diagnose` and dead-ends at "no diagnosable
 * object" even though the underlying thing exists and the caller can see it —
 * exactly the failure this session hit with a capability-run correlationId.
 *
 * `db` is mocked with a per-TABLE result queue (same shape as
 * `relations.get-connections.test.ts`): each entry in `PROBE_ORDER`, plus the
 * two correlationId fallbacks, gets its own case with a seeded row so this
 * test proves each branch is REACHABLE and returns the kind it claims to.
 */

const { mockDb } = vi.hoisted(() => {
  // Per-table FIFO result queues — a table may be queried more than once in a
  // single resolveObjectKind() call (e.g. `proposals` is probed by row id
  // FIRST, then again by correlationId in the fallback), so each `.from(table)`
  // consumes the next queued result for that table.
  const queues = new Map<unknown, unknown[][]>();

  function push(table: unknown, rows: unknown[]) {
    if (!queues.has(table)) queues.set(table, []);
    queues.get(table)!.push(rows);
  }

  // The candidate check (`candidateKinds`, one `db.execute`): by default
  // every kind holds the id, so each case below walks the probes in order
  // exactly as before; `held` narrows it to the kinds named.
  const state = { held: null as null | string[], limits: 0 };

  function reset() {
    queues.clear();
    state.held = null;
    state.limits = 0;
  }

  function chainFor(table: unknown) {
    const chain: {
      where: (...args: unknown[]) => typeof chain;
      orderBy: (...args: unknown[]) => typeof chain;
      innerJoin: (...args: unknown[]) => typeof chain;
      leftJoin: (...args: unknown[]) => typeof chain;
      limit: (...args: unknown[]) => Promise<unknown[]>;
    } = {
      // The channel floor (`channelVisibilityWhere`) builds JOINed SUBQUERIES
      // through the same `db`; they are only composed into SQL, never awaited,
      // so a pass-through is enough — `limit` is what consumes a queue.
      innerJoin: vi.fn(() => chain),
      leftJoin: vi.fn(() => chain),
      where: vi.fn(() => chain),
      orderBy: vi.fn(() => chain),
      limit: vi.fn(() => {
        state.limits++;
        const q = queues.get(table);
        const rows = q && q.length ? q.shift()! : [];
        return Promise.resolve(rows);
      }),
    };
    return chain;
  }

  const select = vi.fn(() => ({
    from: vi.fn((table: unknown) => chainFor(table)),
  }));

  const execute = vi.fn(async () => ({
    rows: [
      new Proxy({} as Record<string, boolean>, {
        get: (_t, kind) =>
          state.held === null || state.held.includes(String(kind)),
      }),
    ],
  }));

  return {
    mockDb: { select, execute, __push: push, __reset: reset, __state: state },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, db: mockDb };
});

import {
  automationRuns,
  automations,
  capabilities,
  channels,
  playbooks,
  projects,
  projectTracks,
  documents,
  entities,
  events,
  focusSessions,
  playbookRuns,
  proposals,
  skills,
  tools,
  users,
  views,
  workspaces,
} from "@synap/database";
import { PROBE_ORDER, resolveObjectKind } from "./resolve-object-kind.js";

const USER_ID = "user-1";
const ID = "00000000-0000-4000-8000-000000000099";

function reset() {
  mockDb.__reset();
  vi.clearAllMocks();
}

describe("resolveObjectKind — every PROBE_ORDER kind actually resolves", () => {
  beforeEach(reset);

  it("proposal: a matching row id resolves to kind 'proposal'", async () => {
    mockDb.__push(proposals, [
      {
        targetType: "entity",
        targetId: "abcdef01-2345-4678-8abc-def012345678",
      },
    ]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "proposal",
      id: ID,
      // `/resolve/:id` printed this exact label before it stopped probing for
      // itself — the label moved with the probe, it was not re-invented.
      displayName: "Proposal (entity:abcdef01…)",
    });
  });

  it("session: a matching row id resolves to kind 'session'", async () => {
    mockDb.__push(proposals, []); // proposal probe misses
    mockDb.__push(focusSessions, [{ goal: "Ship wave 3" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "session",
      id: ID,
      displayName: "Ship wave 3",
    });
  });

  it("capability: a matching `capabilities` row resolves to kind 'capability'", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, [{ name: "Send mail" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "capability",
      id: ID,
      // WHICH table matched is load-bearing: `/resolve/:id` routes a
      // capabilities row, a skills row and a tools row to THREE different
      // browser doors. Collapsing them would send two of the three nowhere.
      subKind: "capability",
    });
  });

  it("capability: a bare `skills` row (no capabilities row) still resolves to kind 'capability'", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, [{ name: "summarize" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "capability",
      id: ID,
      subKind: "skill",
    });
  });

  it("capability: a bare `tools` row (no capabilities/skills row) still resolves to kind 'capability'", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, [{ name: "gmail" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "capability",
      id: ID,
      subKind: "tool",
    });
  });

  it("automation_run: a matching row id resolves to kind 'automation_run'", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, [{ one: 1 }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({ kind: "automation_run", id: ID });
  });

  it("playbook_run: a matching row id resolves to kind 'playbook_run'", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, [{ one: 1 }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({ kind: "playbook_run", id: ID });
  });

  it("agent: a matching agent-user row resolves to kind 'agent'", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, []);
    // The caller's own agent (the read floor's owner branch; the pod-admin
    // branch is exercised on Postgres in agent-read-floor.pglite.test.ts).
    mockDb.__push(users, [{ name: "Agent", createdByUserId: USER_ID }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({ kind: "agent", id: ID });
  });

  it("entity: the broad catch-all resolves to kind 'entity'", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, []);
    mockDb.__push(users, []);
    mockDb.__push(workspaces, []);
    mockDb.__push(views, []);
    mockDb.__push(documents, []);
    const updatedAt = new Date("2026-10-17T09:00:00Z");
    mockDb.__push(entities, [{ title: "Acme", type: "company", updatedAt }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "entity",
      id: ID,
      // Display metadata comes off the row the probe ALREADY matched — the
      // consumer must never need a second per-kind lookup to print a title.
      displayName: "Acme",
      profileSlug: "company",
      updatedAt,
    });
  });

  it("workspace: a matching row id resolves to kind 'workspace' (the pod's own organising lens, which used to dead-end at \"no diagnosable object\")", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, []);
    mockDb.__push(users, []);
    mockDb.__push(workspaces, [{ name: "Foundation", updatedAt: null }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "workspace",
      id: ID,
      displayName: "Foundation",
      // A workspace IS its own workspace lens — carried so a consumer that
      // routes on `workspaceId` does not have to special-case this kind.
      workspaceId: ID,
      updatedAt: null,
    });
  });

  it("view: a matching row id resolves to kind 'view' (a probe that existed ONLY in the old /resolve list)", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, []);
    mockDb.__push(users, []);
    mockDb.__push(workspaces, []);
    mockDb.__push(views, [{ name: "Pipeline" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "view",
      id: ID,
      displayName: "Pipeline",
    });
  });

  it("document: a matching row id resolves to kind 'document' (also absorbed from the old /resolve list)", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, []);
    mockDb.__push(users, []);
    mockDb.__push(workspaces, []);
    mockDb.__push(views, []);
    mockDb.__push(documents, [{ title: "Q3 memo" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({
      kind: "document",
      id: ID,
      displayName: "Q3 memo",
    });
  });

  it("PROBE_ORDER has exactly one test case per declared kind (this file stays honest as kinds are added)", () => {
    // If a new kind is ever added to PROBE_ORDER, this fails loudly instead of
    // silently leaving it unverified — the point of the tripwire.
    expect(PROBE_ORDER).toEqual([
      "proposal",
      "session",
      "capability",
      "automation_run",
      "playbook_run",
      "automation",
      "playbook",
      "agent",
      "workspace",
      "project",
      "track",
      "channel",
      "view",
      "document",
      "entity",
    ]);
  });
});

describe("resolveObjectKind — the definition/container kinds the public /open bounce used to own", () => {
  beforeEach(reset);

  // Unqueued tables answer [] (a miss), so each case seeds ONLY its own row:
  // the earlier probes miss on their own and the sequence reaches this one.
  it("automation: an `automations` definition row resolves to kind 'automation'", async () => {
    mockDb.__push(automations, [{ name: "Nightly digest", workspaceId: null }]);
    expect(await resolveObjectKind(ID, USER_ID)).toMatchObject({
      kind: "automation",
      id: ID,
      displayName: "Nightly digest",
    });
  });

  it("playbook: a `playbooks` template row resolves to kind 'playbook' (not a run)", async () => {
    mockDb.__push(playbooks, [{ name: "Produce Content" }]);
    expect(await resolveObjectKind(ID, USER_ID)).toMatchObject({
      kind: "playbook",
      id: ID,
      displayName: "Produce Content",
    });
  });

  it("project: a `projects` row resolves to kind 'project'", async () => {
    mockDb.__push(projects, [{ name: "Synap" }]);
    expect(await resolveObjectKind(ID, USER_ID)).toMatchObject({
      kind: "project",
      id: ID,
      displayName: "Synap",
    });
  });

  it("track: a `project_tracks` row (a goal) resolves to kind 'track'", async () => {
    mockDb.__push(projectTracks, [
      { name: "Intent-first work model", workspaceId: "ws-1" },
    ]);
    expect(await resolveObjectKind(ID, USER_ID)).toMatchObject({
      kind: "track",
      id: ID,
      displayName: "Intent-first work model",
      workspaceId: "ws-1",
    });
  });

  it("channel: a `channels` row resolves to kind 'channel'", async () => {
    mockDb.__push(channels, [{ title: "Launch room" }]);
    expect(await resolveObjectKind(ID, USER_ID)).toMatchObject({
      kind: "channel",
      id: ID,
      displayName: "Launch room",
    });
  });

  it("project BEFORE entity: an id held by both (migration 0151's stale entity copy) resolves to the PROJECT", async () => {
    // 0151 copied projects into `projects` preserving ids and left the old
    // `entities` row live under the same id. Entity-first would open a profile
    // page that can never load the project.
    mockDb.__push(projects, [{ name: "Synap" }]);
    mockDb.__push(entities, [{ title: "Synap (stale)", type: "project" }]);
    expect(await resolveObjectKind(ID, USER_ID)).toMatchObject({
      kind: "project",
      displayName: "Synap",
    });
    expect(PROBE_ORDER.indexOf("project")).toBeLessThan(
      PROBE_ORDER.indexOf("entity")
    );
  });
});

describe("resolveObjectKind — correlationId fallbacks (a minted handle must always resolve)", () => {
  beforeEach(reset);

  it("a proposals.correlationId (no row-id match anywhere) resolves to the PROPOSAL's row id", async () => {
    // No row-id probe matches...
    mockDb.__push(proposals, []); // row-id probe
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, []);
    mockDb.__push(users, []);
    mockDb.__push(workspaces, []);
    mockDb.__push(views, []);
    mockDb.__push(documents, []);
    mockDb.__push(entities, []);
    // ...but the correlationId fallback finds the proposal, and must return
    // its ROW id (not the correlationId the caller passed in).
    const proposalRowId = "00000000-0000-4000-8000-0000000000aa";
    mockDb.__push(proposals, [{ id: proposalRowId }]); // correlationId probe

    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toEqual({ kind: "proposal", id: proposalRowId });
    // The fallbacks carry NO display metadata — they matched no display row,
    // and fabricating one would be a claim nothing checked.
  });

  it("a capability_run ai_decision event's correlationId resolves to kind 'capability' (a direct/owner-bypass run with NO proposal)", async () => {
    mockDb.__push(proposals, []); // row-id probe
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, []);
    mockDb.__push(users, []);
    mockDb.__push(workspaces, []);
    mockDb.__push(views, []);
    mockDb.__push(documents, []);
    mockDb.__push(entities, []);
    mockDb.__push(proposals, []); // correlationId fallback also misses

    const skillId = "00000000-0000-4000-8000-0000000000bb";
    mockDb.__push(events, [{ data: { kind: "capability_run", skillId } }]);

    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toEqual({ kind: "capability", id: skillId });
  });

  it("truly unknown id (every probe and both fallbacks miss) resolves to null, not a fabricated object", async () => {
    mockDb.__push(proposals, []);
    mockDb.__push(focusSessions, []);
    mockDb.__push(capabilities, []);
    mockDb.__push(skills, []);
    mockDb.__push(tools, []);
    mockDb.__push(automationRuns, []);
    mockDb.__push(playbookRuns, []);
    mockDb.__push(users, []);
    mockDb.__push(workspaces, []);
    mockDb.__push(views, []);
    mockDb.__push(documents, []);
    mockDb.__push(entities, []);
    mockDb.__push(proposals, []);
    mockDb.__push(events, []);

    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toBeNull();
  });
});

describe("resolveObjectKind — only the kinds that hold the id are probed", () => {
  beforeEach(reset);

  // Live, 11 Dec 2026: `diagnose.resolveOpen`, the first hop of every pod
  // admin /open page, took 6.8 s cold because a document id walked fourteen
  // floored probes before its own. The candidate check answers which tables
  // hold the id in one statement; only those probes run.
  it("a document id runs the document probe alone", async () => {
    mockDb.__state.held = ["document"];
    mockDb.__push(documents, [{ title: "Wave report" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({ kind: "document", id: ID });
    expect(mockDb.execute).toHaveBeenCalledTimes(1);
    expect(mockDb.__state.limits).toBe(1);
  });

  it("precedence holds among the kinds that hold the id", async () => {
    // A project id also left as a live entity row (migration 0151): the
    // project probe still wins, as in the full sequence.
    mockDb.__state.held = ["project", "entity"];
    mockDb.__push(projects, [{ name: "Launch" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({ kind: "project", id: ID });
    expect(mockDb.__state.limits).toBe(1);
  });

  it("a held kind whose floor refuses falls to the next held kind", async () => {
    mockDb.__state.held = ["view", "entity"];
    mockDb.__push(views, []);
    mockDb.__push(entities, [{ title: "A thing", type: "note" }]);
    const result = await resolveObjectKind(ID, USER_ID);
    expect(result).toMatchObject({ kind: "entity", id: ID });
    expect(mockDb.__state.limits).toBe(2);
  });
});

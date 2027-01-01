/**
 * CLEANUP PACK v3, the graph items, on a real Postgres (PGlite) — pod health
 * W2, lane B. The three registered handlers end to end:
 *
 *  - merge_entities: inspect measures the pair itself (near-duplicate
 *    signals, field conflicts) and refuses what the merge door would;
 *    approval merges through the shared merge path as the owner and stores
 *    the stamp and snapshots; the undo unmerges from them.
 *  - merge_playbooks (D1): inspect refuses while anything still runs the
 *    loser; approval archives it through `playbooks.archive` as the approver;
 *    the undo puts its prior status back through `playbooks.update`.
 *  - add_link (D2): inspect checks the link kind, the kinds it joins and
 *    that it does not exist yet; approval creates it through
 *    `relations.create` as the approver; the undo deletes exactly that one.
 *  - for each: a subject that moved between filing and approval is refused
 *    ("Changed since it was proposed") and nothing is applied.
 *  - the agent's filing verb (`proposeCleanupPack`) files a merge_entities
 *    candidate measured by the pod, never by the caller.
 *
 * Stubbed, and why: `mergeEntities` / `unmergeEntities` (the data-plane door,
 * its own suites `entity-merge-service*.test.ts`; stubbed to the soft-delete
 * and restore they do to the loser), the playbook and relations routers (the
 * doors, called through `createCaller` and stubbed to the row write they
 * make, so what is asserted is THAT the door is called, as whom, with what),
 * and, as in `cleanup-pack-v3.pglite.test.ts`, `insertPendingProposal`,
 * `isPodAdmin`, the fan-out and the routers the executor imports.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  admins: new Set<string>(),
  merges: [] as Array<Record<string, unknown>>,
  unmerges: [] as Array<Record<string, unknown>>,
  archives: [] as Array<{ id: string; userId: string }>,
  updates: [] as Array<{ input: Record<string, unknown>; userId: string }>,
  links: [] as Array<{ input: Record<string, unknown>; userId: string }>,
  unlinks: [] as Array<{ id: string; userId: string }>,
  emits: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { sql } = await import("drizzle-orm");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pdb = drizzle(client, {
    schema: {
      proposals: actual.proposals as never,
      profiles: actual.profiles as never,
      automations: actual.automations as never,
      focusSessions: actual.focusSessions as never,
      entities: actual.entities as never,
      workspaces: actual.workspaces as never,
      workspaceMembers: actual.workspaceMembers as never,
      relationDefs: actual.relationDefs as never,
      relations: actual.relations as never,
      playbooks: actual.playbooks as never,
    },
  });
  type Row = Record<string, any>;
  const snap = (r: Row) => ({
    title: r.title ?? null,
    preview: r.preview ?? null,
    properties: r.properties ?? {},
    documentId: r.document_id ?? null,
    systemData: r.system_data ?? {},
    version: r.version ?? 1,
  });
  return {
    ...actual,
    db: pdb,
    // The data-plane door: what it does to the loser, and its owner rule. It
    // runs in the caller's transaction, as the real one (PGlite has one
    // session: a query beside an open transaction would wait for it).
    mergeEntities: async (
      tx: Pick<typeof pdb, "execute">,
      input: { winnerId: string; loserId: string; userId: string }
    ) => {
      h.merges.push({ ...input });
      const rows = (
        await tx.execute(
          sql`select * from entities where id in (${input.winnerId}, ${input.loserId})`
        )
      ).rows as Row[];
      const w = rows.find((r) => r.id === input.winnerId)!;
      const l = rows.find((r) => r.id === input.loserId)!;
      if (w.user_id !== input.userId || l.user_id !== input.userId) {
        throw new Error("Merge userId does not match entity owners");
      }
      await tx.execute(
        sql`update entities set deleted_at = now() where id = ${input.loserId}`
      );
      return {
        winnerId: input.winnerId,
        loserId: input.loserId,
        plan: {},
        previousWinnerSnapshot: snap(w),
        previousLoserSnapshot: snap(l),
        materialized: {
          movedSignalIds: [],
          movedExternalLinkIds: [],
          movedFacetIds: [],
          rewiredRelations: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              previousSourceEntityId: input.loserId,
              previousTargetEntityId: null,
            },
          ],
          documentMoved: false,
        },
      };
    },
    unmergeEntities: async (
      _db: unknown,
      input: {
        winnerId: string;
        loserId: string;
        userId: string;
        alsoOwe?: (tx: unknown) => Promise<unknown>;
      }
    ) => {
      const { alsoOwe, ...asked } = input;
      h.unmerges.push(asked);
      await client.query(
        `update entities set deleted_at = null where id = $1`,
        [input.loserId]
      );
      const alsoOwed = await alsoOwe?.(pdb);
      return { winnerId: input.winnerId, loserId: input.loserId, alsoOwed };
    },
    insertPendingProposal: async (input: {
      workspaceId: string | null;
      targetType: string;
      targetId: string;
      proposalType: string;
      data: Record<string, unknown>;
      createdBy: string | null;
      proposedByUserId?: string | null;
      subjectUserId?: string | null;
      agentUserId?: string | null;
      sessionId?: string | null;
    }) => {
      const id = randomUUID();
      const { rows } = await client.query(
        `insert into proposals (id, status, workspace_id, target_type, target_id, proposal_type, data,
           created_by, proposed_by_user_id, subject_user_id, agent_user_id, session_id, created_at, updated_at)
         values ($1, 'pending', $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, now(), now()) returning *`,
        [
          id,
          input.workspaceId,
          input.targetType,
          input.targetId,
          input.proposalType,
          JSON.stringify(input.data),
          input.createdBy,
          input.proposedByUserId ?? null,
          input.subjectUserId ?? null,
          input.agentUserId ?? null,
          input.sessionId ?? null,
        ]
      );
      return { proposal: { ...(rows[0] as object), id }, deduped: false };
    },
  };
});
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => h.admins.has(userId)),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The merge and its undo owe their facts: each captured, none stored.
  oweEvent: vi.fn(async (_tx: unknown, e: Record<string, unknown>) => {
    h.emits.push(e);
    return {
      id: globalThis.crypto.randomUUID(),
      at: new Date(),
      type: `${e.subjectType}.${e.action}.completed`,
      duplicate: false,
    };
  }),
  dispatchOwed: vi.fn(async () => 0),
}));
vi.mock(
  "../../../notifications/mark-proposal-notifications-actioned.js",
  () => ({ markProposalNotificationsActioned: vi.fn() })
);
vi.mock(
  "../../../utils/store-entity-source-blob.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    discardProposalSourceBlob: vi.fn(async () => undefined),
  })
);
vi.mock("../../focus-sessions/complete-session.js", () => ({
  completeFocusSession: vi.fn(async () => ({ session: null })),
}));
vi.mock("../../../routers/automations.js", () => ({
  automationsRouter: { createCaller: () => ({}) },
}));
// The playbook door: the row write it makes.
vi.mock("../../../routers/playbooks.js", () => ({
  playbooksRouter: {
    createCaller: (ctx: { userId: string }) => ({
      archive: async ({ id }: { id: string }) => {
        h.archives.push({ id, userId: ctx.userId });
        await h.client!.query(
          `update playbooks set status = 'archived', updated_at = now() where id = $1`,
          [id]
        );
        return { status: "archived", playbook: { id }, proposalId: null };
      },
      update: async (input: { id: string; status: string }) => {
        h.updates.push({ input: { ...input }, userId: ctx.userId });
        await h.client!.query(
          `update playbooks set status = $2, updated_at = now() where id = $1`,
          [input.id, input.status]
        );
        return { status: "updated", playbook: { id: input.id } };
      },
    }),
  },
}));
// The relations door: the row write it makes.
vi.mock("../../../routers/relations.js", () => ({
  relationsRouter: {
    createCaller: (ctx: { userId: string }) => ({
      create: async (input: {
        sourceEntityId: string;
        targetEntityId: string;
        type: string;
      }) => {
        h.links.push({ input: { ...input }, userId: ctx.userId });
        const id = randomUUID();
        await h.client!.query(
          `insert into relations (id, user_id, source_entity_id, target_entity_id, type, created_at)
           values ($1, $2, $3, $4, $5, now())`,
          [
            id,
            ctx.userId,
            input.sourceEntityId,
            input.targetEntityId,
            input.type,
          ]
        );
        return { id, status: "created" };
      },
      delete: async ({ id }: { id: string }) => {
        h.unlinks.push({ id, userId: ctx.userId });
        await h.client!.query(`delete from relations where id = $1`, [id]);
        return { status: "deleted" };
      },
    }),
  },
}));

import type { PgTable } from "drizzle-orm/pg-core";
import {
  proposals,
  profiles,
  entities,
  automations,
  focusSessions,
  users,
  workspaces,
  workspaceMembers,
  relationDefs,
  relations,
  profileRelations,
  playbooks,
  playbookAutomations,
  playbookRuns,
  apiKeys,
  lifecycleTransitionOutbox,
  eventOutbox,
} from "@synap/database";
import {
  cleanupItemQualifier,
  stableItemRef,
  type CleanupActionParams,
  type CleanupPackAction,
} from "@synap-core/types/pod-hygiene";
import { proposeCleanupPack } from "../propose-pack.js";
import { revertCleanupPackItem } from "../revert-item.js";
import { getCleanupAction } from "../actions/index.js";
import { titleSimilarity } from "../actions/merge-entities.js";
import { stepOverlap } from "../actions/merge-playbooks.js";
import { registerPodHygieneExecutors } from "../../../routers/proposals/executors/pod-hygiene.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";

const A = "user-a"; // pod admin, owner of the data
const B = "user-b"; // another admin, who approves and undoes
const AGENT = "agent-a"; // made by A
const OTHER = "user-o"; // someone else
const NOW = new Date("2026-09-14T00:00:00Z");
const OLD = "2026-07-01T00:00:00Z";
const LATER = "2026-09-13T00:00:00Z";
const analysis = { verdict: "evidence" as const, claim: "Looks the same" };

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

type Row = Record<string, any>;
async function row(id: string): Promise<Row> {
  return (await q<Row>(`select * from proposals where id = $1`, [id])).rows[0]!;
}

async function approve(proposalId: string, approver: string) {
  const r = await row(proposalId);
  const executor = proposalExecRegistry.resolveExact(
    `${r.target_type}/${r.proposal_type}`
  );
  if (!executor) throw new Error("executor not registered");
  return executor.execute({
    proposal: {
      id: r.id,
      targetType: r.target_type,
      targetId: r.target_id,
      proposalType: r.proposal_type,
      workspaceId: r.workspace_id ?? null,
      sessionId: null,
      projectId: null,
      agentUserId: r.agent_user_id ?? null,
      createdBy: r.created_by,
      subjectUserId: r.subject_user_id ?? null,
      sourceMessageId: null,
      data: r.data,
    },
    payload: null,
    userId: approver,
    input: { proposalId },
    ctx: {} as never,
    deps: {
      db: null,
      emitProposalReviewed: vi.fn(),
      reportProposalOutcome: vi.fn(),
      stampProjectMembership: vi.fn(),
      resolveMessagingAccountForPlatform: vi.fn(),
    } as never,
  });
}

async function revert(proposalId: string, ref: string, userId = B) {
  const r = await row(proposalId);
  return revertCleanupPackItem({
    proposal: {
      id: r.id,
      status: r.status,
      targetType: r.target_type,
      proposalType: r.proposal_type,
      subjectUserId: r.subject_user_id ?? null,
      data: r.data,
    },
    ref,
    userId,
  });
}

/** File one item for A (as A) and return the pack id. */
async function file(
  action: CleanupPackAction,
  subjectId: string,
  params: Record<string, unknown>
): Promise<string> {
  const out = await proposeCleanupPack({
    callerUserId: A,
    agentUserId: null,
    sessionId: null,
    items: [{ action, subjectId, params, analysis }],
    now: NOW,
  });
  if (out.status !== "proposed") {
    throw new Error(`not filed: ${JSON.stringify(out.refused)}`);
  }
  return out.proposalId;
}

function inspect<K extends CleanupPackAction>(
  action: K,
  subjectId: string,
  params: Record<string, unknown>,
  ownerUserId = A
) {
  return getCleanupAction(action)!.inspect({
    ownerUserId,
    subjectId,
    qualifier: cleanupItemQualifier(action, params) ?? null,
    params: params as never,
  });
}

// ── Seeds ────────────────────────────────────────────────────────────────────

const PERSON = randomUUID();
const COMPANY = randomUUID();
const WS = randomUUID(); // A is an editor here
const LOCKED = randomUUID(); // A is not a member here

async function kind(id: string, slug: string) {
  await q(
    `insert into profiles (id, slug, display_name, scope, profile_kind, is_active, created_at, updated_at)
     values ($1, $2, $2, 'pod', 'kind', true, $3, $3)`,
    [id, slug, OLD]
  );
}

async function entity(o: {
  title: string | null;
  kindId?: string;
  type?: string;
  userId?: string;
  workspaceId?: string | null;
  properties?: Record<string, unknown>;
  updatedAt?: string;
  deleted?: boolean;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, version, created_at, updated_at, deleted_at)
     values ($1, $2, $3, $4, $5, $6, $7::jsonb, '{}'::jsonb, 1, $8, $9, $10)`,
    [
      id,
      o.userId ?? A,
      o.workspaceId ?? null,
      o.kindId ?? PERSON,
      o.type ?? (o.kindId === COMPANY ? "company" : "person"),
      o.title,
      JSON.stringify(o.properties ?? {}),
      OLD,
      o.updatedAt ?? OLD,
      o.deleted ? OLD : null,
    ]
  );
  return id;
}

async function playbook(o: {
  name: string;
  status?: string;
  stages?: unknown[];
  subjectProfile?: Record<string, unknown> | null;
  workspaceId?: string | null;
  createdBy?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, stages, subject_profile, created_at, updated_at)
     values ($1, $2, $3, $4, 'Do it', $5, $6::jsonb, $7::jsonb, $8, $8)`,
    [
      id,
      o.workspaceId ?? null,
      o.createdBy ?? A,
      o.name,
      o.status ?? "active",
      JSON.stringify(o.stages ?? []),
      JSON.stringify(o.subjectProfile ?? { profileSlug: "task" }),
      OLD,
    ]
  );
  return id;
}

async function automation(o: {
  name: string;
  status?: string;
  nodes?: unknown[];
  triggerConfig?: Record<string, unknown>;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into automations (id, name, created_by, workspace_id, status, trigger_type, trigger_config, flow_definition, run_count, created_at, updated_at)
     values ($1, $2, $3, null, $4, 'event', $5::jsonb, $6::jsonb, 0, $7, $7)`,
    [
      id,
      o.name,
      A,
      o.status ?? "active",
      JSON.stringify(o.triggerConfig ?? {}),
      JSON.stringify({ nodes: o.nodes ?? [], edges: [] }),
      OLD,
    ]
  );
  return id;
}

const runNode = (data: Record<string, unknown>) => ({
  id: "n1",
  type: "playbook_run",
  data,
});

beforeAll(async () => {
  for (const t of [
    lifecycleTransitionOutbox,
    eventOutbox,
    proposals,
    profiles,
    entities,
    automations,
    focusSessions,
    users,
    workspaces,
    workspaceMembers,
    relationDefs,
    relations,
    profileRelations,
    playbooks,
    playbookAutomations,
    playbookRuns,
    apiKeys,
  ]) {
    await h.client!.exec(pgliteTableDdl(t as PgTable));
  }
  registerPodHygieneExecutors();
});

beforeEach(async () => {
  for (const t of [
    "proposals",
    "profiles",
    "entities",
    "automations",
    "users",
    "workspaces",
    "workspace_members",
    "relation_defs",
    "relations",
    "profile_relations",
    "playbooks",
    "playbook_automations",
    "playbook_runs",
  ]) {
    await q(`delete from ${t}`);
  }
  h.admins = new Set([A, B]);
  for (const list of [
    h.merges,
    h.unmerges,
    h.archives,
    h.updates,
    h.links,
    h.unlinks,
    h.emits,
  ]) {
    list.length = 0;
  }
  await q(
    `insert into users (id, user_type, created_by_user_id) values
       ($1, 'human', null), ($2, 'human', null), ($3, 'agent', $1), ($4, 'human', null)`,
    [A, B, AGENT, OTHER]
  );
  await kind(PERSON, "person");
  await kind(COMPANY, "company");
  await q(
    `insert into workspaces (id, owner_id, name, created_at, updated_at) values ($1, $3, 'Sales', $4, $4), ($2, $3, 'Locked', $4, $4)`,
    [WS, LOCKED, OTHER, OLD]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), WS, A]
  );
});

// ── merge_entities ───────────────────────────────────────────────────────────

describe("merge_entities", () => {
  const ref = (loser: string) => stableItemRef("merge_entities", loser);

  it("measures the pair itself: near-duplicate signals and the conflicts the merge would leave", async () => {
    const winner = await entity({
      title: "Acme Corp",
      properties: { email: "hello@acme.test", city: "Paris" },
    });
    const loser = await entity({
      title: "acme corp ",
      properties: { email: "Hello@Acme.test", city: "Lyon", phone: "1" },
    });
    const out = await inspect("merge_entities", loser, {
      winnerId: winner,
      winnerName: "whatever the caller said",
    });
    expect(out).toMatchObject({
      ok: true,
      subjectName: "acme corp",
      params: { winnerId: winner, winnerName: "Acme Corp" },
    });
    if (!out.ok) return;
    expect(out.evidence.facts).toEqual([
      { key: "sameTitle", value: 1 },
      { key: "titleSimilarity", value: 1 },
      { key: "sameEmail", value: 1 },
      { key: "sharedHandle", value: 0 },
      { key: "matchConfidence", value: 0.95 },
      { key: "fieldsFilled", value: 1 },
      { key: "fieldConflicts", value: 2 },
      { key: "conflictingFields", value: "city, email" },
    ]);
    // Unmeasured is null, never 0; no signal at all is a measured 0.
    const plain = await entity({ title: "Zeta" });
    const untitled = await entity({ title: null });
    const none = await inspect("merge_entities", untitled, {
      winnerId: plain,
    });
    expect(none.ok && none.evidence.facts).toEqual([
      { key: "sameTitle", value: null },
      { key: "titleSimilarity", value: null },
      { key: "sameEmail", value: null },
      { key: "sharedHandle", value: 0 },
      { key: "matchConfidence", value: 0 },
      { key: "fieldsFilled", value: 0 },
      { key: "fieldConflicts", value: 0 },
    ]);
    expect(titleSimilarity("acme corp", "acme corporation")).toBe(0.7);
    expect(titleSimilarity("acme", "zeta")).toBe(0);
  });

  it("refuses what the merge door would refuse", async () => {
    const winner = await entity({ title: "Acme" });
    const cases: Array<[Promise<string>, Record<string, unknown>, string]> = [
      [entity({ title: "x" }), {}, "Name the record it merges into"],
      [
        entity({ title: "x", deleted: true }),
        { winnerId: winner },
        "No such live record",
      ],
      [
        entity({ title: "x", kindId: COMPANY }),
        { winnerId: winner },
        "Not the same kind",
      ],
      [
        entity({ title: "x", workspaceId: WS }),
        { winnerId: winner },
        "Not in the same space",
      ],
      [
        entity({ title: "x", userId: OTHER }),
        { winnerId: winner },
        "Not this person's records",
      ],
    ];
    for (const [subject, params, reason] of cases) {
      expect(await inspect("merge_entities", await subject, params)).toEqual({
        ok: false,
        reason,
      });
    }
    expect(
      await inspect("merge_entities", winner, { winnerId: winner })
    ).toEqual({ ok: false, reason: "A record cannot merge into itself" });
    const gone = await entity({ title: "Acme", deleted: true });
    const live = await entity({ title: "Acme" });
    expect(await inspect("merge_entities", live, { winnerId: gone })).toEqual({
      ok: false,
      reason: "The record it merges into is gone",
    });
    // In a space the person cannot change.
    const w2 = await entity({ title: "Acme", workspaceId: LOCKED });
    const l2 = await entity({ title: "Acme", workspaceId: LOCKED });
    expect(await inspect("merge_entities", l2, { winnerId: w2 })).toEqual({
      ok: false,
      reason: "This person cannot change these records",
    });
  });

  it("an agent files a candidate through the filing verb, measured by the pod", async () => {
    const winner = await entity({
      title: "Acme Corp",
      properties: { email: "a@acme.test" },
    });
    const loser = await entity({
      title: "Acme Corp",
      properties: { email: "a@acme.test" },
    });
    const foreign = await entity({ title: "Acme Corp", userId: OTHER });
    const out = await proposeCleanupPack({
      callerUserId: AGENT,
      agentUserId: AGENT,
      sessionId: null,
      items: [
        {
          action: "merge_entities",
          subjectId: loser,
          params: { winnerId: winner, winnerName: "Not its name" },
          analysis,
        },
        {
          action: "merge_entities",
          subjectId: foreign,
          params: { winnerId: winner },
          analysis,
        },
      ],
      now: NOW,
    });
    expect(out.status).toBe("proposed");
    if (out.status !== "proposed") return;
    expect(out.filed).toBe(1);
    expect(out.refused).toEqual([
      { ref: ref(foreign), reason: "Not this person's records" },
    ]);
    const item = ((await row(out.proposalId)).data.items as Row[])[0]!;
    expect(item).toMatchObject({
      ref: ref(loser),
      action: "merge_entities",
      subject: { kind: "entity", id: loser, name: "Acme Corp" },
      params: { winnerId: winner, winnerName: "Acme Corp" },
      reversible: true,
      origin: "analysis",
      analysis,
    });
    expect(item.evidence.facts).toContainEqual({ key: "sameEmail", value: 1 });
    expect(h.merges).toHaveLength(0);
  });

  it("two records of different spaces are not merged, whichever moved since it was asked", async () => {
    for (const moves of ["winner", "loser"] as const) {
      const pair = {
        winner: await entity({ title: "Acme Corp" }),
        loser: await entity({ title: "Acme Inc" }),
      };
      const id = await file("merge_entities", pair.loser, {
        winnerId: pair.winner,
      });
      // A space where they may write: only the difference refuses it.
      await q(`update entities set workspace_id = $2 where id = $1`, [
        pair[moves],
        WS,
      ]);
      await approve(id, A);
      expect(h.merges, moves).toEqual([]);
      expect((await row(id)).data.outcomes[ref(pair.loser)]).toMatchObject({
        outcome: "refused",
        reason: "Not in the same space",
      });
    }
  });

  it("a record in no space is its person's: nobody else's yes merges it", async () => {
    const winner = await entity({ title: "Acme Corp" });
    const loser = await entity({ title: "Acme Inc" });
    const id = await file("merge_entities", loser, { winnerId: winner });
    await approve(id, B).catch(() => undefined);
    expect(h.merges).toEqual([]);
    expect((await row(id)).data.outcomes?.[ref(loser)]?.outcome).not.toBe(
      "applied"
    );
  });

  it("approval merges through the door as the owner, and the undo unmerges from what it stored", async () => {
    const winner = await entity({ title: "Acme Corp" });
    const loser = await entity({ title: "Acme Inc" });
    const id = await file("merge_entities", loser, { winnerId: winner });
    await approve(id, A);
    expect(h.merges).toEqual([{ winnerId: winner, loserId: loser, userId: A }]);
    const r = await row(id);
    expect(r.data.outcomes[ref(loser)].outcome).toBe("applied");
    const stored = r.data.materialized.byItem[ref(loser)];
    expect(stored).toMatchObject({
      winnerId: winner,
      loserId: loser,
      profileSlug: "person",
      workspaceId: null,
      stamp: {
        winnerId: winner,
        loserId: loser,
        rewiredRelationIds: ["11111111-1111-4111-8111-111111111111"],
        documentMoved: false,
      },
      previousLoserSnapshot: { title: "Acme Inc" },
      previousWinnerSnapshot: { title: "Acme Corp" },
    });
    // One fact each, owed in the merge's transaction.
    expect(
      h.emits
        .filter((e) => e.subjectType === "entity")
        .map((e) => [e.action, e.subjectId])
    ).toEqual([
      ["update", winner],
      ["delete", loser],
    ]);
    expect(h.emits).toContainEqual(
      expect.objectContaining({
        subjectType: "entity",
        action: "delete",
        subjectId: loser,
        data: expect.objectContaining({ profileSlug: "person" }),
      })
    );
    const deleted = await q<Row>(
      `select deleted_at from entities where id = $1`,
      [loser]
    );
    expect(deleted.rows[0]!.deleted_at).not.toBeNull();

    await expect(revert(id, ref(loser))).rejects.toThrow();
    expect(h.unmerges).toEqual([]);
    await revert(id, ref(loser), A);
    expect(h.unmerges).toEqual([
      expect.objectContaining({
        winnerId: winner,
        loserId: loser,
        userId: A,
        previousLoserSnapshot: stored.previousLoserSnapshot,
        previousWinnerSnapshot: stored.previousWinnerSnapshot,
        materialized: stored.stamp,
      }),
    ]);
    const restored = await q<Row>(
      `select deleted_at from entities where id = $1`,
      [loser]
    );
    expect(restored.rows[0]!.deleted_at).toBeNull();
    expect((await row(id)).data.outcomes[ref(loser)].outcome).toBe("reverted");
  });

  it("refuses at approval when the winner moved since filing", async () => {
    const winner = await entity({ title: "Acme Corp" });
    const loser = await entity({ title: "Acme Inc" });
    const id = await file("merge_entities", loser, { winnerId: winner });
    await q(`update entities set updated_at = $2 where id = $1`, [
      winner,
      LATER,
    ]);
    await approve(id, B);
    expect(h.merges).toHaveLength(0);
    expect((await row(id)).data.outcomes[ref(loser)]).toMatchObject({
      outcome: "refused",
      reason: "Changed since it was proposed",
    });
  });
});

// ── merge_playbooks ──────────────────────────────────────────────────────────

describe("merge_playbooks", () => {
  const ref = (loser: string) => stableItemRef("merge_playbooks", loser);

  async function pair() {
    const keep = await playbook({
      name: "Ship",
      stages: [
        { key: "build", name: "Build" },
        { key: "review", name: "Review" },
      ],
    });
    const loser = await playbook({
      name: "Ship v1",
      stages: [
        { key: "build", name: "Build" },
        { key: "ship", name: "Ship" },
      ],
    });
    return { keep, loser };
  }

  it("measures the overlap itself: subject kind, shared steps, runs of each", async () => {
    const { keep, loser } = await pair();
    for (const pb of [loser, loser]) {
      await q(
        `insert into playbook_runs (id, playbook_id, executor, status, input)
         values ($1, $2, 'is-agent', 'completed', '{}'::jsonb)`,
        [randomUUID(), pb]
      );
    }
    const out = await inspect("merge_playbooks", loser, {
      keepPlaybookId: keep,
      keepName: "anything",
    });
    expect(out).toMatchObject({
      ok: true,
      subjectName: "Ship v1",
      params: { keepPlaybookId: keep, keepName: "Ship" },
    });
    expect(out.ok && out.evidence.facts).toEqual([
      { key: "sameSubjectKind", value: 1 },
      { key: "stepOverlap", value: 0.33 },
      { key: "sameSpace", value: 1 },
      { key: "runs", value: 2 },
      { key: "keptRuns", value: 0 },
    ]);
    expect(stepOverlap([], [{ name: "a" }])).toBeNull();
  });

  it("refuses itself, an archived loser, a gone keeper, and a person who cannot change it", async () => {
    const { keep, loser } = await pair();
    expect(
      await inspect("merge_playbooks", loser, { keepPlaybookId: loser })
    ).toEqual({ ok: false, reason: "A playbook cannot fold into itself" });
    const archived = await playbook({ name: "Old", status: "archived" });
    expect(
      await inspect("merge_playbooks", archived, { keepPlaybookId: keep })
    ).toEqual({ ok: false, reason: "Already archived" });
    const gone = await playbook({ name: "Gone", status: "archived" });
    expect(
      await inspect("merge_playbooks", loser, { keepPlaybookId: gone })
    ).toEqual({ ok: false, reason: "The playbook it folds into is gone" });
    const locked = await playbook({ name: "Theirs", workspaceId: LOCKED });
    expect(
      await inspect("merge_playbooks", locked, { keepPlaybookId: keep })
    ).toEqual({ ok: false, reason: "This person cannot change this playbook" });
  });

  it("refuses while an enabled automation or another playbook still runs it; its own activators do not count", async () => {
    const { keep, loser } = await pair();
    const params = { keepPlaybookId: keep };
    // Its own activator automation is retired by the archive: no block.
    const own = await automation({
      name: "Own activator",
      nodes: [runNode({ playbookId: loser })],
    });
    await q(
      `insert into playbook_automations (id, playbook_id, automation_id, role) values ($1, $2, $3, 'activator')`,
      [randomUUID(), loser, own]
    );
    // A paused automation does not run it.
    await automation({
      name: "Paused",
      status: "paused",
      nodes: [runNode({ playbookId: loser })],
    });
    expect((await inspect("merge_playbooks", loser, params)).ok).toBe(true);

    const byName = await automation({
      name: "Weekly ship",
      nodes: [runNode({ playbookName: "SHIP V1" })],
    });
    expect(await inspect("merge_playbooks", loser, params)).toEqual({
      ok: false,
      reason: "An enabled automation runs it: Weekly ship",
    });
    await q(`delete from automations where id = $1`, [byName]);
    const byId = await automation({
      name: "By id",
      nodes: [runNode({ playbookId: loser })],
    });
    // Its `starter` row (the write door's, for the Process read) does not make
    // it one of the loser's own: it still runs it.
    await q(
      `insert into playbook_automations (id, playbook_id, automation_id, role) values ($1, $2, $3, 'starter')`,
      [randomUUID(), loser, byId]
    );
    expect(await inspect("merge_playbooks", loser, params)).toEqual({
      ok: false,
      reason: "An enabled automation runs it: By id",
    });
    await q(`delete from automations where name = 'By id'`);

    // Another playbook's compiled link: "when a run of Ship v1 ends".
    const follower = await playbook({ name: "Announce" });
    const link = await automation({
      name: "Link",
      triggerConfig: { filters: { playbookId: loser } },
    });
    await q(
      `insert into playbook_automations (id, playbook_id, automation_id, role) values ($1, $2, $3, 'link')`,
      [randomUUID(), follower, link]
    );
    expect(await inspect("merge_playbooks", loser, params)).toEqual({
      ok: false,
      reason: "Announce starts when it ends",
    });
    await q(`update automations set status = 'paused' where id = $1`, [link]);
    expect((await inspect("merge_playbooks", loser, params)).ok).toBe(true);

    // A declared link, by name, not compiled yet.
    const declared = await playbook({
      name: "Retro",
      subjectProfile: {
        profileSlug: "task",
        activators: [{ on: "run_ended", playbook: "ship v1" }],
      },
    });
    expect(await inspect("merge_playbooks", loser, params)).toEqual({
      ok: false,
      reason: "Retro starts when it ends",
    });
    await q(`update playbooks set status = 'archived' where id = $1`, [
      declared,
    ]);

    // A step that uses it.
    await playbook({
      name: "Release",
      stages: [{ key: "ship", name: "Ship", uses: { playbookId: loser } }],
    });
    expect(await inspect("merge_playbooks", loser, params)).toEqual({
      ok: false,
      reason: "Release uses it as a step",
    });
  });

  it("approval archives it through the playbook door as the approver; the undo puts its status back", async () => {
    const { keep, loser } = await pair();
    await q(`update playbooks set status = 'paused' where id = $1`, [loser]);
    const id = await file("merge_playbooks", loser, { keepPlaybookId: keep });
    await approve(id, B);
    expect(h.archives).toEqual([{ id: loser, userId: B }]);
    const r = await row(id);
    expect(r.data.outcomes[ref(loser)].outcome).toBe("applied");
    expect(r.data.materialized.byItem[ref(loser)]).toEqual({
      playbookId: loser,
      priorStatus: "paused",
    });
    const status = async (pb: string) =>
      (await q<Row>(`select status from playbooks where id = $1`, [pb]))
        .rows[0]!.status;
    expect(await status(loser)).toBe("archived");
    expect(await status(keep)).toBe("active");

    await revert(id, ref(loser));
    expect(h.updates).toEqual([
      { input: { id: loser, status: "paused" }, userId: B },
    ]);
    expect(await status(loser)).toBe("paused");
  });

  it("an undo is refused once someone brought it back, and the item stays applied", async () => {
    const { keep, loser } = await pair();
    const id = await file("merge_playbooks", loser, { keepPlaybookId: keep });
    await approve(id, B);
    await q(`update playbooks set status = 'draft' where id = $1`, [loser]);
    await expect(revert(id, ref(loser))).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("no longer archived"),
    });
    expect(h.updates).toHaveLength(0);
    expect((await row(id)).data.outcomes[ref(loser)].outcome).toBe("applied");
  });

  it("refuses at approval when the loser moved since filing", async () => {
    const { keep, loser } = await pair();
    const id = await file("merge_playbooks", loser, { keepPlaybookId: keep });
    await q(`update playbooks set updated_at = $2 where id = $1`, [
      loser,
      LATER,
    ]);
    await approve(id, B);
    expect(h.archives).toHaveLength(0);
    expect((await row(id)).data.outcomes[ref(loser)]).toMatchObject({
      outcome: "refused",
      reason: "Changed since it was proposed",
    });
  });
});

// ── add_link ─────────────────────────────────────────────────────────────────

describe("add_link", () => {
  const WORKS_AT = randomUUID();

  beforeEach(async () => {
    await q(
      `insert into relation_defs (id, slug, display_name, workspace_id, user_id, ui_hints, is_directional, created_at, updated_at)
       values ($1, 'works_at', 'Works at', null, 'system', '{}'::jsonb, true, $2, $2),
              ($3, 'knows', 'Knows', null, 'system', '{}'::jsonb, false, $2, $2)`,
      [WORKS_AT, OLD, randomUUID()]
    );
    // The person kind declares works_at → company.
    await q(
      `insert into profile_relations (source_profile_id, target_profile_id, relation_def_id, display_order, metadata)
       values ($1, $2, $3, 0, '{}'::jsonb)`,
      [PERSON, COMPANY, WORKS_AT]
    );
  });

  const params = (
    targetId: string,
    relationType = "works_at"
  ): CleanupActionParams["add_link"] => ({
    relationType,
    targetId,
    targetName: "anything",
  });
  const ref = (source: string, p: CleanupActionParams["add_link"]) =>
    stableItemRef("add_link", source, cleanupItemQualifier("add_link", p));

  it("measures the link and names its target itself", async () => {
    const ada = await entity({ title: "Ada" });
    const acme = await entity({ title: "Acme", kindId: COMPANY });
    const out = await inspect("add_link", ada, params(acme));
    expect(out).toMatchObject({
      ok: true,
      subjectName: "Ada",
      params: { relationType: "works_at", targetId: acme, targetName: "Acme" },
    });
    expect(out.ok && out.evidence.facts).toEqual([
      { key: "linksOfThisKind", value: 0 },
      { key: "sameSpace", value: 1 },
    ]);
  });

  it("refuses itself, a gone target, a link kind the pod does not define, the wrong kinds, an existing link, a locked space", async () => {
    const ada = await entity({ title: "Ada" });
    const bob = await entity({ title: "Bob" });
    const acme = await entity({ title: "Acme", kindId: COMPANY });
    const gone = await entity({
      title: "Gone",
      kindId: COMPANY,
      deleted: true,
    });
    const cases: Array<[string, CleanupActionParams["add_link"], string]> = [
      [ada, params(ada), "A record cannot link to itself"],
      [ada, params(gone), "The record it links to is gone"],
      [ada, params(bob, "same_subject"), "Not a kind of link this pod defines"],
      [ada, params(acme, "depends_on"), "Not a kind of link this pod defines"],
      [ada, params(acme, "invented"), "No such kind of link"],
      [ada, params(bob), "Its template links these kinds otherwise"],
    ];
    for (const [subject, p, reason] of cases) {
      expect(await inspect("add_link", subject, p)).toEqual({
        ok: false,
        reason,
      });
    }
    // Already linked; an undirected kind counts either way round.
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, 'works_at'), ($5, $2, $6, $3, 'knows')`,
      [randomUUID(), A, ada, acme, randomUUID(), bob]
    );
    expect(await inspect("add_link", ada, params(acme))).toEqual({
      ok: false,
      reason: "Already linked",
    });
    expect(await inspect("add_link", ada, params(bob, "knows"))).toEqual({
      ok: false,
      reason: "Already linked",
    });
    const locked = await entity({
      title: "Lin",
      workspaceId: LOCKED,
      userId: OTHER,
    });
    expect(await inspect("add_link", locked, params(acme))).toEqual({
      ok: false,
      reason: "This person cannot change these records",
    });
  });

  it("approval links them through the relations door as the approver; the undo deletes exactly that link", async () => {
    const ada = await entity({ title: "Ada" });
    const acme = await entity({ title: "Acme", kindId: COMPANY });
    const p = params(acme);
    const id = await file("add_link", ada, { ...p });
    await approve(id, B);
    expect(h.links).toEqual([
      {
        input: { sourceEntityId: ada, targetEntityId: acme, type: "works_at" },
        userId: B,
      },
    ]);
    const r = await row(id);
    expect(r.data.outcomes[ref(ada, p)].outcome).toBe("applied");
    const { relationId } = r.data.materialized.byItem[ref(ada, p)];
    const created = await q<Row>(`select * from relations where id = $1`, [
      relationId,
    ]);
    expect(created.rows[0]).toMatchObject({
      source_entity_id: ada,
      target_entity_id: acme,
      type: "works_at",
    });
    // Another link of the same pair is not ours to remove.
    const other = randomUUID();
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, 'mentions')`,
      [other, A, ada, acme]
    );

    await revert(id, ref(ada, p));
    expect(h.unlinks).toEqual([{ id: relationId, userId: B }]);
    const left = await q<Row>(
      `select id from relations where source_entity_id = $1`,
      [ada]
    );
    expect(left.rows.map((x) => x.id)).toEqual([other]);
  });

  it("an undo of a link someone already removed is refused and the item stays applied", async () => {
    const ada = await entity({ title: "Ada" });
    const acme = await entity({ title: "Acme", kindId: COMPANY });
    const p = params(acme);
    const id = await file("add_link", ada, { ...p });
    await approve(id, B);
    await q(`delete from relations`);
    await expect(revert(id, ref(ada, p))).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("no longer exists"),
    });
    expect(h.unlinks).toHaveLength(0);
    expect((await row(id)).data.outcomes[ref(ada, p)].outcome).toBe("applied");
  });

  it("refuses at approval when the target moved since filing", async () => {
    const ada = await entity({ title: "Ada" });
    const acme = await entity({ title: "Acme", kindId: COMPANY });
    const p = params(acme);
    const id = await file("add_link", ada, { ...p });
    await q(`update entities set updated_at = $2 where id = $1`, [acme, LATER]);
    await approve(id, B);
    expect(h.links).toHaveLength(0);
    expect((await row(id)).data.outcomes[ref(ada, p)]).toMatchObject({
      outcome: "refused",
      reason: "Changed since it was proposed",
    });
  });
});

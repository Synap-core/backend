/**
 * A capture follows the session's proposal rule (Synap report 56394b0d).
 *
 * A playbook run whose session asks first (`metadata.governance
 * .forceProposeWrites`) proposes every single write it makes: the gate reads
 * the session. Its CAPTURE did not: the graph door scored each member without
 * the session, so a graph of creates, a facet and a relation auto-applied with
 * no card at all. The rule: the graph door reads the session through the SAME
 * reader the gate uses, and a forced session's whole graph is ONE proposal;
 * approving it applies everything at once.
 *
 * Driven through the REAL `submitCaptureGraph`, the REAL member verdict and
 * the REAL `resolveAgentGovernanceDecision` (the engine, its rules and
 * floors), then the REAL `proposals.approve` → `materializeCompositeGraph` →
 * the entity, facet, relation and update doors, on PGlite with every table.
 * Stubbed, and why:
 *   - the single-write gate INSIDE the doors (`checkPermissionOrPropose`):
 *     approval and the auto-apply write as the person, after the decision
 *     this suite is about; the gate has its own suites;
 *   - the two proposal writers → plain inserts of the same row (the event
 *     spine and notifications have their own suites);
 *   - review authority, presence, audit, realtime and job side effects.
 *
 * The agent is trusted with every member's key by a person's `auto` rule, so
 * the ONLY thing that can make the forced graph wait is the session: rules
 * out "it proposes anyway" (the unforced control applies the same way).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    registerIdentitySignals: async () => undefined,
    eventRepository: {
      append: async () => ({ id: randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/permission-check.js")>()),
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
}));
vi.mock("../agent-identity-service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agent-identity-service.js")>()),
  getAgentFocusProjectId: vi.fn(async () => null),
}));
vi.mock("../../routers/proposals/review-authority.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  computeCanReviewApproval: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("../presence/gate.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../presence/gate.js")>()),
  assertPresenceForApproval: async () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => ({ id: randomUUID() })),
}));
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 1,
    lastPeerGeneration: 0,
    lastPeerContact: null,
  })),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...(await import("../../__tests__/owed-facts.js")).stubOwedFacts(),
  getBoss: () => ({ send: async () => null }),
}));

/** A proposals row of the fields the real writers store. */
async function insertProposal(
  status: string,
  input: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const id = (input.id as string | undefined) ?? randomUUID();
  await h.client!.query(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, agent_user_id,
       created_by, subject_user_id, session_id, governance_reason, data, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, now(), now())`,
    [
      id,
      status,
      input.proposalType,
      input.targetType,
      input.targetId,
      input.workspaceId ?? null,
      input.agentUserId ?? null,
      input.createdBy ?? input.userId,
      input.userId,
      input.sessionId ?? null,
      input.governanceReason ?? null,
      JSON.stringify(input.data ?? {}),
    ]
  );
  return {
    id,
    data: input.data,
    workspaceId: input.workspaceId ?? null,
    projectId: input.projectId ?? null,
    sessionId: input.sessionId ?? null,
  };
}
vi.mock("../../utils/event-backed-proposal.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/event-backed-proposal.js")
  >()),
  createEventBackedProposal: async (input: Record<string, unknown>) => ({
    proposal: await insertProposal("pending", input),
    requestedEvent: null,
    correlationId: "c",
  }),
  createAutoApprovedProposal: async (input: Record<string, unknown>) => ({
    proposal: await insertProposal("auto_approved", input),
    requestedEvent: null,
    completedEvent: null,
    correlationId: "c",
  }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { db, runWithActingAgent } from "@synap/database";
import {
  allSchemaTables,
  pgliteSchemaDdl,
} from "../../__tests__/pglite-ddl.js";

const { submitCaptureGraph } = await import("./submit-capture-graph.js");
const { proposalsRouter } = await import("../../routers/proposals.js");
const { entitiesRouter } = await import("../../routers/entities.js");

const HUMAN = randomUUID();
const AGENT = randomUUID();
const FORCED = randomUUID();
const OPEN = randomUUID();
const TRIAL = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** `create unique index` for each unique index made only of plain columns. */
function uniqueIndexDdl(table: PgTable): string[] {
  const cfg = getTableConfig(table);
  const out: string[] = [];
  for (const idx of cfg.indexes) {
    const c = idx.config as {
      name?: string;
      unique?: boolean;
      where?: unknown;
      columns: Array<{ name?: unknown }>;
    };
    if (!c.unique || c.where || !c.name) continue;
    const names = c.columns.map((col) => col.name);
    if (!names.every((n): n is string => typeof n === "string")) continue;
    out.push(
      `create unique index if not exists "${c.name}" on "${cfg.name}" (${names
        .map((n) => `"${n}"`)
        .join(", ")});`
    );
  }
  return out;
}

const asPerson = () =>
  entitiesRouter.createCaller({
    db,
    authenticated: true,
    userId: HUMAN,
    workspaceId: null,
  } as never) as unknown as {
    create: (i: unknown) => Promise<{ status: string; id: string }>;
    attachFacet: (i: unknown) => Promise<{ status: string; facetId: string }>;
  };

let ACME = "";
let ADA = "";
let LEAD_FACET = "";
let OTHER = "";
let BOB = "";

beforeAll(async () => {
  const tables = allSchemaTables();
  await h.client!.exec(pgliteSchemaDdl(tables));
  for (const t of tables) {
    for (const sql of uniqueIndexDdl(t)) await h.client!.exec(sql);
  }
  await h.client!.exec(
    `create unique index if not exists entity_facets_entity_profile_ctx_ws_uniq
       on entity_facets (entity_id, profile_id,
         coalesce(context_entity_id, '00000000-0000-0000-0000-000000000000'::uuid),
         coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid))
       where deleted_at is null`
  );
  await q(
    `insert into users (id, email, name, user_type, agent_metadata, created_by_user_id)
     values ($1, 'h@x.test', 'Human', 'human', null, null),
            ($2, 'a@x.test', 'Run agent', 'agent', '{}'::jsonb, $1)`,
    [HUMAN, AGENT]
  );
  const LEAD = randomUUID();
  const STAGE = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, user_id)
     values (gen_random_uuid(), 'note', 'Note', 'kind', 'system', 'pod', null, true, '{}'::jsonb, $1),
            (gen_random_uuid(), 'person', 'Person', 'kind', 'system', 'pod', null, true, '{}'::jsonb, $1),
            (gen_random_uuid(), 'company', 'Company', 'kind', 'system', 'pod', null, true, '{}'::jsonb, $1),
            ($2, 'lead', 'Lead', 'role', 'system', 'pod', null, true, '{}'::jsonb, $1)`,
    [HUMAN, LEAD]
  );
  await q(`update profiles set applicable_kinds = '{company}' where id = $1`, [
    LEAD,
  ]);
  // The role's stage: a select, so "earlier" is its order (new < engaged).
  await q(
    `insert into property_defs (id, slug, value_type, constraints) values ($1, 'stage', 'string', $2::jsonb)`,
    [STAGE, JSON.stringify({ enum: ["new", "engaged"] })]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, is_lifecycle) values ($1, $2, false)`,
    [LEAD, STAGE]
  );
  await q(
    `insert into relation_defs (id, slug, display_name, user_id) values (gen_random_uuid(), 'relates_to', 'Relates to', $1)`,
    [HUMAN]
  );
  // The person trusts the agent with every member's key: nothing but the
  // session can make the graph wait.
  for (const pattern of [
    "entity.create",
    "entity.update",
    "facet.attach",
    "relation.create",
  ]) {
    await q(
      `insert into governance_rules (principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
       values ('any', 'pod', 'action', $1, 'auto', $2)`,
      [pattern, `user:${HUMAN}`]
    );
  }
  // The run's session asks first; another session does not.
  await q(
    `insert into focus_sessions (id, user_id, title, status, metadata)
     values ($1, $3, 'Visit report run', 'active', '{"governance":{"forceProposeWrites":true}}'::jsonb),
            ($2, $3, 'Open run', 'active', '{}'::jsonb),
            ($4, $3, 'Trial run', 'active', '{"trial":{}}'::jsonb)`,
    [FORCED, OPEN, HUMAN, TRIAL]
  );

  // What the run works on: a company that is a lead at `new`, and a contact.
  const acme = await asPerson().create({
    profileSlug: "company",
    title: "Menteo Client SA",
  });
  ACME = acme.id;
  const ada = await asPerson().create({
    profileSlug: "person",
    title: "Ada Contact",
    properties: { phone: "+33 1 00 00 00 00" },
  });
  ADA = ada.id;
  const lead = await asPerson().attachFacet({
    entityId: ACME,
    profileSlug: "lead",
    status: "new",
    properties: { stage: "new" },
  });
  expect(lead.status).toBe("attached");
  LEAD_FACET = lead.facetId;
  // For what does not apply: another lead, and a contact removed later.
  OTHER = (
    await asPerson().create({ profileSlug: "company", title: "Other SA" })
  ).id;
  const otherLead = await asPerson().attachFacet({
    entityId: OTHER,
    profileSlug: "lead",
    status: "new",
    properties: { stage: "new" },
  });
  expect(otherLead.status).toBe("attached");
  BOB = (
    await asPerson().create({
      profileSlug: "person",
      title: "Bob Contact",
      properties: { phone: "+33 1 11 11 11 11" },
    })
  ).id;
}, 180_000);

beforeEach(async () => {
  await q(`delete from proposals`);
});

/** The run's ONE capture: a note, a role advance, a link and an update. */
function captureVisit(sessionId: string, title: string) {
  return runWithActingAgent(AGENT, () =>
    submitCaptureGraph({
      userId: HUMAN,
      agentUserId: AGENT,
      workspaceId: null,
      source: "agent",
      sessionId,
      summary: "Visit report",
      entities: [
        { ref: "visit", profileSlug: "note", title, properties: {} },
        {
          ref: "acme",
          profileSlug: "company",
          existingEntityId: ACME,
          facets: [
            {
              profileSlug: "lead",
              status: "engaged",
              properties: { stage: "engaged" },
              advanceExisting: true,
            },
          ],
        },
      ],
      relations: [
        { sourceRef: "visit", targetRef: "acme", type: "relates_to" },
      ],
      plan: {
        updates: [
          {
            op: "update_entity",
            ref: "ada",
            entityId: ADA,
            patch: { properties: { phone: "+33 6 11 22 33 44" } },
          },
        ],
      },
    } as Parameters<typeof submitCaptureGraph>[0])
  );
}

const notesTitled = async (title: string) =>
  (
    await q(`select id from entities where title = $1 and deleted_at is null`, [
      title,
    ])
  ).rows.length;
const adaPhone = async () =>
  (
    await q<{ properties: Record<string, unknown> }>(
      `select properties from entities where id = $1`,
      [ADA]
    )
  ).rows[0]!.properties.phone;
const leadStage = async () =>
  (
    await q<{ status: string | null; properties: Record<string, unknown> }>(
      `select status, properties from entity_facets where id = $1`,
      [LEAD_FACET]
    )
  ).rows[0]!;
const proposalRows = async () =>
  (
    await q<{
      id: string;
      status: string;
      session_id: string | null;
      governance_reason: string | null;
    }>(`select id, status, session_id, governance_reason from proposals`)
  ).rows;

describe("a capture follows the session's proposal rule", () => {
  it("a forced session's capture is ONE proposal, and nothing lands before approval", async () => {
    const result = await captureVisit(FORCED, "Visit report — forced");

    expect(result.applied).not.toBe(true);
    const rows = await proposalRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: result.proposalId,
      status: "pending",
      session_id: FORCED,
      // The card says why: the session asks, never "Changes its kind".
      governance_reason: "SESSION_ASKS_FIRST",
    });
    // Nothing materialized: no note, the contact and the role untouched.
    expect(await notesTitled("Visit report — forced")).toBe(0);
    expect(await adaPhone()).toBe("+33 1 00 00 00 00");
    expect((await leadStage()).properties.stage).toBe("new");
  }, 120_000);

  it("approving that ONE proposal applies everything: the note, its link, the role advance and the update", async () => {
    const filed = await captureVisit(FORCED, "Visit report — approved");
    const answer = (await proposalsRouter
      .createCaller({
        db,
        authenticated: true,
        userId: HUMAN,
        workspaceId: null,
      } as never)
      .approve({ proposalId: filed.proposalId } as never)) as {
      success?: boolean;
    };

    expect(answer.success).toBe(true);
    const notes = (
      await q<{ id: string }>(
        `select id from entities where title = $1 and deleted_at is null`,
        ["Visit report — approved"]
      )
    ).rows;
    expect(notes).toHaveLength(1);
    const links = (
      await q(
        `select id from relations where source_entity_id = $1 and target_entity_id = $2`,
        [notes[0]!.id, ACME]
      )
    ).rows;
    expect(links).toHaveLength(1);
    expect(await adaPhone()).toBe("+33 6 11 22 33 44");
    const lead = await leadStage();
    expect(lead.properties.stage).toBe("engaged");
    expect(lead.status).toBe("engaged");
  }, 120_000);

  it("control: an unforced session's capture applies at once, as today", async () => {
    const result = await runWithActingAgent(AGENT, () =>
      submitCaptureGraph({
        userId: HUMAN,
        agentUserId: AGENT,
        workspaceId: null,
        source: "agent",
        sessionId: OPEN,
        summary: "Open note",
        entities: [
          {
            ref: "n",
            profileSlug: "note",
            title: "Open run note",
            properties: {},
          },
        ],
      } as Parameters<typeof submitCaptureGraph>[0])
    );

    expect(result.applied).toBe(true);
    expect(await notesTitled("Open run note")).toBe(1);
    expect((await proposalRows()).map((r) => r.status)).toEqual([
      "auto_approved",
    ]);
  }, 120_000);

  it("a TRIAL run's capture is refused whole: nothing filed, nothing applied", async () => {
    await expect(
      captureVisit(TRIAL, "Visit report — trial")
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/trial run/),
    });
    expect(await proposalRows()).toEqual([]);
    expect(await notesTitled("Visit report — trial")).toBe(0);
  }, 120_000);

  it("approving tells the person exactly what did not apply: a stage that could not move, an update whose record is gone", async () => {
    const filed = await runWithActingAgent(AGENT, () =>
      submitCaptureGraph({
        userId: HUMAN,
        agentUserId: AGENT,
        workspaceId: null,
        source: "agent",
        sessionId: FORCED,
        summary: "Visit with misses",
        entities: [
          {
            ref: "note",
            profileSlug: "note",
            title: "Visit report — misses",
            properties: {},
          },
          {
            ref: "other",
            profileSlug: "company",
            existingEntityId: OTHER,
            facets: [
              {
                profileSlug: "lead",
                // Not a stage of the role: the move cannot be made.
                status: "won",
                properties: { stage: "won" },
                advanceExisting: true,
              },
            ],
          },
        ],
        plan: {
          updates: [
            {
              op: "update_entity",
              ref: "bob",
              entityId: BOB,
              patch: { properties: { phone: "+33 6 99 99 99 99" } },
            },
          ],
        },
      } as Parameters<typeof submitCaptureGraph>[0])
    );
    // The record the update names is removed before the person approves.
    await q(`update entities set deleted_at = now() where id = $1`, [BOB]);

    await proposalsRouter
      .createCaller({
        db,
        authenticated: true,
        userId: HUMAN,
        workspaceId: null,
      } as never)
      .approve({ proposalId: filed.proposalId } as never)
      .catch(() => undefined);

    const { rows } = await q<{ receipt: unknown }>(
      `select data->'materialized'->'receipt' as receipt from proposals where id = $1`,
      [filed.proposalId]
    );
    const receipt = (rows[0]?.receipt ?? []) as Array<{
      op: string;
      opIndex: number;
      state: string;
      reason?: string;
      notApplied?: string[];
    }>;
    // The note landed; the misses are each named, never a silent skip.
    expect(await notesTitled("Visit report — misses")).toBe(1);
    const company = receipt.find(
      (e) => e.op === "create_entity" && e.notApplied?.length
    );
    expect(company?.notApplied?.join(" ")).toMatch(
      /lead stage did not move to won/
    );
    const update = receipt.find((e) => e.op === "update_entity");
    expect(update?.state).toBe("skipped");
    expect(update?.reason).toBeTruthy();
    // And what did not apply did not change: the role kept its stage.
    const { rows: other } = await q<{ properties: Record<string, unknown> }>(
      `select properties from entity_facets where entity_id = $1`,
      [OTHER]
    );
    expect(other[0]!.properties.stage).toBe("new");
  }, 120_000);
});

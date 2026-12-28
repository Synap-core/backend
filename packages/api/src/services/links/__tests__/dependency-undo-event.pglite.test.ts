/**
 * S5 — undoing a proposal that wrote a link announces the removal on the
 * event spine (`link.delete.completed`, reason `undo`), exactly like the
 * forward write announced its creation. Driven through the REAL
 * `revertProposalCreations` → `safeRevert` → THE link door on PGlite; only the
 * log writer and the owed dispatch are captured.
 *
 * Pins: a rule on `link.delete` also sees an undo, of ANY link type (since
 * L2 every link the door removes owes its fact; before, only dependency
 * edges emitted), and the fact is OWED in the undo's transaction: one
 * `event_outbox` row per removed link, whose id the log row takes.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
const dispatched = vi.hoisted(() => [] as unknown[]);
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The owed delivery: recorded, not run (its own suite is owed-events.test.ts).
  dispatchOwed: async (owed: unknown) => {
    dispatched.push(owed);
    return 0;
  },
}));
const audits = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async (o: Record<string, unknown>) => {
    audits.push(o);
    return null;
  }),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { revertProposalCreations } from "../../proposals/revert-creations.js";

const USER = "user-1";
const DEP = randomUUID();
const OTHER_LINK = randomUUID();
const A = randomUUID();
const B = randomUUID();
const PROPOSAL = randomUUID();
const CREATED = randomUUID();
const CREATING_PROPOSAL = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

let client: PGlite;
beforeAll(async () => {
  client = new PGlite();
  holder.db = drizzle(client, { schema });
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await client.exec(ddlFor(t));
  await client.query(
    // `state` said: the hand-built DDL carries no column default (the real
    // column is NOT NULL DEFAULT 'active'), and the door's undo removes ACTIVE
    // rows only (a released row is history).
    `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by, created_at, state)
     values ($1,null,'entity',$3,'entity',$4,'blocked_by','{}',$5, now(), 'active'),
            ($2,null,'entity',$3,'tool',$4,'about','{}',$5, now(), 'active')`,
    [DEP, OTHER_LINK, A, B, USER]
  );
  // A record a proposal created (its lineage), to be undone.
  await client.query(
    `insert into entities (id, user_id, workspace_id, type, title, properties, source_proposal_id, created_at, updated_at)
     values ($1, $2, null, 'note', 'Created', '{}'::jsonb, $3, now(), now())`,
    [CREATED, USER, CREATING_PROPOSAL]
  );
});

describe("undo of a dependency edge", () => {
  it("owes and emits link.delete (reason undo) for every link it removed", async () => {
    const outcome = await revertProposalCreations({
      proposal: { id: PROPOSAL, workspaceId: null, sessionId: null, data: {} },
      plan: {
        kind: "delete-creations",
        entityIds: [],
        relationIds: [],
        documentIds: [],
        facetIds: [],
        skillIds: [],
        automationIds: [],
        ruleIds: [],
        propertyDiffs: [],
        linkIds: [DEP, OTHER_LINK],
      },
      userId: USER,
    });
    expect(outcome.undone.linkIds).toEqual(
      expect.arrayContaining([DEP, OTHER_LINK])
    );
    await new Promise((r) => setTimeout(r, 0));
    const linkEvents = audits.filter((m) => m.subjectType === "link");
    const owedRows = (
      await client.query<{ id: string; type: string; subject_key: string }>(
        `select id, type, subject_key from event_outbox order by subject_key`
      )
    ).rows;
    expect(owedRows.map((r) => [r.type, r.subject_key]).sort()).toEqual(
      [
        ["link.delete.completed", `link:${DEP}`],
        ["link.delete.completed", `link:${OTHER_LINK}`],
      ].sort()
    );
    const owedIdOf = (linkId: string) =>
      owedRows.find((r) => r.subject_key === `link:${linkId}`)!.id;
    expect(linkEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          subjectType: "link",
          action: "delete",
          subjectId: DEP,
          userId: USER,
          proposalId: PROPOSAL,
          data: expect.objectContaining({
            linkType: "blocked_by",
            fromId: A,
            toId: B,
            reason: "undo",
          }),
          id: owedIdOf(DEP),
        }),
        expect.objectContaining({
          subjectType: "link",
          action: "delete",
          subjectId: OTHER_LINK,
          data: expect.objectContaining({ linkType: "about", reason: "undo" }),
          id: owedIdOf(OTHER_LINK),
        }),
      ])
    );
    expect(linkEvents).toHaveLength(2);
    expect(dispatched.length).toBeGreaterThan(0);
  });
});

describe("undo of a created record", () => {
  it("owes entity.delete IN the undo's transaction; its one row is the audit row under the owed id", async () => {
    const outcome = await revertProposalCreations({
      proposal: {
        id: CREATING_PROPOSAL,
        workspaceId: null,
        sessionId: null,
        data: {},
      },
      plan: {
        kind: "delete-creations",
        entityIds: [CREATED],
        relationIds: [],
        documentIds: [],
        facetIds: [],
        skillIds: [],
        automationIds: [],
        ruleIds: [],
        propertyDiffs: [],
        linkIds: [],
      },
      userId: USER,
    });
    expect(outcome.undone.entityIds).toEqual([CREATED]);
    const owed = (
      await client.query<{ id: string; type: string }>(
        `select id, type from event_outbox where subject_key = $1`,
        [`entity:${CREATED}`]
      )
    ).rows;
    expect(owed.map((r) => r.type)).toEqual(["entity.delete.completed"]);
    const deletes = audits.filter(
      (a) =>
        a.subjectType === "entity" &&
        a.action === "delete" &&
        a.subjectId === CREATED
    );
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toMatchObject({
      id: owed[0]!.id,
      data: { reason: "proposal.revert", proposalId: CREATING_PROPOSAL },
    });
  });
});

describe("undo of a relation", () => {
  const REL = randomUUID();
  const plan = {
    kind: "delete-creations" as const,
    entityIds: [],
    relationIds: [REL],
    documentIds: [],
    facetIds: [],
    skillIds: [],
    automationIds: [],
    ruleIds: [],
    propertyDiffs: [],
    linkIds: [],
  };
  const proposal = {
    id: randomUUID(),
    workspaceId: null,
    sessionId: null,
    data: {},
  };
  const owedTypes = async () =>
    (
      await client.query<{ type: string }>(
        `select type from event_outbox where subject_key = $1`,
        [`relation:${REL}`]
      )
    ).rows.map((r) => r.type);
  const kept = async () =>
    (await client.query(`select id from relations where id = $1`, [REL])).rows
      .length;

  beforeAll(async () => {
    await client.query(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, source_kind, target_kind, created_at)
       values ($1, $2, null, null, null, 'mentions', 'entity', 'entity', now())`,
      [REL, USER]
    );
  });

  // Negative control: owe after `safeRevert` returned, and this row stays.
  it("an undo that rolls back owes nothing and keeps the relation", async () => {
    await expect(
      revertProposalCreations({
        proposal,
        plan,
        userId: USER,
        writeInTransaction: async () => {
          throw new Error("rolled back");
        },
      })
    ).rejects.toThrow("rolled back");
    expect(await kept()).toBe(1);
    expect(await owedTypes()).toEqual([]);
  });

  it("a committed undo owes exactly one relation.delete", async () => {
    await revertProposalCreations({ proposal, plan, userId: USER });
    expect(await kept()).toBe(0);
    expect(await owedTypes()).toEqual(["relation.delete.completed"]);
  });
});

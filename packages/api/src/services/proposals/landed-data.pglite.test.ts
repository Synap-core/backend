/**
 * `landedDataSql` (landed-read.ts) selects only the part of `proposals.data`
 * that `proposalLanded` reads. Driven through REAL Postgres (PGlite) and the
 * REAL reader: each fixture's payload is stored as jsonb, read back whole and
 * projected, and `proposalLanded` must answer the same for both.
 *
 * Rows, each ruling out a wrong projection:
 *  - every key the reader uses is kept: a plan's created lists, `byOp`
 *    (a linked entity), `rowPatches`, `propertyDiffs`, a merge's winner, a
 *    run's started sessions, the approval's stamp, a facet's entity (top
 *    level and nested), the verb (`changeType`), a graph (`operations` is an
 *    array: no intent object);
 *  - what the reader never uses (a plan's payload) is left out: the projected
 *    payload is smaller than the whole one;
 *  - non-vacuity: most fixtures land something, so "both empty" cannot pass
 *    for the wrong reason.
 *
 * Negative control: drop any key from `landedDataSql` and the fixture that
 * needs it goes red.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { integer, jsonb, pgTable } from "drizzle-orm/pg-core";
import { proposalLanded } from "@synap-core/types/proposals/landed";

let landedDataSql: typeof import("./landed-read.js").landedDataSql;

const rows = pgTable("landed_fixture", {
  id: integer("id").primaryKey(),
  data: jsonb("data"),
});

const U = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Fixture = {
  name: string;
  proposalType: string;
  targetType: string;
  targetId: string | null;
  data: Record<string, unknown>;
  lands: boolean;
};

const BIG = Array.from({ length: 40 }, (_, i) => ({
  ref: `e${i}`,
  properties: { note: "x".repeat(200) },
}));

const FIXTURES: Fixture[] = [
  {
    name: "a plan's records: created lists, byOp linked, row patches, property diffs, merge",
    proposalType: "capture.graph",
    targetType: "composite",
    targetId: U(900),
    data: {
      entities: BIG,
      operations: BIG,
      materialized: {
        automationIds: [U(1)],
        playbookIds: [U(2)],
        entityIds: [U(3)],
        byOp: { e9: { op: "create_entity", entityId: U(4), linked: true } },
        rowPatches: [{ kind: "automation", id: U(5) }],
        propertyDiffs: [{ entityId: U(6) }],
        merge: { winnerId: U(7) },
      },
    },
    lands: true,
  },
  {
    name: "a run's started sessions",
    proposalType: "run",
    targetType: "playbook",
    targetId: U(10),
    data: { runResult: { started: [{ sessionId: U(11) }] }, params: BIG },
    lands: true,
  },
  {
    name: "the approval's stamp",
    proposalType: "playbook.update",
    targetType: "playbook",
    targetId: U(20),
    data: {
      landed: [{ kind: "playbook", id: U(21), role: "created" }],
      payload: BIG,
    },
    lands: true,
  },
  {
    name: "a merge's winner",
    proposalType: "entity.merge",
    targetType: "entity",
    targetId: U(30),
    data: { winnerId: U(31), loserIds: [U(32)] },
    lands: true,
  },
  {
    name: "a facet's entity, top level",
    proposalType: "facet.attach",
    targetType: "facet",
    targetId: U(40),
    data: { entityId: U(41), properties: BIG },
    lands: true,
  },
  {
    name: "a facet's entity, nested in the request",
    proposalType: "attach",
    targetType: "facet",
    targetId: U(50),
    data: { changeType: "attach", data: { entityId: U(51), extra: BIG } },
    lands: true,
  },
  {
    name: "the verb from changeType (a create lands its target)",
    proposalType: "automation",
    targetType: "automation",
    targetId: U(60),
    data: { changeType: "create", flowDefinition: { nodes: BIG } },
    lands: true,
  },
  {
    name: "the verb from changeType (a removal lands nothing)",
    proposalType: "automation",
    targetType: "automation",
    targetId: U(70),
    data: { changeType: "delete", flowDefinition: { nodes: BIG } },
    lands: false,
  },
  {
    name: "a graph whose target is a correlation id lands nothing by its target",
    proposalType: "capture",
    targetType: "entity",
    targetId: U(80),
    data: { operations: [{ op: "create_entity" }] },
    lands: false,
  },
];

let read: (data: Record<string, unknown>) => Promise<{
  whole: unknown;
  projected: unknown;
  wholeBytes: number;
  projectedBytes: number;
}>;

beforeAll(async () => {
  process.env.DATABASE_URL ??=
    "postgresql://synap:test@localhost:5432/synap_test";
  ({ landedDataSql } = await import("./landed-read.js"));
  const client = new PGlite();
  await client.exec(
    "CREATE TABLE landed_fixture (id integer PRIMARY KEY, data jsonb)"
  );
  const db = drizzle(client);
  let next = 0;
  read = async (data) => {
    next += 1;
    await db.insert(rows).values({ id: next, data });
    const [row] = await db
      .select({ whole: rows.data, projected: landedDataSql(rows.data) })
      .from(rows)
      .where(eq(rows.id, next));
    return {
      whole: row!.whole,
      projected: row!.projected,
      wholeBytes: JSON.stringify(row!.whole).length,
      projectedBytes: JSON.stringify(row!.projected).length,
    };
  };
});

describe("landedDataSql", () => {
  it.each(FIXTURES)(
    "$name: the reader answers the same from the projection",
    async (f) => {
      const { whole, projected } = await read(f.data);
      const row = {
        status: "approved",
        proposalType: f.proposalType,
        targetType: f.targetType,
        targetId: f.targetId,
      };
      const fromWhole = proposalLanded({ ...row, data: whole });
      const fromProjected = proposalLanded({ ...row, data: projected });
      expect(fromProjected).toEqual(fromWhole);
      // Non-vacuity: the fixture lands (or not) as it says.
      expect(fromWhole.length > 0).toBe(f.lands);
    }
  );

  it("leaves out what the reader never uses", async () => {
    const { wholeBytes, projectedBytes, projected } = await read(
      FIXTURES[0]!.data
    );
    expect(projectedBytes).toBeLessThan(wholeBytes / 5);
    expect(projected).not.toHaveProperty("entities");
    // A graph's operations: only that it is an array.
    expect((projected as { operations?: unknown }).operations).toEqual([]);
  });
});

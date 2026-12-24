import { describe, expect, it } from "vitest";
import { at, scanTableWrites, writesIn, type Table } from "./table-writes.js";

/**
 * TRIPWIRE — `access_refusals` and `inbound_deliveries` each have ONE writing
 * file. A refusal or a delivery written elsewhere skips what its writer does
 * beside the row (the reaction owed, the dedupe, the retention).
 *
 * NOT covered: granularity is the FILE (the writer can gain a second write and
 * stay green), and everything `table-writes.ts` says it cannot see (cascades,
 * migrations, a table handed in as a parameter).
 */
const GUARDED: ReadonlyArray<{ table: Table; writer: string }> = [
  {
    table: { name: "accessRefusals", sqlName: "access_refusals" },
    writer: "packages/api/src/services/access-requests/refusals.ts",
  },
  {
    table: { name: "inboundDeliveries", sqlName: "inbound_deliveries" },
    writer: "packages/database/src/services/inbound-delivery-outbox.ts",
  },
];

describe.each(GUARDED)("$table.sqlName has one writing file", (g) => {
  const scan = scanTableWrites(g.table);

  it("non-vacuity: the walk sees the writer's own writes", () => {
    expect(scan.visited).toBeGreaterThan(1000);
    expect(
      scan.writes.filter((w) => w.file === g.writer).length,
      `${g.writer} no longer writes ${g.table.sqlName}: the writer moved, move this guard with it`
    ).toBeGreaterThanOrEqual(2);
  });

  it("self-check: the detector sees each write shape, and not a read", () => {
    const { name, sqlName } = g.table;
    const ops = (src: string) =>
      writesIn("x.ts", src, g.table).map((w) => w.op);
    expect(ops(`db.insert(${name}).values(v);`)).toEqual(["insert"]);
    expect(ops(`tx.update(schema.${name}).set({ a });`)).toEqual(["update"]);
    expect(
      ops(`import { ${name} as t } from "x";\ndb.delete(t).where(w);`)
    ).toEqual(["delete"]);
    expect(ops(`db.execute(sql\`DELETE FROM ${sqlName} WHERE a\`);`)).toEqual([
      "delete",
    ]);
    expect(ops(`db.execute(sql.raw('insert into "${sqlName}" (a)'));`)).toEqual(
      ["insert"]
    );
    expect(ops(`db.select().from(${name}).where(w);`)).toEqual([]);
    expect(ops(`db.insert(${name}Archive).values(v);`)).toEqual([]);
  });

  it("no other file inserts, updates or deletes it", () => {
    expect(
      scan.writes.filter((w) => w.file !== g.writer).map(at),
      `Only ${g.writer} writes ${g.table.sqlName}. Call its functions instead of writing the table.`
    ).toEqual([]);
  });
});

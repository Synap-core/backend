/**
 * The list of a record's doors is the source's: each file that writes on
 * `entities`, with as many writes as it holds, and no file that does not;
 * and each governed act on a record names the act a team role answers.
 * Salvaged from the role settings branch (#2866).
 */
import { expectNoneFound, offBy } from "../../__tests__/scan-count.js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GOVERNED_WRITE_DOORS } from "@synap/governance-policy";
import {
  GATED_RECORD_ACTS,
  NOT_A_RECORD,
  RECORD_WRITERS,
  roleActOf,
} from "../record-doors.js";
import { writesIn } from "./record-doors-scan.js";

const REPO = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../../.."
);

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (
        !/^(__tests__|__tripwires__|__fixtures__|scripts|node_modules)$/.test(
          name
        )
      )
        yield* sources(path);
    } else if (/\.ts$/.test(name) && !/\.(test|d)\.ts$/.test(name)) yield path;
  }
}

/** Every table the schema exports, by the name it exports. */
const TABLES = new Set(
  [...sources(join(REPO, "packages/database/src/schema"))].flatMap((file) =>
    [
      ...readFileSync(file, "utf8").matchAll(
        /export const (\w+)(?::[^=]+)?\s*=\s*pgTable\(/g
      ),
    ].map((m) => m[1]!)
  )
);

const named: Record<string, number> = {};
const unnamed: Record<string, number> = {};
for (const group of ["packages", "apps"])
  for (const name of readdirSync(join(REPO, group))) {
    // The e2e harness writes its own fixtures.
    if (name === "test-e2e") continue;
    const src = join(REPO, group, name, "src");
    if (!statSync(src, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const file of sources(src)) {
      const found = writesIn(readFileSync(file, "utf8"), TABLES);
      const path = relative(REPO, file);
      if (found.named > 0) named[path] = found.named;
      if (found.unnamed > 0) unnamed[path] = found.unnamed;
    }
  }

const counts = (
  of: (file: string) => number,
  files: Iterable<string>
): Record<string, number> =>
  Object.fromEntries(
    [...files].map((file) => [file, of(file)] as const).filter(([, n]) => n > 0)
  );

describe("the doors of a record", () => {
  it("the scan knows the schema", () => {
    expect(TABLES.has("entities")).toBe(true);
    expect(TABLES.size).toBeGreaterThan(100);
  });

  it("are all listed, with every write they hold", () => {
    expectNoneFound(
      offBy(
        named,
        counts(
          (file) =>
            RECORD_WRITERS[file]!.writes - (RECORD_WRITERS[file]!.unnamed ?? 0),
          Object.keys(RECORD_WRITERS)
        )
      ),
      "file(s) whose record writes are not listed, or listed with another count"
    );
  });

  it("a write that does not say its table is listed, or said not to be a record", () => {
    expectNoneFound(
      offBy(
        unnamed,
        counts(
          (file) =>
            (RECORD_WRITERS[file]?.unnamed ?? 0) +
            (NOT_A_RECORD[file]?.writes ?? 0),
          new Set([
            ...Object.keys(RECORD_WRITERS),
            ...Object.keys(NOT_A_RECORD),
          ])
        )
      ),
      "file(s) with a write that names no table and is not listed"
    );
  });

  it("each name what they do and who guards it", () => {
    for (const [file, writer] of Object.entries(RECORD_WRITERS)) {
      expect(writer.guards.length, file).toBeGreaterThan(0);
      if (writer.acts.length === 0) expect(writer.note, file).toBeTruthy();
    }
  });

  it("the governed acts on a record are the governance policy's own", () => {
    expectNoneFound(
      offBy(
        Object.keys(GATED_RECORD_ACTS),
        Object.keys(GOVERNED_WRITE_DOORS).filter((key) =>
          /^(entity|facet)\//.test(key)
        )
      ),
      "governed act(s) on a record that differ from the policy's"
    );
  });

  it("each governed act on a record names the act a team role answers, among its own", () => {
    for (const [door, acts] of Object.entries(GATED_RECORD_ACTS)) {
      const [subjectType, action] = door.split("/") as [string, string];
      const act = roleActOf({ subjectType, action });
      expect(act, door).not.toBeNull();
      expect(acts, door).toContain(act);
    }
    expect(roleActOf({ subjectType: "document", action: "update" })).toBe(null);
  });

  it.each([
    ["await tx\n  .update(entities)\n  .set({})", 1, 0],
    ["await db.delete(entities).where(x)", 1, 0],
    ["const q = db.delete(schema.entities);", 1, 0],
    ["sql`UPDATE entities SET a = 1`", 1, 0],
    ["sql`DELETE FROM entities WHERE a`", 1, 0],
    ["sql`UPDATE ${entities} SET a = 1`", 1, 0],
    ["new EntityRepository(db, events)", 1, 0],
    ["await purgeEntityForGood(id)", 1, 0],
    // Under another name.
    [
      'import { entities as records } from "x";\ndb.update(records).set({})',
      1,
      0,
    ],
    [
      "const { entities: records } = schema;\ndb.delete(records).where(x)",
      1,
      0,
    ],
    ["const records = entities;\ndb.insert(records).values(x)", 1, 0],
    // The table is held by a variable.
    ["sql`UPDATE ${sql.raw(table)} x SET a = 1`", 0, 1],
    ["sql`UPDATE ${sql.identifier(entry.table)} SET a = 1`", 0, 1],
    ["await tx.update(table).set({})", 0, 1],
    ["await db.delete(this.table as any).where(x)", 0, 1],
    // Not a write on a record.
    ["// .update(entities)\n/* .delete(entities) */", 0, 0],
    ["db.select().from(entities)", 0, 0],
    ["db.update(entityFacets).set({})", 0, 0],
    ["hash.update(body); seen.delete(key)", 0, 0],
  ])("reads %j as %i named and %i unnamed", (source, isNamed, isUnnamed) => {
    expect(writesIn(source, TABLES)).toEqual({
      named: isNamed,
      unnamed: isUnnamed,
    });
  });
});

/**
 * TRIPWIRE — a person's team role narrows EVERY scoped read (0595, step 3).
 *
 * The set is DERIVED from the visibility registry (`registeredTables()`, the
 * tables `scopedDb` reads) and `GRANT_READ_SPECS`, as `grant-read-coverage`
 * does, never hand-listed: under a narrowing person grant, the read clause of
 * every scoped table must narrow (never `undefined`), with no key grant and
 * beside an unlimited `*` key, which must never lift the person's role. A new
 * scoped table, or a read clause that forgets the person grant, goes red here.
 *
 * And no person grant (only system roles) adds no clause at all: the reads of
 * a pod without team roles are unchanged.
 *
 * A second net scans `packages/api/src` for the key grant's clause used
 * directly (`keyGrantReadClause(`): such a read skips `grantReadPredicate`,
 * so it never sees the person grant. Each one is a WRITE check (where a key
 * may write) or listed here with its reason.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  grantOfScope,
  runWithGrant,
  runWithPersonGrant,
  type PersonGrant,
} from "@synap/database";
import { NO_SPACE_ID } from "@synap/governance-policy/grants";
import "./index.js"; // populates the registry
import { registeredTables } from "./visibility.js";
import { GRANT_READ_SPECS, grantReadPredicate } from "./grant-read.js";

const name = (t: object) => getTableConfig(t as PgTable).name;
const SPACE = "11111111-1111-4111-8111-111111111111";
const PERSON = "coverage-person";

/** A Field worker: engagements in one space, the same at the pod. */
const FIELD: PersonGrant = {
  personId: PERSON,
  grant: {
    scopes: [
      { permissions: ["entity.engagement.read"], workspaceIds: [SPACE] },
      { permissions: ["entity.engagement.read"], workspaceIds: [NO_SPACE_ID] },
    ],
    clientId: null,
  },
  podPermissions: ["entity.engagement.read"],
};

const tables = () => registeredTables();

describe("person grant read coverage", () => {
  it("scans the real registry, every table with a grant subject (non-vacuity)", () => {
    expect(tables().length).toBeGreaterThanOrEqual(30);
    expect(tables().every((t) => GRANT_READ_SPECS.has(t))).toBe(true);
  });

  it("every scoped table narrows under a person grant", () => {
    const open = tables()
      .filter(
        (t) =>
          runWithPersonGrant(PERSON, FIELD, () =>
            grantReadPredicate(t, PERSON)
          ) === undefined
      )
      .map(name)
      .sort();
    expect(open, "A scoped read the person's role does not narrow").toEqual([]);
  });

  it("an unlimited `*` key never lifts the person's role (key AND person)", () => {
    const lifted = tables()
      .filter(
        (t) =>
          runWithGrant(grantOfScope({ permissions: ["*"] }), () =>
            runWithPersonGrant(PERSON, FIELD, () =>
              grantReadPredicate(t, PERSON)
            )
          ) === undefined
      )
      .map(name)
      .sort();
    expect(lifted).toEqual([]);
  });

  it("only system roles (no person grant): no clause on any table", () => {
    const narrowed = tables()
      .filter(
        (t) =>
          runWithPersonGrant(PERSON, null, () =>
            grantReadPredicate(t, PERSON)
          ) !== undefined
      )
      .map(name);
    expect(narrowed).toEqual([]);
  });
});

/** Direct uses of the key grant's clause, each a write check (by file). */
const KEY_CLAUSE_WRITE_CHECKS: Record<string, string> = {
  "utils/reach-field-grant.ts":
    "where a KEY may write a reach field of a pod-wide record: a write check",
  "utils/role-write-grant.ts":
    "where a KEY may write a role: a write check (the person's writes: step 4)",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory())
      return entry === "node_modules" ? [] : sourceFiles(path);
    return /\.ts$/.test(entry) && !/\.test\.ts$/.test(entry) ? [path] : [];
  });
}

describe("no read skips the person grant through the key's clause", () => {
  const root = join(__dirname, "..");
  const users = sourceFiles(root)
    .filter((f) => readFileSync(f, "utf8").includes("keyGrantReadClause("))
    .map((f) => relative(root, f))
    .filter((f) => f !== "access/grant-read.ts")
    .sort();

  it("finds the known write checks (non-vacuity)", () => {
    expect(users.length).toBeGreaterThan(0);
  });

  it("every direct use is a write check listed with its reason", () => {
    expect(users).toEqual(Object.keys(KEY_CLAUSE_WRITE_CHECKS).sort());
  });
});

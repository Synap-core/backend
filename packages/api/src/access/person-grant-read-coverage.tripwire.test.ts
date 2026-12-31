/**
 * TRIPWIRE — a person's team role narrows EVERY scoped read (0597, step 3).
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
import { expectNoneFound, offBy } from "../__tests__/scan-count.js";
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
import {
  NO_SPACE_ID,
  QUALIFIED_GRANT_SUBJECTS,
} from "@synap/governance-policy/grants";
import "./index.js"; // populates the registry
import { registeredTables } from "./visibility.js";
import { GRANT_READ_SPECS, grantReadPredicate } from "./grant-read.js";

const name = (t: object) => getTableConfig(t as PgTable).name;
const SPACE = "11111111-1111-4111-8111-111111111111";
const PERSON = "coverage-person";

/**
 * A role narrows reads only along what it NAMES (as it does writes): this one
 * names every subject the registry reads, engagements for the qualified one,
 * so each table has a clause to lose. What it does not name is pinned below.
 */
const NAMED = [
  ...new Set(
    [...GRANT_READ_SPECS.values()].map((s) =>
      (QUALIFIED_GRANT_SUBJECTS as readonly string[]).includes(s.subject)
        ? `${s.subject}.engagement.read`
        : `${s.subject}.read`
    )
  ),
];

/** A Field worker: engagements in one space, the same at the pod. */
const FIELD: PersonGrant = {
  personId: PERSON,
  grant: {
    scopes: [
      { permissions: NAMED, workspaceIds: [SPACE] },
      { permissions: NAMED, workspaceIds: [NO_SPACE_ID] },
    ],
    clientId: null,
  },
  podPermissions: NAMED,
};

/** A role the pod admin UI makes: it names records only. */
const RECORDS_ONLY: PersonGrant = {
  personId: PERSON,
  grant: {
    scopes: [
      { permissions: ["entity.engagement.read"], workspaceIds: [SPACE] },
    ],
    clientId: null,
  },
  podPermissions: ["entity.engagement.read"],
};
/** The same role in one space, a default role everywhere else (`personGrantOf`). */
const RECORDS_IN_ONE_SPACE: PersonGrant = {
  personId: PERSON,
  grant: {
    scopes: [
      { permissions: ["*"], workspaceIds: [NO_SPACE_ID] },
      ...RECORDS_ONLY.grant.scopes!,
    ],
    clientId: null,
  },
  podPermissions: ["*"],
};

const tables = () => registeredTables();
/**
 * The tables a person's role can NARROW: those with a place column. A table
 * with none (preferences, personalities…) reads by the pod seat's permissions
 * alone, so a role that names it restricts nothing there.
 */
const placed = () =>
  tables().filter((t) => GRANT_READ_SPECS.get(t)!.workspaceColumn);

describe("person grant read coverage", () => {
  it("scans the real registry, every table with a grant subject (non-vacuity)", () => {
    expect(tables().length).toBeGreaterThanOrEqual(30);
    expect(tables().every((t) => GRANT_READ_SPECS.has(t))).toBe(true);
  });

  it("every scoped table narrows under a person grant", () => {
    const open = placed()
      .filter(
        (t) =>
          runWithPersonGrant(PERSON, FIELD, () =>
            grantReadPredicate(t, PERSON)
          ) === undefined
      )
      .map(name)
      .sort();
    expectNoneFound(open, "scoped tables answer as if no role narrowed them");
  });

  it("an unlimited `*` key never lifts the person's role (key AND person)", () => {
    const lifted = placed()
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
    expectNoneFound(lifted, "scoped tables follow the key alone");
  });

  it.each([
    ["everywhere", RECORDS_ONLY],
    ["in one space, a default role elsewhere", RECORDS_IN_ONE_SPACE],
  ])(
    "a role that names records only adds no clause to a table of another subject (%s)",
    (_where, person) => {
      const narrowed = tables()
        .filter(
          (t) =>
            GRANT_READ_SPECS.get(t)!.subject !== "entity" &&
            runWithPersonGrant(PERSON, person, () =>
              grantReadPredicate(t, PERSON)
            ) !== undefined
        )
        .map(name)
        .sort();
      // The record-following reads keep their own clause: a record's events,
      // and a record's body document, read as the record does.
      const follow = ["documents", "events"];
      expect(follow.every((t) => narrowed.includes(t))).toBe(true);
      expectNoneFound(
        narrowed.filter((t) => !follow.includes(t)),
        "other tables carry a clause"
      );
    }
  );

  it("only system roles (no person grant): no clause on any table", () => {
    const narrowed = tables()
      .filter(
        (t) =>
          runWithPersonGrant(PERSON, null, () =>
            grantReadPredicate(t, PERSON)
          ) !== undefined
      )
      .map(name);
    expectNoneFound(narrowed, "tables carry a clause");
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
    expectNoneFound(
      offBy(users, Object.keys(KEY_CLAUSE_WRITE_CHECKS)),
      "direct use(s) not listed as a write check, or listed and gone"
    );
  });
});

/**
 * WHO ENTERS the person grant: every place that enters a KEY's grant for a
 * person (`runWithGrant(`) enters the person's too, in the same file, or is
 * listed here with the door that does it for them. File granularity.
 */
const ENTERED_ELSEWHERE: Record<string, string> = {
  "routers/hub-protocol/_middleware/auth.ts":
    "Hub REST: `personGrantHubMiddleware` is mounted right after it (asserted below)",
  "access/key-identity.ts":
    "names the key doors' `runWithGrant(grant, …)` in a comment; enters nothing",
};
const ENTRIES =
  /runWithPersonGrantOf\(|runForPerson\(|runPersonGrantIfServed\(/;

describe("every key-grant entry also enters the person grant", () => {
  const root = join(__dirname, "..");
  const entering = sourceFiles(root)
    .filter((f) => /runWithGrant\(/.test(readFileSync(f, "utf8")))
    .map((f) => relative(root, f))
    .filter((f) => f !== "access/person-grant.ts")
    .sort();

  it("finds the entries (non-vacuity)", () => {
    expect(entering.length).toBeGreaterThanOrEqual(5);
    // The runs that act for a person outside a request use `runForPerson`.
    const runs = sourceFiles(root).filter((f) =>
      /runForPerson\(/.test(readFileSync(f, "utf8"))
    );
    expect(runs.length).toBeGreaterThanOrEqual(6);
  });

  it("each enters the person's grant too, or is listed with its door", () => {
    const missing = entering.filter(
      (f) =>
        !ENTRIES.test(readFileSync(join(root, f), "utf8")) &&
        !(f in ENTERED_ELSEWHERE)
    );
    expectNoneFound(
      missing,
      "entries to move to runForPerson (access/person-grant.ts)"
    );
  });

  it("Hub REST mounts the person grant right after auth", () => {
    const hub = readFileSync(
      join(root, "routers/hub-protocol-rest.ts"),
      "utf8"
    );
    const auth = hub.indexOf('app.use("/*", hubAuthMiddleware);');
    const person = hub.indexOf('app.use("/*", personGrantHubMiddleware');
    expect(auth).toBeGreaterThan(0);
    expect(person).toBeGreaterThan(auth);
    // No route is registered between them (it would run without it).
    expect(hub.slice(auth, person)).not.toMatch(/\nregister\w+Routes\(app\)/);
  });

  it("Hub REST names the person an override key acts for before it enters the grant", () => {
    const hub = readFileSync(
      join(root, "routers/hub-protocol-rest.ts"),
      "utf8"
    );
    const auth = hub.indexOf('app.use("/*", hubAuthMiddleware);');
    const naming = hub.indexOf('app.use("/*", actingPersonMiddleware');
    const person = hub.indexOf('app.use("/*", personGrantHubMiddleware');
    // A key naming somebody reads under THEIR roles: the naming step runs
    // after auth and before the entry that reads it.
    expect(naming).toBeGreaterThan(auth);
    expect(naming).toBeLessThan(person);
    expect(
      readFileSync(join(root, "access/person-grant.ts"), "utf8")
    ).toContain('c.get("actingPersonId")');
  });

  it("an automation run (jobs) and its dry run read under their owner's team roles", () => {
    const jobs = join(root, "..", "..", "jobs", "src", "workers");
    const executor = readFileSync(join(jobs, "automation-executor.ts"), "utf8");
    expect(executor).toMatch(
      /runInsideAutomationRun\(\(\) =>[\s\S]{0,200}withPersonGrantOf\(db, automation\.createdBy/
    );
    // The dry run previews as that same owner, not as its caller.
    expect(executor).toMatch(
      /export async function previewAutomationRun[\s\S]*?withPersonGrantOf\(db, input\.automation\.createdBy, \(\) =>\s*executeAutomationFlow/
    );
    const query = readFileSync(join(jobs, "steps", "query.ts"), "utf8");
    expect(query).toContain("grantReadClauseFor(entities.id, ownerId)");
  });
});

/**
 * EVERY automation step that reads records reads under its owner's team
 * roles. The steps are DERIVED from the executor's switch (`case "<type>": {`
 * at the node switch), never hand-listed: a new step type is red here until
 * it is classified. A reading step names the functions that read, and each
 * must AND `grantReadClauseFor`; any other step says why it reads no record.
 */
const READING_STEPS: Record<string, Array<[file: string, fn: string]>> = {
  query: [
    ["steps/query.ts", "executeQueryStep"],
    ["steps/query.ts", "countNotListed"],
  ],
  // The record's read is the run's one rule, which ANDs the owner's clause.
  entity_read: [["entity-query-scope.ts", "runReadWhere"]],
  related_entities: [["steps/entity-lookup.ts", "executeRelatedEntitiesStep"]],
  messages_query: [
    ["steps/messages-query.ts", "gatherLinkedDocuments"],
    ["steps/messages-query.ts", "executeMessagesQueryStep"],
  ],
  runs_query: [["steps/ledger-query.ts", "executeRunsQueryStep"]],
  proposals_query: [["steps/ledger-query.ts", "executeProposalsQueryStep"]],
};
const NO_RECORD_READ: Record<string, string> = {
  command: "runs a door in-process, inside the run's person grant",
  skill: "runs a door in-process, inside the run's person grant",
  capability: "runs a door in-process, inside the run's person grant",
  playbook_run:
    "starts a playbook through its door, inside the run's person grant",
  sub_automation: "starts another run, which enters ITS owner's roles",
  claim: "a compare-and-set on automation_claims: no record is read",
  output: "writes; its reads of the target go through the governed door",
  fetch: "an outside HTTP call: no pod record",
  condition: "decides over earlier steps' outputs",
  guard: "decides over earlier steps' outputs",
  compute: "computes over earlier steps' outputs",
  select: "selects among earlier steps' outputs",
  switch: "branches over earlier steps' outputs",
  transform: "reshapes earlier steps' outputs",
  loop: "repeats its body's steps, each classified here",
  delay: "waits",
};

function functionBody(src: string, fn: string): string {
  const start = src.search(new RegExp(`(export )?async function ${fn}\\b`));
  if (start < 0) return "";
  const rest = src.slice(start + 1);
  const next = rest.search(/\n(export )?(async )?function /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe("every automation step that reads records reads under its owner's roles", () => {
  const workers = join(__dirname, "..", "..", "..", "jobs", "src", "workers");
  const executor = readFileSync(
    join(workers, "automation-executor.ts"),
    "utf8"
  );
  const types = [
    ...new Set(
      [...executor.matchAll(/^ {12}case "([a-z_]+)": \{/gm)].map((m) => m[1]!)
    ),
  ].sort();

  it("reads the executor's node switch (non-vacuity)", () => {
    expect(types.length).toBeGreaterThanOrEqual(20);
    expect(types).toEqual(expect.arrayContaining(Object.keys(READING_STEPS)));
  });

  it("every step type is classified", () => {
    const unclassified = types.filter(
      (t) => !(t in READING_STEPS) && !(t in NO_RECORD_READ)
    );
    expectNoneFound(unclassified, "step types to classify");
  });

  it("entity_read reads the record through that one rule", () => {
    const lookup = readFileSync(
      join(workers, "steps", "entity-lookup.ts"),
      "utf8"
    );
    expect(functionBody(lookup, "executeEntityReadStep")).toContain(
      "runReadWhere("
    );
  });

  it("each reading function ANDs the owner's grant clause", () => {
    const missing = Object.entries(READING_STEPS).flatMap(([type, fns]) =>
      fns
        .filter(
          ([file, fn]) =>
            !functionBody(
              readFileSync(join(workers, file), "utf8"),
              fn
            ).includes("grantReadClauseFor(")
        )
        .map(([file, fn]) => `${type}: ${file} ${fn}`)
    );
    expectNoneFound(missing, "reading functions to give the owner's clause");
  });
});

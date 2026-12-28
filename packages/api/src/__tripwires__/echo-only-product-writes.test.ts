import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { perFile, scanDisk, type Matcher } from "./ratchet-base.js";
import { isSourcePath, REPO } from "./source-scope.js";
import {
  echoingMethodsOf,
  echoOnlyWrites,
  readEchoingRepos,
} from "./_lib/echo-only-writes.js";

/**
 * TRIPWIRE: a product write that only ECHOES is refused.
 *
 * A repository's `create` / `update` / `delete` appends an echo
 * (`emitCompleted`): it drives realtime, SSE and peer sync, and reaches no
 * reactor. The fact a person's automations, webhooks and search hear is OWED
 * (`oweEvent`, in the write's transaction). A door that calls an echoing
 * method and owes nothing in its function saved a row nobody was told about
 * (27 such doors were found on 2026-12; the catalog promised their type fans
 * out).
 *
 * The derived set of such calls, per file, must EQUAL `NAMED` (the shape of
 * `hand-wired-reactors-ratchet.test.ts`):
 *  - a NEW echo-only write fails until it owes its fact (the fix), or is named
 *    here with the reason nobody needs to hear it;
 *  - an entry whose count no longer matches fails, so a fixed door LEAVES the
 *    list and the list never vouches for code that is gone, and a second
 *    echo-only write added inside a named file is seen too.
 *
 * How it reads: `_lib/echo-only-writes.ts` (a TypeScript AST walk over the
 * non-test source, with the ratchet helpers' own walk, `scanDisk`). WHAT IT
 * DOES NOT SEE is stated there: a repository reached through an injected or
 * aliased name, an echoing class outside `packages/database/src/repositories`,
 * and which write of several in one function an owe belongs to (one owe
 * excuses every site of its outermost function).
 */

const REPOSITORIES = join(REPO, "packages/database/src/repositories");
const REPOS = readEchoingRepos(REPOSITORIES);

const matcher: Matcher = {
  // The repositories themselves call their own methods.
  scannedPath: (p) =>
    isSourcePath(p) && !p.startsWith("packages/database/src/repositories/"),
  countForms: (code) => {
    const n = echoOnlyWrites(code, REPOS);
    return n > 0 ? { echoOnly: n } : {};
  },
  prefilter: ["Repository"],
};

/** Why a write that echoes and owes nothing may stay. */
const NAMED: Record<string, { count: number; why: string }> = {};

describe("every echo-only product write is named, with its reason", () => {
  it("reads the echoing methods and the call sites, and says so on a sample", () => {
    const repoSource = `
      export class RelationRepository extends BaseRepository {
        async create(d) { await this.emitCompleted("create", d); return d; }
        async rotate(d) { return this.create(d); }
        async read(id) { return id; }
      }
      export class WorkspaceRepository extends BaseRepository {
        async update(d) { await this.emitWorkspaceCompleted("update", d); }
      }
      export class ProjectMemberRepository {
        async add(d) { await this.eventRepo.append({}); }
      }`;
    const repos = echoingMethodsOf(repoSource);
    expect(
      Object.fromEntries(
        Object.entries(repos).map(([k, v]) => [k, [...v].sort()])
      )
    ).toEqual({
      RelationRepository: ["create", "rotate"],
      WorkspaceRepository: ["update"],
      ProjectMemberRepository: ["add"],
    });
    const sample = `
      async function bare(db) {
        const repo = new RelationRepository(db, events);
        await repo.create(x);
        await new ProjectMemberRepository(db, events).add(y);
        await repo.read(1);
      }
      async function owes(db) {
        await new RelationRepository(db, events).create(x);
        await oweEvent(tx, f);
      }
      async function receipts(db, fact) {
        await new RelationRepository(db, events).create(x, u, fact);
      }
      async function nested(db) {
        await db.transaction(async (tx) => {
          await new WorkspaceRepository(tx, e).update(z);
        });
        await oweEvent(db, f);
      }
      function typed(repo: Pick<RelationRepository, "create">) {
        return repo.create(x);
      }
      // new RelationRepository(db).create(x)
    `;
    expect(echoOnlyWrites(sample, repos)).toBe(3);
  });

  it("derives the repositories it guards", () => {
    for (const [cls, method] of [
      ["RelationRepository", "create"],
      ["RelationRepository", "delete"],
      ["ProjectMemberRepository", "add"],
      ["ApiKeyRepository", "create"],
      ["ViewRepository", "update"],
      ["WorkspaceRepository", "update"],
      ["EntityRepository", "update"],
    ] as const) {
      expect(REPOS[cls]?.has(method), `${cls}.${method}`).toBe(true);
    }
  });

  it("every entry names a count and a reason", () => {
    for (const [file, e] of Object.entries(NAMED)) {
      expect(e.count, file).toBeGreaterThan(0);
      expect(e.why.trim().length, file).toBeGreaterThan(10);
    }
  });

  it("the list is exact: nothing unknown, nothing stale", () => {
    const found = scanDisk(REPO, matcher);
    expect(found.visited).toBeGreaterThan(1000);
    const actual = Object.fromEntries(perFile(found.counts));
    const named = Object.fromEntries(
      Object.entries(NAMED).map(([f, e]) => [f, e.count])
    );
    const unknown = Object.entries(actual)
      .filter(([f, n]) => named[f] !== n)
      .map(([f, n]) => `${f}: ${n} (named: ${named[f] ?? "not named"})`);
    const stale = Object.keys(named)
      .filter((f) => actual[f] === undefined)
      .map((f) => `${f}: named ${named[f]}, none found`);
    expect(
      [...unknown, ...stale],
      'A write that saves a row and only echoes reaches no automation, webhook or search. Owe its fact in the write\'s transaction (oweEvent, delivery: "full"; see packages/api/src/services/entities/entity-fact.ts and links/relation-fact.ts) and let the echo share its id; or name the file in NAMED with the reason no one needs to hear it. A fixed file leaves NAMED.'
    ).toEqual([]);
  });
});

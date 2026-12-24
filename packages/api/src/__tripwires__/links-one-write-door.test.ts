import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE (a RATCHET) — `links` has ONE write door.
 *
 * THE door is `services/links/links-service.ts` (plan "Links keep their
 * history" W2 L2; decision 0180ee35: a link is never deleted to express a
 * change of state). Its `insertLinks` / `releaseLinks` / `deleteLinks` owe the
 * fact in the write's own transaction, and only it releases a link (keeps the
 * row with who, when and why) instead of deleting it. A writer beside it
 * writes a link no reaction, Wait or timeline can rely on.
 *
 * WHY A RATCHET, NOT A HARD BAN: 92 backend files read `links`, and each link
 * type's writers and readers convert together, one PR per type (L5–L8). So
 * today's other writers stand as an EXACT allowance, per file, in four
 * kinds:
 *
 *   1. RAW WRITES: a Drizzle `.insert|update|delete(links)` or a raw SQL
 *      `INSERT INTO / UPDATE / DELETE FROM links` outside the door;
 *   2. LEGACY CALLS: the door's older entry points that write with no actor
 *      and owe no event (`createLink`, `createLinks`, `deleteLink`);
 *   3. CHANGE DELETES: a `deleteLinks` with reason `expresses_change`, the
 *      anti-pattern named so it can be counted;
 *   4. DOOR DELETES: every `deleteLinks(` call, whatever its reason. The
 *      reason is a value the scan cannot judge (a dropped blocker deleted as
 *      a "mistake", a reason held in a variable): a NEW delete through the
 *      door turns this red too, so each one is looked at.
 *
 * The allowance is compared EXACTLY. A new writer turns it red; so does a
 * writer moved into the door: LOWER its number in the same PR (or drop the
 * file), with a dated line below. Never raise one: route the write through
 * the door instead.
 *
 * Derived, never hand-listed: every `.ts` under `packages/<pkg>/src` and
 * `packages/<pkg>/scripts` is read, tests excluded, so a new file joins the
 * scan by existing.
 *
 * What this does NOT see, measured: a `links` table imported under another
 * name, reached as `schema.links` (`.delete(schema.links)`), passed through a
 * variable or through a dynamic import's alias, SQL assembled from fragments,
 * a write on a line after a `//` that is not a comment (the stripper is a
 * regex), whether a door delete's REASON is honest (kind 4 only counts the
 * calls), and the apps (`apps/*`, UI, no table access). Granularity is the
 * file: two writes in one file trade freely between kinds of the same count.
 *
 * Ledger:
 * - 14 Dec 2026 (L2): set. The 4 callers of the old `recordLinkMutation`
 *   (dependency-links, project-workspace, attach, revert-creations through
 *   safe-revert) write through the door; what they still write raw is below.
 *   Raw deletes that EXPRESS A CHANGE (each becomes a release in its link
 *   type's PR, L5–L8), marked "CHANGE" on their allowance line.
 * - L-β (L7a/L7b/L8): `assigned_to` (assign, run choice), `dispatched_via`
 *   (agent rebind), `feeds` (a re-declared provider) and `activates` (a rule
 *   that stops owning an automation) are RELEASED through the door; the
 *   undo of a failed goal birth (reason `undo`) and a conversion's revert
 *   (reason `revert`) delete through it. RAW 30 -> 24 files, LEGACY 23 -> 20,
 *   DOOR DELETES 4 -> 6 (the two honest deletes above, each looked at).
 * - 22 Dec 2026 (projects inside projects): DOOR DELETES 6 -> 7, a deleted
 *   project's links to its parent and sub-projects (reason `purge`: the thing
 *   itself is going).
 */
const PACKAGES = join(__dirname, "..", "..", "..");
const DOOR = "api/src/services/links/links-service.ts";

/** Raw writes outside the door, per file (relative to `packages/`). */
const RAW_WRITE_ALLOWANCE: Record<string, number> = {
  "api/src/routers/capability-containers.ts": 2,
  "api/src/routers/capture.ts": 1,
  "api/src/routers/entities/create.ts": 1,
  "api/src/routers/focus-sessions.ts": 1, // CHANGE :1236 (spawned_from unparenting, L7c)
  "api/src/routers/playbooks.ts": 1, // CHANGE :1074 (automation member_of playbook, L8)
  "api/src/routers/proposals/apply-approval.ts": 1,
  "api/src/routers/proposals/executors/entity.ts": 1,
  "api/src/services/capabilities/addon.ts": 1,
  "api/src/services/capabilities/capability-shadows.ts": 1,
  "api/src/services/capabilities/uninstall-capability.ts": 1,
  "api/src/services/focus-sessions/session-targets.ts": 1,
  "api/src/services/focus-sessions/start-orchestrator.ts": 1,
  "api/src/services/links/dependency-links.ts": 2,
  "api/src/services/proposals/stamp-materialized.ts": 1,
  "api/src/services/surfaces/attach.ts": 2,
  "api/src/utils/project-workspace.ts": 1,
  "database/scripts/repair-duplicate-config-rows.ts": 3,
  "database/src/conversions/engine.ts": 8,
  "database/src/repositories/workspace-repository.ts": 1,
  "database/src/scripts/backfill-default-sources-edges.ts": 1,
  "database/src/services/entity-merge-service.ts": 5,
  "database/src/utils/session-spawn.ts": 1,
  "database/src/utils/worker-target-result.ts": 2,
  "jobs/src/workers/materializer.ts": 2,
};

/** Calls of the actor-less entry points, per file. */
const LEGACY_CALL_ALLOWANCE: Record<string, number> = {
  "api/src/routers/focus-sessions.ts": 1,
  "api/src/routers/hub-protocol/rest/focus-sessions.ts": 1,
  "api/src/routers/hub-protocol/rest/links.ts": 1,
  "api/src/routers/playbooks.ts": 1,
  "api/src/routers/skills.ts": 2,
  "api/src/services/channels/channel-origin.ts": 1,
  "api/src/services/decisions/file-answer-decision.ts": 1,
  "api/src/services/focus-sessions/follow-playbook.ts": 1,
  "api/src/services/focus-sessions/session-inputs.ts": 1,
  "api/src/services/focus-sessions/session-targets.ts": 1,
  "api/src/services/focus-sessions/spawn-project.ts": 1,
  "api/src/services/loops/create-from-definition.ts": 2,
  "api/src/services/package-apply-post-workspace.ts": 1,
  "api/src/services/playbooks/playbook-lifecycle.ts": 2,
  "api/src/services/rules/index.ts": 1,
  "api/src/services/runs/apply-run-capture.ts": 2,
  "api/src/services/tracks/goal-source-entity.ts": 1,
  "api/src/services/tracks/tracks-service.ts": 2,
  "api/src/utils/project-subject.ts": 4,
  "api/src/utils/project-workspace.ts": 1,
};

/** Deletes that still express a change (`expresses_change`), per file. */
const CHANGE_DELETE_ALLOWANCE: Record<string, number> = {
  "api/src/services/links/dependency-links.ts": 1,
  "api/src/services/surfaces/attach.ts": 1,
  "api/src/utils/project-workspace.ts": 2,
};

/** `deleteLinks(` calls outside the door, per file (any reason). */
const DOOR_DELETE_ALLOWANCE: Record<string, number> = {
  "api/src/services/links/dependency-links.ts": 1,
  "api/src/services/focus-sessions/session-conversion.ts": 1, // revert: promoted_to
  "api/src/services/projects/project-parent.ts": 1, // purge: a deleted project's parent links
  "api/src/services/reversibility/safe-revert.ts": 2,
  "api/src/services/surfaces/attach.ts": 1,
  "api/src/services/tracks/tracks-service.ts": 1, // undo: a failed goal birth
  "api/src/utils/project-workspace.ts": 2,
};

/** Block comments, then `//` comments that do not follow `:` (a URL) or a quote. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

const DRIZZLE_WRITE = /\.(?:insert|update|delete)\(\s*links\s*\)/g;
const SQL_WRITE =
  /\b(?:insert\s+into|update|delete\s+from)\s+"?links"?(?=[\s(;`]|$)/gim;
const LEGACY_CALL = /(?<![\w.])(?:createLinks?|deleteLink)\(/g;
const CHANGE_DELETE = /["']expresses_change["']/g;
const DOOR_DELETE = /(?<![\w.])deleteLinks\(/g;

const count = (re: RegExp, src: string) => [...src.matchAll(re)].length;

function countsIn(src: string): {
  writes: number;
  legacy: number;
  change: number;
  doorDeletes: number;
} {
  const code = stripComments(src);
  return {
    writes: count(DRIZZLE_WRITE, code) + count(SQL_WRITE, code),
    legacy: count(LEGACY_CALL, code),
    change: count(CHANGE_DELETE, code),
    doorDeletes: count(DOOR_DELETE, code),
  };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (
      name === "node_modules" ||
      name === "dist" ||
      name === "__tests__" ||
      name === "__tripwires__" ||
      name === "migrations"
    )
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".test.ts") &&
      !name.endsWith(".d.ts")
    )
      out.push(p);
  }
  return out;
}

function scan() {
  const writes: Record<string, number> = {};
  const legacy: Record<string, number> = {};
  const change: Record<string, number> = {};
  const doorDeletes: Record<string, number> = {};
  let scanned = 0;
  let doorSrc = "";
  for (const pkg of readdirSync(PACKAGES)) {
    for (const sub of ["src", "scripts"]) {
      const dir = join(PACKAGES, pkg, sub);
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      for (const file of walk(dir)) {
        scanned++;
        const rel = relative(PACKAGES, file).replace(/\\/g, "/");
        const src = readFileSync(file, "utf8");
        if (rel === DOOR) {
          doorSrc = src;
          continue;
        }
        const c = countsIn(src);
        if (c.writes) writes[rel] = c.writes;
        if (c.legacy) legacy[rel] = c.legacy;
        if (c.change) change[rel] = c.change;
        if (c.doorDeletes) doorDeletes[rel] = c.doorDeletes;
      }
    }
  }
  return { writes, legacy, change, doorDeletes, scanned, doorSrc };
}

describe("tripwire: links has one write door (a ratchet)", () => {
  it("self-check: the patterns see each kind, and skip comments and URLs", () => {
    expect(countsIn(`await tx.insert(links).values({})`).writes).toBe(1);
    expect(countsIn(`db.delete( links ).where(x)`).writes).toBe(1);
    expect(countsIn("sql`UPDATE links SET from_id = ${a}`").writes).toBe(1);
    expect(countsIn(`INSERT INTO "links" (from_type)`).writes).toBe(1);
    expect(countsIn(`DELETE FROM links\n WHERE id = $1`).writes).toBe(1);
    expect(countsIn(`await createLinks([edge]);`).legacy).toBe(1);
    expect(countsIn(`await deleteLink(id);`).legacy).toBe(1);
    expect(countsIn(`await insertLinks(tx, [], a);`).legacy).toBe(0);
    expect(countsIn(`await deleteLinks(tx, s, o);`).legacy).toBe(0);
    expect(countsIn(`{ reason: "expresses_change" }`).change).toBe(1);
    expect(
      countsIn(`await deleteLinks(tx, s, { reason: why });`).doorDeletes
    ).toBe(1);
    expect(countsIn(`export async function deleteLinks(`).doorDeletes).toBe(1);
    expect(countsIn(`await deleteLink(id);`).doorDeletes).toBe(0);
    expect(countsIn(`// db.insert(links)\n/* DELETE FROM links */`)).toEqual({
      writes: 0,
      legacy: 0,
      change: 0,
      doorDeletes: 0,
    });
    expect(
      countsIn(`const u = "https://x.dev"; db.delete(links).where(w);`).writes
    ).toBe(1);
    expect(countsIn(`.insert(linksArchive)`).writes).toBe(0);
  });

  it("the scan reads the codebase, and the door itself writes, owes and releases", () => {
    const { scanned, doorSrc } = scan();
    expect(scanned).toBeGreaterThan(2000);
    // The door is where the writes went: a rename that left it unseen
    // would let every writer elsewhere look like progress.
    expect(countsIn(doorSrc).writes).toBeGreaterThanOrEqual(3);
    expect(doorSrc).toMatch(/export async function insertLinks\(/);
    expect(doorSrc).toMatch(/export async function releaseLinks\(/);
    expect(doorSrc).toMatch(/export async function deleteLinks\(/);
    expect(doorSrc).toMatch(/\boweEvent\(/);
    expect(doorSrc).toMatch(/eq\(links\.state, "active"\)/);
  });

  it("raw writes outside the door match the allowance exactly", () => {
    expect(
      scan().writes,
      "a links write outside links-service.ts: route it through insertLinks / releaseLinks / deleteLinks; or you moved one into the door: lower RAW_WRITE_ALLOWANCE"
    ).toEqual(RAW_WRITE_ALLOWANCE);
  });

  it("calls of the actor-less entry points match the allowance exactly", () => {
    expect(
      scan().legacy,
      "createLink / createLinks / deleteLink write with no actor and owe no event: use insertLinks / deleteLinks; or lower LEGACY_CALL_ALLOWANCE"
    ).toEqual(LEGACY_CALL_ALLOWANCE);
  });

  it("deletes that still express a change match the allowance exactly", () => {
    expect(
      scan().change,
      "a delete with reason expresses_change: release the link (releaseLinks) instead; or lower CHANGE_DELETE_ALLOWANCE"
    ).toEqual(CHANGE_DELETE_ALLOWANCE);
  });

  it("deletes through the door match the allowance exactly (whatever their reason)", () => {
    expect(
      scan().doorDeletes,
      "a new deleteLinks( call: is it a mistake, an undo, a revert, a merge, an uninstall or a purge, or does it say a link stopped holding (release it)? Then set DOOR_DELETE_ALLOWANCE"
    ).toEqual(DOOR_DELETE_ALLOWANCE);
  });
});

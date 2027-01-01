/**
 * `synap_list_proposals` omitted proposals authored by the caller's OWN agents.
 *
 * Measured live before the fix: 4 of 6 pending rows returned. The 2 hidden rows
 * were authored by an agent-user whose `users.createdByUserId` IS the calling
 * human — but they carry the AGENT's id in `proposals.createdBy` (the column is
 * overloaded: "userId or agentUserId that authored this proposal"), so a bare
 * `eq(proposals.createdBy, caller)` dropped them.
 *
 * The floor is now "me OR an agent I created", in THREE branches: `createdBy`
 * = me, `agentUserId` IN my lineage, and `createdBy` IN my lineage. The third
 * is not needed by any row on the pod today — it exists because the column's
 * documented contract permits an agent id in `createdBy` with `agentUserId`
 * NULL. What must stay true, and is asserted here:
 *
 *  1. the author floor carries ALL THREE branches;
 *  2. EVERY lineage branch resolves through the same subquery, floored on
 *     `users.created_by_user_id = caller` AND `users.user_type = 'agent'` — it
 *     can never admit ANOTHER human's agents, and it carries no
 *     workspace-membership term (that lens would show a teammate's unreviewed
 *     queue — `utils/pending-capture-dedup.ts`);
 *  3. the session-pack branch is unchanged (floors on `focusSessions.userId`);
 *  4. orient's `pendingReview` aggregate floors over the SAME population, so
 *     `count` and `oldestDays` are never computed over different sets.
 *
 * What is deliberately NOT asserted: any live pending COUNT, and any agreement
 * between this queue, orient, and `synap_diagnose type:"proposal"`. Diagnose is
 * workspace-floored (`services/diagnose/global.ts`); after this fix all three
 * happen to read the same number on a single-user pod, through two different
 * predicates. Pinning that coincidence would be a green-on-a-coincidence test
 * that goes red — correctly — the day a second human joins. Shape only.
 *
 * Why predicate-level: there is no local Postgres in this environment. Compiling
 * the WHERE is the technique the access/tripwire suites already use
 * (`access/two-user-floor.test.ts`) and it proves the floor structurally — the
 * bound owner id IS the caller's own, never the other user's. The wiring half
 * (which code path composes it) is asserted against the source.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { eq, or, type SQL } from "drizzle-orm";
import { proposals } from "@synap/database/schema";
import { ownAgentUserFilter } from "../agent-identity-service.js";
import { stripComments } from "../../../../../scripts/strip-comments.mjs";

const dialect = new PgDialect();
const compile = (sql: SQL) => dialect.sqlToQuery(sql);

const here = dirname(fileURLToPath(import.meta.url));
const servicePath = join(here, "proposals-service.ts");
const discoverPath = join(here, "../discover/discover.ts");
const pendingReviewPath = join(here, "../discover/pending-review.ts");

// Two distinct humans on the same pod.
const ME = "user-me";
const TEAMMATE = "user-teammate";

/** The floor exactly as `listCreatedProposals` composes it. */
const authorFloor = (userId: string) =>
  or(
    eq(proposals.createdBy, userId),
    ownAgentUserFilter(proposals.agentUserId, userId),
    ownAgentUserFilter(proposals.createdBy, userId)
  )!;

describe("proposal author floor = me OR an agent I created", () => {
  it("admits rows by createdBy, by agentUserId lineage, AND by createdBy lineage", () => {
    const { sql } = compile(authorFloor(ME));
    expect(sql).toContain('"created_by"');
    expect(sql).toContain('"agent_user_id"');
    // Each lineage branch is a semi-join over users, not an N+1 per-row gate.
    expect(sql).toMatch(/agent_user_id"?\s+in\s+\(select/i);
    expect(sql).toMatch(/created_by"?\s+in\s+\(select/i);
    // Exactly two lineage subqueries — agentUserId AND the createdBy overload.
    expect(sql.match(/in\s+\(select/gi)).toHaveLength(2);
  });

  it("floors EVERY lineage subquery on created_by_user_id = caller and user_type = agent", () => {
    const { sql, params } = compile(authorFloor(ME));
    // Both lineage subqueries carry both halves of the floor — the third branch
    // widens the COLUMN it reads, never the SET it reads from.
    expect(sql.match(/"created_by_user_id"/g)).toHaveLength(2);
    expect(sql.match(/"user_type"/g)).toHaveLength(2);
    expect(params.filter((p) => p === "agent")).toHaveLength(2);
    // The ONLY user id bound anywhere in the predicate is the caller's.
    expect(params).toContain(ME);
    expect(params).not.toContain(TEAMMATE);
  });

  it("binds a different caller's id and nothing of mine (symmetry)", () => {
    const { params } = compile(authorFloor(TEAMMATE));
    expect(params).toContain(TEAMMATE);
    expect(params).not.toContain(ME);
  });

  it("carries no workspace term (this queue is the lineage lens, not the workspace lens)", () => {
    const { sql } = compile(authorFloor(ME));
    expect(sql).not.toContain("workspace_members");
    expect(sql).not.toContain("workspace_id");
  });

  it("has ONE definition of the lineage set (ownAgentUserFilter)", () => {
    const src = readFileSync(servicePath, "utf8");
    expect(src).toMatch(/ownAgentUserFilter\(proposals\.agentUserId/);
    // No re-derived copy of the users subquery in this file — the CALL, not a
    // prose mention of the column in a comment.
    expect(src).not.toMatch(/eq\(users\.createdByUserId/);
    expect(src).not.toMatch(/\.from\(users\)/);
  });
});

describe("listCreatedProposals wiring", () => {
  const src = readFileSync(servicePath, "utf8");

  it("composes all three branches on the non-session path", () => {
    expect(src).toMatch(/const authorFloor = or\(/);
    expect(src).toMatch(/eq\(proposals\.createdBy, params\.createdBy\)/);
    expect(src).toMatch(
      /ownAgentUserFilter\(proposals\.agentUserId, params\.createdBy\)/
    );
    expect(src).toMatch(
      /ownAgentUserFilter\(proposals\.createdBy, params\.createdBy\)/
    );
    // The floor first; then the one rule on whose a request is.
    expect(src).toMatch(/const conditions = \[\s*authorFloor,/);
    expect(src).toMatch(/personalRequestVisibleWhere\(params\.createdBy\)/);
  });

  it("leaves the session-pack branch floored on session OWNERSHIP", () => {
    const sessionIdx = src.indexOf("if (params.sessionId)");
    // Boundary is the author-floor COMMENT block, not the statement — the
    // comment names the helper, and the point is that the session branch's CODE
    // never touches it.
    const floorIdx = src.indexOf("// AUTHOR FLOOR");
    expect(sessionIdx).toBeGreaterThan(-1);
    expect(floorIdx).toBeGreaterThan(sessionIdx);
    const sessionBranch = src.slice(sessionIdx, floorIdx);
    expect(sessionBranch).toMatch(
      /eq\(focusSessions\.userId, params\.createdBy\)/
    );
    expect(sessionBranch).toMatch(
      /eq\(proposals\.sessionId, params\.sessionId\)/
    );
    // The lineage branch must NOT have leaked into the session pack.
    expect(sessionBranch).not.toMatch(/ownAgentUserFilter/);
  });
});

describe("orient pendingReview aggregate matches the list population", () => {
  it("counts over the same author floor (count and oldestDays agree)", () => {
    // The aggregate lives in pending-review.ts (shared with ask's queue answer);
    // orient reaches it through readPendingReviewState.
    expect(readFileSync(discoverPath, "utf8")).toMatch(
      /readPendingReviewState[\s\S]*from "\.\/pending-review\.js"/
    );
    const src = readFileSync(pendingReviewPath, "utf8");
    // The ONE "this proposal is mine" predicate, whose two lineage branches
    // are pinned where it is defined.
    expect(src).toMatch(/authoredByUser\(userId\)/);
    const helper = readFileSync(
      join(here, "../agent-identity-service.ts"),
      "utf8"
    );
    const body = helper.slice(
      helper.indexOf("export function authoredByUser(")
    );
    expect(body).toMatch(
      /ownAgentUserFilter\(proposals\.agentUserId, userId\)/
    );
    expect(body).toMatch(/ownAgentUserFilter\(proposals\.createdBy, userId\)/);
    // Both aggregates come from the SAME `.where(...)`, so widening one without
    // the other is structurally impossible here.
    expect(src).toMatch(/min\(\$\{proposals\.createdAt\}\)/);
  });
});

describe("the in-flight dedup scan shares the SAME author floor", () => {
  /*
   * The duplicate door's pending leg (`loadOwnPendingCreates`, FB1020 B2 —
   * formerly `findPendingSignalMatches`) flags a twin an agent is ABOUT to
   * file. It once floored on `createdBy = <human>` while `createdBy` is
   * overloaded, so an agent could not see ITS OWN in-flight duplicate — blind
   * to the majority row shape (measured: 4 of 6 pending) and to the team
   * pod's 32 duplicate clusters. It uses the ONE "this proposal is mine"
   * predicate, `authoredByUser`, which floors on `users.createdByUserId = me`.
   */
  const doorPath = join(here, "../duplicates/find-duplicate-candidates.ts");

  it("uses the shared author-floor helper, not a re-derived subquery", () => {
    const src = readFileSync(doorPath, "utf8");
    expect(src).toMatch(/authoredByUser\(userId\)/);
    // No re-derived copy of the users subquery: ONE definition of the set.
    expect(src).not.toMatch(/eq\(users\.createdByUserId/);
    expect(src).not.toMatch(/\.from\(users\)/);
  });

  it("carries NO workspace term — a workspace floor is what it rules out", () => {
    const src = readFileSync(doorPath, "utf8");
    // A membership term here would leak a teammate's unreviewed queue through
    // a duplicate hint.
    expect(src).not.toMatch(/workspaceMembers/);
    expect(src).not.toMatch(/userVisibleWhere/);
    expect(src).not.toMatch(/eq\(proposals\.workspaceId/);
  });

  it("still floors STRICTLY on pending — an approved row is already committed", () => {
    const src = readFileSync(doorPath, "utf8");
    expect(src).toMatch(/eq\(proposals\.status, ProposalStatus\.PENDING\)/);
  });
});

describe("EVERY author floor in the dedup/recall file uses the shared helper", () => {
  /*
   * THREE functions in `utils/pending-capture-dedup.ts` floor on proposal
   * authorship, and I fixed exactly ONE of them — the classic "fixed the list,
   * not the class". The one left broken was the RECALL lane
   * (`findPendingTextMatches`), which made it the amnesia the product exists to
   * prevent: an agent asking about work it had just proposed got "No
   * information found" while that row sat pending in the same queue. Verified
   * live against the pod.
   *
   * The third (`findPriorCaptureGraphProposal`) is named BY NAME in
   * `routers/capture.ts`'s attribution post-mortem as a consumer this column's
   * overload would break — so it was a documented, predicted miss.
   *
   * Assert the DENOMINATOR, not a list: count the narrow floors and require
   * zero. A test that named the three functions would go green the moment a
   * fourth appeared.
   */
  const dedupPath = join(here, "../../utils/pending-capture-dedup.ts");

  it("scans a real file with several author floors", () => {
    const src = readFileSync(dedupPath, "utf8");
    expect(src.length).toBeGreaterThan(2000);
    // Plural, not an exact count: one `authoredByUser` call per floor, comments
    // stripped (findPendingTextMatches, findPriorCaptureGraphProposal,
    // findPendingImportsOfSourceRoot, findRejectedConnectionSyncImport). The
    // floor of findPendingSignalMatches was deleted when the duplicate door
    // took its job (FB1020 B2); that door's floor is pinned by the describe
    // above.
    const code = stripComments(src, "ts");
    expect(
      (code.match(/authoredByUser\(/g) ?? []).length
    ).toBeGreaterThanOrEqual(4);
  });

  it("has ZERO bare `createdBy = caller` author floors left", () => {
    // strip comments so prose about the OLD floor never reads as code
    const src = stripComments(readFileSync(dedupPath, "utf8"), "ts");

    // A bare floor is one NOT immediately preceded by `or(` — inside an `or`
    // it is the first branch of the lineage predicate, which is correct.
    const bare = [
      ...src.matchAll(
        /([\s\S]{0,40})eq\(proposals\.createdBy, params\.userId\)/g
      ),
    ].filter((m) => !/or\(\s*$/.test(m[1])).length;

    expect(
      bare,
      "A bare `eq(proposals.createdBy, params.userId)` author floor remains. " +
        "`createdBy` is overloaded (userId OR agentUserId), so it cannot see " +
        "an agent's own rows — which is the amnesia bug. Use the lineage " +
        "predicate: or(createdBy = me, ownAgentUserFilter(agentUserId), " +
        "ownAgentUserFilter(createdBy))."
    ).toBe(0);
  });
});

describe("recall and dedup lanes have DIFFERENT type floors, on purpose", () => {
  /*
   * The duplicate door's pending leg KEEPS a type floor: it compares create
   * ops (`operations[]` of a graph, or an entity/playbook/project create), so
   * it reads only the row shapes it understands.
   *
   * `findPendingTextMatches` (recall) has NO type floor: it answers "is there
   * pending work bearing on this question?". Measured live, the graph-only
   * floor admitted 7 of 16 pending rows, so an agent asking about a workspace
   * with a pending `join` was told nothing was pending.
   *
   * B2 folded the dedup scan into the door; the recall lane is a different
   * question and stays where it is. This pins the asymmetry.
   */
  const recallSrc = readFileSync(
    join(here, "../../utils/pending-capture-dedup.ts"),
    "utf8"
  );
  const doorSrc = readFileSync(
    join(here, "../duplicates/find-duplicate-candidates.ts"),
    "utf8"
  );
  const recallFn = recallSrc.slice(
    recallSrc.indexOf("export async function findPendingTextMatches"),
    recallSrc.indexOf("export function computeCaptureGraphIdempotencyKey")
  );
  const doorFn = doorSrc.slice(
    doorSrc.indexOf("export async function loadOwnPendingCreates"),
    doorSrc.indexOf("export function toDuplicateCheck")
  );

  it("reads two real, distinct function bodies", () => {
    expect(doorFn.length).toBeGreaterThan(200);
    expect(recallFn.length).toBeGreaterThan(200);
  });

  it("DEDUP keeps a proposal-type floor", () => {
    expect(
      stripComments(doorFn, "ts"),
      "the duplicate door must floor on the create row shapes it reads"
    ).toMatch(
      /inArray\(proposals\.proposalType, \["create", \.\.\.GRAPH_PROPOSAL_TYPES\]\)/
    );
  });

  it("RECALL has no type floor", () => {
    // Strip comments: the WHY is written in prose right there.
    const code = stripComments(recallFn, "ts");
    expect(
      code,
      "the recall lane must NOT filter by proposal type — every proposal " +
        "carries a summary and the scorer already falls back to it, so a type " +
        "floor here only hides pending work from the agent that asked about it."
    ).not.toContain("CAPTURE_GRAPH_PROPOSAL_TYPES");
  });
});

/**
 * A surface that ADVERTISES outside-lens rows must be able to RESOLVE them.
 *
 * ── THE LIVE CONTRADICTION ─────────────────────────────────────────────────
 * Found by dogfooding the deployed pod, not by any test. Whole-pod health says,
 * verbatim:
 *
 *   "4 more of yours sit outside your workspace lens (unresolvable placement)
 *    — list proposals to see them"
 *
 * …because `diagnose/global.ts` counts them on the OWNERSHIP floor
 * (`authoredByUser`, no membership term). The user then lists them, picks one,
 * and asks `diagnose({ id })` — which probed proposals on the bare WORKSPACE
 * lens and answered "No diagnosable object found for id …". The product told
 * the user those rows exist and then denied they existed.
 *
 * ── WHY THIS TEST IS NARROW ON PURPOSE ─────────────────────────────────────
 * There are ~29 `userVisibleWhere(proposals.workspaceId, …)` call sites across
 * ~17 files, and MOST ARE CORRECT: `userVisibleWhere` is the right floor for a
 * LENS question ("what is in my workspaces"). It is wrong only for an
 * OWNERSHIP question ("what is mine"). A blanket "every proposal query needs an
 * author branch" rule would be a standing invitation to widen access floors —
 * the opposite of safe.
 *
 * So this pins the one invariant that is unambiguously true: the ADVERTISER
 * (global.ts) and the RESOLVER (resolve-object-kind.ts) must agree. It is
 * derived from the advertisement's own existence — delete `mineOutsideLens` and
 * the obligation lifts by itself.
 */
describe("advertising outside-lens rows obliges resolving them", () => {
  const globalPath = join(here, "../diagnose/global.ts");
  const resolverPath = join(here, "../diagnose/resolve-object-kind.ts");

  it("both files exist", () => {
    expect(existsSync(globalPath), globalPath).toBe(true);
    expect(existsSync(resolverPath), resolverPath).toBe(true);
  });

  it("global health still ADVERTISES outside-lens rows (the premise)", () => {
    // NON-VACUITY: if the advertisement is ever removed, this whole obligation
    // is moot — and this test must say so loudly rather than pass on absence.
    const src = stripComments(readFileSync(globalPath, "utf8"), "ts");
    expect(
      src,
      "`mineOutsideLens` is gone from whole-pod health. If that was deliberate, " +
        "delete this describe block too — it exists only to keep the resolver " +
        "honest about rows the summary promises."
    ).toContain("mineOutsideLens");
  });

  /*
   * BOTH HALVES. `diagnose({id})` runs two queries: `resolve-object-kind.ts`
   * FINDS the row, then `index.ts` diagnoseObject LOADS it. Fixing only the
   * resolver changed the error from "No diagnosable object found for id …" to
   * "Proposal not found" — still broken, and this test passed on that half-fix
   * because it scanned one file. Scanning the path, not a file, is the point.
   *
   * `diagnoseClass` (also in index.ts) is deliberately NOT a counter-example:
   * it lists on the lens and separately COUNTS ownership as `mineOutsideLens`,
   * disclosing the gap instead of hiding it. That is why the assertion is
   * "ownership appears at least as often as the lens" per file rather than
   * "every lens hit is paired" — a file may legitimately do both.
   */
  const idPath: Array<[string, string]> = [
    ["resolve-object-kind.ts", resolverPath],
    ["diagnose/index.ts", join(here, "../diagnose/index.ts")],
  ];

  it.each(idPath)(
    "%s reaches a proposal the caller AUTHORED outside their lens",
    (_label, path) => {
      expect(existsSync(path), path).toBe(true);
      const src = stripComments(readFileSync(path, "utf8"), "ts");

      const lensHits = (
        src.match(/userVisibleWhere\(\s*proposals\.workspaceId/g) ?? []
      ).length;
      const ownershipHits = (src.match(/authoredByUser\(/g) ?? []).length;

      expect(
        lensHits,
        "this file no longer queries proposals by workspace lens at all — " +
          "the matcher is stale, not satisfied."
      ).toBeGreaterThan(0);

      expect(
        ownershipHits,
        `floors on the workspace lens at ${lensHits} site(s) but reaches the ` +
          `ownership floor at ${ownershipHits}. Whole-pod health advertises ` +
          "rows OUTSIDE that lens, so a bare-lens query on the diagnose id " +
          "path denies rows the same tool just told the user to go read."
      ).toBeGreaterThanOrEqual(lensHits);
    }
  );
});

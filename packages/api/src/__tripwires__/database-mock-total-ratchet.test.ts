import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

/**
 * TRIPWIRE — ratchet on TOTAL `vi.mock("@synap/database", ...)` replacements.
 *
 * A TOTAL mock — one that returns a hand-listed object instead of spreading
 * the real module — dies at COLLECTION time the moment any source file in the
 * test's import graph starts using an export the mock's object does not list:
 *
 *     Error: [vitest] No "isNull" export is defined on the "@synap/database"
 *     mock. Did you forget to return it from "vi.mock"?
 *
 * That is not one failing test — the WHOLE FILE goes dark. Every test in it
 * stops running, silently, until someone notices the suite shrank. Two files
 * did exactly this (`auth.test.ts`, `profiles.renderer-governance.test.ts`)
 * and sat dark before being fixed.
 *
 * THE FIX — partial mock via `importOriginal`, so a new export the file never
 * mentions just resolves to the real thing instead of exploding:
 *
 *     vi.mock("@synap/database", async (importOriginal) => {
 *       const actual = await importOriginal<typeof import("@synap/database")>();
 *       return {
 *         ...actual,
 *         db: { ... },        // only what THIS test needs to fake
 *       };
 *     });
 *
 * Worked examples to copy from:
 *   - src/routers/hub-protocol/rest/auth.test.ts
 *   - src/routers/profiles.renderer-governance.test.ts
 *
 * ⚠️ `importOriginal` is not automatically safe — verify the real module has
 * no import-time side effect that would fire in a DB-down test env (in this
 * package, `@synap/database`'s `db`/`getDb` are postgres.js clients, which are
 * LAZY-CONNECT: constructing them does not open a socket, so importing the
 * real module here is safe. Confirmed empirically, not just by reading — run
 * the converted file with Postgres down and check it doesn't hang.).
 *
 * WHY A RATCHET, NOT A HARD BAN: 65 files (measured 2026-09-06) still use the
 * total-mock form. Converting all of them in one pass is large, per-file-risky
 * churn nobody asked for — each mock fakes a different slice of the module,
 * and `importOriginal` safety has to be checked per file, not assumed. A
 * ratchet freezes the baseline: no NEW total mock may be added, and the
 * baseline must be LOWERED (never silently raised) whenever a conversion
 * lands, so the debt can only shrink.
 *
 * Derived, never hand-listed: the count comes from scanning `src/**\/*.test.ts`
 * for the total-mock call shape, so a new offender is always caught here —
 * there is no separate list to forget to update.
 */

// 66 -> 65 on 2026-09-06: `routers/n8n/actions.test.ts` converted to
// `importOriginal` (it was dying on a missing `workspaces` export). Locking the
// improvement in is part of that fix — a ratchet left stale-HIGH is a guard
// quietly losing its teeth, tolerating a file's worth of new debt in silence.
// NOT lowered further in anticipation: a scan found ~35 more test files whose
// total mocks are latently missing a name, but they pass today and the baseline
// must describe what is true now, not what anyone intends.
// 65 → 64 on 2026-09-07: `routers/proposals/__tests__/review-authority-podwide.test.ts`
// was converted to `importOriginal` + spread when the review-authority ladder was
// merged onto one path and started importing `and` / `inArray` / `workspaceMembers`
// (a total factory would have gone stale exactly there).
// 64 → 63 on 2026-09-09: `utils/__tests__/project-scope.test.ts` converted to
// `importOriginal` + spread. It was not a preventive conversion — the total mock
// had already gone dark exactly as this file describes. `project-scope.ts` grew a
// `podMemberWhere` call; `utils/user-visible-where.ts` serves that name as a
// RE-EXPORT of `@synap/database`; the total mock left the re-export resolving to
// nothing, and three `facetLens` tests failed with an error naming the
// `user-visible-where` mock — one module away from the actual hole. Converting it
// also unmasked two assertions left stale by the Wave-2 pod-shared floor branch,
// which the module error had been hiding.
// 63 → 62 on 2026-09-09: `utils/permission-check.dry-run.test.ts` converted.
// Also already dark, on the same day and by the same mechanism:
// `countPendingAgentProposals` started calling `ne(...)` and the propose test died
// with *No "ne" export is defined on the mock*. That file's own comment records
// a PREVIOUS instance ("a total mock must name them or every governed write
// throws") patched by adding three more names to the hand-list — which fixes the
// instance and leaves the class. Two dark files found in one sweep is the
// argument for converting rather than re-listing.
// 62 → 61 on 2026-09-09: `__tests__/import-orchestrator-progress.test.ts`
// converted. This one was the header's scenario verbatim — a new `artifacts`
// import in `services/focus-sessions/record-session-artifact.ts` killed the file
// at COLLECTION and it reported "0 tests", so three real tests had stopped
// running with no red anywhere. Third dark file found in one sweep.
// 61 → 60 on 2026-09-14: `routers/webhooks-inbound.test.ts` converted (raw-capture
// lane rc1) — the webhook's raw door import graph (`known-source-hashes`) reads
// `ProposalStatus`, which killed that file at COLLECTION. Same day, the MCP xp label
// lane converted `compose-capability-brief.verb-alias.test.ts`, bringing an
// interim 62 back to 61 before this drop.
// 60 → 49 on 2026-10-21 (green-main lane). Main had drifted UP to 75 while
// CI's Full suite was red and unread; 26 total factories were converted to
// importOriginal + spread — most of them in files that had gone dark exactly as
// this header describes (ConflictError, cellInstances, artifacts, isNull…).
// 49 → 48 the same day: CI run 39533915485 counted 48 (one more file had
// already left the total-mock shape on main).
// 48 → 47 on 2026-10-22 (#81, one door for unique violations):
// `routers/proposals/__tests__/view-create-legacy-filters.test.ts` converted —
// its module now imports `isUniqueViolation` from @synap/database.
// 47 → 46 on 2026-10-29 (#505): `services/profiles/create-and-link-property-def.test.ts`
// converted — its door now imports `PropertyValueType` (via proposed-kind-field,
// #495). Counts 46 once the three #482 recall tests are converted too
// (fix/main-red-recall-mocks-and-lineage).
// 46 → 45 on 2026-10-29 (#456, one door owns proposals.status):
// `routers/proposals/__tests__/rule-create-approval.test.ts` now takes the real
// `transitionProposal` through importOriginal.
// 45 → 44 on 2026-10-30 (#559): `services/application-connections/unlink-account.test.ts`
// converted — its service now reads `AccountRecoveryCodeRepository`.
// 44 → 43 on 2026-11-03 (#698): `services/connectors/inbound-recorder.test.ts`
// converted — the recorder now imports `isUniqueViolation` from the one door.
// 43 → 42 on 2026-11-07 (#894): `routers/__tests__/file-upload-membership.test.ts`
// converted — the write gate now imports `personOfOwner` from @synap/database.
// 42 → 40 on 2026-11-18 (backend#1135): `routers/__tests__/file-url-doors.test.ts`
// and `store-document-provenance.test.ts` take `importOriginal` (file-upload.ts
// gained `getRequestGrant` / `runWithoutGrant`).
// 40 → 39 on 2026-11-18 (backend#1130): `hub-protocol/_middleware/session.test.ts`
// converted — the session middleware now imports `runWithNamedSession`.
// 39 → 23 (backend#1368): sixteen files in packages/api spread the real module
// through `databaseMock()` (`@synap/database/testing`) instead of replacing it.
// 23 → 6 (backend#1368 and the follow-ups): `databaseMock()` / an inline
// `importOriginal` spread replaced the rest.
const BASELINE = 6;

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, "..");

// Matches `vi.mock("@synap/database", () => {`  or  `vi.mock("@synap/database", async () => {`
// — i.e. the mock factory takes NO parameter, so it cannot be the partial
// `(importOriginal) => ...` form. A factory that spreads the real module some
// other way (e.g. `vi.importActual("@synap/database")` inside a no-arg
// factory) would still show up here — none currently do (verified by hand
// when this baseline was set) — so a future one legitimately ratchets the
// baseline down rather than being a false positive to special-case away.
// ⚠️ The `\s*` MUST sit outside the async alternation. An earlier version read
// `(?:\(\)|async\s*\(\)\s*)=>` — which requires `=>` IMMEDIATELY after `()`
// on the non-async branch, so it matched `()=>` but missed the far commoner
// `() =>`. It found 8 files where there are 67. The self-guard below is what
// caught it; without that floor this ratchet would have passed vacuously
// forever while guarding nothing.
const TOTAL_MOCK_RE =
  /vi\.mock\(\s*["']@synap\/database["']\s*,\s*(?:async\s*)?\(\s*\)\s*=>/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "dist" || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

function totalMockFiles(): string[] {
  return walk(SRC)
    .filter((f) => TOTAL_MOCK_RE.test(readFileSync(f, "utf8")))
    .map((f) => relative(SRC, f))
    .sort();
}

describe("tripwire: @synap/database total-mock ratchet", () => {
  it("does not exceed the pinned baseline of total vi.mock replacements", () => {
    const offenders = totalMockFiles();

    // Non-vacuity: the regex must still see a literal sample of what it hunts.
    // The samples are built from pieces so this file does not itself match.
    // (A count floor used to sit here; it fired when the debt was paid down,
    // which is the outcome this ratchet exists to reach.)
    const mockOf = (factory: string) =>
      `vi.mock("@synap/` + `database", ${factory}`;
    expect(
      TOTAL_MOCK_RE.test(mockOf("() => ({ getDb }));")) &&
        TOTAL_MOCK_RE.test(mockOf("async () => {")) &&
        !TOTAL_MOCK_RE.test(
          mockOf("(importOriginal) => databaseMock(importOriginal, {}));")
        ),
      "TOTAL_MOCK_RE no longer separates a total mock from the databaseMock() form: the scan is broken"
    ).toBe(true);
    expect(walk(SRC).length).toBeGreaterThan(100);

    if (offenders.length > BASELINE) {
      const newOffenders = offenders.slice(BASELINE); // informational only, list below is exhaustive
      throw new Error(
        `[database-mock-total-ratchet] ${offenders.length} files use a TOTAL ` +
          `vi.mock("@synap/database", ...) replacement — baseline is ${BASELINE}.\n\n` +
          `A total mock dies at COLLECTION time the moment any source file in its ` +
          `import graph starts using an export the mock doesn't list — the whole ` +
          `file goes dark, not one test.\n\n` +
          `Fix: switch to the partial-mock form —\n\n` +
          `  vi.mock("@synap/database", async (importOriginal) => {\n` +
          `    const actual = await importOriginal<typeof import("@synap/database")>();\n` +
          `    return { ...actual, db: { /* only what this test fakes */ } };\n` +
          `  });\n\n` +
          `See src/routers/hub-protocol/rest/auth.test.ts and ` +
          `src/routers/profiles.renderer-governance.test.ts for worked examples. ` +
          `Verify importOriginal has no import-time side effect (e.g. an eager DB ` +
          `connect) before relying on it.\n\n` +
          `All offenders:\n` +
          offenders.map((f) => `  ${f}`).join("\n") +
          `\n\n(new since baseline, approx: ${newOffenders.length} file(s))`
      );
    }

    if (offenders.length < BASELINE) {
      throw new Error(
        `[database-mock-total-ratchet] Only ${offenders.length} files use a TOTAL ` +
          `vi.mock("@synap/database", ...) replacement — the pinned baseline is ` +
          `${BASELINE}, which is now stale (too high).\n\n` +
          `Nice work retiring some debt. Lower BASELINE in this file to ${offenders.length} ` +
          `and commit it, so the improvement is locked in and the count can't silently ` +
          `creep back up.`
      );
    }

    expect(offenders.length).toBe(BASELINE);
  });
});

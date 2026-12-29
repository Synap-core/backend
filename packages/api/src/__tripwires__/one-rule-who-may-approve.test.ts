/**
 * TRIPWIRE: ONE RULE DECIDES WHO MAY APPROVE A REQUEST.
 *
 * Three places used to answer it with their own role lists: the review
 * ladder's role rung (`canReviewProposal`), the gate asking whether anyone
 * else could approve a member's refused write (`checkPermissionOrPropose`),
 * and the structure guideline approvers. They now ask
 * `services/proposals/who-may-approve.ts`. This test keeps a fourth answer
 * out, by what an answer has to touch:
 *
 *  (1) a space's approval policy is read from settings ONLY by the rule
 *      (`approvalPolicyOf`): nobody else reads `proposalApprovalPolicy`;
 *  (2) a policy value (`"any_editor"`, `"admins_only"`, `"owner_and_admins"`)
 *      is named ONLY by the rule: nobody else branches on one;
 *  (3) the three former answers call the rule, and the old role lists are
 *      gone;
 *  (4) naming who else may decide a request (`othersWhoDecide`,
 *      `services/proposals/approved-act.ts`) takes its candidates from the
 *      rule's seats and the pod admins, never a role list of its own.
 *
 * The scanned set is derived: every non-test `.ts` file under
 * `packages/api/src` and `packages/jobs/src`, comments stripped. A type that
 * only names the policy (`ProposalApprovalPolicy`) is imported from the rule.
 */

import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const API_SRC = resolve(HERE, "..");
const PACKAGES = resolve(API_SRC, "../..");
const RULE = "api/src/services/proposals/who-may-approve.ts";

function tsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "__tests__" ||
      entry.name === "__tripwires__"
    ) {
      continue;
    }
    const p = join(dir, entry.name);
    if (entry.isDirectory()) tsFiles(p, acc);
    else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".d.ts")
    ) {
      acc.push(p);
    }
  }
  return acc;
}

const SOURCES = [
  ...tsFiles(join(PACKAGES, "api/src")),
  ...tsFiles(join(PACKAGES, "jobs/src")),
].map((file) => ({
  rel: relative(PACKAGES, file),
  src: stripComments(readFileSync(file, "utf8"), "ts"),
}));

const offenders = (pattern: RegExp) =>
  SOURCES.filter((f) => f.rel !== RULE && pattern.test(f.src)).map(
    (f) => f.rel
  );

const read = (rel: string) =>
  stripComments(readFileSync(join(PACKAGES, rel), "utf8"), "ts");

/** The body of one exported function: from its head to the next export. */
function bodyOf(src: string, head: string): string {
  const at = src.indexOf(head);
  expect(at, `${head} vanished`).toBeGreaterThan(-1);
  const next = src.indexOf("\nexport ", at + 1);
  return src.slice(at, next === -1 ? undefined : next);
}

describe("one rule decides who may approve a request", () => {
  it("scans a real tree (non-vacuity)", () => {
    expect(SOURCES.length).toBeGreaterThan(500);
    expect(SOURCES.some((f) => f.rel === RULE)).toBe(true);
    // The rule itself holds what the scan forbids elsewhere.
    const rule = SOURCES.find((f) => f.rel === RULE)!.src;
    expect(rule).toMatch(/\.proposalApprovalPolicy\b/);
    expect(rule).toMatch(/"any_editor"/);
  });

  it("(1) only the rule reads a space's approval policy", () => {
    expect(
      offenders(/\??\.proposalApprovalPolicy\b/),
      "Read the policy with `approvalPolicyOf` from " +
        "services/proposals/who-may-approve.ts, and decide with `mayApprove`."
    ).toEqual([]);
  });

  it("(2) only the rule names an approval policy value", () => {
    expect(
      offenders(/["'`](any_editor|admins_only|owner_and_admins)["'`]/),
      "A policy value outside the rule is a second answer to who approves: " +
        "ask `mayApprove` / `approverSeatRoles` instead."
    ).toEqual([]);
  });

  it("(3) the three former answers call the rule", () => {
    const ladder = read("api/src/routers/proposals/review-authority.ts");
    expect(bodyOf(ladder, "export function canReviewProposal(")).toMatch(
      /mayApprove\(\s*\{/
    );
    expect(
      bodyOf(ladder, "export function computeCanReviewApprovalFromFacts(")
    ).toMatch(/mayApprove\(\s*\{\s*rung:\s*"policy"/);

    const gate = read("api/src/utils/permission-check.ts");
    expect(gate).toMatch(/approverSeatRoles\(\s*\{/);
    expect(gate).not.toMatch(/CELL_LIVE_ROLES/);

    const guideline = read("api/src/services/guidelines/guideline-versions.ts");
    expect(
      bodyOf(
        guideline,
        "export async function assertCanApproveStructureGuideline("
      )
    ).toMatch(/mayApprove\(\s*\{\s*rung:\s*"guideline-audience"/);
    expect(guideline).not.toMatch(/WORKSPACE_GUIDELINE_APPROVER_ROLES/);
  });

  it("(4) who else may decide a request is named from the rule", () => {
    const act = read("api/src/services/proposals/approved-act.ts");
    const others = bodyOf(act, "async function othersWhoDecide(");
    expect(others).toMatch(/approverSeatRoles\(\s*\{\s*rung:\s*"policy"/);
    expect(others).toMatch(/podAdminRolesOf\(/);
    expect(
      act,
      "Take the candidate seats from `approverSeatRoles`: a role list of " +
        "its own leaves out people the rule lets decide."
    ).not.toMatch(/SPACE_MANAGE_ROLES|\[\s*["']owner["'],\s*["']admin["']/);
  });
});

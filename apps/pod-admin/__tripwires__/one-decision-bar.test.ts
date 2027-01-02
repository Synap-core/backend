/**
 * TRIPWIRE: a request is approved or rejected through ONE decision bar
 * (wave 7 slice 4, design fe9803a4 §3.2, founder F5 "decide there, same
 * bar, same door").
 *
 * The request page and the object a request changes (`/open/document`,
 * `/open/entity`, `/open/session`) both decide it; before this slice the
 * bar's verbs lived inside `ProposalReviewCard.tsx`, and an object page that
 * wanted them would have copied them, with their twin, tool and "Always"
 * rules. So, scanning SOURCE (comments stripped; derived, never hand-listed):
 *
 *  - the bar's verbs (a request's Reject trigger and sheet, the Always /
 *    Never menus, Approve's named confirm) are drawn in ONE file,
 *    `app/_lib/request/decision-bar.tsx`;
 *  - `<DecisionBar` is mounted once, by the request body
 *    (`ProposalReviewBody`), which holds the rules of what the bar offers;
 *  - each object page reaches it: it holds the waiting changes
 *    (`useProposedChanges`) and draws the door (`<ProposedChangesDoor`),
 *    and the door draws the request body ON the object (`place="object"`);
 *  - the review's decision hook (`useProposalDecision`) is called by the bar
 *    and by three named exceptions only: the repair card of a failed approval,
 *    a process step's gate and the short confirm window. A new caller fails
 *    here.
 *
 * Not covered: a page that calls `proposals.approve` around the hook is the
 * presence tripwire's (`presence-approve-doors.test.ts`); a bar drawn with
 * another component's buttons and no marker below would pass (the markers
 * are the bar's own pieces, not every possible Approve button).
 */

import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../scripts/strip-comments.mjs";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const BAR = "app/_lib/request/decision-bar.tsx";
const BODY = "app/proposal/[id]/ProposalReviewCard.tsx";
const DOOR = "app/_lib/object/proposed/proposed-changes.tsx";
const OBJECT_PAGES = [
  "app/open/_views/document-view.tsx",
  "app/open/_views/entity-view.tsx",
  "app/_lib/object/views/session-body.tsx",
  // A board's changes (its view page, plan b24e4f1a Track 1 slice 1).
  "app/open/_views/view-view.tsx",
];

/** The pieces only the decision bar draws. */
const BAR_MARKERS: Record<string, RegExp> = {
  "Reject trigger": /<RefuseTrigger\s+kind="proposal"/,
  "Reject sheet": /<RefuseSheet\s+kind="proposal"/,
  "Always menu": /<AlwaysApproveMenu\b/,
  "Never menu": /<RejectNeverMenu\b/,
  "Approve confirm": /<ApproveConfirm\b/,
};

/** A value import of the shared bar (a type-only import is not a mount). */
const IMPORTS_BAR =
  /import\s*\{[^}]*\bDecisionBar\b[^}]*\}\s*from\s*["'][^"']*\/request\/decision-bar["']/;

/** Calls of the review's decision hook (its definition excluded). */
const DECISION_HOOK = /(?<!function\s)\buseProposalDecision\s*\(/;

/** Who else may call the hook, and why. */
const HOOK_EXCEPTIONS: Record<string, string> = {
  "app/proposal/[id]/ShortSheet.tsx":
    "the short confirm window an app opens: one send or one deletion, one button (founder decision b6c627c9)",
  "app/proposal/[id]/FailedApproval.tsx":
    "the repair card of a failed approval: approve again after the fix",
  "app/_lib/object/views/work-section.tsx":
    "a process step's gate: Approve / Send back on the run, not a request's bar",
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", "__tests__", "__tripwires__"].includes(name))
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (
      /\.(ts|tsx)$/.test(name) &&
      !name.endsWith(".d.ts") &&
      !/\.(test|spec)\.tsx?$/.test(name)
    )
      out.push(p);
  }
  return out;
}

const SOURCES = [
  ...walk(join(APP_ROOT, "app")),
  ...walk(join(APP_ROOT, "lib")),
].map((p) => ({
  path: relative(APP_ROOT, p).split(sep).join("/"),
  src: stripComments(readFileSync(p, "utf8"), "ts"),
}));
const source = (path: string) => SOURCES.find((f) => f.path === path)?.src;

describe("TRIPWIRE: one decision bar", () => {
  it("scans the whole app, and can still see what it hunts (non-vacuity)", () => {
    expect(SOURCES.length).toBeGreaterThan(200);
    expect(
      BAR_MARKERS["Reject trigger"]!.test('<RefuseTrigger\n  kind="proposal"')
    ).toBe(true);
    expect(
      BAR_MARKERS["Reject trigger"]!.test('<RefuseTrigger kind="ask"')
    ).toBe(false);
    expect(DECISION_HOOK.test("const d = useProposalDecision(id, f);")).toBe(
      true
    );
    expect(DECISION_HOOK.test("export function useProposalDecision(")).toBe(
      false
    );
    expect(
      IMPORTS_BAR.test(
        'import {\n  DecisionBar,\n  type DecisionMode,\n} from "../../_lib/request/decision-bar";'
      )
    ).toBe(true);
    expect(
      IMPORTS_BAR.test(
        'import type { DecisionMode } from "../../request/decision-bar";'
      )
    ).toBe(false);
  });

  it("the bar's verbs are drawn in decision-bar.tsx, and nowhere else", () => {
    expect(existsSync(join(APP_ROOT, BAR)), BAR).toBe(true);
    const bar = source(BAR)!;
    for (const [name, re] of Object.entries(BAR_MARKERS))
      expect(re.test(bar), `${BAR} draws the ${name}`).toBe(true);
    const elsewhere = SOURCES.filter((f) => f.path !== BAR).flatMap((f) =>
      Object.entries(BAR_MARKERS)
        .filter(([, re]) => re.test(f.src))
        .map(([name]) => `${f.path}: ${name}`)
    );
    expect(
      elsewhere,
      "A request's verbs are drawn only by DecisionBar (app/_lib/request/decision-bar.tsx): mount it, never copy its pieces."
    ).toEqual([]);
  });

  it("DecisionBar is mounted once, by the request body that holds its rules", () => {
    // By import, not by name: two private components elsewhere are also
    // called `DecisionBar` (the Review drawer's pin, a marketplace update's
    // own bar); they draw none of the pieces above.
    const importers = SOURCES.filter((f) => IMPORTS_BAR.test(f.src)).map(
      (f) => f.path
    );
    expect(importers).toEqual([BODY]);
    expect(source(BODY)!.match(/<DecisionBar\b/g)).toHaveLength(1);
  });

  it("each object page decides through it: page → door → request body → bar", () => {
    for (const page of OBJECT_PAGES) {
      const src = source(page);
      expect(src, page).toBeDefined();
      expect(src, `${page} holds the waiting changes`).toMatch(
        /\buseProposedChanges\s*\(/
      );
      expect(src, `${page} draws the door`).toMatch(/<ProposedChangesDoor\b/);
    }
    const door = source(DOOR);
    expect(door, DOOR).toBeDefined();
    expect(door).toMatch(/<ProposalReviewBody\b[^>]*\bplace="object"/);
  });

  it("the decision hook is called by the bar and the named exceptions only", () => {
    const callers = SOURCES.filter((f) => DECISION_HOOK.test(f.src))
      .map((f) => f.path)
      .sort();
    expect(callers).toEqual([BAR, ...Object.keys(HOOK_EXCEPTIONS)].sort());
  });
});

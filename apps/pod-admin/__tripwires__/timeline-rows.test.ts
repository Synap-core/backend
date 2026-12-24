import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../scripts/strip-comments.mjs";

/**
 * History drawings (founder, 18 Nov 2026; amended 3 Dec 2026): wherever pod
 * admin lists a history or an audit chain, it is drawn ONE of two ways, and no
 * third:
 *   1. `TimelineList`, fed by entries derived through `entryOf` /
 *      `groupEntries` (`@synap-core/types/work-view`): Historique, Audit, Home;
 *   2. the request story's rail: `Item` imported from
 *      `request-story-view.tsx`, as the entity page's history line draws it
 *      (design 7b2f98db, validated by the founder, backend#1483).
 * The 18 Nov rule said `TimelineList` only; #1483 drew the line with the rail
 * and nothing failed because the scanned set did not reach that file. The
 * founder kept the design's rail and amended the rule (3 Dec 2026): the line
 * and the request page draw one grammar. Fails when a scanned file draws
 * neither admitted way, draws its own row (`ResourceRow`, a hand `<li>` of
 * events), or the shared module stops deriving through the work-view door.
 *
 * The scanned set is DERIVED, not listed: every non-test file under `app/`
 * that reads the audit log (`listAuditLogs`) or the activity feed
 * (`activity.list`), defines Historique's list (`export function
 * HistoryList`), or is a `.tsx` of the object history folder
 * (`_lib/object/history/`), minus the command palette's lookup (`LOOKUPS`).
 * A new page that reads either feed joins the set by doing so.
 */

const APP = join(fileURLToPath(new URL(".", import.meta.url)), "..", "app");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const src = (p: string) => stripComments(readFileSync(p, "utf8"), "ts");
const files = walk(APP);
/** Reads the audit log for a lookup, not to draw a chain of events. */
const LOOKUPS = ["(admin)/components/search-modal.tsx"];
/**
 * Reads the feed and hands the rows to the drawing file beside it (the
 * document's time panel: `time-panel.tsx` reads, `time-panel-view.tsx` draws
 * on the request story's rail and is scanned below).
 */
const READS_FOR_A_DRAWING = ["_lib/object/time/time-panel.tsx"];
const TIMELINE_PAGES = files.filter((f) => {
  if (LOOKUPS.some((l) => f.endsWith(l))) return false;
  if (READS_FOR_A_DRAWING.some((l) => f.endsWith(l))) return false;
  const s = src(f);
  return (
    /\b(listAuditLogs|activity\.list)\.use/.test(s) ||
    /export function HistoryList\b/.test(s) ||
    (/_lib\/object\/history\/[^/]+\.tsx$/.test(f) && f.endsWith(".tsx")) ||
    /_lib\/object\/time\/[^/]+-view\.tsx$/.test(f)
  );
});
/** The request story's rail item, imported from its one home. */
const RAIL_ITEM =
  /import\s*\{[^}]*\bItem\b[^}]*\}\s*from\s*"[^"]*request\/request-story-view"/;
const RAIL_DRAWN = /<Item\b/;

describe("history and audit rows are the shared timeline row", () => {
  it("the derived set is not empty (reachability)", () => {
    expect(TIMELINE_PAGES.length).toBeGreaterThanOrEqual(2);
  });

  it("the scan reaches the object history line (the 3 Dec blind spot)", () => {
    expect(
      TIMELINE_PAGES.some((f) =>
        f.endsWith("_lib/object/history/history-line.tsx")
      )
    ).toBe(true);
  });

  it("the scan reaches the document's time panel, which draws on the same rail", () => {
    expect(
      TIMELINE_PAGES.some((f) =>
        f.endsWith("_lib/object/time/time-panel-view.tsx")
      )
    ).toBe(true);
  });

  for (const f of TIMELINE_PAGES) {
    const rel = f.slice(APP.length + 1);
    const s = src(f);
    it(`${rel} draws through TimelineList or the request story rail`, () => {
      const timeline = /<TimelineList\b/.test(s);
      const rail = RAIL_ITEM.test(s) && RAIL_DRAWN.test(s);
      expect(timeline || rail).toBe(true);
    });
    it(`${rel} draws no row of its own`, () => {
      expect(s).not.toMatch(/<ResourceRow\b/);
      expect(s).not.toMatch(/function (Activity|History)Row(View)?\b/);
    });
  }

  it("the shared module derives through the work-view door", () => {
    const model = src(join(APP, "_lib/timeline/timeline-model.ts"));
    expect(model).toMatch(/entryOf/);
    expect(model).toMatch(/groupEntries/);
    expect(model).toMatch(/from "@synap-core\/types\/work-view"/);
    expect(src(join(APP, "_lib/timeline/timeline-list.tsx"))).toMatch(
      /dayGroups/
    );
  });
});

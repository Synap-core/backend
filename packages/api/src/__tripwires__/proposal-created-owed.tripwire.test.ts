/**
 * TRIPWIRE — every PENDING proposal is inserted by the one door
 * (`insertPendingProposal`), which owes `proposal.created` in the insert's
 * transaction. An insert beside it files a proposal nothing ever hears of.
 *
 * The inserts outside the door are counted here and may only SHRINK. Each
 * writes a row that is not waiting for a review, or a replicated one:
 *   - `routers/sync.ts`: replication of another pod's row (its fact is that
 *     pod's);
 *   - the `auto_approved` receipts: `permission-check.ts` (two),
 *     `event-backed-proposal.ts`, `automation-governance.ts`.
 * Negative control: add an `insert(proposals)` anywhere else and it goes red.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const DOOR = "packages/database/src/utils/insert-pending-proposal.ts";

const OUTSIDE_THE_DOOR: Record<string, number> = {
  "packages/api/src/routers/sync.ts": 1,
  "packages/api/src/utils/event-backed-proposal.ts": 1,
  "packages/api/src/utils/permission-check.ts": 2,
  "packages/jobs/src/utils/automation-governance.ts": 1,
};

const SKIP = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__tripwires__",
  "__fixtures__",
]);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(REPO, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) out.push(...walk(rel));
    } else if (/\.ts$/.test(e.name) && !/\.(test|d)\.ts$/.test(e.name)) {
      out.push(rel);
    }
  }
  return out;
}

const sources = ["apps", "packages"].flatMap((root) =>
  readdirSync(join(REPO, root), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .flatMap((e) => {
      try {
        return walk(`${root}/${e.name}/src`);
      } catch {
        return [];
      }
    })
);

const read = (file: string) =>
  stripComments(readFileSync(join(REPO, file), "utf8"), "ts");

const INSERT = /\.insert\(\s*(?:schema\.)?proposals\s*\)/g;

describe("tripwire: pending proposals are inserted by the door that owes", () => {
  const found = Object.fromEntries(
    sources
      .map((f) => [f, read(f).match(INSERT)?.length ?? 0] as const)
      .filter(([, n]) => n > 0)
  );

  it("scanned the source and sees the door's own insert (non-vacuity)", () => {
    expect(sources.length).toBeGreaterThan(1000);
    expect(found[DOOR]).toBe(1);
  });

  it("the door owes the fact", () => {
    expect(read(DOOR)).toContain("oweProposalCreated(");
  });

  it("no new insert(proposals) outside the door (the list only shrinks)", () => {
    const { [DOOR]: _door, ...outside } = found;
    expect(outside).toEqual(OUTSIDE_THE_DOOR);
  });
});

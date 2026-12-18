import { describe, it, expect } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { entryToolNames, wireForGroups } from "../define-tool.js";
import {
  baselineEntryTotal,
  entryOverCap,
  grownTools,
  missingRows,
  rowsFromMeasured,
  serializeRows,
  ENTRY_SLACK_CHARS,
  SLACK_CHARS,
  type BudgetRows,
  type Measured,
} from "./token-budget-check.js";

/**
 * TOKEN BUDGET RATCHET — a tool definition may shrink, never grow.
 *
 * Every connection that does not defer schemas (Codex, Cursor, the IS) is
 * sent the definitions of its profile on every session: a tool's name +
 * description + inputSchema is what it costs. On 7 Nov 2026 the entry profile
 * measured ~49K tokens, 84% of it five tools (finding 3a849acf). This test
 * pins each tool and the entry profile to `token-budget.baseline.json`, read
 * from the committed manifest (the wire form), and fails when any of them
 * grows past its baseline plus a small slack. The entry profile is measured
 * as an entry key with nothing unlocked is sent it (`wireForGroups`: the
 * grouped inputs of the entry tools left out, the sentence that points at
 * them in); each tool alone is measured whole.
 *
 * TARGET, not a ceiling: 2,000 tokens per tool definition (8,000 chars). The
 * target is lowered over time (founder, 7 Nov 2026); a tool above it passes as
 * long as it does not grow. A NEW tool must come in under the target.
 *
 * THE FILE: one row per tool, `{"chars": whole definition, "entry": size an
 * entry key is sent}` (`entry` only on entry tools). A PR that touches tool X
 * edits X's row and no other line; the entry total is the sum of the rows, never
 * stored. REVIEWER: every row the PR does not mean to change must equal main's
 * (`git diff origin/main -- token-budget.baseline.json` shows only the touched
 * tools), and a baseline that was regenerated wholesale is a red flag.
 *
 * Tokens = chars / 4 (an estimate; compact JSON usually tokenizes denser).
 *
 * A tool got smaller and you want the ratchet to follow:
 *   UPDATE_TOKEN_BUDGET=1 pnpm --filter @synap/api exec vitest run src/routers/mcp/tools/token-budget.test.ts
 * and commit the baseline. A tool that GREW: teach the extra on demand in a
 * skill (see `system/synap/asks`) instead of raising the baseline.
 */
const DIR = dirname(fileURLToPath(import.meta.url));
const BASELINE_PATH = resolve(DIR, "token-budget.baseline.json");
export const TARGET_TOOL_CHARS = 8_000;

interface WireTool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties?: Record<string, object> };
}
interface Baseline {
  tools: BudgetRows;
}

function measure(): Measured {
  const manifest = JSON.parse(
    readFileSync(resolve(DIR, "mcp-tools.manifest.json"), "utf8")
  ) as { tools: WireTool[] };
  const size = (t: WireTool) =>
    JSON.stringify({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }).length;
  const tools: Record<string, number> = {};
  for (const t of manifest.tools) tools[t.name] = size(t);
  const byName = new Map(manifest.tools.map((t) => [t.name, t]));
  const nothingUnlocked = new Set<string>();
  const entry: Record<string, number> = {};
  for (const name of entryToolNames()) {
    const t = byName.get(name);
    if (t) entry[name] = size(wireForGroups(t, nothingUnlocked));
  }
  return { tools, entry };
}

const top = (tools: Record<string, number>, n = 8) =>
  Object.entries(tools)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, c]) => `${name} ${Math.round(c / 4)} tok`)
    .join(", ");

describe("tool definition token budget (ratchet)", () => {
  const now = measure();

  if (process.env.UPDATE_TOKEN_BUDGET === "1") {
    it("rewrites the baseline", () => {
      writeFileSync(BASELINE_PATH, serializeRows(rowsFromMeasured(now)));
    });
    return;
  }

  const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Baseline;

  it("measures every ENTRY tool (a missing one would hide a growth)", () => {
    for (const name of entryToolNames())
      expect(now.tools[name]).toBeGreaterThan(0);
  });

  it("no tool grew past its baseline", () => {
    expect(
      grownTools(now, baseline.tools),
      `Tool definitions grew (target ${TARGET_TOOL_CHARS / 4} tok each, never up). Teach the extra on demand in a skill. Top now: ${top(now.tools)}`
    ).toEqual([]);
  });

  it("a new tool is in the baseline and under the 2K-token target", () => {
    const { fresh, gone } = missingRows(now, baseline.tools);
    expect(
      fresh,
      "new tool: run the UPDATE_TOKEN_BUDGET=1 command in this file's header and commit the baseline"
    ).toEqual([]);
    expect(gone, "tool removed: update the baseline").toEqual([]);
  });

  it("the entry profile (the sum of the rows' entry sizes) did not grow past its cap", () => {
    expect(
      entryOverCap(now, baseline.tools),
      `entry profile over the sum of the rows plus ${ENTRY_SLACK_CHARS} chars. Grew (entry chars): ${(entryOverCap(now, baseline.tools)?.grew ?? []).join("; ")}. Top: ${top(now.tools)}`
    ).toBeNull();
  });

  // The checker must be able to fail: each guard is run on a synthetic tree.
  describe("the checks can fail (non-vacuous)", () => {
    const rows: BudgetRows = {
      a: { chars: 1000, entry: 400 },
      b: { chars: 2000, entry: 500 },
      c: { chars: 3000 },
    };
    const same: Measured = {
      tools: { a: 1000, b: 2000, c: 3000 },
      entry: { a: 400, b: 500 },
    };
    it("holds when nothing changed, and within the slack", () => {
      expect(grownTools(same, rows)).toEqual([]);
      expect(entryOverCap(same, rows)).toBeNull();
      expect(
        grownTools(
          { ...same, tools: { ...same.tools, c: 3000 + SLACK_CHARS } },
          rows
        )
      ).toEqual([]);
    });
    it("refuses a tool past its row plus the slack, and names only it", () => {
      const grown = {
        ...same,
        tools: { ...same.tools, c: 3000 + SLACK_CHARS + 1 },
      };
      expect(grownTools(grown, rows)).toHaveLength(1);
      expect(grownTools(grown, rows)[0]).toMatch(/^c: /);
    });
    it("derives the entry total from the rows, never a scalar", () => {
      expect(baselineEntryTotal(rows)).toBe(900);
      const over = {
        ...same,
        entry: { a: 400, b: 500 + ENTRY_SLACK_CHARS + 1 },
      };
      expect(entryOverCap(over, rows)).toEqual({
        now: 1301,
        cap: 1300,
        grew: ["b: 500 -> 901 chars"],
      });
      // A row that shrank lowers the cap by itself.
      const shrunk = { ...rows, a: { chars: 1000, entry: 100 } };
      const grew = { ...same, entry: { a: 400, b: 700 } };
      expect(entryOverCap(grew, rows)).toBeNull();
      expect(entryOverCap(grew, shrunk)).toEqual({
        now: 1100,
        cap: 1000,
        grew: ["a: 100 -> 400 chars", "b: 500 -> 700 chars"],
      });
    });
    it("names a new tool and a removed one", () => {
      expect(missingRows({ tools: { a: 1, z: 1 }, entry: {} }, rows)).toEqual({
        fresh: ["z"],
        gone: ["b", "c"],
      });
    });
    it("writes one row per line, so a tool's change is one line", () => {
      const text = serializeRows(rowsFromMeasured(same));
      expect(JSON.parse(text)).toEqual({ tools: rows });
      expect(text.split("\n").filter((l) => l.includes('"a"'))).toHaveLength(1);
      expect(text).not.toMatch(/entryChars|total/);
    });
  });
});

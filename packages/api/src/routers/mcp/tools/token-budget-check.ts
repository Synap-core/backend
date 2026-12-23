/**
 * The pure half of the token-budget ratchet (`token-budget.test.ts`).
 *
 * The baseline is one ROW per tool: `chars` (the whole definition on the
 * wire) and, for an entry tool only, `entry` (what an entry key with nothing
 * unlocked is sent for it). A PR that touches tool X changes X's row and no
 * other line. The entry-profile total is NEVER stored: it is the sum of the
 * rows' `entry` at check time, so two PRs on two tools never edit one scalar.
 */
export interface BudgetRow {
  chars: number;
  entry?: number;
}
export type BudgetRows = Record<string, BudgetRow>;
export interface Measured {
  tools: Record<string, number>;
  entry: Record<string, number>;
}

export const SLACK_CHARS = 160; // 40 tokens: a reworded sentence, not a new field
export const ENTRY_SLACK_CHARS = 400;

const sumEntry = (entry: Record<string, number>) =>
  Object.values(entry).reduce((a, b) => a + b, 0);

export const baselineEntryTotal = (rows: BudgetRows) =>
  Object.values(rows).reduce((a, r) => a + (r.entry ?? 0), 0);

export const rowsFromMeasured = (m: Measured): BudgetRows =>
  Object.fromEntries(
    Object.keys(m.tools)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => [
        name,
        m.entry[name] === undefined
          ? { chars: m.tools[name]! }
          : { chars: m.tools[name]!, entry: m.entry[name]! },
      ])
  );

/** One row per line, so a tool's change is one line of the diff. */
export function serializeRows(rows: BudgetRows): string {
  const lines = Object.entries(rows).map(
    ([name, r]) =>
      `    ${JSON.stringify(name)}: ${JSON.stringify(r).replace(/([:,])/g, "$1 ")}`
  );
  return `{\n  "tools": {\n${lines.join(",\n")}\n  }\n}\n`;
}

/** Tools whose whole definition grew past its row plus the slack. */
export function grownTools(now: Measured, rows: BudgetRows): string[] {
  return Object.entries(now.tools)
    .filter(([name, c]) => name in rows && c > rows[name]!.chars + SLACK_CHARS)
    .map(
      ([name, c]) =>
        `${name}: ${Math.round(rows[name]!.chars / 4)} -> ${Math.round(c / 4)} tok`
    );
}

/** Tools with no row, and rows with no tool. */
export function missingRows(
  now: Measured,
  rows: BudgetRows
): { fresh: string[]; gone: string[] } {
  return {
    fresh: Object.keys(now.tools).filter((n) => !(n in rows)),
    gone: Object.keys(rows).filter((n) => !(n in now.tools)),
  };
}

/**
 * The entry total over its cap (rows' sum + slack), or null. `grew` names each
 * tool whose entry size is above its own row (a tool with no row counts from
 * 0), so a red says which tool to look at, not just the total.
 */
export function entryOverCap(
  now: Measured,
  rows: BudgetRows
): { now: number; cap: number; grew: string[] } | null {
  const cap = baselineEntryTotal(rows) + ENTRY_SLACK_CHARS;
  const n = sumEntry(now.entry);
  if (n <= cap) return null;
  const grew = Object.entries(now.entry)
    .filter(([name, c]) => c > (rows[name]?.entry ?? 0))
    .map(([name, c]) => `${name}: ${rows[name]?.entry ?? 0} -> ${c} chars`);
  return { now: n, cap, grew };
}

/** Types for finding-rule.mjs (the page-timing finding rule). */
export interface NightEntry {
  night: string;
  status: "ok" | "timeout" | "error" | "no-signal";
  medianMs: number | null;
  noisy?: boolean;
}
export type Verdict =
  | "learning"
  | "ok"
  | "regressed-unconfirmed"
  | "file-regression"
  | "file-cliff"
  | "file-does-not-draw"
  | "recovered-note";
export interface Judgement {
  verdict: Verdict;
  baselineMs?: number;
  tonightMs?: number;
  ratio?: number;
  [extra: string]: unknown;
}
export const RULE: Readonly<{
  baselineNights: number;
  minNights: number;
  ratio: number;
  floorMs: number;
  cliffRatio: number;
  recoverRatio: number;
  recoverNights: number;
}>;
export const VERDICTS: readonly Verdict[];
export function median(values: number[]): number | null;
export function isRegressed(
  ms: number,
  baseline: number,
  rule?: typeof RULE
): boolean;
export function judgeKey(
  history: NightEntry[],
  tonight: NightEntry,
  rule?: typeof RULE
): Judgement;
export function evaluate(
  series: Record<string, NightEntry[]>,
  tonight: Record<string, NightEntry>,
  rule?: typeof RULE
): Array<Judgement & { key: string }>;

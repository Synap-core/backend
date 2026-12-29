/**
 * What the script-once page shows, derived from what the pod answers. Pure:
 * no React, no fetch.
 *
 * The page reads two things of ONE request: where it stands
 * (`scriptOnce.status`: a state, an exit code, a duration) and, while it
 * still waits for the person, its card (`scriptOnce.awaiting`: the script in
 * clear and the `binding` an approval must carry back). The view is a
 * function of both, so a request that was answered, refused, ended or
 * changed is said as such and never offers Approve.
 */

/** The card the pod shows (`scriptOnce.awaiting`'s item), the fields drawn here. */
export interface ScriptOnceCardFacts {
  id: string;
  purpose: string;
  whereToFind: string | null;
  interpreter: string;
  script: string;
  scriptSha256: string;
  envName: string;
  timeoutSeconds: number;
  /** true: the script runs with the person's real HOME; false: a private empty one. */
  useMyLogins: boolean;
  touches: string[];
  computer: { id: string; name: string | null; seat: string | null };
  /** Sent back, as the card gave it, with an approval. */
  binding: string;
  askedBy: { id: string | null; name: string };
  askedAt: string;
  expiresAt: string;
  honestLimit: string;
  touchesNote: string;
}

/** `scriptOnce.status`'s answer (`ScriptOnceStatusAnswer`). */
export interface ScriptOnceStatusFacts {
  id: string;
  state:
    | "awaiting_approval"
    | "queued"
    | "running"
    | "succeeded"
    | "failed"
    | "refused"
    | "expired";
  exitCode: number | null;
  durationMs: number | null;
  reason: string | null;
  useMyLogins: boolean;
}

/** A read of the pod: in flight, failed, or answered (null = nothing there). */
export type Read<T> =
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ok"; data: T };

export type AfterState = Exclude<
  ScriptOnceStatusFacts["state"],
  "awaiting_approval"
>;

export type ScriptOnceView =
  | { kind: "loading" }
  | { kind: "failed" }
  /** No such request for this person (a wrong link, or another person's). */
  | { kind: "gone" }
  /** Waiting for the person: Approve and Refuse are offered, for THIS card. */
  | { kind: "ask"; card: ScriptOnceCardFacts }
  /** The request is not what was first shown: no Approve until it is read again. */
  | { kind: "changed" }
  /** Answered or ended: where it stands now. */
  | {
      kind: "after";
      state: AfterState;
      exitCode: number | null;
      durationMs: number | null;
    };

/**
 * The view. `shownBinding` is the binding of the card the person first saw on
 * this page (null until one was): a card whose binding moved since is not the
 * one they read, so it never offers Approve.
 */
export function scriptOnceView(args: {
  status: Read<ScriptOnceStatusFacts | null>;
  card: Read<ScriptOnceCardFacts | null>;
  shownBinding: string | null;
}): ScriptOnceView {
  const { status, card, shownBinding } = args;
  if (status.state === "failed") return { kind: "failed" };
  if (status.state === "loading") return { kind: "loading" };
  if (status.data === null) return { kind: "gone" };
  const s = status.data;
  if (s.state !== "awaiting_approval") {
    return {
      kind: "after",
      state: s.state,
      exitCode: s.exitCode,
      durationMs: s.durationMs,
    };
  }
  if (card.state === "failed") return { kind: "failed" };
  // The card is read while the request waits; it may have been answered a
  // moment ago (the next status read says how).
  if (card.state === "loading" || card.data === null)
    return { kind: "loading" };
  if (shownBinding !== null && card.data.binding !== shownBinding)
    return { kind: "changed" };
  return { kind: "ask", card: card.data };
}

/** The sentence parts of an outcome: seconds with one decimal, e.g. "1.5". */
export function seconds(durationMs: number | null): string | null {
  return durationMs === null ? null : (durationMs / 1000).toFixed(1);
}

/** More spaces than this in a row are marked on the card. */
export const LONG_SPACE_RUN = 20;
/** More blank lines than this in a row are marked on the card. */
export const LONG_BLANK_RUN = 5;

/** One line of the script as drawn: its text cut at each marked run of spaces. */
export interface ScriptLine {
  n: number;
  /** In order; their `text` joined is the line, byte for byte. */
  parts: Array<{ text: string; longSpaces: boolean }>;
}

export interface ScriptReading {
  lines: ScriptLine[];
  /** What to look at closely, as facts for a sentence each. */
  spaceRuns: Array<{ line: number; count: number }>;
  blankRuns: Array<{ from: number; to: number; count: number }>;
}

/**
 * The script as the card draws it: numbered lines, each cut only to mark a run
 * of more than {@link LONG_SPACE_RUN} spaces, plus the runs of more than
 * {@link LONG_BLANK_RUN} blank lines. Nothing is dropped: the lines joined by
 * a newline are the script as filed.
 */
export function readScript(script: string): ScriptReading {
  const raw = script.split("\n");
  const lines: ScriptLine[] = [];
  const spaceRuns: ScriptReading["spaceRuns"] = [];
  raw.forEach((text, i) => {
    const parts: ScriptLine["parts"] = [];
    const re = new RegExp(` {${LONG_SPACE_RUN + 1},}`, "g");
    let at = 0;
    for (const m of text.matchAll(re)) {
      if (m.index! > at)
        parts.push({ text: text.slice(at, m.index), longSpaces: false });
      parts.push({ text: m[0], longSpaces: true });
      spaceRuns.push({ line: i + 1, count: m[0].length });
      at = m.index! + m[0].length;
    }
    if (at < text.length || parts.length === 0)
      parts.push({ text: text.slice(at), longSpaces: false });
    lines.push({ n: i + 1, parts });
  });
  const blankRuns: ScriptReading["blankRuns"] = [];
  let start = -1;
  const close = (end: number) => {
    if (start >= 0 && end - start + 1 > LONG_BLANK_RUN)
      blankRuns.push({ from: start + 1, to: end + 1, count: end - start + 1 });
    start = -1;
  };
  raw.forEach((text, i) => {
    if (text.trim() === "") {
      if (start < 0) start = i;
    } else close(i - 1);
  });
  close(raw.length - 1);
  return { lines, spaceRuns, blankRuns };
}

/** The pod's refusal code of a tRPC error (`data.reasonCode`), or null. */
export function reasonCodeOf(err: unknown): string | null {
  const data = (err as { data?: { reasonCode?: unknown } | null } | null)?.data;
  return typeof data?.reasonCode === "string" ? data.reasonCode : null;
}

/** Did the pod refuse because the request moved since the card was shown? */
export function isChangedSinceShown(err: unknown): boolean {
  return reasonCodeOf(err) === "changed_since_shown";
}

/** Was the request gone (answered, refused or ended) when the approval came? */
export function isGone(err: unknown): boolean {
  return reasonCodeOf(err) === "not_found";
}

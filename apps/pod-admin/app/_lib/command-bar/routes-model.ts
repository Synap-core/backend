/**
 * What the pod's ONE input offers under what was typed, pure (Home D2,
 * founder 9 Dec 2026: "a router for the user"). Both placements run these
 * rules: Home's pill and the ⌘K bar.
 *
 * The list, in a fixed order the page decides (no door ranks the routes
 * against each other yet):
 *   1. a process the words match strongly ("Run …"), when there is one;
 *   2. what the pod found (capped by the placement);
 *   3. "Start a session on this goal";
 *   4. "Keep as a note".
 * Enter takes the first row, once the list has settled for the words typed.
 *
 * An attachment has no door to a find, and none to a process run: with one
 * attached, the list offers only the routes that can carry it. "Start work
 * on" carries it only when the session will sit in a space that can hold the
 * file (`SESSION_FROM_WORDS_HOLDS_FILE`): a route known to lose the file is
 * not offered.
 */

import {
  isCredentialFieldName,
  playbookParamFieldType,
} from "@synap-core/types/ask";
import { humanizeToken } from "@synap-core/types/vocabulary";

import { uploadRefusal, type SentFile, type Words } from "./attach-model";
import type { CommandBarCopyKey } from "./copy";

/** Words shorter than this start nothing (the find door's own floor). */
export const ROUTE_MIN_CHARS = 2;
/** A note's title is its first line, cut here; the whole text is its body. */
export const NOTE_TITLE_MAX = 80;
/**
 * A process leads the list only when at least this many of the person's
 * words are found in it (the match door reads its name, description and
 * triggers together; it does not say which). One shared word is how most
 * processes match most sentences.
 */
export const STRONG_MATCH_TERMS = 2;

/**
 * Whether a session started from the input's words lands in a space that can
 * hold a file. Today it does not, and that is known before the act: the start
 * door places a session by what the start names (its playbook, subject,
 * parent or project, `resolve-session-workspace.ts`), this input names none
 * of them, and the upload door refuses a file with no space (finding
 * 7d60729a). When a start from here can name a space, this becomes a read.
 */
export const SESSION_FROM_WORDS_HOLDS_FILE = false;

// ─── The matched process ────────────────────────────────────────────────────

/** The fields of a `playbooks.match` row the list reads. */
export interface ProcessMatchLike {
  id: string;
  name: string;
  reason: string;
  scope: string;
  runsWithoutSubject: boolean;
  workspaceId: string | null;
  params: unknown;
  signals: ReadonlyArray<{ type: string; terms?: readonly string[] }>;
}

/** One input the process declares it needs and has no default for. */
export interface ProcessInput {
  name: string;
  label: string;
  /** `text` | `number` | `boolean` | `enum` (the form field kinds). */
  field: "text" | "number" | "boolean" | "enum";
  options: string[];
}

/**
 * How the process row acts:
 *   run   nothing to ask: choosing it runs the process;
 *   ask   it needs inputs this list can ask for: choosing it opens that step;
 *   page  it cannot start from words alone (it works on a record, it is a
 *         project's method, or it needs a record picked): choosing it opens
 *         the process's own page.
 */
export type ProcessAct =
  { act: "run" } | { act: "ask"; inputs: ProcessInput[] } | { act: "page" };

interface DeclaredParam {
  name: string;
  label?: string;
  type?: string;
  required?: boolean;
  default?: unknown;
  options?: string[];
}

function declaredParams(params: unknown): DeclaredParam[] {
  if (!Array.isArray(params)) return [];
  return params.filter(
    (p): p is DeclaredParam =>
      !!p && typeof p === "object" && typeof p.name === "string"
  );
}

/** The inputs a run would be refused without (`required`, no default). */
export function requiredInputs(params: unknown): DeclaredParam[] {
  return declaredParams(params).filter(
    (p) => p.required === true && absent(p.default)
  );
}

/** No value, as the run door reads it (`isAbsentParamValue`, playbooks). */
function absent(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "")
  );
}

export function processAct(process: ProcessMatchLike): ProcessAct {
  if (process.scope !== "session" || !process.runsWithoutSubject) {
    return { act: "page" };
  }
  const inputs: ProcessInput[] = [];
  for (const p of requiredInputs(process.params)) {
    // A record to pick, or a secret: neither is asked in a list of rows.
    const mapped = playbookParamFieldType(p.type);
    if (
      mapped === "entity-link" ||
      isCredentialFieldName(p.name) ||
      isCredentialFieldName(p.label)
    ) {
      return { act: "page" };
    }
    const options = (p.options ?? []).filter(
      (o) => typeof o === "string" && o.length > 0
    );
    // A choice that declares no option takes any text, as the run does.
    const field = mapped === "enum" && options.length === 0 ? "text" : mapped;
    inputs.push({
      name: p.name,
      label: p.label?.trim() || humanizeToken(p.name),
      field: field as ProcessInput["field"],
      options,
    });
  }
  return inputs.length > 0 ? { act: "ask", inputs } : { act: "run" };
}

/**
 * The process that leads the list: the door's best row, only when the
 * person's own words match it strongly. `null` = no process row.
 */
export function leadingProcess<P extends ProcessMatchLike>(
  matches: readonly P[] | undefined
): P | null {
  const best = matches?.[0];
  if (!best) return null;
  const named = new Set(
    best.signals
      .filter((s) => s.type === "intent")
      .flatMap((s) => s.terms ?? [])
  );
  return named.size >= STRONG_MATCH_TERMS ? best : null;
}

// ─── The list ───────────────────────────────────────────────────────────────

export type IntentRow<F, P extends ProcessMatchLike = ProcessMatchLike> =
  | { kind: "find"; key: string; result: F }
  | { kind: "process"; key: string; process: P; how: ProcessAct }
  | { kind: "session"; key: "route-session" }
  | { kind: "note"; key: "route-note" };

export function intentRows<F, P extends ProcessMatchLike>(input: {
  typed: string;
  find: readonly F[];
  findKey: (result: F) => string;
  process: P | null;
  attached: boolean;
  /**
   * With a file: whether a session started here will hold it. Left out, the
   * input's own answer (`SESSION_FROM_WORDS_HOLDS_FILE`).
   */
  sessionHoldsFile?: boolean;
  /** The find rows this placement draws (the pill caps, the bar does not). */
  cap?: number;
}): IntentRow<F, P>[] {
  const { typed, attached } = input;
  const words = typed.length >= ROUTE_MIN_CHARS;
  const rows: IntentRow<F, P>[] = [];
  if (!attached) {
    if (words && input.process) {
      rows.push({
        kind: "process",
        key: `process-${input.process.id}`,
        process: input.process,
        how: processAct(input.process),
      });
    }
    const find =
      input.cap === undefined ? input.find : input.find.slice(0, input.cap);
    for (const result of find) {
      rows.push({ kind: "find", key: input.findKey(result), result });
    }
  }
  // A session needs a goal in words, and with a file a space to hold it; a
  // note can be the attachment alone.
  const holdsFile = input.sessionHoldsFile ?? SESSION_FROM_WORDS_HOLDS_FILE;
  if (words && (!attached || holdsFile)) {
    rows.push({ kind: "session", key: "route-session" });
  }
  if (words || attached) rows.push({ kind: "note", key: "route-note" });
  return rows;
}

/** The highlighted row after a key: clamped to the rows drawn. */
export function moveHighlight(
  active: number,
  key: "ArrowDown" | "ArrowUp",
  rows: number
): number {
  if (rows <= 0) return 0;
  const next = key === "ArrowDown" ? active + 1 : active - 1;
  return Math.min(Math.max(next, 0), rows - 1);
}

/**
 * Whether a route row was already filed for approval. That is success: the
 * same row is never sent a second time for the same words.
 */
export function alreadyFiled(
  row: { key: string },
  filed: ReadonlySet<string>
): boolean {
  return filed.has(row.key);
}

/**
 * Whether Enter (and the send button) may act. Rows arrive late (the find
 * and the match are asked after a pause): until both have answered for the
 * words typed, the first row can still change under the key, and a route
 * WRITES. A find row is safe at any time: it only opens a page.
 */
export function canTake(
  row: { kind: string } | undefined,
  settling: boolean
): boolean {
  if (!row) return false;
  return row.kind === "find" || !settling;
}

// ─── What a route answers ───────────────────────────────────────────────────

/** A note's title: its first line, cut on a word. */
export function noteTitle(text: string, fallback: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!line) return fallback;
  if (line.length <= NOTE_TITLE_MAX) return line;
  const cut = line.slice(0, NOTE_TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > NOTE_TITLE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * What the list says after a route was taken. `go` = the work exists and has
 * a page: land on it. `said` = stay and say what happened, with a door.
 *   wait  a request was filed for approval: success, never sent again.
 */
export type RouteOutcome =
  | { kind: "go"; to: { object: "session"; id: string } }
  | {
      kind: "said";
      tone: "ok" | "wait" | "fail";
      /** A catalog key of `command-bar/copy.ts`, or the pod's own words. */
      message:
        | { key: CommandBarCopyKey; vars?: Record<string, string> }
        | { text: string };
      /** The pod's own words about a failure: a detail, never the headline. */
      detail?: string;
      /** A detail in our own words (why a file did not go). */
      detailWords?: Words;
      /**
       * The route's own act happened (the note is kept) although the tone is
       * `fail`: only its file did not follow. The input lets go of the words.
       */
      kept?: true;
      door?: {
        key: CommandBarCopyKey;
        to: { object: "session" | "entity" | "proposal"; id: string };
      };
    };

/** The fields of a `playbooks.run` answer the list reads. */
export interface RunAnswerLike {
  status: string;
  message: string;
  proposalId: string | null;
  session: { id: string } | null;
}

export function runOutcome(name: string, answer: RunAnswerLike): RouteOutcome {
  if (answer.status === "running" && answer.session) {
    return { kind: "go", to: { object: "session", id: answer.session.id } };
  }
  if (answer.status === "proposed" || answer.status === "generated") {
    return {
      kind: "said",
      tone: "wait",
      message:
        answer.status === "proposed"
          ? { key: "route.run.proposed", vars: { name } }
          : { text: answer.message },
      ...(answer.proposalId
        ? {
            door: {
              key: "route.door.request",
              to: { object: "proposal", id: answer.proposalId },
            },
          }
        : {}),
    };
  }
  // already_running, draft: a session exists, the pod says which. blocked,
  // skipped: nothing started, the pod says why.
  return {
    kind: "said",
    tone: answer.session ? "ok" : "fail",
    message: { text: answer.message },
    ...(answer.session
      ? {
          door: {
            key: "route.door.session",
            to: { object: "session", id: answer.session.id },
          },
        }
      : {}),
  };
}

/** The fields of a `capture.execute` answer the list reads. */
export interface KeepAnswerLike {
  status: string;
  created: ReadonlyArray<{ entityId: string; linked?: boolean }>;
  proposalIds?: readonly string[];
  proposalId?: string | null;
  /** What happened to the file sent with the note (`keepRaw` + `file`). */
  sourceFile?: {
    status: string;
    proposalId?: string;
    reason?: string;
  };
}

/**
 * `attached`: the note was sent with a file. The door keeps the note first
 * and says apart what happened to the file: a kept note whose file did not
 * follow is never said as "kept, with its file".
 */
export function keepOutcome(
  answer: KeepAnswerLike,
  attached = false
): RouteOutcome {
  if (answer.status === "proposed") {
    const proposalId = answer.proposalIds?.[0] ?? answer.proposalId ?? null;
    return {
      kind: "said",
      tone: "wait",
      message: {
        key: attached ? "route.keep.proposedFile" : "route.keep.proposed",
      },
      ...(proposalId
        ? {
            door: {
              key: "route.door.request",
              to: { object: "proposal", id: proposalId },
            },
          }
        : {}),
    };
  }
  const note = answer.created[0];
  // "applied" with nothing created is not a note kept: never said as one.
  if (!note) {
    return { kind: "said", tone: "fail", message: { key: "route.keep.none" } };
  }
  const noteDoor = {
    key: "route.door.note",
    to: { object: "entity", id: note.entityId },
  } as const;
  if (attached) {
    const file = answer.sourceFile;
    if (file?.status === "stored") {
      return {
        kind: "said",
        tone: "ok",
        message: { key: "route.keepFile.done" },
        door: noteDoor,
      };
    }
    if (file?.status === "proposed") {
      return {
        kind: "said",
        tone: "wait",
        message: { key: "route.keepFile.proposed" },
        door: file.proposalId
          ? {
              key: "route.door.request",
              to: { object: "proposal", id: file.proposalId },
            }
          : noteDoor,
      };
    }
    // Denied, failed, or the door said nothing about the file: not stored.
    return {
      kind: "said",
      tone: "fail",
      kept: true,
      message: {
        key:
          file?.status === "denied"
            ? "route.keepFile.denied"
            : "route.keepFile.failed",
      },
      ...(file?.reason ? { detail: file.reason } : {}),
      door: noteDoor,
    };
  }
  return {
    kind: "said",
    tone: "ok",
    message: { key: note.linked ? "route.keep.already" : "route.keep.done" },
    door: noteDoor,
  };
}

/**
 * What a session started WITH a file says: the session exists either way.
 * `no-space`: it is in no space, so the upload door has nowhere to keep the
 * file. A file that went lands on the session like any other start.
 */
export function sessionFileOutcome(
  sessionId: string,
  sent: SentFile | "no-space"
): RouteOutcome {
  const to = { object: "session", id: sessionId } as const;
  if (sent !== "no-space" && sent.ok) return { kind: "go", to };
  return {
    kind: "said",
    tone: "fail",
    kept: true,
    message: {
      key:
        sent === "no-space"
          ? "route.session.fileNoSpace"
          : "route.session.fileFailed",
    },
    ...(sent === "no-space" ? {} : { detailWords: uploadRefusal(sent.status) }),
    door: { key: "route.door.session", to },
  };
}

/** A route that failed: said in our words, the pod's own as the detail. */
export function failedOutcome(
  error: unknown,
  key: CommandBarCopyKey
): RouteOutcome {
  const detail =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message).trim()
      : "";
  return {
    kind: "said",
    tone: "fail",
    message: { key },
    ...(detail ? { detail } : {}),
  };
}

/**
 * What the pod's ONE input offers under what was typed, pure (Home D2,
 * founder 9 Dec 2026: "a router for the user"). Both placements run these
 * rules: Home's pill and the ⌘K bar.
 *
 * The list, in a fixed order the page decides (no door ranks the routes
 * against each other yet), in three groups:
 *   Open        what the pod found (capped by the placement);
 *   Start work  a process the words match strongly, when there is one, then
 *               "Start work on";
 *   Keep        "Keep as a note".
 *
 * Enter never writes by default (reviews of 14 Dec 2026, F1 F2 C2 C13). The
 * row Enter takes by default is the first DOOR: a found row, or a process row
 * that opens its page or its ask form (`defaultHighlight`). A row that writes
 * (`rowWrites`: Run a process, Start work on, Keep as a note) is taken only
 * by an explicit act: ArrowDown to it then Enter, a click, or Cmd/Ctrl+Enter
 * (`startRow`). With no door in the list no row is highlighted and Enter
 * does nothing.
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
import { isStrongWordMatch } from "@synap-core/types/processes";
import { humanizeToken } from "@synap-core/types/vocabulary";

import { uploadRefusal, type SentFile, type Words } from "./attach-model";
import type { CommandBarCopyKey } from "./copy";
import { readableError } from "../../../lib/format";

/** Words shorter than this start nothing (the find door's own floor). */
export const ROUTE_MIN_CHARS = 2;
/** A note's title is its first line, cut here; the whole text is its body. */
export const NOTE_TITLE_MAX = 80;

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
  /** `text` | `number` | `boolean` | `enum` (the form field kinds), or `record`. */
  field: "text" | "number" | "boolean" | "enum" | "record";
  options: string[];
  /** With `field: "record"`: which records can be chosen, and where one is kept. */
  record?: RecordNeed;
}

/** The record a start is about, when nothing names it yet. */
export interface RecordNeed {
  /** The kind (or role) it must be. */
  kind: string;
  /** `pod`: a new one is shared by every space; `workspace`: kept in this one. */
  scope: "pod" | "workspace";
  /** `kind` is a role: a record that exists can be given it. */
  role: boolean;
  /** The space the run happens in: a record of another space is refused there. */
  workspaceId: string;
}

/**
 * What the person answered: one that exists; one that exists and is given the
 * role first; or a new one, `beside` the ones of that name they were shown.
 */
export type RecordAnswer =
  | { id: string }
  | { attach: string; name: string }
  | { create: string; beside: string[] };

/**
 * Records put first in the form after a try: the one it created, and the ones
 * the pod then said it looks like. `pick` is already chosen.
 */
export interface RecordOffer {
  /** What happened, in the catalog's words. */
  note: { key: "ask.record.made" | "ask.record.madeTwin"; name: string };
  rows: Array<{ id: string; title: string; kind: string; made: boolean }>;
  pick: string | null;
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

/**
 * The first required input no start form asks for, and why: a record to pick,
 * or a secret. `null` when it can ask for all of them.
 */
export function unaskableInput(
  params: unknown
): { label: string; what: "record" | "secret" } | null {
  for (const p of requiredInputs(params)) {
    const what =
      isCredentialFieldName(p.name) || isCredentialFieldName(p.label)
        ? "secret"
        : playbookParamFieldType(p.type) === "entity-link"
          ? "record"
          : null;
    if (what) return { label: p.label?.trim() || humanizeToken(p.name), what };
  }
  return null;
}

export function processAct(process: ProcessMatchLike): ProcessAct {
  if (process.scope !== "session" || !process.runsWithoutSubject) {
    return { act: "page" };
  }
  if (unaskableInput(process.params)) return { act: "page" };
  const inputs: ProcessInput[] = [];
  for (const p of requiredInputs(process.params)) {
    const mapped = playbookParamFieldType(p.type);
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
  return isStrongWordMatch(best.signals) ? best : null;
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
    const find =
      input.cap === undefined ? input.find : input.find.slice(0, input.cap);
    for (const result of find) {
      rows.push({ kind: "find", key: input.findKey(result), result });
    }
    if (words && input.process) {
      rows.push({
        kind: "process",
        key: `process-${input.process.id}`,
        process: input.process,
        how: processAct(input.process),
      });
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

/** The three headed groups of the list, in the order they are drawn. */
export const ROW_GROUPS = ["open", "start", "keep"] as const;
export type RowGroup = (typeof ROW_GROUPS)[number];

export function rowGroup(row: { kind: string }): RowGroup {
  if (row.kind === "find") return "open";
  return row.kind === "note" ? "keep" : "start";
}

/**
 * Whether taking the row WRITES to the pod (runs a process, starts a session,
 * keeps a note). A found row, and a process row that opens its page or its
 * ask form, are doors: they write nothing.
 */
export function rowWrites(row: {
  kind: string;
  how?: { act: string };
}): boolean {
  if (row.kind === "find") return false;
  if (row.kind === "process") return row.how?.act === "run";
  return true;
}

/**
 * The row Enter takes when the person highlighted none: the first door.
 * `-1` = no row is highlighted (the list holds only rows that write).
 */
export function defaultHighlight(
  rows: ReadonlyArray<{ kind: string; how?: { act: string } }>
): number {
  return rows.findIndex((row) => !rowWrites(row));
}

/**
 * The row Cmd/Ctrl+Enter takes: the highlighted row when it is a route, else
 * the first route of the list ("Start work" before "Keep"). `-1` = none.
 */
export function startRow(
  rows: ReadonlyArray<{ kind: string }>,
  active: number
): number {
  if (rows[active] && rows[active]!.kind !== "find") return active;
  return rows.findIndex((row) => row.kind !== "find");
}

/**
 * The highlighted row after a key: clamped to the rows drawn. From no
 * highlight (`-1`), ArrowDown takes the first row and ArrowUp none.
 */
export function moveHighlight(
  active: number,
  key: "ArrowDown" | "ArrowUp",
  rows: number
): number {
  if (rows <= 0) return -1;
  if (active < 0) return key === "ArrowDown" ? 0 : -1;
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
 * Whether a row may be taken now. Rows arrive late (the lists, the find and
 * the match are asked after a pause): until all have answered for the words
 * typed, the rows can still change under the key, and a route WRITES. A find
 * row is safe at any time: it only opens a page, and it is drawn only for
 * the words typed.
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
      /** A catalog key of `command-bar/copy.ts`: never the pod's sentence. */
      message: { key: CommandBarCopyKey; vars?: Record<string, string> };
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

/**
 * The pod's run door answers each status with its own English sentence
 * (`playbooks.run`): the headline here is the catalog's, by status. The pod's
 * sentence stays a detail only where nothing started, as its reason.
 */
const RUN_SAID: Record<string, CommandBarCopyKey> = {
  proposed: "route.run.proposed",
  generated: "route.run.generated",
  already_running: "route.run.alreadyRunning",
  draft: "route.run.draft",
  skipped: "route.run.skipped",
  blocked: "route.run.blocked",
};

export function runOutcome(name: string, answer: RunAnswerLike): RouteOutcome {
  if (answer.status === "running" && answer.session) {
    return { kind: "go", to: { object: "session", id: answer.session.id } };
  }
  const key = RUN_SAID[answer.status] ?? "route.run.notStarted";
  if (answer.status === "proposed" || answer.status === "generated") {
    return {
      kind: "said",
      tone: "wait",
      message: { key, vars: { name } },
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
  // already_running, draft: a session exists, with its door. blocked,
  // skipped: nothing started, the pod's own words say why.
  const why = answer.message.trim();
  return {
    kind: "said",
    tone: answer.session ? "ok" : "fail",
    message: { key, vars: { name } },
    ...(answer.session
      ? {
          door: {
            key: "route.door.session",
            to: { object: "session", id: answer.session.id },
          },
        }
      : why
        ? { detail: why }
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
  const detail = readableError(
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : null
  );
  return {
    kind: "said",
    tone: "fail",
    message: { key },
    ...(detail ? { detail } : {}),
  };
}

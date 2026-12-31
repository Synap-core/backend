/**
 * What was SAID stays the person's: the frame reads whose procedure also
 * carries a conversation, answered without it.
 *
 * `CELL_BRIDGE_SYNAP_ONLY_READ_OPS` keeps whole reads (a channel, a request)
 * for Synap's own renderers. The reads here answer any cell, page or board
 * that declares them, and say what a session is, where it stands and what it
 * waits on; the words of its room, of its questions' answers and of its
 * requests go to Synap's own alone (rule 14 of the frame read door).
 *
 * A session, its sections and its questions are ALLOWLISTS: each field told is
 * named here, so one added later is not told by default. The needs-you rows
 * and a space's page are not: a Home draws them whole, and only an answer
 * relayed for the person is taken out.
 */
import type { AskSlotAnswer } from "@synap-core/types/ask";
import {
  playbookStagesFrame,
  type CellBridgeReadOp,
} from "@synap-core/types/cell-bridge";
import type { PacketSection } from "../focus-sessions/continuation-packet.js";
import type { readLeanSession } from "../focus-sessions/session-lean.js";

/** The reads trimmed here. Every other read answers every surface alike. */
export const FRAME_READS_WITH_WORDS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>([
    "sessions.get",
    "sessions.list",
    "sessions.ask",
    "attention.needsYou",
    "lens.page",
  ]);

const WITHHELD = {
  status: "unavailable" as const,
  reason: "Only Synap's own renderers read what was said.",
};

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row =>
  !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);

/** How many, never which: a section's words are its items. */
const countOnly = (section: PacketSection<unknown>): PacketSection<never> =>
  section.status === "ok"
    ? { status: section.status, total: section.total, items: [] }
    : section;

/** The named fields of a row, each only when the row has it. */
function only<T extends object, K extends keyof T>(
  row: T,
  fields: readonly K[]
): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const field of fields)
    if (row[field] !== undefined) out[field] = row[field];
  return out;
}

/** A section with each item cut to its named fields. */
const items = <T extends object, K extends keyof T>(
  section: PacketSection<T>,
  fields: readonly K[]
): PacketSection<Pick<T, K>> =>
  section.status === "ok"
    ? {
        status: section.status,
        total: section.total,
        items: section.items.map((item) => only(item, fields)),
      }
    : section;

/** A session's lean read: what it is, where it stands, how much it waits on. */
export function leanWithoutWords(
  lean: Awaited<ReturnType<typeof readLeanSession>>
) {
  const { continuation: c, outcomes, cost } = lean;
  const { live } = c;
  return {
    continuation: {
      version: c.version,
      detail: c.detail,
      session: only(c.session, [
        "id",
        "title",
        "displayTitle",
        "goal",
        "status",
        "statusLabel",
        "kind",
        "currentStage",
        "progress",
      ]),
      nextMove: only(c.nextMove, ["kind", "actor"]),
      userMustDecide: {
        owedSlots: countOnly(c.userMustDecide.owedSlots),
        pendingProposals: countOnly(c.userMustDecide.pendingProposals),
      },
      openRoomQuestions: countOnly(c.openRoomQuestions),
      blockedBy: items(c.blockedBy, [
        "id",
        "title",
        "status",
        "statusLabel",
        "closedAs",
        "skipped",
      ]),
      waitingOn:
        c.waitingOn.status === "ok"
          ? {
              status: c.waitingOn.status,
              marks: c.waitingOn.marks.map((m) => only(m, ["reason", "count"])),
            }
          : c.waitingOn,
      workUnits: items(c.workUnits, [
        "key",
        "kind",
        "noun",
        "glyph",
        "label",
        "url",
        "state",
        "prState",
      ]),
      room: WITHHELD,
      gates: WITHHELD,
      live:
        live.status === "ok"
          ? {
              ...only(live, [
                "status",
                "state",
                "turnInFlight",
                "since",
                "lastActivityAt",
                "measuredAt",
                "windowMs",
                "runner",
              ]),
              // How the run ended, not the line it wrote about why.
              ended:
                live.ended &&
                only(live.ended, ["result", "labelKey", "exitCode", "at"]),
            }
          : live,
      stageRuns: items(c.stageRuns, [
        "id",
        "stageKey",
        "attempt",
        "status",
        "agent",
        "computer",
        "childSessionId",
        "startedAt",
        "endedAt",
      ]),
    },
    outcomes:
      outcomes.status === "ok"
        ? {
            status: outcomes.status,
            counts: only(outcomes.counts, ["met", "total"]),
            outcomes: outcomes.outcomes.map((o) =>
              only(o, [
                "key",
                "label",
                "kind",
                "owner",
                "met",
                "retired",
                "state",
              ])
            ),
            inputs: outcomes.inputs.map((i) =>
              only(i, [
                "key",
                "label",
                "need",
                "open",
                "answered",
                "blocksOutcomeKey",
                "owedSince",
                "slotLabel",
              ])
            ),
          }
        : outcomes,
    cost,
  };
}

const rowOf = (v: unknown): Row => (isRow(v) ? v : {});
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : []);

/** What a declared output is and where it stands. */
const SLOT_FIELDS = [
  "key",
  "kind",
  "label",
  "icon",
  "owner",
  "optional",
  "status",
  "blockedReason",
  "owedSince",
  "attestedAt",
  "retiredAt",
  "criterionKey",
  "outputKey",
  "paramName",
];

/** The columns of a session a list row tells whole. */
const SESSION_ROW_FIELDS = [
  "id",
  "workspaceId",
  "projectId",
  "trackId",
  "trackStage",
  "subjectEntityId",
  "parentSessionId",
  "playbookId",
  "title",
  "goal",
  "status",
  "kind",
  "progress",
  "currentStage",
  "viewerRole",
  "startedAt",
  "closedAt",
  "createdAt",
  "updatedAt",
];

export function sessionRowWithoutWords(session: unknown): Row {
  const row = rowOf(session);
  return {
    ...only(row, SESSION_ROW_FIELDS),
    stages: playbookStagesFrame(row.stages),
    criteria: rowsOf(row.criteria).map((c) => ({
      ...only(c, ["key", "statement", "required", "stageKey"]),
      check: only(rowOf(c.check), ["kind"]),
    })),
    expectedOutputs: rowsOf(row.expectedOutputs).map((o) =>
      only(o, SLOT_FIELDS)
    ),
    ...(isRow(row.verdict)
      ? {
          verdict: only(row.verdict, [
            "state",
            "total",
            "passed",
            "failed",
            "unmeasured",
            "requiredUnmet",
          ]),
        }
      : {}),
  };
}

/**
 * One question of a session: the question and its asker, not the answer, nor
 * what the asker says it did and looked at (`did`, `show`, `lookedAt`, which
 * the question's fingerprint leaves out too).
 */
export function askWithoutWords(ask: AskSlotAnswer): AskSlotAnswer {
  const slot = rowOf(ask.expectedOutputs[0]);
  const {
    did: _did,
    show: _show,
    lookedAt: _looked,
    ...asked
  } = rowOf(slot.ask);
  return {
    title: ask.title,
    status: ask.status,
    viewerRole: ask.viewerRole,
    participants: ask.participants,
    expectedOutputs: [
      {
        ...only(slot, [
          ...SLOT_FIELDS,
          "why",
          "unblocks",
          "askedBy",
          "askVersion",
          "ref",
          "anchor",
        ]),
        ...(isRow(slot.ask) ? { ask: asked } : {}),
      },
    ],
  };
}

/**
 * The needs-you rows and a space's page: what waits, by its title. An answer
 * an agent relayed for the person (`pendingRelay`) is left out wherever a row
 * sits (`signals`, or a class of the page).
 */
export function signalsWithoutWords<T>(answer: T): T {
  if (Array.isArray(answer)) return answer.map(signalsWithoutWords) as T;
  if (!isRow(answer)) return answer;
  return Object.fromEntries(
    Object.entries(answer)
      .filter(([key]) => key !== "pendingRelay")
      .map(([key, value]) => [key, signalsWithoutWords(value)])
  ) as T;
}

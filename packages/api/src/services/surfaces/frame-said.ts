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
 * An ALLOWLIST where the procedure answers a whole row, so a column added to
 * a session later is not told by default.
 */
import type { CellBridgeReadOp } from "@synap-core/types/cell-bridge";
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
const countOnly = <T>(section: PacketSection<T>): PacketSection<T> =>
  section.status === "ok" ? { ...section, items: [] } : section;

/** A session's lean read: what it is, where it stands, how much it waits on. */
export function leanWithoutWords(
  lean: Awaited<ReturnType<typeof readLeanSession>>
) {
  const { continuation: c, outcomes } = lean;
  return {
    ...lean,
    continuation: {
      version: c.version,
      detail: c.detail,
      session: c.session,
      nextMove: { kind: c.nextMove.kind, actor: c.nextMove.actor },
      userMustDecide: {
        ...c.userMustDecide,
        owedSlots: countOnly(c.userMustDecide.owedSlots),
        pendingProposals: countOnly(c.userMustDecide.pendingProposals),
      },
      openRoomQuestions: countOnly(c.openRoomQuestions),
      blockedBy: c.blockedBy,
      waitingOn:
        c.waitingOn.status === "ok"
          ? {
              status: "ok" as const,
              marks: c.waitingOn.marks.map(({ reason, count }) => ({
                reason,
                count,
              })),
            }
          : c.waitingOn,
      workUnits: c.workUnits,
      room: WITHHELD,
      gates: WITHHELD,
      live: c.live,
      stageRuns: c.stageRuns,
    },
    outcomes:
      outcomes.status === "ok"
        ? {
            ...outcomes,
            inputs: outcomes.inputs.map(({ why: _why, ...input }) => input),
          }
        : outcomes,
  };
}

/** A declared output as asked, without what was answered. */
const slotWithoutWords = (slot: unknown): unknown => {
  if (!isRow(slot)) return slot;
  const {
    answer: _answer,
    answerHistory: _history,
    pendingRelay: _relay,
    returnedReason: _returned,
    ...asked
  } = slot;
  return asked;
};

/** The columns of a session a list row tells. */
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
  "stages",
  "criteria",
  "verdict",
  "viewerRole",
  "startedAt",
  "closedAt",
  "createdAt",
  "updatedAt",
] as const;

export function sessionRowWithoutWords(row: unknown): Row {
  const read = isRow(row) ? row : {};
  const out: Row = {};
  for (const field of SESSION_ROW_FIELDS)
    if (read[field] !== undefined) out[field] = read[field];
  if (Array.isArray(read.expectedOutputs))
    out.expectedOutputs = read.expectedOutputs.map(slotWithoutWords);
  return out;
}

/** One question of a session: the question and its asker, not the answer. */
export function askWithoutWords<T extends { expectedOutputs: unknown[] }>(
  ask: T
): T {
  return { ...ask, expectedOutputs: ask.expectedOutputs.map(slotWithoutWords) };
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

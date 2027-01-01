/**
 * What an automation leaves out of what it writes for others, and how its
 * person hears of it (founder decision eff3f76e, 2026-12-26: a conversation
 * reaches a space only when it is shared with it).
 *
 * Never silent, and said to its person ONLY: that a conversation exists is
 * theirs too. In the run, on the step that read (`leftOut`, a step the run's
 * other readers are not shown: `run-content-touches.ts`), and by one notice,
 * which is how they learn that a space stopped being theirs alone. An
 * automation a message would have started opens no run, so there the notice is
 * the only word.
 */
import { and, db, drizzleSql, eq, personOfOwner } from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { OperationalEventTypes } from "@synap/events/event-types";
import { dispatchOwed, oweEvent } from "@synap/events";
import { createLogger } from "@synap-core/core";
import { windowMs } from "@synap-core/types/time";

const logger = createLogger({ module: "left-out-conversations" });

const TOLD_FOR_MS = windowMs("leftOutConversationTold");

/**
 * It read less; a message did not start it; one naming no conversation; it
 * read fewer records (`countNotShared`, the record twin of "read"); or, set to
 * read the whole pod, a record of its space did not start it.
 */
export type LeftOutWhat =
  "read" | "start" | "unnamed" | "records" | "record_start";

export interface LeftOut {
  conversations: number;
  /** The sentence its person reads in the run. */
  note: string;
}

export const notSharedWith = (inSpace: boolean) =>
  inSpace ? "with this space" : "with everybody on this pod";

/** What the step says it left out; nothing when it left nothing out. */
export function leftOut(
  conversations: number,
  workspaceId: string | null
): { leftOut?: LeftOut } {
  if (conversations === 0) return {};
  const what =
    conversations === 1 ? "1 conversation" : `${conversations} conversations`;
  return {
    leftOut: {
      conversations,
      note: `${what} left out: not shared ${notSharedWith(workspaceId !== null)}.`,
    },
  };
}

const isLeftOut = (v: unknown): v is LeftOut =>
  !!v &&
  typeof v === "object" &&
  typeof (v as LeftOut).conversations === "number" &&
  typeof (v as LeftOut).note === "string";

/**
 * A step's output as LATER STEPS read it: without what it left out. A step that
 * passes a whole read on (`{{steps.read.output}}` into a prompt or a text) would
 * else write "3 conversations left out" where others read it. The run's own row
 * keeps it.
 */
export function forLaterSteps<T>(output: T): T {
  if (!output || typeof output !== "object" || Array.isArray(output))
    return output;
  const kept = { ...(output as Record<string, unknown>) };
  if (isLeftOut(kept.leftOut)) delete kept.leftOut;
  // A capability's answer sits one level down.
  const answer = kept.result as Record<string, unknown> | undefined;
  if (isLeftOut(answer?.leftOut)) kept.result = forLaterSteps(answer);
  // A loop's holds the output of each step of each turn.
  if (Array.isArray(kept.results))
    kept.results = kept.results.map((turn: unknown) =>
      turn && typeof turn === "object" && "output" in turn
        ? { ...turn, output: forLaterSteps(turn.output) }
        : turn
    );
  return kept as T;
}

export const leftOutGroupKey = (automationId: string, what: LeftOutWhat) =>
  `automation.${automationId}.left-out.${what}`;

/**
 * Its person is to be told, once in {@link TOLD_FOR_MS}: owes the fact
 * the built-in rule `builtin:left-out-conversation-told` answers. The fact is
 * its person's own, in NO space: in one, everybody there would read that the
 * conversation exists. The last FACT counts, not the last notice: a person who
 * muted the notice has none, and every message would owe again. Never throws.
 */
export async function tellLeftOut(p: {
  automationId: string;
  ownerId: string;
  workspaceId: string | null;
  what: LeftOutWhat;
}): Promise<void> {
  try {
    const userId = await personOfOwner(db, p.ownerId);
    if (!userId) return;
    const since = new Date(Date.now() - TOLD_FOR_MS);
    const type = OperationalEventTypes.AUTOMATION_CONVERSATION_LEFT_OUT.type;
    const [told] = await readEvents({ since, types: [type] }, (ev) =>
      db
        .select({ id: ev.c.id })
        .from(ev.from)
        .where(
          and(
            ev.where,
            eq(ev.c.subjectId, p.automationId),
            eq(ev.c.userId, userId),
            drizzleSql`${ev.c.data} ->> 'what' = ${p.what}`
          )
        )
        .limit(1)
    );
    if (told) return;
    const owed = await db.transaction((tx) =>
      oweEvent(tx, {
        subjectType: "automation",
        action: "conversation_left_out",
        subjectId: p.automationId,
        userId,
        workspaceId: null,
        data: { what: p.what, inSpace: p.workspaceId !== null },
        delivery: "full",
      })
    );
    await dispatchOwed(owed);
  } catch (err) {
    logger.warn(
      { err, automationId: p.automationId },
      "could not tell the automation's person what was left out"
    );
  }
}

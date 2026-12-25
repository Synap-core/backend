/**
 * THE PERSON'S OWN CHECK (`check.kind: "human"`) and the question that settles
 * it. Measured 25 Dec 2026: a person chose "Drop" for a lead, and the check
 * "The person chose pursue, nurture or drop" stayed open, because the agent
 * had asked under a key of its own.
 *
 * An answer grades that check only when it is SURE that any answer meets it:
 * the check's own sentence names every option the person was offered, so what
 * it asks is THAT they chose. "The person approved the draft", asked as
 * Approve / Change it, names one of two: "Change it" would be no pass, so
 * nothing is graded. There the agent names the check itself (`unblocksTarget`),
 * and the answer brings the person its grade card (session-unblock-reactor.ts).
 *
 * WHAT IS SHOWN IS WHAT IS APPLIED: the card says before the tap that the
 * choice also confirms the check, in the check's whole sentence, and the tap
 * carries that sentence back ({@link checkConfirmedByTap}). A card that did not
 * say it (an old one, a phone that does not draw it) grades nothing, and so
 * does an answer an agent relayed.
 */
import {
  and,
  db,
  eq,
  focusSessions,
  inArray,
  sessionEvaluations,
} from "@synap/database";
import {
  readCriteria,
  type ExpectedOutput,
  type SessionCriterion,
  type SlotAnswerValue,
} from "@synap/playbooks";
import { askOptionKey, effectiveSlotAsk } from "@synap-core/types/ask";

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Does the sentence hold this word (or words), whole, in any case? */
function names(sentence: string, word: string): boolean {
  const w = word.trim();
  return (
    w.length > 0 &&
    new RegExp(
      `(^|[^\\p{L}\\p{N}])${escaped(w)}($|[^\\p{L}\\p{N}])`,
      "iu"
    ).test(sentence)
  );
}

type Check = Pick<SessionCriterion, "key" | "statement" | "check">;

/** The check a choice also confirms, as the card shows it. */
export interface ConfirmedCheck {
  key: string;
  statement: string;
}

/**
 * The ONE check of the person's that any answer to this question meets, else
 * null (none, or two: then it is not sure). Pure.
 */
export function checkSettledByChoice(
  slot: Pick<ExpectedOutput, "ask"> & Partial<ExpectedOutput>,
  criteria: readonly Check[]
): ConfirmedCheck | null {
  const ask = effectiveSlotAsk(slot);
  if (ask?.mode !== "choose") return null;
  // One option is no choice; free words may say anything.
  if (ask.options.length < 2 || ask.allowOther === true) return null;
  const found = criteria.filter(
    (c) =>
      c.check.kind === "human" &&
      ask.options.every(
        (o) =>
          names(c.statement, o.label) ||
          (o.value !== undefined && names(c.statement, o.value))
      )
  );
  const [one] = found;
  return one && found.length === 1
    ? { key: one.key, statement: one.statement }
    : null;
}

/** `session\u0000criterion` of every grade given in these sessions. */
async function gradedIn(
  userId: string,
  sessionIds: readonly string[]
): Promise<ReadonlySet<string>> {
  const rows = await db
    .select({
      sessionId: sessionEvaluations.sessionId,
      key: sessionEvaluations.criterionKey,
    })
    .from(sessionEvaluations)
    .where(
      and(
        inArray(sessionEvaluations.sessionId, [...sessionIds]),
        eq(sessionEvaluations.userId, userId)
      )
    );
  return new Set(rows.map((r) => `${r.sessionId}\u0000${r.key}`));
}

/**
 * The questions of a page, each with the check its answer also confirms. One
 * read, and only when some question has one: a check already graded is left
 * out, a choice never writes over a grade.
 */
export async function withConfirmedChecks<
  S extends { sessionId: string; ask?: ExpectedOutput["ask"] },
>(
  userId: string,
  sessions: ReadonlyArray<{ id: string; criteria?: unknown }>,
  slots: S[]
): Promise<Array<S & { confirmsCheck?: ConfirmedCheck }>> {
  const criteriaOf = new Map(
    sessions.map((r) => [r.id, readCriteria(r.criteria)])
  );
  const found = slots.map((s) =>
    checkSettledByChoice(s, criteriaOf.get(s.sessionId) ?? [])
  );
  const ids = [
    ...new Set(slots.flatMap((s, i) => (found[i] ? [s.sessionId] : []))),
  ];
  if (ids.length === 0) return slots;
  const graded = await gradedIn(userId, ids);
  return slots.map((s, i) => {
    const check = found[i];
    return check && !graded.has(`${s.sessionId}\u0000${check.key}`)
      ? { ...s, confirmsCheck: check }
      : s;
  });
}

/**
 * The check this tap passes: the card showed it (`shown`), it still says the
 * same, and one of the options was tapped.
 */
export async function checkConfirmedByTap(
  session: { id: string; userId: string; criteria: unknown },
  slot: ExpectedOutput,
  value: SlotAnswerValue | undefined,
  shown: ConfirmedCheck | undefined
): Promise<string | null> {
  if (!shown || slot.owner !== "human") return null;
  const check = checkSettledByChoice(slot, readCriteria(session.criteria));
  if (check?.key !== shown.key || check.statement !== shown.statement) {
    return null;
  }
  const ask = effectiveSlotAsk(slot);
  if (value?.type !== "chip" || ask?.mode !== "choose") return null;
  const picked = askOptionKey(value.chip);
  if (!ask.options.some((o) => askOptionKey(o) === picked)) return null;
  const graded = await gradedIn(session.userId, [session.id]);
  return graded.has(`${session.id}\u0000${check.key}`) ? null : check.key;
}

/**
 * What the agent that just asked is told about the person's own check, before
 * the person answers. `undefined` when the session has none left, or the
 * question is no decision.
 */
export async function personCheckLine(p: {
  sessionId: string;
  userId: string;
  slot: ExpectedOutput;
}): Promise<string | undefined> {
  const mode = effectiveSlotAsk(p.slot)?.mode;
  if (mode !== "choose" && mode !== "confirm") return undefined;
  const [session] = await db
    .select({
      criteria: focusSessions.criteria,
    })
    .from(focusSessions)
    .where(
      and(eq(focusSessions.id, p.sessionId), eq(focusSessions.userId, p.userId))
    )
    .limit(1);
  const mine = readCriteria(session?.criteria).filter(
    (c) => c.check.kind === "human"
  );
  if (mine.length === 0) return undefined;
  const graded = await gradedIn(p.userId, [p.sessionId]);
  const open = mine.filter((c) => !graded.has(`${p.sessionId}\u0000${c.key}`));
  const first = open[0];
  if (!first) return undefined;
  const target = (p.slot as { unblocksTarget?: { criterion?: string } })
    .unblocksTarget?.criterion;
  if (open.some((c) => c.key === target)) return undefined;
  const settled = checkSettledByChoice(p.slot, open);
  if (settled) {
    return `Their card says that the choice also confirms their own check "${settled.key}": answered there, it passes. An answer you relay does not pass it.`;
  }
  return `The answer does not grade the person's own check "${first.key}" ("${first.statement}"). If this question IS that check, say so before they answer: synap_update_session with this question in \`expectedOutputs\` (key ${JSON.stringify(p.slot.key ?? p.slot.label)}) and unblocksTarget {"criterion": "${first.key}"}; they then get its grade card. It never holds your close.`;
}

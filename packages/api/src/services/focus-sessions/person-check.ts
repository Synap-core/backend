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
 * Only the person's own tap comes here, never an answer an agent relayed.
 */
import { and, db, eq, focusSessions } from "@synap/database";
import {
  readCriteria,
  type ExpectedOutput,
  type SessionCriterion,
  type SlotAnswerValue,
} from "@synap/playbooks";
import { askOptionKey, effectiveSlotAsk } from "@synap-core/types/ask";
import { listSessionEvaluations } from "./evaluations/record.js";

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

/**
 * The ONE check of the person's that any answer to this question meets, else
 * null (none, or two: then it is not sure). Pure.
 */
export function checkSettledByChoice(
  slot: ExpectedOutput,
  criteria: readonly Check[]
): string | null {
  const ask = effectiveSlotAsk(slot);
  if (slot.owner !== "human" || ask?.mode !== "choose") return null;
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
  return found.length === 1 ? found[0]!.key : null;
}

/** The person's checks nobody has graded yet. */
async function ungraded(session: {
  id: string;
  userId: string;
  criteria: unknown;
}): Promise<SessionCriterion[]> {
  const mine = readCriteria(session.criteria).filter(
    (c) => c.check.kind === "human"
  );
  if (mine.length === 0) return [];
  const rows = await listSessionEvaluations({
    sessionId: session.id,
    userId: session.userId,
  });
  const graded = new Set(rows.map((r) => r.criterionKey));
  return mine.filter((c) => !graded.has(c.key));
}

/** The check this answer of the person meets: one of the options, tapped. */
export async function checkMetByChoice(
  session: { id: string; userId: string; criteria: unknown },
  slot: ExpectedOutput,
  value: SlotAnswerValue | undefined
): Promise<string | null> {
  const key = checkSettledByChoice(slot, readCriteria(session.criteria));
  const ask = effectiveSlotAsk(slot);
  if (!key || value?.type !== "chip" || ask?.mode !== "choose") return null;
  const picked = askOptionKey(value.chip);
  if (!ask.options.some((o) => askOptionKey(o) === picked)) return null;
  // A grade they already gave stands: a choice never writes over it.
  return (await ungraded(session)).some((c) => c.key === key) ? key : null;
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
      id: focusSessions.id,
      userId: focusSessions.userId,
      criteria: focusSessions.criteria,
    })
    .from(focusSessions)
    .where(
      and(eq(focusSessions.id, p.sessionId), eq(focusSessions.userId, p.userId))
    )
    .limit(1);
  const open = session ? await ungraded(session) : [];
  const first = open[0];
  if (!first) return undefined;
  const target = (p.slot as { unblocksTarget?: { criterion?: string } })
    .unblocksTarget?.criterion;
  if (open.some((c) => c.key === target)) return undefined;
  const settled = checkSettledByChoice(p.slot, open);
  if (settled) return `The answer also passes the person's check "${settled}".`;
  return `The answer does not grade the person's own check "${first.key}" ("${first.statement}"). If this question IS that check, say so before they answer: synap_update_session with this question in \`expectedOutputs\` (key ${JSON.stringify(p.slot.key ?? p.slot.label)}) and unblocksTarget {"criterion": "${first.key}"}; they then get its grade card. It never holds your close.`;
}

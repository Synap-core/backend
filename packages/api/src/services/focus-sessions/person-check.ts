/**
 * THE PERSON'S OWN CHECK (`check.kind: "human"`), and the question an agent asks
 * about it. Measured 25 Dec 2026: a person chose "Drop" for a lead, and the
 * check "The person chose pursue, nurture or drop" stayed open, because nothing
 * tied the question to the check.
 *
 * The AGENT ties them, by naming the check on its question (`unblocksTarget`):
 * the answer then brings the person that check's grade card
 * (session-unblock-reactor.ts), and they grade it. The pod never concludes from
 * an answer that a check is met: neither the options nor the check's sentence
 * say WHICH question the check means, and a no could pass it.
 */
import {
  and,
  db,
  eq,
  focusSessions,
  sessionEvaluations,
} from "@synap/database";
import { readCriteria, type ExpectedOutput } from "@synap/playbooks";
import { effectiveSlotAsk } from "@synap-core/types/ask";

/**
 * What the agent that just asked a decision is told about the person's own
 * check, before they answer. `undefined` when the session has none left to
 * grade, or the question already names one.
 */
export async function personCheckLine(p: {
  sessionId: string;
  userId: string;
  slot: ExpectedOutput;
}): Promise<string | undefined> {
  const mode = effectiveSlotAsk(p.slot)?.mode;
  if (mode !== "choose" && mode !== "confirm") return undefined;
  const [session] = await db
    .select({ criteria: focusSessions.criteria })
    .from(focusSessions)
    .where(
      and(eq(focusSessions.id, p.sessionId), eq(focusSessions.userId, p.userId))
    )
    .limit(1);
  const mine = readCriteria(session?.criteria).filter(
    (c) => c.check.kind === "human"
  );
  if (mine.length === 0) return undefined;
  const rows = await db
    .select({ key: sessionEvaluations.criterionKey })
    .from(sessionEvaluations)
    .where(
      and(
        eq(sessionEvaluations.sessionId, p.sessionId),
        eq(sessionEvaluations.userId, p.userId)
      )
    );
  const graded = new Set(rows.map((r) => r.key));
  const open = mine.filter((c) => !graded.has(c.key));
  const [first] = open;
  if (!first) return undefined;
  const target = (p.slot as { unblocksTarget?: { criterion?: string } })
    .unblocksTarget?.criterion;
  if (open.some((c) => c.key === target)) return undefined;
  return `The answer does not grade the person's own check "${first.key}" ("${first.statement}"). If this question IS about that check, say so before they answer: synap_update_session with this question in \`expectedOutputs\` (key ${JSON.stringify(p.slot.key ?? p.slot.label)}) and unblocksTarget {"criterion": "${first.key}"}; they then get its grade card. It never holds your close.`;
}

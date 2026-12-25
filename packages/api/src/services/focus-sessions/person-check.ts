/**
 * THE PERSON'S OWN CHECK (`check.kind: "human"`) and the question that settles
 * it. Measured 25 Dec 2026: a person chose "Drop" for a lead, and the check
 * "The person chose pursue, nurture or drop" stayed open, because the agent
 * had asked under a key of its own.
 *
 * An answer grades that check only when it is SURE that any answer meets it:
 * the check says, in ONE allowed shape and nothing beside it, that the person
 * chose among exactly the options they were offered ({@link asksWhichOne}).
 * Every other sentence, "The person approved the draft (approve or change it)"
 * among them, may be asking for a yes, which a no would then pass:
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
const QUOTE = "[\"'“”‘’«»]?";
/** The person, and a choosing word directly before the list. */
const CHOSE =
  "(?:the person|the owner|they|la personne)\\s+(?:(?:has|have|a)\\s+)?(?:chose|chosen|picked|selected|answered|decided|choisi|répondu|décidé)(?:\\s+(?:either|between|entre))?\\s*:?\\s*";
/** After the list: nothing, or that the choice is recorded. */
const RECORDED =
  "(?:\\s*,?\\s+(?:and|et)\\s+(?:the|la|le|l['’])\\s*\\p{L}+(?:\\s\\p{L}+)?\\s+(?:records?|keeps?|enregistre|note|garde)\\s+(?:the|their|that|its|le|la|son|sa|leur)\\s+(?:choice|answer|decision|choix|réponse|décision))?\\s*[.!]?\\s*";

/**
 * Is the check THAT the person chose among exactly these options? An allow
 * list of one shape, the whole sentence of it: the person, a choosing word, the
 * options as one list (a comma or "/" between two, "or" / "ou" before the
 * last), then nothing or that the choice is recorded.
 *
 * KNOWN LIMIT: it reads a sentence. The day it proves not enough, a check has
 * to carry its options as data, and until then no tap may confirm one.
 */
function asksWhichOne(
  sentence: string,
  options: ReadonlyArray<{ label: string; value?: string }>
): boolean {
  const names = options.map((o) =>
    [o.label, o.value].flatMap((n) => (n?.trim() ? [escaped(n.trim())] : []))
  );
  const any = names
    .flat()
    .sort((a, b) => b.length - a.length)
    .join("|");
  const one = `${QUOTE}(?:${any})${QUOTE}`;
  const more = options.length - 1;
  const list = new RegExp(
    `^\\s*${CHOSE}(${one}(?:(?:\\s*,\\s*${one}){${more - 1}}\\s*,?\\s+(?:or|ou)\\s+${one}|(?:\\s*/\\s*${one}){${more}}))${RECORDED}$`,
    "iu"
  ).exec(sentence)?.[1];
  if (!list) return false;
  // As many places as options: each option once.
  const given = list
    .split(/\s*,?\s+(?:or|ou)\s+|\s*[,/]\s*/iu)
    .map((g) => g.replace(/^["'“”‘’«»]|["'“”‘’«»]$/gu, ""));
  return names.every(
    (option) =>
      given.filter((g) => new RegExp(`^(?:${option.join("|")})$`, "iu").test(g))
        .length === 1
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
    (c) => c.check.kind === "human" && asksWhichOne(c.statement, ask.options)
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

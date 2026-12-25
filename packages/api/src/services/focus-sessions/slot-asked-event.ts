/**
 * The durable record of an ask AS POSED — `focus_session.slot_asked.completed`.
 *
 * Every door that can hand a slot to the person with a typed `ask`
 * (`blockExpectedOutput`, the wholesale `updateFocusSession` patch, the
 * declared grade slots, the decision-ask reactor) diffs the slot array it
 * writes against the one it locked and OWES one fact per NEWLY posed ask, in
 * the write's own transaction (durable events E2, FULL: `oweSlotsAsked`), so
 * the ask and its record commit together or not at all; the door delivers
 * them after commit (`dispatchOwed`: the history row, then every reactor).
 * "Newly" is the ask's fingerprint changing on a human-owned slot:
 * re-sending the same ask is not a second question.
 *
 * A RE-POSE is not a new question either (live 17 Dec 2026: the same slot
 * asked again with the same `dedupeKey` folded into one card, yet the day
 * count went 50 → 51): the slot was already the person's open question,
 * only its wording changed, and no new notification reaches them
 * (`reposedIn`: a changed `blockedReason` is a new block, and counts). Its fact is still owed (the record says who posed
 * each wording, which the escalation stop reads), stamped `repose: true`, and
 * nothing that counts QUESTIONS (the day cap, `work.asks_per_day`) counts it.
 */

import type { ExpectedOutput, SlotAskCause } from "@synap/playbooks";
import {
  askFingerprint,
  effectiveAskStakes,
  effectiveSlotAsk,
  effectiveSlotUnblocks,
  ASK_UNBLOCKS_DEFAULT,
  type Ask,
  type AskCardSlot,
} from "@synap-core/types/ask";
import { eq, focusSessions, getRequestApiKeyId } from "@synap/database";
import { oweEvent, type OweExecutor, type OwedEvent } from "@synap/events";
import { normalizeExpectedLabel } from "./expected-label.js";
import { isOwedSlot } from "./owed-outputs.js";
import { deriveSlotKeys, isRetiredSlot, storedTwins } from "./slot-keys.js";
import {
  FOCUS_SESSION_SUBJECT_TYPE,
  FOCUS_SESSION_SLOT_ASK_ACTION,
} from "./lifecycle-events.js";

/** Human-owned slots in `after` whose ask is new or changed vs `before`. Pure. */
export function newlyAskedSlots(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[]
): ExpectedOutput[] {
  const prior = new Map<string, ExpectedOutput>();
  for (const o of before) {
    // A WITHDRAWN slot is a record, not a question already asked: the same
    // words filed again under a new key are a new ask and owe their fact.
    if (isRetiredSlot(o)) continue;
    const key = normalizeExpectedLabel(o?.label);
    if (key && !prior.has(key)) prior.set(key, o);
  }
  return after.filter((o) => {
    if (!o || o.owner !== "human" || !o.ask) return false;
    // Born retired (a question whose fact already happened, `stampAskLife`):
    // never posed to the person.
    if (o.retiredAt) return false;
    const was = prior.get(normalizeExpectedLabel(o.label) ?? "");
    if (!was || was.owner !== "human" || !was.ask) return true;
    return askFingerprint(was.ask) !== askFingerprint(o.ask);
  });
}

/**
 * "Was this slot already the person's open question before the write, and
 * does the new wording reach them without a new notification?" — its stored
 * twin (`storedTwins`: key first, then label) was owed with an ask, and the
 * write declares no new block on it. Then a posed ask on it is a RE-POSE (new
 * words, same question), never a new question: the day cap, the fold and
 * `work.asks_per_day` do not count it.
 *
 * A re-pose that CHANGES the slot's `blockedReason` is a new block
 * declaration (the rule `newlyBlockedSlots` reads: human-owned, a reason, not
 * the same reason before), which reaches the person again, so it COUNTS
 * (lead decision, 17 Dec 2026): only a re-wording that sends nothing new is
 * free. Pure.
 */
export function reposedIn(
  before: readonly ExpectedOutput[]
): (o: ExpectedOutput) => boolean {
  const priorOf = storedTwins(before).twinOf;
  return (o) => {
    const was = priorOf(o);
    if (!was || !was.ask || !isOwedSlot(was, before)) return false;
    const reblocked =
      o.owner === "human" &&
      !!o.blockedReason &&
      !(was.owner === "human" && was.blockedReason === o.blockedReason);
    return !reblocked;
  };
}

/**
 * A posed ask's owed fact, whether it re-posed an open question, and whether a
 * playbook declared it (no agent's question).
 */
export type OwedAsk = OwedEvent & { repose: boolean; playbook?: true };

/**
 * The ids of the owed asks that are NEW questions OF THE ACTING AGENT: what
 * its day count adds. A re-pose is left out, and so is a playbook's ask. Pure.
 */
export function newQuestionIds(
  owed: readonly (OwedEvent & { repose?: boolean; playbook?: boolean })[]
): string[] {
  return owed.filter((o) => !o.repose && !o.playbook).map((o) => o.id);
}

/**
 * WHO asked a write's newly posed slots — the acting door's verified agent, or
 * the system cause a producer no agent drives names. Both absent ⇒ the person
 * handed it to themselves, and the card names nobody.
 */
export interface AskProvenance {
  askedBy?: string | null;
  askCause?: SlotAskCause | null;
}

/**
 * Stamp `askedBy` / `askCause` on every slot this write newly HANDED to the
 * person (newly owed, with or without a typed ask — "Claude Code handed you
 * this" is as true without one), from THIS write only: an earlier asker never
 * rides onto a question it did not ask. A slot still owed whose ask changed
 * (re-posed) by an agent or the person keeps its provenance and never loses
 * a commitment. Every other slot keeps what it carried (the merge carries the
 * stamp, `reconcileOwedSince` drops it with the ownership). Pure.
 *
 * The ONE stamp for every door that hands a slot to the person
 * (`blockExpectedOutput`, `applyOutputMutations`, the room question, the
 * system producers). The slot matches its stored twin like the merge does
 * (`storedTwins`: key first, then label), so a renamed slot is a re-pose too.
 * The card names who handed the slot over; the `slot_asked` event records
 * who posed each wording, which after a re-pose can be another agent.
 * Tradeoff, both ways: when agent B rewords agent A's question, A stays the
 * named asker (and is the one woken by the answer), and A can still withdraw
 * it without a proposal while B waits for an answer that never comes.
 */
export function stampAskProvenance(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[],
  provenance: AskProvenance
): ExpectedOutput[] {
  const posedNow = posedBy(before, after);
  const priorOf = storedTwins(before).twinOf;
  const askedBy = provenance.askedBy?.trim() || undefined;
  const askCause = provenance.askCause ?? undefined;
  return after.map((o) => {
    if (!posedNow(o)) return o;
    const {
      askedBy: _was,
      askCause: _wasCause,
      askVersion: _wasVersion,
      ...rest
    } = o;
    // RE-POSED while still owed, by an agent or the person: new words, same
    // question. Its provenance stays (who handed it to the person, or what
    // raised it) and its stakes never fall, so rewording another's question,
    // or one's own commitment, never makes it a routine question of one's
    // own (which its asker may withdraw at once, `isOwnAsk`). A system
    // producer re-posing (`askCause`) names its cause as before.
    const was = priorOf(o);
    const reposed = was && isOwedSlot(was, before) ? was : undefined;
    // A revised ask is its next version; a newly posed one starts over.
    const version = reposed
      ? { askVersion: (reposed.askVersion ?? 1) + 1 }
      : {};
    if (reposed && !askCause) {
      return keepCommitment(reposed, {
        ...rest,
        ...version,
        ...(reposed.askedBy ? { askedBy: reposed.askedBy } : {}),
        ...(reposed.askCause ? { askCause: reposed.askCause } : {}),
      });
    }
    return {
      ...rest,
      ...version,
      ...(askedBy ? { askedBy } : {}),
      ...(askCause ? { askCause } : {}),
    };
  });
}

/**
 * `next` with its ask still a commitment when `was` asked one: an agent may
 * only raise the stakes (`effectiveAskStakes`). A re-pose that clears the ask
 * keeps the old one. The forced value is always valid: `stakes` is a field of
 * every mode of `AskSchema` (`stakesField`), and its one refinement reads only
 * `recommended`. Pure.
 */
function keepCommitment(
  was: ExpectedOutput,
  next: ExpectedOutput
): ExpectedOutput {
  const stakesOf = (o: ExpectedOutput) =>
    effectiveAskStakes({ ask: effectiveSlotAsk(o) as Ask | null });
  if (stakesOf(was) !== "commitment" || stakesOf(next) === "commitment") {
    return next;
  }
  return next.ask
    ? { ...next, ask: { ...next.ask, stakes: "commitment" } as typeof next.ask }
    : { ...next, ask: was.ask };
}

/**
 * "Is this slot of `after` newly POSED to the person by the write that turned
 * `before` into it?" — newly owed, or still owed with a changed ask. THE rule
 * `stampAskProvenance` stamps by and `slotsMissingUnblocks` checks by.
 */
export function posedBy(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[]
): (o: ExpectedOutput | null | undefined) => o is ExpectedOutput {
  const priorOf = storedTwins(before).twinOf;
  return (o): o is ExpectedOutput => {
    if (!o || typeof o !== "object" || !isOwedSlot(o, after)) return false;
    const was = priorOf(o);
    return (
      !was ||
      !isOwedSlot(was, before) ||
      askFingerprint(was.ask ?? null) !== askFingerprint(o.ask ?? null)
    );
  };
}

/**
 * The slots an AGENT's write newly hands the person WITHOUT saying what the
 * answer unblocks (decision E, needs-truth §5) — their labels; empty = the
 * write says it. A slot whose cause names it (`askCause`: a system producer)
 * reads its line from the cause (`effectiveSlotUnblocks`) and is never
 * missing. Pure; the doors ADVISE on a non-empty answer (F1: one release,
 * never a refusal): each named slot is stamped `ASK_UNBLOCKS_DEFAULT`
 * ({@link withDefaultUnblocks}) and the reply carries
 * {@link unblocksAdvisedMessage}.
 */
export function slotsMissingUnblocks(
  before: readonly ExpectedOutput[],
  after: readonly ExpectedOutput[]
): string[] {
  const posedNow = posedBy(before, after);
  return after
    .filter(
      (o): o is ExpectedOutput =>
        posedNow(o) && !effectiveSlotUnblocks(o as AskCardSlot)
    )
    .map((o) => o.label);
}

/**
 * The declared items, with `ASK_UNBLOCKS_DEFAULT` on each one `labels` names
 * that says nothing it unblocks. Every other item is returned as is. Pure.
 */
export function withDefaultUnblocks<
  T extends { label?: string; unblocks?: string | null },
>(items: readonly T[], labels: readonly string[]): T[] {
  const named = new Set(labels.map((l) => normalizeExpectedLabel(l)));
  return items.map((item) =>
    named.has(normalizeExpectedLabel(item?.label)) &&
    !(typeof item.unblocks === "string" && item.unblocks.trim())
      ? { ...item, unblocks: ASK_UNBLOCKS_DEFAULT }
      : item
  );
}

/** The advice sentence for {@link slotsMissingUnblocks}: it landed, with the default. */
export function unblocksAdvisedMessage(labels: readonly string[]): string {
  const named = labels.map((l) => `"${l}"`).join(", ");
  return `${named}: you did not say what the person's answer unblocks, so they read "${ASK_UNBLOCKS_DEFAULT}". Next time add \`unblocks\` (one line: the next step, session or PR that waits on the answer, e.g. "the EU launch deploy").`;
}

/**
 * `slots` with `askCause: playbook` on each person-owned typed ask among
 * `declared` (matched by label): the method asked it, no agent did, and a
 * reader of the slot alone can tell it is an ask. A slot that already names
 * what raised it (an asker, a cause, a param, a grade) keeps that. Call it on
 * the list AS WRITTEN: the merge strips a cause from a slot it reads as new.
 */
export function stampPlaybookAsks(
  slots: readonly ExpectedOutput[],
  declared: readonly ExpectedOutput[]
): ExpectedOutput[] {
  const labels = new Set(
    declared.map((o) => normalizeExpectedLabel(o?.label)).filter(Boolean)
  );
  return slots.map((o) =>
    o?.owner === "human" &&
    o.ask &&
    !o.askedBy &&
    !o.askCause &&
    !o.paramName &&
    !o.criterionKey &&
    labels.has(normalizeExpectedLabel(o.label))
      ? { ...o, askCause: { kind: "playbook" as const } }
      : o
  );
}

/** The event payload for one posed ask. Pure. */
export function slotAskedEventData(
  sessionId: string,
  slot: ExpectedOutput,
  askedByAgentUserId: string | null,
  repose = false,
  /** The key the agent asked through: an agent can hold several. */
  askedByApiKeyId: string | null = null,
  slotKey: string | null | undefined = slot.key
): Record<string, unknown> {
  return {
    ...(repose ? { repose: true } : {}),
    sessionId,
    expectedLabel: slot.label,
    // What a consumer narrows to: a label can be renamed, a key cannot.
    ...(slotKey ? { slotKey } : {}),
    kind: slot.kind,
    blockedReason: slot.blockedReason ?? null,
    why: slot.why ?? null,
    ask: slot.ask ?? null,
    askFingerprint: askFingerprint(slot.ask ?? null),
    askedByAgentUserId,
    ...(askedByApiKeyId ? { askedByApiKeyId } : {}),
    ...(slot.decisionId ? { decisionId: slot.decisionId } : {}),
  };
}

/** {@link oweSlotsAsked}'s `askerOf` for a birth: the stamp on the slot. */
export const askerOnSlot = (slot: ExpectedOutput): string | null =>
  slot.askedBy ?? null;

/**
 * One `focus_session.slot_asked` fact per newly posed ask, OWED in `tx`: the
 * slot write's own transaction (`updateExpectedOutputsLocked`'s `owe`, or the
 * patch's). The caller delivers the result after commit (`dispatchOwed`).
 * Throws what the owe throws, which rolls the write back: an ask is never
 * posed without its record.
 */
export async function oweSlotsAsked(
  tx: OweExecutor,
  p: {
    userId: string;
    sessionId: string;
    before: readonly ExpectedOutput[];
    after: readonly ExpectedOutput[];
    agentUserId?: string | null;
    /**
     * Who asked EACH slot, in place of `agentUserId`: a birth files an agent's
     * own declarations beside a playbook's, which no agent asked.
     */
    askerOf?: (slot: ExpectedOutput) => string | null | undefined;
  }
): Promise<OwedAsk[]> {
  const asked = newlyAskedSlots(p.before, p.after);
  if (asked.length === 0) return [];
  const reposed = reposedIn(p.before);
  const [row] = await tx
    .select({ workspaceId: focusSessions.workspaceId })
    .from(focusSessions)
    .where(eq(focusSessions.id, p.sessionId))
    .limit(1);
  const owed: OwedAsk[] = [];
  const keys = deriveSlotKeys(p.after);
  for (const slot of asked) {
    const repose = reposed(slot);
    const agentUserId = (p.askerOf ? p.askerOf(slot) : p.agentUserId) ?? null;
    // A playbook's ask is nobody's: the fact names no asker, so neither the
    // day cap nor `work.asks_per_day` counts it against the agent that wrote
    // this wording. The event's actor stays that agent.
    const playbook = slot.askCause?.kind === "playbook";
    owed.push({
      repose,
      ...(playbook ? { playbook } : {}),
      ...(await oweEvent(tx, {
        subjectType: FOCUS_SESSION_SUBJECT_TYPE,
        action: FOCUS_SESSION_SLOT_ASK_ACTION,
        subjectId: p.sessionId,
        userId: p.userId,
        workspaceId: row?.workspaceId ?? null,
        sessionId: p.sessionId,
        agentUserId,
        source: agentUserId ? "intelligence" : "api",
        data: slotAskedEventData(
          p.sessionId,
          slot,
          playbook ? null : agentUserId,
          repose,
          agentUserId ? (getRequestApiKeyId() ?? null) : null,
          keys[p.after.indexOf(slot)]
        ),
        delivery: "full",
      })),
    });
  }
  return owed;
}

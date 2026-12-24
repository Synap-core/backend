/**
 * A QUESTION'S `resolvesWhen` AT THE DOOR (plan b4e8769a §11.4 A7, PR2 "the
 * doors"). The event that answers a question without the person, checked
 * ONCE, here, by every door that files a question with one (`ask_person`,
 * `update_session`, `post_message` kind `question`, the block door), before
 * anything is written:
 *
 *  1. WHICH: the one the asker gave (`null` = an explicit "none": nothing
 *     is derived), else (`derive`, the asker said nothing) the one a ROUTINE
 *     approve / confirm question implies: its `ref` names EXACTLY ONE of the
 *     person's proposals → `proposal:<id>` (`resolvesWhenCandidates`,
 *     `derivedResolvesWhen`). Never from `lookedAt`, never a pull request,
 *     never on stakes `commitment` (#1888 review a–c). The door says it in
 *     its reply (`derived: true`).
 *  2. ITS SHAPE: the one grammar (`AskResolvesWhenSchema`, `untilProblem`).
 *  3. ITS CLOCK: a `date:` already past is refused
 *     (`resolvesWhenClockRefusal`, the envelope's own rule).
 *  4. WHOSE: a question closes only on the asker's owner's own things. An
 *     `answer:` or a session / slot move names a session of the owner's; a
 *     `proposal:` one filed under a session of the owner's (the evaluator
 *     reads it the same way, `proposalWaitMet`); a `template:` a space the
 *     owner is a member of. Refused otherwise
 *     (`resolves_when_not_yours`). LIMIT, said: an entity, track or run move
 *     is not checked for ownership here (the move read is not scoped either).
 *  5. ALREADY HAPPENED (the birth policy): judged with the SAME read and rule
 *     the question's Wait gets first (`untilMetNow`, @synap/jobs). When an
 *     EXPLICIT `resolvesWhen` already happened the question is NOT ASKED: the
 *     door stores it retired `resolved` with its receipt (never shown, no
 *     push) or, on a slot it would only hand over, writes nothing; and says
 *     "Not asked: …". A DERIVED one never retires a question at birth (the
 *     asker did not say it): the question is filed as it is, with no
 *     `resolvesWhen`, and the reply warns "its proposal is already decided:
 *     is this still needed?" (#1888 review d).
 *
 * The Wait itself is born where every slot write passes (`bindAskWaits`, in
 * `oweSlotTransitions`): this module never writes.
 */
import {
  and,
  db,
  eq,
  focusSessions,
  inArray,
  proposals,
} from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  derivedResolvesWhen,
  resolvesWhenCandidates,
  resolvesWhenClockRefusal,
} from "@synap-core/types/ask/envelope";
import {
  AskResolvesWhenSchema,
  askNotAskedLine,
  describeAskClosed,
  type AskResolvedBy,
  type AskResolvesWhen,
} from "@synap-core/types/ask";
import { isUuid } from "@synap-core/types/property-render";
import { parseWaitUntil, waitUntilOf } from "@synap-core/types/waits";
import { isDeepStrictEqual } from "node:util";
import { getWorkspaceRole } from "../../utils/workspace-role.js";
import { nameOfAwaited, ownerWords } from "./close-ask.js";
import { normalizeExpectedLabel } from "./expected-label.js";
import type { AskLifeStamp } from "./update-session.js";

/** What the door does with a question's `resolvesWhen`. */
export type VettedResolvesWhen =
  /**
   * Filed as it is, with no `resolvesWhen`: the question names none and
   * implies none, or (`warning`) the one it implies already happened. A
   * derived fact never retires a question at birth: the asker is told.
   */
  | { status: "none"; warning?: string }
  /** Refused: nothing is filed. `reason` says what to fix. */
  | { status: "refused"; reason: string }
  /** Filed with it; its Wait is born with the question. */
  | {
      status: "ok";
      resolvesWhen: AskResolvesWhen;
      /** The door chose it (the asker named none): said in the reply. */
      derived: boolean;
    }
  /**
   * NOT ASKED: the asker's OWN `resolvesWhen` already happened (never a
   * derived one). `resolvedBy` is the receipt the question is stored retired
   * with; `line` is the reply ("Not asked: …").
   */
  | {
      status: "already";
      resolvesWhen: AskResolvesWhen;
      resolvedBy: AskResolvedBy;
      line: string;
    };

/** The ids among `ids` that are proposals filed under the owner's sessions. */
async function ownersProposalIds(
  ownerId: string,
  ids: readonly string[]
): Promise<Set<string>> {
  const uuids = ids.filter(isUuid);
  if (uuids.length === 0) return new Set();
  const rows = await db
    .select({ id: proposals.id })
    .from(proposals)
    .innerJoin(focusSessions, eq(focusSessions.id, proposals.sessionId))
    .where(
      and(inArray(proposals.id, uuids), eq(focusSessions.userId, ownerId))
    );
  return new Set(rows.map((r) => r.id.toLowerCase()));
}

/** The session's owner, or null when there is no such session. */
async function sessionOwner(sessionId: string): Promise<string | null> {
  if (!isUuid(sessionId)) return null;
  const [row] = await db
    .select({ userId: focusSessions.userId })
    .from(focusSessions)
    .where(eq(focusSessions.id, sessionId))
    .limit(1);
  return row?.userId ?? null;
}

/** Why this `until` is not the owner's to wait on, or null when it is. */
async function notYours(
  resolvesWhen: AskResolvesWhen,
  ownerId: string
): Promise<string | null> {
  const target = parseWaitUntil(resolvesWhen);
  if (!target) return null;
  const refusal = (what: string) =>
    `resolvesWhen names ${what} that is not one of the person's: a question closes only on its owner's own sessions and proposals (resolves_when_not_yours).`;
  if (target.kind === "wait" && target.ref.kind === "answer") {
    return (await sessionOwner(target.ref.sessionId)) === ownerId
      ? null
      : refusal("a session");
  }
  if (target.kind === "wait" && target.ref.kind === "proposal") {
    const mine = await ownersProposalIds(ownerId, [target.ref.proposalId]);
    return mine.size === 1 ? null : refusal("a proposal");
  }
  if (target.kind === "template") {
    return (await getWorkspaceRole(ownerId, target.workspaceId))
      ? null
      : "resolvesWhen names a space the person is not a member of (resolves_when_not_yours).";
  }
  if (target.kind === "subject") {
    const sessionId =
      target.subjectType === "focus_session"
        ? target.subjectId
        : target.subjectType === "slot"
          ? (target.subjectId.split("/")[0] ?? "")
          : null;
    if (sessionId !== null && (await sessionOwner(sessionId)) !== ownerId) {
      return refusal("a session");
    }
  }
  return null;
}

/**
 * Check a question's `resolvesWhen` at its door. See the header.
 *
 * `slot` is the question as it will be filed (its `ask` and `ref` feed the
 * derivation); `resolvesWhen` is what the asker passed: `undefined` = said
 * nothing, `null` = an explicit "none" (never derived over). `derive`: when
 * the asker said nothing, the door may choose one (an agent's door: never a
 * system producer's).
 */
export async function vetAskResolvesWhen(input: {
  /** The session's owner: the person who would be asked. */
  ownerId: string;
  slot: Pick<ExpectedOutput, "label" | "ask" | "ref">;
  resolvesWhen?: unknown;
  derive?: boolean;
  now?: Date;
}): Promise<VettedResolvesWhen> {
  const now = input.now ?? new Date();
  // `null` is the asker's explicit "none": filed as it is, nothing derived.
  if (input.resolvesWhen === null) return { status: "none" };
  let given: unknown = input.resolvesWhen ?? null;
  let derived = false;
  if (input.resolvesWhen === undefined && input.derive) {
    const candidates = resolvesWhenCandidates({
      ask: input.slot.ask ?? null,
      ref: (input.slot.ref ?? null) as {
        kind?: string;
        id?: string;
        url?: string;
      } | null,
    });
    const implied = derivedResolvesWhen(
      candidates,
      candidates
        ? await ownersProposalIds(input.ownerId, candidates.ids)
        : new Set()
    );
    if (implied) {
      given = implied;
      derived = true;
    }
  }
  if (given === null) return { status: "none" };

  const parsed = AskResolvesWhenSchema.safeParse(given);
  if (!parsed.success) {
    return {
      status: "refused",
      reason: `Invalid resolvesWhen — NOTHING WAS FILED: ${parsed.error.issues
        .map((i) => i.message)
        .join("; ")}`,
    };
  }
  const resolvesWhen: AskResolvesWhen = parsed.data;
  const words = await ownerWords(input.ownerId);
  const clock = resolvesWhenClockRefusal(resolvesWhen, {
    now: now.getTime(),
    timeZone: words.timeZone,
  });
  if (clock) {
    return { status: "refused", reason: `${clock} NOTHING WAS FILED.` };
  }
  const foreign = await notYours(resolvesWhen, input.ownerId);
  if (foreign) {
    return { status: "refused", reason: `${foreign} NOTHING WAS FILED.` };
  }

  // The birth policy: the same judgement the Wait's first evaluation makes.
  const stored = waitUntilOf(resolvesWhen, { timeZone: words.timeZone });
  if (!stored) return { status: "ok", resolvesWhen, derived };
  const { untilMetNow } = await import("@synap/jobs/workers/waits.js");
  const met = await untilMetNow(
    {
      userId: input.ownerId,
      untilRef: stored.ref,
      untilTo: stored.to,
      since: now,
    },
    now
  );
  if (!met) return { status: "ok", resolvesWhen, derived };

  const at = (met.at ?? now).toISOString();
  const resolvedBy: AskResolvedBy = {
    ref: stored.ref,
    // The recorded fact (the decision, the move), else null: never an id
    // the receipt would invent.
    eventId: met.eventId,
    at,
    ...(met.to ? { to: met.to } : {}),
  };
  // The reply is the asker's (an agent): plain English, the owner's zone.
  const lineOpts = {
    locale: "en" as const,
    timeZone: words.timeZone,
    name: await nameOfAwaited(stored.ref, input.ownerId),
    now: now.getTime(),
  };
  if (derived) {
    // The door's own guess never retires a question at birth: filed as it
    // is, with nothing to close it, and the asker is asked to look.
    const why = describeAskClosed(resolvedBy, lineOpts);
    return {
      status: "none",
      warning: `"${input.slot.label}": its proposal is already decided${why ? ` (${why})` : ""}: is this still needed? The question was filed anyway, with no resolvesWhen; withdraw it if it no longer matters.`,
    };
  }
  const line =
    askNotAskedLine(resolvedBy, lineOpts) ??
    `Not asked: what it waits on (${stored.ref}) already happened.`;
  return { status: "already", resolvesWhen, resolvedBy, line };
}

/** The reply's words for a `resolvesWhen` the door chose. */
export function derivedResolvesWhenNote(resolvesWhen: AskResolvesWhen): string {
  return `resolvesWhen was not given: it closes on its own when ${resolvesWhen.moves} settles (the one thing the question names). Pass resolvesWhen to choose another.`;
}

/** What the door says back about one question's `resolvesWhen`. */
export interface AskLifeNote {
  label: string;
  resolvesWhen: AskResolvesWhen;
  /** Set when the door chose it: the sentence that says so. */
  derived?: string;
  /** Set when it was NOT asked (already happened): "Not asked: …". */
  notAsked?: string;
}

/**
 * The question lives a SLOT LIST door files (`update_session`'s
 * `expectedOutputs` / `addOutput`), vetted one by one against the stored
 * slots:
 *  - a `resolvesWhen` equal to the stored one is a round-trip: left as sent
 *    (the merge carries it);
 *  - a new or changed one, on a question (owned by the person, with an ask),
 *    is vetted ({@link vetAskResolvesWhen}), REMOVED from the item (it is
 *    server-stamped: the merge would refuse it) and returned as a stamp
 *    (`stampAskLife` writes it after the merge);
 *  - a new or changed one on anything else is refused: only a question
 *    closes on its own;
 *  - `null` is an explicit "none": nothing derived, nothing stamped;
 *  - a question this write newly puts to the person, with none given and
 *    none stored, gets the one it implies, if any (`derive`).
 * Any refusal refuses the whole write (nothing is filed). `warnings` are the
 * reply's top-level lines: each "Not asked", each derived fact already decided.
 */
export async function vetSlotListResolvesWhen(input: {
  ownerId: string;
  stored: readonly ExpectedOutput[];
  incoming: readonly ExpectedOutput[];
  now?: Date;
}): Promise<
  | { status: "refused"; reason: string }
  | {
      status: "ok";
      incoming: ExpectedOutput[];
      askLife: AskLifeStamp[];
      notes: AskLifeNote[];
      /**
       * Top-level reply lines: each question NOT asked ("Not asked: …"), and
       * each one filed although the proposal it implies is already decided.
       */
      warnings: string[];
    }
> {
  const now = input.now ?? new Date();
  const twinOf = (item: ExpectedOutput): ExpectedOutput | undefined => {
    if (item.key) {
      const byKey = input.stored.find((s) => s?.key === item.key);
      if (byKey) return byKey;
    }
    const label = normalizeExpectedLabel(item.label);
    return input.stored.find((s) => normalizeExpectedLabel(s?.label) === label);
  };
  const incoming: ExpectedOutput[] = [];
  const askLife: AskLifeStamp[] = [];
  const notes: AskLifeNote[] = [];
  const warnings: string[] = [];
  for (const item of input.incoming) {
    const twin = twinOf(item);
    const given = item.resolvesWhen;
    // `null`: the asker's explicit "none". Nothing is derived; a stored one
    // is left as it is (the merge carries it).
    if ((given as unknown) === null) {
      const { resolvesWhen: _none, ...rest } = item;
      incoming.push(rest as ExpectedOutput);
      continue;
    }
    const owner = item.owner ?? twin?.owner;
    const ask = item.ask === undefined ? twin?.ask : item.ask;
    const question = owner === "human" && !!ask;
    const roundTrip =
      given !== undefined && isDeepStrictEqual(given, twin?.resolvesWhen);
    const newlyAsked = !twin || twin.owner !== "human";
    if (roundTrip || (given === undefined && !(question && newlyAsked))) {
      incoming.push(item);
      continue;
    }
    if (given !== undefined && !question) {
      return {
        status: "refused",
        reason: `"${item.label}": resolvesWhen goes on a question (owner 'human' with an ask) — NOTHING WAS FILED.`,
      };
    }
    if (given === undefined && twin?.resolvesWhen) {
      incoming.push(item);
      continue;
    }
    const life = await vetAskResolvesWhen({
      ownerId: input.ownerId,
      slot: {
        label: item.label,
        ask: ask ?? undefined,
        ref: item.ref ?? twin?.ref,
      },
      resolvesWhen: given,
      derive: given === undefined,
      now,
    });
    const { resolvesWhen: _sent, ...rest } = item;
    if (life.status === "refused") {
      return { status: "refused", reason: `"${item.label}": ${life.reason}` };
    }
    incoming.push(rest as ExpectedOutput);
    if (life.status === "none") {
      if (life.warning) warnings.push(life.warning);
      continue;
    }
    askLife.push({
      label: item.label,
      resolvesWhen: life.resolvesWhen,
      ...(life.status === "already" ? { resolvedBy: life.resolvedBy } : {}),
    });
    notes.push({
      label: item.label,
      resolvesWhen: life.resolvesWhen,
      ...(life.status === "ok" && life.derived
        ? { derived: derivedResolvesWhenNote(life.resolvesWhen) }
        : {}),
      ...(life.status === "already" ? { notAsked: life.line } : {}),
    });
    if (life.status === "already") {
      warnings.push(`"${item.label}": ${life.line}`);
    }
  }
  return { status: "ok", incoming, askLife, notes, warnings };
}

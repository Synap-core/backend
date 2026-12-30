/**
 * `synap_ask_person` — THE door any AI uses to put ONE item in front of the
 * person (founder, 2026-11-04: "one store, two roles"; research 353be97e §4.1).
 *
 * ONE STORE. It writes exactly the owed ask an agent inside a session writes
 * with `synap_update_session` (`owner: 'human'` + `ask` on the session's
 * `expected_outputs`), through the SAME service (`updateFocusSession`: its
 * governance membrane, ask provenance stamp, `owedSince`, `slot_asked` event
 * and `session.needs_you` producer). No second inbox, no parallel status:
 * Needs you stays the one read rule over every owed ask
 * (`@synap-core/types/needs-you/rule`).
 *
 * WHERE IT FILES, first that applies:
 *   1. the open ask THIS agent filed earlier with the same `dedupeKey`
 *      (updated in place, never a second card);
 *   2. a `sessionId` it names (its own, open), else the session bound to THIS
 *      caller (`findClientSession` on the request's client key: the session
 *      its conversation started, else its write receipt). NEVER the person's
 *      one unclaimed open session (`resolveWorkSession` rung 3): an outside
 *      AI's ask must not land in the person's unrelated work;
 *   3. the asker's ONE standing "Asks from <agent>" session (opened on its
 *      first ask, with no criteria asked of the caller): never one session
 *      per ask, which would escape the per-session push dedupe.
 *
 * The PRIORITY is not the caller's: the needs-you read derives P0-P3
 * (`needsYouPriority`); `urgency` can only lower it. The priority ranks; this
 * door changes no push behaviour (every ask notifies as before).
 */
import type { ExpectedOutput } from "@synap/playbooks";
import { ASK_SKILL_HINT } from "../tools/ask-wire-schema.js";
import {
  ASK_ANSWER_BY_PAST_MESSAGE,
  ASK_LIMITS,
  AskSchema,
  isAskAnswerByPast,
  type Ask,
} from "@synap-core/types/ask";
import { isUuid } from "@synap-core/types/property-render";
import { needsYouPriority } from "@synap-core/types/needs-you";
import { TRPCError } from "@trpc/server";
import { sessionReviewUrlField } from "../../../utils/pod-admin-origin.js";
import { ok, requireScope, type McpHandlerMap } from "./shared.js";
import { openStandingAskSession } from "../../../services/focus-sessions/standing-sessions.js";
import {
  findBoundAskSession,
  findDedupedAsk,
} from "../../../services/focus-sessions/ask-session.js";

/** The slot kind an ask filed through this door carries. */
export const ASK_PERSON_SLOT_KIND = "ask";

/** A question is ONE line: the slot's label, the card's heading. */
const ASK_PERSON_QUESTION_MAX = ASK_LIMITS.questionMaxChars;

/** The ticket fields the door takes at top level and folds into the `ask`. */
const TICKET_ARGS = [
  "urgency",
  "answerBy",
  "consequence",
  "reversible",
  "dedupeKey",
] as const;

/**
 * What would unblock the asker, by the ask's mode — the card's chip when the
 * caller names none: a choice is a `decision`, a deed in the world is
 * `physical`, a secret or a connection is a `credential`.
 */
export function blockedReasonForAsk(
  ask: Pick<Ask, "mode"> & { provide?: { kind?: string } }
): NonNullable<ExpectedOutput["blockedReason"]> {
  if (ask.mode === "act") return "physical";
  if (ask.mode === "provide") {
    return ask.provide?.kind === "file" ? "physical" : "credential";
  }
  return "decision";
}

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;

export const askPersonHandlers = {
  synap_ask_person: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId } = ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);

    // ── The ticket, parsed by THE slot wire schema (the ask by `AskSchema`) ──
    const question = text(args.question);
    if (!question || question.length > ASK_PERSON_QUESTION_MAX) {
      return ok({
        error: `question is required: ONE line of at most ${ASK_PERSON_QUESTION_MAX} characters, the thing you need the person to answer. NOTHING WAS FILED.`,
      });
    }
    const askArg = AskSchema.safeParse(args.ask);
    if (!askArg.success) {
      return ok({
        error: `Invalid ask — NOTHING WAS FILED: ${askArg.error.issues
          .map((i) => `ask.${i.path.join(".")}: ${i.message}`)
          .join("; ")}.${ASK_SKILL_HINT}`,
      });
    }
    // The top-level ticket fields ride the ask (where they are stored); the
    // slot parse below re-checks the merged ask with the same schema.
    const rawAsk: Record<string, unknown> = { ...askArg.data };
    for (const k of TICKET_ARGS) {
      if (args[k] !== undefined) rawAsk[k] = args[k];
    }
    const { expectedOutputWireSchema } =
      await import("../../../services/focus-sessions/update-session.js");
    const parsed = expectedOutputWireSchema.safeParse({
      kind: ASK_PERSON_SLOT_KIND,
      label: question,
      owner: "human",
      ...(args.blockedReason !== undefined
        ? { blockedReason: args.blockedReason }
        : {}),
      ...(args.why !== undefined ? { why: args.why } : {}),
      ...(args.unblocks !== undefined ? { unblocks: args.unblocks } : {}),
      ...(args.subjectKey !== undefined ? { subjectKey: args.subjectKey } : {}),
      ...(args.ref !== undefined ? { ref: args.ref } : {}),
      ask: rawAsk,
    });
    if (!parsed.success) {
      return ok({
        error: `Invalid ask — NOTHING WAS FILED: ${parsed.error.issues
          .map((i) => `${i.path.join(".") || "ask"}: ${i.message}`)
          .join("; ")}`,
      });
    }
    const ask = parsed.data.ask as Ask;
    // Before any session is opened for it: a deadline already past is refused
    // here as at every write door (`isAskAnswerByPast`).
    if (isAskAnswerByPast(ask.answerBy)) {
      return ok({ error: `${ASK_ANSWER_BY_PAST_MESSAGE} NOTHING WAS FILED.` });
    }
    const slot: ExpectedOutput = {
      ...parsed.data,
      blockedReason: parsed.data.blockedReason ?? blockedReasonForAsk(ask),
    };

    // ── About a passage: the SAME filing as a question asked in a comment ────
    // One session ask (anchor stamped by the server after the read check) plus
    // the thread at that passage, through `askInComment`: never a second path.
    if (args.about !== undefined) {
      if (args.ref !== undefined || (args.resolvesWhen ?? null) !== null) {
        return ok({
          error: `A question \`about\` a passage takes neither \`ref\` (the passage is its link) nor \`resolvesWhen\`. Drop them, or ask without \`about\`. NOTHING WAS FILED.`,
        });
      }
      if (!agentUserId) {
        return ok({
          error: `A question \`about\` a passage needs an agent key (the thread is posted by the agent). NOTHING WAS FILED.`,
        });
      }
      const named = text(args.sessionId);
      if (named && (!isUuid(named) || ctx.sessionId !== named)) {
        return ok({
          error: `Focus session ${named} is not one of yours — NOTHING WAS FILED. Omit sessionId to file it on your conversation's session or your standing asks session.`,
        });
      }
      const { askInComment } =
        await import("../../../services/comments/comments.js");
      try {
        const { ask: filed, posted } = await askInComment({
          userId,
          agentUserId,
          anchor: args.about as never,
          content: slot.why ? `${question}\n\n${slot.why}` : question,
          ask,
          slot: {
            label: question,
            ...(slot.why ? { why: slot.why } : {}),
            ...(slot.unblocks ? { unblocks: slot.unblocks } : {}),
            blockedReason: slot.blockedReason,
            ...(slot.subjectKey ? { subjectKey: slot.subjectKey } : {}),
          },
          ...(named ? { namedSessionId: named } : {}),
          verifiedSessionId: ctx.sessionId,
        });
        if (filed.status !== "asked" || !posted) {
          return ok({ success: false, ...filed, question });
        }
        const { sessionId: askedOn, slotKey } = filed.askRef;
        return ok({
          status: "asked",
          sessionId: askedOn,
          slotKey,
          question,
          ...sessionReviewUrlField(askedOn),
          thread: { rootId: posted.rootId, channelId: posted.channelId },
          next: `It shows on the document at that passage and in the person's Needs you. Wait for the answer with synap_wait_for_answer({sessionId: "${askedOn}"}).`,
        });
      } catch (err) {
        if (!(err instanceof TRPCError)) throw err;
        return ok({
          error: `Cannot ask about that document or passage — NOTHING WAS FILED: ${err.message}. \`about\` takes {kind:'document', documentId, quote? | blockRef?} or {kind:'entity', entityId, ...} that your key can read and comment on; fix it, or ask without \`about\`.`,
        });
      }
    }

    // ── What answers it without the person (A7), checked before anything is
    // opened or filed: given, or implied by the ONE proposal its `ref` names
    // (a routine confirm only; never a PR, never `lookedAt`).
    const { vetAskResolvesWhen, derivedResolvesWhenNote } =
      await import("../../../services/focus-sessions/ask-resolves-when.js");
    const life = await vetAskResolvesWhen({
      ownerId: userId,
      slot,
      resolvesWhen: args.resolvesWhen,
      derive: true,
    });
    if (life.status === "refused") return ok({ error: life.reason });
    const askLife =
      life.status === "ok" || life.status === "already"
        ? [
            {
              label: question,
              resolvesWhen: life.resolvesWhen,
              ...(life.status === "already"
                ? { resolvedBy: life.resolvedBy }
                : {}),
            },
          ]
        : undefined;

    // ── Where it files ───────────────────────────────────────────────────────
    const named = text(args.sessionId);
    if (named && !isUuid(named)) {
      return ok({
        error: `sessionId must be a session UUID — NOTHING WAS FILED.`,
      });
    }
    let sessionId: string | undefined;
    let filedOn: "dedupe" | "named" | "conversation" | "standing";
    let slotKey: string | undefined;
    const deduped =
      agentUserId && ask.dedupeKey
        ? await findDedupedAsk({
            userId,
            agentUserId,
            dedupeKey: ask.dedupeKey,
          })
        : null;
    if (deduped) {
      sessionId = deduped.sessionId;
      slotKey = deduped.slot.key;
      filedOn = "dedupe";
    } else if (named) {
      // The adapter resolved the named handle (`resolveSessionHandle`): one
      // the caller does not own is DROPPED there, and filing elsewhere would
      // put the person's answer where the caller never looks.
      if (ctx.sessionId !== named) {
        return ok({
          error: `Focus session ${named} is not one of yours — NOTHING WAS FILED. Omit sessionId to file it on your conversation's session or your standing asks session.`,
        });
      }
      sessionId = named;
      filedOn = "named";
    } else {
      // Only the session bound to THIS caller (`findBoundAskSession`).
      const bound = await findBoundAskSession(userId, agentUserId);
      if (bound) {
        sessionId = bound;
        filedOn = "conversation";
      } else {
        filedOn = "standing";
      }
    }

    // An ask on an ENDED session reaches nobody (pod finding 619aa1e3).
    if (sessionId && filedOn !== "dedupe") {
      const { db, focusSessions, and, eq } = await import("@synap/database");
      const { isTerminalSessionStatus } =
        await import("../../../services/focus-sessions/session-statuses.js");
      const [row] = await db
        .select({ status: focusSessions.status })
        .from(focusSessions)
        .where(
          and(eq(focusSessions.id, sessionId), eq(focusSessions.userId, userId))
        )
        .limit(1);
      if (!row) {
        return ok({
          error: `Focus session ${sessionId} not found — NOTHING WAS FILED.`,
        });
      }
      if (isTerminalSessionStatus(row.status)) {
        if (filedOn === "named") {
          return ok({
            error: `Focus session ${sessionId} has ended (${row.status}): an ask there reaches nobody — NOTHING WAS FILED. Omit sessionId to file it on your standing asks session.`,
          });
        }
        sessionId = undefined;
        filedOn = "standing";
      }
    }

    if (!sessionId) {
      const standing = await openStandingAskSession({ userId, agentUserId });
      if (standing.status === "proposed") {
        return ok({
          status: "proposed",
          filedOn,
          proposalId: standing.proposalId,
          reviewUrl: standing.reviewUrl,
          message:
            "Opening the session that holds your asks needs the person's approval first: nothing is in front of them yet, and your ask was NOT filed. Do not retry; ask again once it is approved, or name a session you own with sessionId.",
        });
      }
      sessionId = standing.sessionId;
    }

    // ── File it: THE owed-ask write (`updateFocusSession`) ───────────────────
    const { updateFocusSession } =
      await import("../../../services/focus-sessions/update-session.js");
    // A question whose words belong only to a WITHDRAWN slot is a NEW question:
    // sent keyless it would fold into that record, stay withdrawn, and be
    // reported "asked" (finding 45163b76). It goes under a fresh key.
    if (!slotKey) {
      const {
        db: podDb,
        focusSessions: sessions,
        and: andOp,
        eq: eqOp,
      } = await import("@synap/database");
      const [held] = await podDb
        .select({ outputs: sessions.expectedOutputs })
        .from(sessions)
        .where(
          andOp(eqOp(sessions.id, sessionId), eqOp(sessions.userId, userId))
        )
        .limit(1);
      const { freshKeyOverRetired } =
        await import("../../../services/focus-sessions/slot-keys.js");
      slotKey = freshKeyOverRetired(
        Array.isArray(held?.outputs) ? (held.outputs as ExpectedOutput[]) : [],
        question
      );
    }
    const result = await updateFocusSession({
      sessionId,
      userId,
      agentUserId,
      // Upserted by key (a dedupe hit) or label: asking the same thing again
      // on the same session updates it, never a second card.
      expectedOutputs: [slotKey ? { ...slot, key: slotKey } : slot],
      ...(askLife ? { askLife } : {}),
    });
    if (result.status === "not_found") {
      return ok({
        error: `Focus session ${sessionId} not found — NOTHING WAS FILED.`,
      });
    }
    if (result.status === "denied") {
      return ok({ status: "denied", error: result.reason, sessionId });
    }
    if (result.status === "proposed") {
      return ok({ ...result, sessionId, filedOn });
    }
    if (result.status !== "updated") return ok({ ...result, sessionId });
    // A9: every result says what asking cost (the soft caps), when read.
    const cost = result.askCost ? { askCost: result.askCost } : {};

    // NOT ASKED (the birth policy): stored closed with its receipt, never in
    // front of the person, no push. Nothing to wait for.
    if (life.status === "already") {
      return ok({
        status: "not_asked",
        sessionId,
        filedOn,
        question,
        resolvesWhen: life.resolvesWhen,
        message: life.line,
      });
    }

    // THE CHECKS BEFORE FILING (A4) may have answered it from the pod, or
    // filed it parked: said as its own status, with its own next step, never
    // "asked … wait for the answer" (review of #1941, item 5).
    const filedSlots = Array.isArray(result.session?.expectedOutputs)
      ? (result.session.expectedOutputs as ExpectedOutput[])
      : [];
    // The slot this call filed: by its key, else the live one of that label
    // (a withdrawn namesake is never the answer).
    const { findSlotIndex } =
      await import("../../../services/focus-sessions/slot-keys.js");
    const stored =
      filedSlots[findSlotIndex(filedSlots, { key: slotKey, label: question })];
    if (stored?.retiredReason === "answered_elsewhere") {
      const from = stored.resolvedBy?.ref ?? null;
      return ok({
        status: "not_asked",
        sessionId,
        filedOn,
        question,
        answeredFrom: from,
        ...cost,
        ...(result.warnings?.length ? { warnings: result.warnings } : {}),
        next: `Do not wait: the pod already knew (${from ?? "on file"}). Read it there and go on; ask again only if what you need differs.`,
      });
    }
    // ONE CARD PER MISSING PERMISSION (check 0): folded into the key's open
    // access request, the person's one card for it; never "wait for it".
    const {
      accessRequestFoldedInto,
      mergedIntoAccessRequestMessage,
      mergedIntoOpenAskMessage,
    } = await import("../../../services/focus-sessions/file-ask-list.js");
    // ONE CARD PER CAUSE (check 1d): merged into another session's open ask.
    if (stored?.retiredReason === "merged" && stored.mergedInto) {
      return ok({
        status: "merged",
        sessionId,
        filedOn,
        question,
        into: stored.mergedInto,
        ...cost,
        next: mergedIntoOpenAskMessage({
          label: question,
          into: stored.mergedInto,
        }),
      });
    }
    const requestId = accessRequestFoldedInto(stored);
    if (requestId) {
      const { refusalRequestOf } =
        await import("../../../services/access-requests/refusal-envelope.js");
      return ok({
        status: "merged",
        sessionId,
        filedOn,
        question,
        request: refusalRequestOf(requestId),
        ...cost,
        ...(result.warnings?.length ? { warnings: result.warnings } : {}),
        next: mergedIntoAccessRequestMessage({ label: question, requestId }),
      });
    }
    if (stored?.foldedInto && !stored.retiredAt) {
      const head = (
        Array.isArray(result.session?.expectedOutputs)
          ? (result.session.expectedOutputs as ExpectedOutput[])
          : []
      ).find((o) => o?.key === stored.foldedInto!.key);
      return ok({
        status: "folded",
        sessionId,
        filedOn,
        question,
        under: head?.label ?? stored.foldedInto.key,
        ...sessionReviewUrlField(sessionId),
        ...cost,
        ...(result.warnings?.length ? { warnings: result.warnings } : {}),
        next: `Folded under "${head?.label ?? stored.foldedInto.key}": you are past a soft cap of questions. The person sees it once that one is answered or closed; it keeps its own lapse. Go on with other work; synap_wait_for_answer({sessionId: "${sessionId}"}) returns its answer when it lands.`,
      });
    }
    if (stored?.parkedAt && !stored.retiredAt) {
      return ok({
        status: "parked",
        sessionId,
        filedOn,
        question,
        ...(stored.resolvesWhen ? { resolvesWhen: stored.resolvesWhen } : {}),
        ...cost,
        ...(result.warnings?.length ? { warnings: result.warnings } : {}),
        next: `Filed parked: the person gets no card or push. It closes by itself when ${stored.resolvesWhen?.moves ?? "its fact"} happens, or comes back to you at its lapse. Go on with other work; synap_wait_for_answer({sessionId: "${sessionId}"}) still returns an answer if one lands.`,
      });
    }

    // What the needs-you read will derive once the asker is not working (it
    // just stopped on this ask): said here so the caller knows, never stored.
    const expectedPriority = needsYouPriority({
      needsYouClass: "needs_you",
      urgency: ask.urgency,
      answerBy: ask.answerBy,
    });
    const { personCheckLine } =
      await import("../../../services/focus-sessions/person-check.js");
    const personCheck = await personCheckLine({
      sessionId,
      userId,
      slot: stored ?? slot,
    });
    // A derived proposal already decided: filed anyway, the asker warned.
    const warnings = [
      ...(result.warnings ?? []),
      ...(life.status === "none" && life.warning ? [life.warning] : []),
    ];
    return ok({
      status: deduped ? "updated" : "asked",
      sessionId,
      filedOn,
      question,
      ...sessionReviewUrlField(sessionId),
      expectedPriority,
      ...(personCheck ? { personCheck } : {}),
      ...cost,
      // An ask filed with the PERSON's own key (no agent principal) lands in
      // Needs you but never rings their phone (`notifySessionNeedsYou` tells
      // the person only what an agent handed them).
      ...(agentUserId
        ? {}
        : {
            pushes: false,
            note: "Filed with the person's own key: it is in their Needs you, but no notification is sent for it. Use an agent key for the person to be told.",
          }),
      ...(warnings.length ? { warnings } : {}),
      ...(life.status === "ok"
        ? {
            resolvesWhen: life.resolvesWhen,
            ...(life.derived
              ? { derived: derivedResolvesWhenNote(life.resolvesWhen) }
              : {}),
          }
        : {}),
      next: `Wait for the answer with synap_wait_for_answer({sessionId: "${sessionId}"}); if the person answers you in this chat instead, relay their words with synap_relay_answer({sessionId: "${sessionId}", slotLabel: ${JSON.stringify(question)}, disposition: "answered", quote}).`,
    });
  },
} satisfies McpHandlerMap;

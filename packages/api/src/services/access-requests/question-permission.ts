/**
 * A PERMISSION QUESTION FILES ITS OWN ACCESS REQUEST, AND ALLOW CLOSES THE
 * QUESTIONS THAT WAITED ON IT (plan 54c5b2d0 §2, option A; one writer, never
 * a second card type that can grant).
 *
 * File: a question handed to the person on a missing `permission`, while the
 * asking key was never refused it (so no request exists to join), names the
 * permission in a STRUCTURED field: the slot's `blockerKey` in the grant
 * grammar (`health.read`). The pod files the key's request through the one
 * writer (`fileAccessRequest`, `filedBy: "agent"` as `synap_request_access`)
 * and the question joins it (check 0 of `fileAskList`). Never read from
 * prose: no name, an invalid one (`*` too), a permission the key already holds
 * (the door's refusal then is about WHERE, not what: nothing to grant), or a
 * question that offers real choices files nothing and stays the person's card.
 *
 * Close: Allow, in the same `onAllowed` step, retires the open permission
 * questions of THIS KEY that waited on what it allowed, through THE close a
 * Wait uses (`closeAsk`: the one slot door, under the session's lock, a
 * receipt on the slot) and says so in the session's room. "What it allowed"
 * is what the request asked AND the key now holds, re-read through the gates
 * (`accessGapOf`) after the decision: "Allow less…" grants less than was asked.
 */

import {
  and,
  db,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  getRequestApiKeyId,
  inArray,
} from "@synap/database";
import {
  accessRefusals,
  accessRequests,
  apiKeys,
} from "@synap/database/schema";
import { readEvents } from "@synap/database/read-events";
import type { ExpectedOutput } from "@synap/playbooks";
import { createLogger } from "@synap-core/core";
import { askAllowedRoomLine } from "@synap-core/types/ask";
import {
  missingPermissions,
  normalizeRequestPermissions,
  permissionLabel,
} from "@synap-core/types/grants";
import { DAY_MS } from "@synap-core/types/time";
import { isOwedByYouIn } from "@synap-core/types/units";
import { accessGapOf, fileAccessRequest, loadKeyGates } from "./refusals.js";
import { FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE } from "../focus-sessions/lifecycle-events.js";
import { closeAsk, ownerWords } from "../focus-sessions/close-ask.js";
import { isGrantablePermission } from "../key-request-permissions.js";

const logger = createLogger({ module: "permission-question" });

/** The receipt ref of a question the request's Allow closed. */
export const ACCESS_ALLOWED_REF_PREFIX = "access_request:";

/** At most this many open questions are read for one Allow. */
const CLOSE_SESSIONS_MAX = 200;
/** How far back an agent's posed permission questions are looked for. */
const ASKED_WINDOW_DAYS = 30;

/** Does the question offer REAL choices (a form, or more than yes/no)? */
export function offersRealChoices(slot: ExpectedOutput): boolean {
  const ask = slot.ask as
    { mode?: string; options?: readonly unknown[] } | null | undefined;
  if (!ask) return false;
  if (ask.mode === "form") return true;
  return ask.mode === "choose" && (ask.options?.length ?? 0) > 2;
}

/** A question the person owes on a missing permission (the fold's own test). */
const isPermissionQuestion = (slot: ExpectedOutput): boolean =>
  slot.owner === "human" && slot.blockedReason === "permission";

/**
 * The permission a question names in its STRUCTURED field (`blockerKey`, in
 * the grant grammar), in the canonical spelling every request stores
 * (`entity.update` is `entity.*.update`), or null: an ordinary blocker name
 * (`no_token`) is no permission, though the grammar parses it. Never guessed
 * from `why`, the label or the ask. Pure.
 */
export function permissionNamedBy(slot: ExpectedOutput): string | null {
  const key = typeof slot.blockerKey === "string" ? slot.blockerKey.trim() : "";
  if (!key || !isGrantablePermission(key)) return null;
  const valid = normalizeRequestPermissions([key]);
  return valid.length === 1 ? valid[0]! : null;
}

/**
 * Does it name something that is no permission (`repo_access`)? Then it asks
 * for something else: no refusal, request or Allow is ever about it. Pure.
 */
const namesNoPermission = (slot: ExpectedOutput): boolean =>
  typeof slot.blockerKey === "string" &&
  slot.blockerKey.trim() !== "" &&
  permissionNamedBy(slot) === null;

/** The key's open request for what THIS session was refused. */
export interface RefusedRequest {
  readonly id: string;
  readonly permissions: readonly string[];
}

/**
 * The key's ONE open request these questions join; its id, or undefined
 * (nothing to join: the questions stay as asked). The fold joins EVERY
 * permission question of a write to one request, so each must be asked by it:
 *
 *  - one that names nothing is about what the session was refused
 *    (`refused`); with no refusal on file, nothing says what it asks;
 *  - one that names something else (`repo_access`) joins nothing, ever;
 *  - one that names a permission the refused request asks already joins it;
 *  - one that names another is filed (merged into the key's open request, at
 *    most one per key), unless it offers real choices or the key already
 *    holds that permission (nothing to grant).
 *
 * A failed filing is logged, never stops the write.
 */
export async function fileRequestForPermissionQuestions(
  slots: readonly ExpectedOutput[],
  refused?: RefusedRequest
): Promise<string | undefined> {
  const questions = slots.filter(isPermissionQuestion);
  if (questions.length === 0) return undefined;
  const keyId = getRequestApiKeyId();
  if (!keyId) return undefined;
  const named: string[] = [];
  for (const q of questions) {
    if (namesNoPermission(q)) return undefined;
    const p = permissionNamedBy(q);
    if (!p && refused) continue;
    if (
      p &&
      refused &&
      missingPermissions([p], refused.permissions).length === 0
    )
      continue;
    if (!p || offersRealChoices(q)) return undefined;
    named.push(p);
  }
  if (named.length === 0) return refused?.id;
  try {
    const gates = await loadKeyGates(keyId);
    if (!gates || named.some((p) => accessGapOf(gates, [p]).all.length === 0))
      return undefined;
    const filed = await fileAccessRequest({
      keyId,
      permissions: named,
      filedBy: "agent",
    });
    return filed.status === "filed" ||
      filed.status === "merged" ||
      filed.status === "unchanged"
      ? (filed.id ?? undefined)
      : undefined;
  } catch (err) {
    logger.warn(
      { err },
      "request for a permission question not filed (the question is filed as asked)"
    );
    return undefined;
  }
}

/** What an Allow retires, per session: the keys of its slots. */
interface WaitingQuestion {
  sessionId: string;
  slot: { key: string | null; label: string | null };
  permission: string;
}

/**
 * Close the open questions of the request's key that waited on what its
 * Allow granted: a question still the person's, on a missing `permission`,
 * with no real choice, and
 *
 *  - one that NAMES its permission: that one was granted, and THIS key posed
 *    it (the key on its `slot_asked` fact; the same agent's other key is
 *    another key) or was refused it in this session;
 *  - one that names something else (`repo_access`): never;
 *  - one that names nothing: only in a session this key was refused in
 *    (`access_refusals.last_session_id`), once the key holds everything it
 *    was refused since that session began, wherever: a refusal keeps only its
 *    LAST session, so one made here may be filed under a later one. Nothing
 *    else says what it asked, so it stays.
 *
 * Granted = the request asked it and the key holds it now. Each closes
 * through the one slot door with a receipt (`resolvedBy.ref`
 * `access_request:<id>`, `to: "allowed"`) and a line in its room. Never
 * throws: the Allow already landed. Returns how many closed.
 */
export async function closeQuestionsAllowedBy(
  requestId: string,
  now: Date = new Date()
): Promise<number> {
  try {
    const [req] = await db
      .select({
        apiKeyId: accessRequests.apiKeyId,
        permissions: accessRequests.permissions,
      })
      .from(accessRequests)
      .where(eq(accessRequests.id, requestId))
      .limit(1);
    if (!req) return 0;
    const [key] = await db
      .select({ userId: apiKeys.userId })
      .from(apiKeys)
      .where(eq(apiKeys.id, req.apiKeyId))
      .limit(1);
    if (!key) return 0;
    // The key's real access after the decision, never the request's list.
    const gates = await loadKeyGates(req.apiKeyId);
    if (!gates) return 0;
    const holdsNow = (p: string) => accessGapOf(gates, [p]).all.length === 0;
    const granted = (p: string) =>
      missingPermissions([p], req.permissions).length === 0 && holdsNow(p);

    // Where the key's agent posed a permission question (by session + label),
    // and with which key. New words on an open question are not a new asker.
    const since = new Date(now.getTime() - ASKED_WINDOW_DAYS * DAY_MS);
    const posed = await readEvents(
      { types: [FOCUS_SESSION_SLOT_ASKED_EVENT_TYPE], since },
      (ev) =>
        db
          .select({ data: ev.c.data })
          .from(ev.from)
          .where(
            and(
              ev.where,
              drizzleSql`${ev.c.data} ->> 'askedByAgentUserId' = ${key.userId}`,
              drizzleSql`${ev.c.data} ->> 'blockedReason' = 'permission'`,
              drizzleSql`${ev.c.data} ->> 'repose' IS DISTINCT FROM 'true'`
            )
          )
          .orderBy(desc(ev.c.timestamp))
          .limit(CLOSE_SESSIONS_MAX)
    );
    // Newest first: the last poser of a label is its asker. null = a fact
    // from before the key was recorded.
    const posers = new Map<string, Map<string, string | null>>();
    for (const row of posed) {
      const d = row.data as {
        sessionId?: unknown;
        expectedLabel?: unknown;
        askedByApiKeyId?: unknown;
      };
      if (
        typeof d.sessionId !== "string" ||
        typeof d.expectedLabel !== "string"
      )
        continue;
      const byLabel =
        posers.get(d.sessionId) ?? new Map<string, string | null>();
      if (!byLabel.has(d.expectedLabel))
        byLabel.set(
          d.expectedLabel,
          typeof d.askedByApiKeyId === "string" ? d.askedByApiKeyId : null
        );
      posers.set(d.sessionId, byLabel);
    }
    // Where the key was refused, and everything it was refused there.
    const refused = await db
      .select({
        sessionId: accessRefusals.lastSessionId,
        permissions: accessRefusals.permissions,
        lastSeenAt: accessRefusals.lastSeenAt,
      })
      .from(accessRefusals)
      .where(eq(accessRefusals.apiKeyId, req.apiKeyId))
      .limit(CLOSE_SESSIONS_MAX);
    const refusedIn = new Map<string, string[]>();
    for (const r of refused)
      if (r.sessionId)
        refusedIn.set(r.sessionId, [
          ...(refusedIn.get(r.sessionId) ?? []),
          ...r.permissions,
        ]);
    const ids = [...new Set([...posers.keys(), ...refusedIn.keys()])];
    if (ids.length === 0) return 0;

    // SESSION-KIND-LENS-EXEMPT: reads the owner's stored questions (id + expectedOutputs + room) to retire the ones an Allow settles; no session row reaches a consumer.
    const sessions = await db
      .select({
        id: focusSessions.id,
        userId: focusSessions.userId,
        channelId: focusSessions.channelId,
        createdAt: focusSessions.createdAt,
        outputs: focusSessions.expectedOutputs,
      })
      .from(focusSessions)
      .where(inArray(focusSessions.id, ids));
    const waiting: Array<
      WaitingQuestion & { channelId: string | null; userId: string }
    > = [];
    for (const s of sessions) {
      const outputs = Array.isArray(s.outputs)
        ? (s.outputs as ExpectedOutput[])
        : [];
      const holdsAllRefusedSince = refused.every(
        (r) => r.lastSeenAt < s.createdAt || r.permissions.every(holdsNow)
      );
      for (const slot of outputs) {
        if (!slot || !isPermissionQuestion(slot) || offersRealChoices(slot))
          continue;
        if (!isOwedByYouIn(slot, outputs) || slot.answer) continue;
        if (namesNoPermission(slot)) continue;
        // Another agent's question, or this agent's through another key.
        if (slot.askedBy && slot.askedBy !== key.userId) continue;
        const poser = posers.get(s.id)?.get(slot.label) ?? null;
        if (poser && poser !== req.apiKeyId) continue;
        const refusedHere = refusedIn.get(s.id) ?? [];
        const named = permissionNamedBy(slot);
        if (
          named &&
          !poser &&
          missingPermissions([named], refusedHere).length > 0
        )
          continue;
        const permission = named
          ? granted(named)
            ? named
            : undefined
          : holdsAllRefusedSince
            ? refusedHere.find(granted)
            : undefined;
        if (!permission) continue;
        waiting.push({
          sessionId: s.id,
          slot: { key: slot.key ?? null, label: slot.label ?? null },
          permission,
          channelId: s.channelId,
          userId: s.userId,
        });
      }
    }

    let closed = 0;
    const at = now.toISOString();
    for (const w of waiting) {
      try {
        let afterCommit: (() => Promise<void>) | null = null;
        const done = await db.transaction(async (tx) => {
          const r = await closeAsk(tx, {
            sessionId: w.sessionId,
            slot: w.slot,
            close: {
              reason: "resolved",
              resolvedBy: {
                ref: `${ACCESS_ALLOWED_REF_PREFIX}${requestId}`,
                eventId: null,
                at,
                to: "allowed",
              },
            },
            cause: null,
            now,
            ownerUserId: w.userId,
            lineKey: `access-allowed:${requestId}:${w.sessionId}:${w.slot.key ?? w.slot.label}`,
          });
          afterCommit = r.afterCommit;
          return r.closed;
        });
        if (!done) continue;
        closed++;
        await (afterCommit as (() => Promise<void>) | null)?.();
        await tellRoomAllowed(w, requestId);
      } catch (err) {
        logger.warn(
          { err, sessionId: w.sessionId },
          "question not closed on Allow (it stays the person's)"
        );
      }
    }
    return closed;
  } catch (err) {
    logger.warn({ err, requestId }, "questions not closed on Allow");
    return 0;
  }
}

/** One line in the question's room: what was allowed and that it goes on. */
async function tellRoomAllowed(
  w: {
    sessionId: string;
    userId: string;
    channelId: string | null;
    slot: { key: string | null; label: string | null };
    permission: string;
  },
  requestId: string
): Promise<void> {
  if (!w.channelId) return;
  try {
    const words = await ownerWords(w.userId);
    const line = askAllowedRoomLine(
      w.slot.label?.trim() || "the question",
      permissionLabel(w.permission),
      { locale: words.locale }
    );
    const { roomLine } = await import("../playbooks/stage-child.js");
    await roomLine(
      { id: w.sessionId, userId: w.userId, channelId: w.channelId },
      line,
      `access-allowed-room:${requestId}:${w.sessionId}:${w.slot.key ?? w.slot.label}`
    );
  } catch (err) {
    logger.warn(
      { err, sessionId: w.sessionId },
      "allowed: room line failed (the question is closed)"
    );
  }
}

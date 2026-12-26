/**
 * "It finished, and it did not meet what you asked for" — the ONE producer of
 * `session.closed.criteria_unmet`.
 *
 * A DECLARED BUILT-IN RULE, not a reactor (reactions plan R5d): pod rule
 * `builtin:ended-with-criteria-unmet-told` (`@synap/jobs` reactions) listens
 * to a session's move into `closed` or `failed` and applies the `notify`
 * effect (`services/reactions/notify-effect.ts`). This module is that
 * notice's BUILDER: the words, read from the session's rows. The rule rides
 * the session's durable close move (the transition log), where the reactor it
 * replaces hung off the close door's fire-and-forget event.
 *
 * RE-DERIVED, NEVER TRUSTED. The verdict is recomputed from
 * `loadSessionEvaluation`, never read off the move: a replayed move
 * must not be able to make the founder's phone ring, and a human grade
 * landing between the close and the rule must not be announced as unmet. The
 * row is the one authority.
 *
 * STALE SPEAKS ONLY FOR A SPENT CHECK (decision 472bad3b, 24 Dec 2026). A
 * check the AI failed twice is never a card, so a session that goes quiet on
 * one (its agent gone, or its run held at a check gate) has nobody left to
 * move it: its owner is told when the reaper finds it quiet. A stale session
 * whose agent can still check stays silent, as before.
 *
 * CANCELLED IS EXEMPT, on purpose (and not in the rule's WHEN). `closed` and
 * `failed` are a session ENDING while its criteria stand — news. `cancelled`
 * is the one exit that ends the obligation (the work was deliberately stopped
 * and its owed slots are retired). Telling someone who just cancelled a
 * session that it did not meet criteria they abandoned is noise, and noise in
 * the one channel that is allowed to ring a phone is how a channel gets muted
 * wholesale.
 *
 * IDEMPOTENT via the ONE door: the registry type declares a session-keyed
 * `dedupeWindowMs` (which the notify effect requires), so
 * `NotificationService.create()` suppresses a redelivered move itself.
 */
import { db, eq, focusSessions } from "@synap/database";
import { isCriterionRequired, type ExpectedOutput } from "@synap/playbooks";
import { isOpenKeptCheck } from "@synap-core/types/units";
import {
  resolveSessionTitle,
  sessionStatusesIn,
} from "@synap-core/types/focus-sessions";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";
import { loadSessionEvaluation } from "../services/focus-sessions/evaluations/record.js";
import {
  registerReactionNotice,
  type ReactionNoticeBuilder,
} from "../services/reactions/notify-effect.js";

/**
 * The registry type this notice produces — lowercase `notificationType` first,
 * so the source-scan producer allowlist can see it. See the same note in
 * `session-unblock-reactor.ts`. The built-in rule names the same type
 * (`CRITERIA_UNMET_REACTION_ID`'s `do`); the two meet only through the rule,
 * so the session-attention PGlite suite, which drives the real rule into
 * this builder, is what fails if they drift (no test compares them directly).
 */
const notificationType = "session.closed.criteria_unmet" as const;

export const CRITERIA_UNMET_NOTIFICATION_TYPE = notificationType;

/**
 * The terminal statuses that count as "it ended while its criteria stood".
 * `cancelled` is absent deliberately — see the header. Read again on the row:
 * the rule's WHEN names the same two, and a session moved on since is not
 * announced.
 */
const FLAGGABLE_TERMINAL_STATUSES = new Set<string>(
  sessionStatusesIn(["done", "lost"]).filter((s) => s !== "cancelled")
);

/** The session is the identity — one notification per session, per the founder's grouping decision. */
export function criteriaUnmetGroupKey(sessionId: string): string {
  return `${CRITERIA_UNMET_NOTIFICATION_TYPE}:${sessionId}`;
}

/**
 * "2 required criteria not met" — a SENTENCE, not a label, so it is built here
 * and not in `@synap-core/types/vocabulary` (which names domain values; see
 * `.claude/rules/vocabulary.md` on what does not belong in it). The word
 * "criterion/criteria" is English inflection, which is exactly why the template
 * cannot do it: `{{…}}` interpolation has no conditionals. It names the first
 * one, so the news says what failed.
 */
export function unmetSummary(unmet: readonly string[]): string {
  const [first = ""] = unmet;
  const name = `“${first.length > NAMED_MAX ? `${first.slice(0, NAMED_MAX - 1)}…` : first}”`;
  return unmet.length === 1
    ? `1 required criterion not met: ${name}`
    : `${unmet.length} required criteria not met: ${name} and ${unmet.length - 1} more`;
}

/** Longest criterion statement quoted in the notice. */
const NAMED_MAX = 80;

/** The notice, built from the session's rows (see the header). */
export const criteriaUnmetNotice: ReactionNoticeBuilder = async ({
  target,
}) => {
  if (target.subjectType !== "focus_session") return null;
  const [session] = await db
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      status: focusSessions.status,
      userId: focusSessions.userId,
      workspaceId: focusSessions.workspaceId,
      criteria: focusSessions.criteria,
      expectedOutputs: focusSessions.expectedOutputs,
    })
    .from(focusSessions)
    .where(eq(focusSessions.id, target.subjectId))
    .limit(1);
  const stale = session?.status === "stale";
  if (!session || !(stale || FLAGGABLE_TERMINAL_STATUSES.has(session.status))) {
    return null;
  }
  // THE DERIVATION, from `session_evaluations`.
  const { summary, spent } = await loadSessionEvaluation(session);
  const { criteria, evaluations } = summary;
  const passed = new Set(
    evaluations.filter((e) => e.verdict === "pass").map((e) => e.criterionKey)
  );
  const unmet = criteria.filter(
    (c) =>
      isCriterionRequired(c) &&
      !passed.has(c.key) &&
      (!stale || spent.includes(c.key))
  );
  if (unmet.length === 0) return null;
  // Told in the app, never pushed (this type rings past the daily cap): a
  // session gone quiet, found by a sweep that may find many at once; and one
  // still holding a failed check's old card, which was pushed when it was
  // filed (the first sweeps after decision 472bad3b find that whole backlog,
  // as `SIGNAL_BACKLOG_AFTER_MS` keeps the status watcher's quiet).
  const slots = Array.isArray(session.expectedOutputs)
    ? (session.expectedOutputs as ExpectedOutput[])
    : [];
  const inAppOnly = stale || slots.some((s) => !!s && isOpenKeptCheck(s));
  return {
    inAppOnly,
    sourceType: "session",
    // The session is the destination — the registry's `navigate-object`
    // action and the push tap both read this as the object id.
    sourceId: session.id,
    groupKey: criteriaUnmetGroupKey(session.id),
    data: {
      sessionId: session.id,
      sessionTitle: resolveSessionTitle(session),
      // The ONE door for a lifecycle value's human name — never a local
      // map (`.claude/rules/vocabulary.md`).
      statusLabel: resolveStatusLabel(session.status),
      // The title's word: a stale session is not closed.
      status: session.status,
      unmetSummary: unmetSummary(unmet.map((c) => c.statement)),
      requiredUnmet: unmet.length,
    },
  };
};

/** Let the built-in rule send it. Called once at boot by apps/api. */
export function registerCriteriaUnmetNotice(): void {
  registerReactionNotice(CRITERIA_UNMET_NOTIFICATION_TYPE, criteriaUnmetNotice);
}

/**
 * `statusOf` include "reactions": the RULES around one subject, in the person's
 * words. Two kinds, from THE one list of rules (`listReactionRules`: built-in
 * and declared, its floor, its pause):
 *   fires  a rule whose WHEN this subject's moves match (a run reaching
 *          "waiting on you"; a post reaching done, for its campaign's roll-up);
 *   moves  a rule whose effect moves THIS subject when what it is linked to
 *          moves (a campaign, rolled up by its posts; a session, paused by
 *          its run).
 * Each carries what it last did that touched this subject (its log,
 * owner-floored, `listReactionOutcomes` by subject) and, for a roll-up that
 * moves it, where its parts stand — "3 of 5 done" — read by THE parts reader
 * (`readPartsRollups`), floored to the parts the reader may see.
 */
import { db, inArray, listReactionOutcomes, profiles } from "@synap/database";
import type { TransitionSubjectType } from "@synap-core/types/lifecycle";
import { rollupProgressLabel } from "@synap-core/types/relations";
import type {
  StatusOfAnswerType,
  StatusOfReaction,
  StatusOfReactionOutcome,
} from "@synap-core/types/units";
import {
  isFactWhen,
  type ReactionDeclaration,
} from "@synap/jobs/utils/reactions.js";
import {
  listReactionRules,
  type ReactionRuleView,
} from "../reactions/list-reaction-rules.js";
import { readPartsRollups } from "./status-rollup.js";

/** What one asked subject is, as the rules see it. */
export interface ReactionSubject {
  id: string;
  type: StatusOfAnswerType;
  /** A thing: its kind's slug and profile id (what a declared rule names). */
  profileSlug?: string | null;
  profileId?: string | null;
  /**
   * A thing: the property keys it carries, for a rule whose WHEN names one
   * (`when.carries`). Absent: it carries none.
   */
  propertyKeys?: readonly string[];
}

const SUBJECT_TYPE: Record<StatusOfAnswerType, TransitionSubjectType> = {
  entity: "entity",
  goal: "track",
  session: "focus_session",
  run: "playbook_run",
};

/**
 * The subject type each effect MOVES (its target's door) when what it is
 * linked to moves. `null` for the explicit-target effects (R3): their via is
 * the thing that moved itself (`subject`), already listed as a rule that
 * FIRES on it, and `notify`, `run_flow` and `start_playbook` move nothing.
 */
const EFFECT_TARGET: Record<
  ReactionDeclaration["do"]["effect"],
  TransitionSubjectType | null
> = {
  meet_outcomes: "slot",
  pause_session: "focus_session",
  // D2's built-in: a stage's approved work moves the session's thing.
  reach_stage_status: "entity",
  // W6's built-in: a stage whose work is all met moves its session on.
  advance_stage: "focus_session",
  roll_up: "entity",
  notify: null,
  resume: null,
  close_ask: null,
  run_flow: null,
  start_playbook: null,
  // Makes a new item; it moves no status.
  create_next_occurrence: null,
  // A date on the people it names; no status.
  note_interaction: null,
  // A line in the rooms that name it; no status.
  tell_other_rooms: null,
  // R5c's acts: a question asked, an answer routed. Neither moves a status.
  ask: null,
  // A question about a decision; the decision's own status is yours to move.
  ask_decision: null,
  route_answer: null,
  // S4's act: the merged asks' own doors move them.
  settle_merged_asks: null,
  // A bell settled and a room told; the moot proposals' own
  // door retires them; an import run's own doors close or commit it.
  settle_proposal: null,
  retire_moot: null,
  close_declined_import_run: null,
  // A connection's standing rule; no status.
  keep_connection_syncing: null,
  // A message in the person's chat; no status.
  welcome_import: null,
  // A push, a lift, a telling, a re-check. None moves the
  // subject through its status door.
  push_needs_you: null,
  lift_access_block: null,
  tell_unblocked: null,
  recheck_answer: null,
  // What a session's end owes: none moves a status.
  grade_ended_run: null,
  write_closing_report: null,
  recap_session: null,
  // Work moves through its own door; the fact has no status.
  follow_outside_fact: null,
  wake_session_news: null,
  run_goal_loop: null,
  // A goal's checks counted again: a grade, no status.
  count_goal: null,
  // Files a proposal in a session; it moves no status.
  bind_session: null,
  // People told; no status.
  tell_pod_admins: null,
  tell_automation_broken: null,
  // The room's cards; no status.
  converge_asks: null,
  // What started a playbook is switched off through the rule door; no status.
  retire_playbook_starts: null,
};

/** Does this rule fire when this subject moves? Pure. */
export function ruleFiresOn(
  r: ReactionDeclaration,
  s: ReactionSubject
): boolean {
  // Acts only when something waits on the subject; nothing here reads that,
  // so it is not listed on every thing (as D2's rule, `ruleMoves`).
  if (r.do.effect === "tell_unblocked") return false;
  // A durable fact (R4) fires on what its type is about
  // (`<subjectType>.<action>.completed`).
  if (isFactWhen(r.when)) {
    const ofKinds = r.when.where?.profileSlug;
    return (
      r.when.type.some((t) => t.split(".")[0] === SUBJECT_TYPE[s.type]) &&
      (!ofKinds || (!!s.profileSlug && ofKinds.includes(s.profileSlug)))
    );
  }
  const w = r.when;
  if (w.subjectType !== "*" && w.subjectType !== SUBJECT_TYPE[s.type]) {
    return false;
  }
  if (w.carries && !s.propertyKeys?.includes(w.carries)) {
    return false;
  }
  const kinds = w.profileSlug;
  return !kinds?.length || (!!s.profileSlug && kinds.includes(s.profileSlug));
}

/** Does this rule move this subject (when what it is linked to moves)? Pure. */
export function ruleMoves(r: ReactionDeclaration, s: ReactionSubject): boolean {
  // A lane's roll-up (R5b) meets its parent's outcome, a slot.
  const moved =
    r.via.link === "spawned_for" ? "slot" : EFFECT_TARGET[r.do.effect];
  if (!moved || moved !== SUBJECT_TYPE[s.type]) return false;
  // A rule on the thing itself fires on it; it is not listed twice.
  if (r.via.link === "subject") return false;
  // D2's rule moves only a thing some session's stage declares `onApproved`
  // for; nothing here reads that, so it is not listed on every thing.
  if (r.via.link === "slot_stage") return false;
  if (r.via.link === "relation") {
    const parentProfile =
      r.via.parent === "target" ? r.via.targetProfileId : r.via.sourceProfileId;
    return !!s.profileId && s.profileId === parentProfile;
  }
  return true;
}

function sourceOf(r: ReactionDeclaration): StatusOfReaction["source"] {
  if (r.source === "built_in") return "default";
  return r.via.link === "relation" ? "relation" : "user";
}

function whenOf(r: ReactionDeclaration): StatusOfReaction["when"] {
  // A fact names no status (its words say which fact).
  if (isFactWhen(r.when)) return {};
  const w = r.when;
  return {
    ...(w.to?.[0] ? { to: w.to[0] } : {}),
    ...(w.category?.[0] ? { category: w.category[0] } : {}),
  };
}

function entryOf(
  view: ReactionRuleView,
  role: StatusOfReaction["role"],
  last: StatusOfReactionOutcome | null
): StatusOfReaction {
  return {
    ruleId: view.id,
    ruleRowId: view.ruleId,
    name: view.title,
    source: sourceOf(view.declaration),
    role,
    when: whenOf(view.declaration),
    whenWords: view.when,
    via: view.via,
    does: view.do,
    paused: !view.enabled,
    terminal: view.terminal,
    last,
  };
}

/**
 * The rules around each subject, keyed by its id. One read of the rule list
 * for the whole call; one log read and at most one parts read per subject
 * that has a rule (`statusOf` asks about at most 10).
 */
export async function readStatusReactions(
  userId: string,
  subjects: readonly ReactionSubject[]
): Promise<Map<string, StatusOfReaction[]>> {
  const out = new Map<string, StatusOfReaction[]>();
  if (subjects.length === 0) return out;
  const views = await listReactionRules({ userId, recent: 0 });
  // A thing's kind slug (what a declared rule's WHEN names), one read.
  const profileIds = [
    ...new Set(
      subjects
        .filter((s) => s.profileId && !s.profileSlug)
        .map((s) => s.profileId!)
    ),
  ];
  const slugOf = new Map(
    profileIds.length
      ? (
          await db
            .select({ id: profiles.id, slug: profiles.slug })
            .from(profiles)
            .where(inArray(profiles.id, profileIds))
        ).map((p) => [p.id, p.slug])
      : []
  );
  await Promise.all(
    subjects.map(async (asked) => {
      const s: ReactionSubject = {
        ...asked,
        profileSlug:
          asked.profileSlug ??
          (asked.profileId ? (slugOf.get(asked.profileId) ?? null) : null),
      };
      // A quiet rule (one that hears every move) has nothing to say on a panel.
      const fires = views.filter(
        (v) => ruleFiresOn(v.declaration, s) && !v.declaration.quiet
      );
      const moves = views.filter((v) => ruleMoves(v.declaration, s));
      if (fires.length === 0 && moves.length === 0) {
        out.set(s.id, []);
        return;
      }
      const log = await listReactionOutcomes(db, {
        userId,
        reactionIds: [...fires, ...moves].map((v) => v.id),
        subject: `${SUBJECT_TYPE[s.type]}:${s.id}`,
        limit: 50,
      });
      const lastOf = (id: string): StatusOfReactionOutcome | null => {
        const row = log.find((l) => l.reactionId === id);
        return row
          ? {
              outcome: row.outcome,
              code: row.code,
              reason: row.reason,
              at: row.at,
              proposalId: row.proposalId ?? null,
            }
          : null;
      };
      const entries: StatusOfReaction[] = [
        ...moves.map((v) => entryOf(v, "moves", lastOf(v.id))),
        ...fires.map((v) => entryOf(v, "fires", lastOf(v.id))),
      ];
      // "3 of 5 done" beside each roll-up that moves it.
      for (const e of entries) {
        const v = views.find((x) => x.id === e.ruleId)!;
        const via = v.declaration.via;
        if (e.role !== "moves" || via.link !== "relation") continue;
        const parts = await readPartsRollups({
          parentIds: [s.id],
          relation: via.relation,
          parentEnd: via.parent,
          viewer: userId,
        });
        const p = parts.get(s.id)?.progress;
        if (p) e.progress = { ...p, label: rollupProgressLabel(p) };
      }
      out.set(s.id, entries);
    })
  );
  return out;
}

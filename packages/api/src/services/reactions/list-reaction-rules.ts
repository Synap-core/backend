/**
 * THE ONE READ of the rules the reactions reactor applies: each built-in or
 * declared rule with its id, its plain-words title, WHEN / VIA / DO in words,
 * whether it is on, who owns it (its rule row in the pod's rule list,
 * `reaction-rules-compile.ts`), and what it did lately (its log,
 * `listReactionOutcomes`, owner-floored). The person's "Rules" list (decision
 * D8: one list, the word "Rules") draws it beside the rules the automation
 * matcher runs; `statusOf` include "reactions" reads it per thing.
 */
import {
  and,
  db,
  inArray,
  listReactionOutcomes,
  skills,
  users,
  type ReactionLogRow,
} from "@synap/database";
import {
  listReactions,
  type ReactionArea,
  type ReactionDeclaration,
  isFactWhen,
} from "@synap/jobs/utils/reactions.js";
import { readableEventType } from "../event-outbox/parked-events-signal.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { readReactionRuleRows } from "./reaction-rule-rows.js";

export interface ReactionRuleView {
  id: string;
  title: string;
  /** WHEN / VIA / DO, as the person reads them. */
  when: string;
  via: string;
  do: string;
  enabled: boolean;
  source: ReactionDeclaration["source"];
  /**
   * The part of the pod it belongs to (sessions, proposals, ...): the list
   * groups and pauses by it. Null only for a declaration that names none.
   */
  area: ReactionArea | null;
  /** Its moves fire other rules. */
  chains: boolean;
  /** A move into done or lost: proposed (the default, D3) or applied. */
  terminal: "propose" | "apply";
  terminalWhy: string | null;
  /**
   * Core plumbing: it cannot be paused, and the list says "always on" with
   * this reason instead of offering a pause. Null when it can be paused.
   */
  alwaysOnWhy: string | null;
  /**
   * Its row in the pod's rule list (where its pause lives); null until the
   * compile pass seeded it (it then keeps its declared default).
   */
  ruleId: string | null;
  /** Who owns it: the rule row's owner, by name when the pod knows one. */
  owner: { userId: string; name: string | null } | null;
  /** What it did lately, newest first (applied, proposed, skipped + why). */
  recent: ReactionLogRow[];
  /** The declaration itself, for a surface that edits it. */
  declaration: ReactionDeclaration;
}

const SUBJECT_WORDS: Record<string, string> = {
  "*": "Anything",
  entity: "A thing",
  track: "A goal",
  focus_session: "A session",
  playbook_run: "A run",
  proposal: "A proposal",
  slot: "An outcome",
};

const article = (noun: string) =>
  /^[aeiou]/i.test(noun) ? `An ${noun}` : `A ${noun}`;

/** The end of a declared relation that moves (the parent), in words. */
function parentEnd(r: ReactionDeclaration) {
  if (r.via.link !== "relation" || !r.declaredOn) return null;
  return r.via.parent === "target" ? r.declaredOn.target : r.declaredOn.source;
}

const plain = (values: readonly string[]) =>
  values.join(" or ").replace(/[-_]/g, " ");

/**
 * What each `where` key of a fact rule narrows it to, in words. A built-in
 * rule's key must be here (`reaction-when-words.test.ts`): left out, the rule
 * would read as acting on every fact of its type.
 */
export const FACT_WHERE_WORDS: Readonly<
  Record<string, (values: readonly string[]) => string>
> = {
  profileSlug: (v) => `to ${article(plain(v)).toLowerCase()}`,
  toStatus: (v) => `and its status becomes ${plain(v)}`,
  toStage: (v) => `and the step it moves to is "${plain(v)}"`,
  relationType: (v) => `and the link says ${plain(v)}`,
  recounted: () => "and a check that counted as met is found not to be",
};

/** WHEN, in words. Pure. */
export function reactionWhenWords(r: ReactionDeclaration): string {
  // A durable fact (R4): its catalog label (THE reader of it,
  // `readableEventType`; never a cast of the catalog to EventDefinition, whose
  // zod payload makes the checker compare every entry's schema).
  if (isFactWhen(r.when)) {
    const happens = r.when.type
      .map((t) => `"${readableEventType(t)}" happens`)
      .join(" or ");
    return [
      happens,
      ...Object.entries(r.when.where ?? {}).map(
        ([key, values]) =>
          FACT_WHERE_WORDS[key]?.(values) ??
          `and its ${plain([key])} is ${plain(values)}`
      ),
      ...(r.when.onlyIf === "named_in_a_room" ? ["and a room names it"] : []),
      ...(r.when.podActs ? ["and it can change work in this pod"] : []),
      ...(r.when.skipsSync ? ["(unless a sync did it)"] : []),
    ].join(" ");
  }
  const w = r.when;
  const child =
    r.declaredOn && r.via.link === "relation"
      ? r.via.parent === "target"
        ? r.declaredOn.source
        : r.declaredOn.target
      : null;
  const subject =
    (child
      ? article(child.name.toLowerCase())
      : w.profileSlug?.length
        ? article(
            w.profileSlug.map((s) => s.replace(/[-_]/g, " ")).join(" or ")
          )
        : (SUBJECT_WORDS[w.subjectType] ?? w.subjectType)) +
    (w.carries ? ` with a ${w.carries}` : "");
  const to = [...(w.to ?? []), ...(w.category ?? [])].map((s) =>
    s.replace(/_/g, " ")
  );
  const from = w.notFromCategory?.length
    ? ` from anything but ${w.notFromCategory.join(" or ")}`
    : "";
  return to.length > 0
    ? `${subject} moves to ${to.join(" or ")}${from}`
    : `${subject} moves${from}`;
}

/** VIA, in words. Pure. */
export function reactionViaWords(r: ReactionDeclaration): string {
  switch (r.via.link) {
    case "subject":
      return "it";
    case "outcome_ref":
      return "every outcome, in any of your sessions, that points at what it approved";
    case "run_session":
      return "the session the run drives";
    case "slot_stage":
      return r.do.effect === "advance_stage"
        ? "the session, once every outcome of the step it stands on is met,"
        : "the stage that owes the outcome, once every outcome it owes is in, and that session's thing";
    case "spawned_for":
      return "the outcome of the session it was started for";
    case "relation": {
      const parent = parentEnd(r)?.name.toLowerCase() ?? "thing";
      const rel = (r.declaredOn?.relationName ?? r.via.relation).toLowerCase();
      return r.via.parent === "target"
        ? `the ${parent} it is ${rel}`
        : `the ${parent} that it is linked to by "${rel}"`;
    }
  }
}

/** DO, in words. Pure. */
export function reactionDoWords(r: ReactionDeclaration): string {
  switch (r.do.effect) {
    case "meet_outcomes":
      return "is met";
    case "pause_session":
      return "pauses and waits on you until you answer";
    case "reach_stage_status":
      return "moves to the status that stage reaches when its work is approved";
    case "advance_stage":
      return "moves on to its next step, unless a person gates that step";
    case "roll_up": {
      if (r.via.link === "spawned_for") {
        return "is met, when the session delivered its own outcome of the same name";
      }
      const to = r.do.to
        ? `moves to ${r.do.to.replace(/_/g, " ")}`
        : "moves to its next status";
      return `${to} once every part is done (a dropped part does not count)`;
    }
    case "notify":
      return "is announced to its owner";
    case "resume":
      return "resumes, if it is paused";
    case "close_ask":
      return "closes as resolved, with no answer written";
    case "run_flow":
      return "has an automation's steps run on it";
    case "start_playbook":
      return "has a playbook started on it, unless one already runs on it";
    case "create_next_occurrence":
      return "gets its next occurrence, if it repeats (at most one)";
    case "note_interaction":
      return "updates when you last spoke to the people it names";
    case "tell_other_rooms":
      return "is noted in the other rooms that name it";
    case "ask":
      return "is asked about: you decide what happens next";
    case "ask_decision":
      return "asks you to choose once, and stops asking when it is decided";
    case "route_answer":
      return "hands your answer to what asked the question, which acts on it";
    case "settle_merged_asks":
      return "passes what you did on to the other sessions that asked for it";
    case "settle_proposal":
      return "leaves your bell, and tells the room it came from";
    case "retire_moot":
      return "closes the proposals about it that it made unnecessary";
    case "close_declined_import_run":
      return "closes its import when none of its proposals is left to decide (or finishes it if one was applied)";
    case "keep_connection_syncing":
      return "lets its connection sync without asking, if its owner chose to keep syncing";
    case "welcome_import":
      return "is summed up in your chat: what came in, and what was already there";
    case "push_needs_you":
      return "notifies the person it was handed to";
    case "lift_access_block":
      return "unblocks the sessions that were waiting on it";
    case "tell_unblocked":
      return "frees what waited on it, and its owner is told";
    case "recheck_answer":
      return "has the work it named checked again";
    case "grade_ended_run":
      return "is graded on its criteria, if the pod ran it";
    case "write_closing_report":
      return "gets its closing report written into its document";
    case "recap_session":
      return "gets a recap in its room, with the follow-ups to decide";
    case "follow_outside_fact":
      return "marks the work it is about as done, dropped or to check again; if what reported it is not verified, you are asked first";
    case "wake_session_news":
      return "wakes the agents waiting to hear about it";
    case "run_goal_loop":
      return isFactWhen(r.when) &&
        r.when.type.every((t) => t.startsWith("track."))
        ? "looks for what comes next: a next run or a retry is proposed"
        : "moves its goal on, if it has one: a next run or a retry is proposed";
    case "count_goal":
      return "has its goal's checks counted again, if it has one";
    case "bind_session":
      return "is filed in your Pod care session, if it has no session yet";
    case "tell_pod_admins":
      return "is sent to the pod's owner and admins, if it belongs to no space";
    case "tell_automation_broken":
      return "is announced to its space, or to its owner when it applies to all spaces";
    case "converge_asks":
      return "has its questions shown and kept current in its room";
    case "retire_playbook_starts":
      return "has what started it switched off, and comes back on when it is active again";
  }
}

export async function listReactionRules(input: {
  userId: string;
  /** Log rows per rule (default 5, at most 50). */
  recent?: number;
  /** Only these rules (by reaction id). */
  ids?: readonly string[];
}): Promise<ReactionRuleView[]> {
  const all = await listReactions();
  const asked = input.ids ? new Set(input.ids) : null;
  const rows = await readReactionRuleRows();
  // A rule row the reader may not see (a declared rule in a space they are
  // not in) hides its rule; a built-in rule is the pod's and always listed.
  const visible = rows.length
    ? new Set(
        (
          await db
            .select({ id: skills.id })
            .from(skills)
            .where(
              and(
                inArray(
                  skills.id,
                  rows.map((r) => r.id)
                ),
                visibleSkillsWhere(input.userId, undefined)
              )
            )
        ).map((r) => r.id)
      )
    : new Set<string>();
  const rowOf = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const id = row.meta.reaction!.id;
    const kept = rowOf.get(id);
    // One row per rule: a live one over a draft (the compile pass retires
    // any other).
    if (!kept || (kept.meta.draft && !row.meta.draft)) rowOf.set(id, row);
  }
  const rules = all.filter((r) => {
    if (asked && !asked.has(r.id)) return false;
    const row = rowOf.get(r.id);
    return r.source === "built_in" || !row || visible.has(row.id);
  });
  const ownerIds = [
    ...new Set(
      rules.map((r) => rowOf.get(r.id)?.userId).filter((u): u is string => !!u)
    ),
  ];
  const names = new Map(
    ownerIds.length
      ? (
          await db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inArray(users.id, ownerIds))
        ).map((u) => [u.id, u.name ?? null])
      : []
  );
  const per = Math.min(Math.max(input.recent ?? 5, 0), 50);
  const log =
    per > 0 && rules.length > 0
      ? await listReactionOutcomes(db, {
          userId: input.userId,
          reactionIds: rules.map((r) => r.id),
          limit: Math.min(per * rules.length, 200),
        })
      : [];
  return rules.map((r) => {
    const row = rowOf.get(r.id);
    return {
      id: r.id,
      title: r.title,
      when: reactionWhenWords(r),
      via: reactionViaWords(r),
      do: reactionDoWords(r),
      enabled: r.enabled,
      source: r.source,
      area: r.area ?? null,
      chains: r.chains === true,
      terminal: r.terminal ?? "propose",
      terminalWhy: r.terminalWhy ?? null,
      alwaysOnWhy: r.alwaysOn?.why ?? null,
      ruleId: row?.id ?? null,
      owner: row
        ? { userId: row.userId, name: names.get(row.userId) ?? null }
        : null,
      recent: log.filter((l) => l.reactionId === r.id).slice(0, per),
      declaration: r,
    };
  });
}

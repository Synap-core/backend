/**
 * The WHERE clause for a `focus_sessions` list — ONE function for every door.
 *
 * Lifted out of `routers/focus-sessions.ts` so the Hub REST list door stops
 * hand-writing its own copy. That copy (status via a single-value `eq`, triage,
 * kind, flow) was the hand-mirrored twin of the tRPC door's predicate. It could
 * already not express a status SET or a recency window, and every future lens
 * added to one door would have silently missed the other.
 *
 * The doors still differ where they SHOULD, and those differences are the
 * caller's arguments, never a fork of this logic:
 *   - DEFAULTS. tRPC (a person's work surface) defaults to `lens: "default"`
 *     and `kind: "work"`. Hub REST and MCP (the agent doors) pass lens `"all"`,
 *     because an agent looking for the session it just opened wants exactly
 *     the rows a person's default lens hides, and, with no kind named, every
 *     kind except the sessions an automation opened (`withoutAutomationSessions`,
 *     decision 90897bca).
 *   - The SUBJECT narrow ("sessions on these things", `session-subject.ts`)
 *     is resolved by the door (a slug lookup is async) and passed in here, so
 *     tRPC and Hub REST read the same predicate.
 *   - ORDERING and PAGING belong to the door: this returns conditions, not a
 *     query.
 *
 * Every narrowing here is a WHERE clause applied before the `limit`. Filtering
 * a fetched page is the defect this table has shipped twice.
 */

import {
  and,
  drizzleSql,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  focusSessions,
  links,
  projectTracks,
} from "@synap/database";
import type { SQL } from "@synap/database";
import type { ResolvedScope } from "../../utils/scope-filter.js";
import { requireUserId } from "../../utils/user-scoped.js";
import { escapeLikePattern } from "../../utils/like-pattern.js";
import { sessionScopeConditions } from "./session-scope.js";
import {
  openOrSettledSinceWhere,
  sessionStatusConditions,
  settledSinceWhere,
  type StatusSinceWindows,
} from "./session-status-filter.js";
import { triagePendingWhere, notTriagePendingWhere } from "./triage.js";
import {
  notAutomationSessionWhere,
  sessionKindWhere,
  sessionAutomationWhere,
} from "./session-kind.js";
import type { SessionKindFilter } from "@synap-core/types/focus-sessions";
import type { SessionStatus } from "./session-statuses.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import {
  sessionSubjectWhere,
  type SessionSubject,
} from "./session-subject-where.js";
import {
  sessionWorkedByConditions,
  type SessionWorkedByFilter,
} from "./session-worked-by.js";
import { sessionTopicsWhere } from "./session-topics.js";

/** Triage lens: `default` hides undecided agent drafts, `triage` shows only them. */
export type SessionLens = "default" | "triage" | "all";
/** Population lens (`@synap-core/types/focus-sessions`), plus `all`. */
export type { SessionKindFilter };

/** Everything that decides WHICH sessions a list door returns. */
export interface SessionListQuery {
  userId: string | null | undefined;
  scope: ResolvedScope;
  status: SessionStatus | "all" | readonly SessionStatus[];
  lens?: SessionLens;
  kind?: SessionKindFilter;
  flow?: { playbookId?: string; automationId?: string };
  /**
   * Only the sessions that FOLLOW this playbook, either way a session can
   * (`sessionFollowsPlaybookWhere`): run from it (its own `playbookId`), OR
   * filed in a goal (track) whose METHOD it is (`project_tracks.playbook_id`).
   * Founder decision D2 (2026-11-17, the Operations view's "by playbook"
   * lane): most dev work is placed through its goal, not on the session.
   * Deliberately NOT `flow.playbookId`, which keeps its narrower meaning (a
   * playbook's own runs) for the doors that already read it. Goal-filed
   * sessions are often `run`-kind: pair with `kind: "all"` to see them.
   */
  followsPlaybookId?: string;
  statusSince?: StatusSinceWindows;
  /**
   * NARROW to rows settled at or after this ISO instant (`settledSinceWhere`:
   * `coalesce(closed_at, updated_at) >= since`). Pair with the landed status
   * set to read exactly what `landedSince` selects, uncapped.
   */
  settledSince?: string;
  /**
   * WIDEN-THEN-WINDOW: every open row plus every row settled at or after this
   * ISO instant (`openOrSettledSinceWhere`). Pair with `status: "all"`; the
   * work graph's window (`work-graph.ts`).
   */
  openOrSettledSince?: string;
  /**
   * Only these sessions. A SELECTION, not a lens: an empty set matches
   * nothing (a lens that is empty would match everything, which is the wrong
   * answer to "these ids"). The work graph reads the far end of each edge
   * through it, so an off-window session is fetched under the same floor.
   */
  ids?: readonly string[];
  /** Case-insensitive substring match on the session goal. */
  q?: string;
  /**
   * Only sessions whose title or goal holds every word of at least one topic
   * (`session-topics.ts`, the resume read). A parsed query: never empty.
   */
  topics?: ReadonlyArray<{ words: readonly string[] }>;
  /** With `topics`: sessions also admitted, the ones a topic means (`session-meaning.ts`). */
  topicSessionIds?: readonly string[];
  /**
   * Only sessions filed in NO project (`projectId IS NULL`) — Home's "Unfiled".
   * A separate flag, not a project-lens value: in the shared scope filter a
   * `null` project lens means "no narrow", and every other list door reads it
   * that way. Combined with a project lens it matches nothing, which is the
   * honest answer to a contradictory question.
   */
  unfiled?: boolean;
  /**
   * Widen the `work` population by the RUN sessions filed in a TRACK — the
   * project path's population (`workAndTrackedRunsWhere`). Only meaningful with
   * `kind: "work"`; the tRPC door refuses it with any other kind.
   */
  includeTrackedRuns?: boolean;
  /**
   * Only sessions filed in this TRACK (`focus_sessions.track_id`) — the Work
   * header's track filter inside a project. A track's stage sessions are
   * `run`-kind, so pair it with `includeTrackedRuns` (or `kind: "all"`) to see
   * them; alone, under `kind: "work"`, it lists the track's work sessions.
   */
  trackId?: string;
  /**
   * Only one WAVE: this session and every session spawned under it, followed
   * parent → child over `spawned_from` (the edge lineage is derived from). The
   * work graph's `focus: { rootSessionId }`.
   */
  waveRootId?: string;
  /**
   * Only the DIRECT children of this session: the sessions whose
   * `spawned_from` edge points at it (`child --spawned_from--> parent`, the
   * edge lineage is derived from). The continuation packet's `children`
   * section counts every kind and status, so a "Show all N sub-sessions"
   * passes `kind: "all"`, `lens: "all"` and `status: "all"` with it to list
   * exactly the population that `total` counted.
   */
  parentSessionId?: string;
  /**
   * Also list sessions the caller reads through the HUMAN ROSTER of the
   * session's room (`sessionReadableWhere`, founder decision C). Default false:
   * a door that does not opt in keeps the owner-only population — which is
   * what every owner-directed count (needs-you, owed) must read.
   */
  roster?: boolean;
  /**
   * Only sessions ON these things — their subject, or a worker session
   * targeting one (`sessionSubjectWhere`). Resolved by the door
   * (`resolveSessionSubject`). A worker's sessions are `run`-kind: pair with
   * `kind: "all"` to see them beside the person's work.
   */
  subject?: SessionSubject;
  /**
   * Leave out every session an AUTOMATION opened (`notAutomationSessionWhere`):
   * the agent doors' default population when the caller names no `kind`
   * (decision 90897bca, 27 Nov 2026) — the MCP and Hub list and work-graph
   * doors. A kind named explicitly (`all` included) keeps them. Rendered as
   * the predicate of the partial index 0462, so the read skips those rows.
   */
  withoutAutomationSessions?: boolean;
  /**
   * Only sessions worked by this agent / an agent of this type / on this
   * computer / in this repository (`session-worked-by.ts`, which derives the
   * row fields the same way). Resolved by the door
   * (`resolveSessionWorkedByFilter`); the person doors pass it, the agent
   * doors never do.
   */
  workedBy?: SessionWorkedByFilter;
}

/**
 * THE project-path population: a person's WORK, plus the `run`-kind sessions
 * that carry a `track_id` — a playbook run started INSIDE one of a project's
 * methods (0272) IS the project's work, it is merely executed by a playbook.
 * The kind derivation (`session-kind.ts`) is deliberately untouched: such a row
 * still reads `kind: "run"`; only the POPULATION widens, and only for rows that
 * carry a track. An untracked run (an automation's scheduled pass, a one-off
 * playbook run) stays out. Receipts never carry a track.
 *
 * ONE predicate, used by `projects.path`, `projects.outputs`, the per-project
 * needs-you count and `focusSessions.list({ includeTrackedRuns })` (the work
 * map), so the four cannot disagree about which sessions a project shows.
 */
export function workAndTrackedRunsWhere(): SQL {
  return or(
    sessionKindWhere("work"),
    and(isNotNull(focusSessions.trackId), sessionKindWhere("run"))
  ) as SQL;
}

/**
 * "This session follows playbook X" — THE predicate, ONE place, so the list's
 * flow filter and the work graph's playbook lane cannot drift.
 *   - `viaGoal: false`: run FROM the playbook, `focus_sessions.playbook_id`.
 *     (`template_id` is not read: a session that RELEASED its playbook keeps
 *     its `template_id` and has `playbook_id` set to NULL,
 *     `follow-playbook.ts`; matching it would list a session that no longer
 *     follows the playbook.)
 *   - `viaGoal: true`: that, OR filed in a goal whose method is the playbook
 *     (`track_id` IN the tracks with that `playbook_id`), or that was copied
 *     from it as a goal template (`goal-template.ts`). The predicate only
 *     narrows sessions the floor already admits and returns no track data,
 *     so the track floor is not re-applied.
 */
export function sessionFollowsPlaybookWhere(
  playbookId: string,
  opts: { viaGoal: boolean }
): SQL {
  const own = eq(focusSessions.playbookId, playbookId);
  if (!opts.viaGoal) return own;
  return or(
    own,
    drizzleSql`${focusSessions.trackId} IN (SELECT pt.id FROM ${projectTracks} pt WHERE pt.playbook_id = ${playbookId}::uuid OR pt.definition_snapshot ->> 'playbookId' = ${playbookId})`
  ) as SQL;
}

export function sessionListConditions({
  userId,
  scope: { workspaceLens, projectLens },
  status,
  lens = "default",
  kind = "work",
  flow = {},
  followsPlaybookId,
  statusSince,
  settledSince,
  openOrSettledSince,
  ids,
  q,
  topics,
  topicSessionIds,
  unfiled,
  includeTrackedRuns,
  trackId,
  waveRootId,
  parentSessionId,
  roster,
  subject,
  withoutAutomationSessions,
  workedBy,
}: SessionListQuery): SQL[] {
  const conditions: SQL[] = [
    sessionReadableWhere({ userId: requireUserId(userId), roster }),
  ];

  // Both lenses narrow within the readable rows (the floor above).
  // The APPLICATION lives in `sessionScopeConditions`, shared with the owed-slot
  // read, so the doors cannot drift into two answers about what a lens means.
  conditions.push(...sessionScopeConditions({ workspaceLens, projectLens }));
  if (unfiled) {
    conditions.push(isNull(focusSessions.projectId));
  }
  if (trackId) {
    conditions.push(eq(focusSessions.trackId, trackId));
  }
  if (waveRootId) {
    conditions.push(drizzleSql`${focusSessions.id}::text IN (
      WITH RECURSIVE wave(id) AS (
        SELECT ${waveRootId}::text
        UNION
        SELECT w_l.from_id
          FROM ${links} w_l
          JOIN wave ON w_l.to_id = wave.id
         WHERE w_l.from_type = 'session'
           AND w_l.to_type = 'session'
           AND w_l.link_type = 'spawned_from'
      )
      SELECT id FROM wave)`);
  }
  if (parentSessionId) {
    conditions.push(drizzleSql`${focusSessions.id}::text IN (
      SELECT c_l.from_id
        FROM ${links} c_l
       WHERE c_l.to_id = ${parentSessionId}::text
         AND c_l.from_type = 'session'
         AND c_l.to_type = 'session'
         AND c_l.link_type = 'spawned_from')`);
  }
  if (subject) {
    conditions.push(sessionSubjectWhere(subject));
  }

  // STATUS and its recency windows. See `session-status-filter.ts` for why a
  // time window is a WHERE clause too.
  conditions.push(...sessionStatusConditions(status, statusSince));
  if (settledSince) conditions.push(settledSinceWhere(settledSince));
  if (openOrSettledSince) {
    conditions.push(openOrSettledSinceWhere(openOrSettledSince));
  }
  if (ids) {
    conditions.push(
      ids.length > 0 ? inArray(focusSessions.id, [...ids]) : drizzleSql`false`
    );
  }

  // TRIAGE LENS. A page is `limit`-capped in SQL, so filtering after the fact
  // would let unaccepted agent drafts consume the slots and push real work off
  // the end. That is the whole reason the lens exists.
  if (lens === "triage") {
    conditions.push(triagePendingWhere());
  } else if (lens === "default") {
    conditions.push(notTriagePendingWhere());
  }
  // lens === "all" adds nothing.

  // KIND LENS. Automation runs are the highest-volume population in this table,
  // so a post-filter would let them eat the page.
  if (kind === "work" && includeTrackedRuns) {
    conditions.push(workAndTrackedRunsWhere());
  } else if (kind !== "all") {
    conditions.push(sessionKindWhere(kind));
  }
  if (withoutAutomationSessions) {
    conditions.push(notAutomationSessionWhere());
  }

  // FLOW-DEFINITION filters, so a playbook or automation detail page lists its
  // OWN run sessions in SQL instead of paging and filtering, which silently
  // under-reports once the flow has run more than `limit` times. Both name a
  // DEFINITION, never one execution.
  if (flow.playbookId) {
    conditions.push(
      sessionFollowsPlaybookWhere(flow.playbookId, { viaGoal: false })
    );
  }
  if (followsPlaybookId) {
    conditions.push(
      sessionFollowsPlaybookWhere(followsPlaybookId, { viaGoal: true })
    );
  }
  if (flow.automationId) {
    conditions.push(sessionAutomationWhere(flow.automationId));
  }

  // WHO / WHERE / WHICH REPO. Same derivation as the row fields, in SQL.
  conditions.push(
    ...sessionWorkedByConditions(workedBy, requireUserId(userId))
  );

  // SEARCH. Searching the rows of an already-limited page would miss every
  // match past the limit.
  const term = q?.trim();
  if (term) {
    // Title OR goal: a session is found by the name the list shows it under.
    const pattern = `%${escapeLikePattern(term)}%`;
    conditions.push(
      or(
        ilike(focusSessions.title, pattern),
        ilike(focusSessions.goal, pattern)
      )!
    );
  }
  if (topics && topics.length > 0) {
    conditions.push(sessionTopicsWhere(topics, topicSessionIds));
  }

  return conditions;
}

/**
 * orient's `startHere`, in action order: pending review, open work sessions,
 * the open goals they serve,
 * the calling agent's own loose ends, sessions owing a grade, most-used kinds, runnable actions, one skill pointer. Each section reads an
 * existing door; one that cannot be read is `{ status: "unavailable" }`, never
 * an empty list or a zero.
 */

import { createLogger } from "@synap-core/core";
import { workClockIn } from "@synap-core/types/work-clock";
import type { HubProtocolCaller } from "../../routers/hub-protocol/rest/_shared.js";
import { openLink } from "../../utils/deep-links.js";
import {
  rankProfilesByUsage,
  profileDisplayName,
  USED_MOST_LIMIT,
  type RankableProfile,
  type RankedProfile,
} from "./profile-ranking.js";
import type { StatusOfInclude } from "@synap-core/types/units";
import type { StartHere, StartHereUnavailable } from "./discover.js";
import { isLabPod, LAB_POD_LINE } from "@synap/shared-utils";
import { podScopeText, type PodScopeText } from "@synap-core/types/pod-purpose";
import { readPodPurpose } from "../pod-purpose/pod-purpose.js";
import { readLooseEnds } from "./loose-ends.js";
import { readOpenGoals } from "./open-goals.js";
import {
  readPendingReviewState,
  type PendingReviewState,
} from "./pending-review.js";

/**
 * The skill orient points at BEFORE a write: title rules and what counts as
 * knowledge (plan 9992207a, c-system-skill). An MCP-only agent otherwise has no
 * way to learn them — `ask "naming conventions"` returned nothing and no skill
 * covered titles, while every receipt now carries `titleLint`.
 */
export const ORIENT_WRITING_SKILL = "system/synap/writing-titles";

/** Open sessions read before reporting "at least N". */
export const OPEN_SESSIONS_READ_CAP = 10;
/** Sessions handed to the calling agent, listed. */
export const HANDED_TO_YOU_READ_CAP = 5;

export type { PendingReviewState } from "./pending-review.js";

const logger = createLogger({ module: "discover/start-here" });

const UNAVAILABLE = { status: "unavailable" } as const;

export async function readOpenSessions(
  userId: string
): Promise<StartHere["openSessions"]> {
  try {
    const { listOpenFocusSessions } =
      await import("../../routers/mcp/handlers/shared.js");
    // `throw`, not the default swallow: this section REPORTS a count, and a
    // failed read is not "0 sessions open".
    const open = await listOpenFocusSessions(userId, OPEN_SESSIONS_READ_CAP, {
      onError: "throw",
    });
    const newest = open[0];
    return {
      count: open.length,
      countIsLowerBound: open.length >= OPEN_SESSIONS_READ_CAP,
      ...(newest
        ? {
            newest: {
              id: newest.id,
              goal: newest.goal,
              startedAt: newest.startedAt
                ? new Date(newest.startedAt).toISOString()
                : null,
            },
          }
        : {}),
    };
  } catch {
    return UNAVAILABLE;
  }
}

/**
 * How long after a session handed to the agent went `stale` it still comes
 * back in `handedToYou`, marked `resume`: until it would read as stuck (the
 * work clock's `stuck` rung). Bounded so a worker with an empty local state
 * (or one just moved to a new identity) never relaunches every stale session
 * ever handed to it (plan v2 S7).
 */
export const HANDED_STALE_RESUME_DAYS = workClockIn("stuck", "days");

/**
 * Sessions owned by the person with THIS agent on the roster: the open ones,
 * then the ones that went `stale` in the last {@link HANDED_STALE_RESUME_DAYS}
 * days, each marked `resume` with `quietSince`. Never one the agent STARTED
 * itself: the starter is always on the roster, and that is not work handed to
 * it (plan v2 S8). One rule, `sessionHandedToAgentSql`, the one "nobody is
 * running it" reads too. Each item says when the agent was last put on
 * the session's roster (`handedAt`, `sessionHandedAtSql`): a worker compares
 * it with its run's claim to tell a session handed back to it, when the
 * newest input for the agent reached it (`signalAt`, `session-signal-at.ts`:
 * an answer, the owner's words, a hand-off post, a decided proposal; a run
 * that ended before it is restarted), and the role
 * it was handed the work in (`role: {slug, label}`; each role's instructions
 * and skills ONCE in the section's `roles`, keyed by slug: `hand-role.ts`,
 * one read for the page). A failed role read marks each such item's role
 * unavailable, never the section. Owner-floored
 * (`focus_sessions` is owner-private); `scheduled` is excluded for the same
 * reason `listOpenFocusSessions` excludes it (future work, not now).
 */
export async function readHandedToYou(
  userId: string,
  agentUserId: string
): Promise<NonNullable<StartHere["handedToYou"]>> {
  try {
    const {
      db,
      and,
      eq,
      or,
      inArray,
      asc,
      desc,
      drizzleSql,
      focusSessions,
      users,
      sessionHandedAtSql,
      sessionHandedRoleSql,
      sessionHandedToAgentSql,
    } = await import("@synap/database");
    const { IN_FLIGHT_SESSION_STATUSES } =
      await import("@synap-core/types/focus-sessions");
    const { movedWithinDaysSql } = await import("../status/status-facts.js");
    // Reach is exclusive (THE route): a bound agent is handed work through its
    // provider, so it is never also handed the same work to pull.
    const { resolveAgentReach } =
      await import("../agent-dispatch/agent-binding.js");
    if ((await resolveAgentReach(agentUserId)) === "dispatch") {
      return { status: "bound" };
    }
    const [agent] = await db
      .select({ pausedAt: users.agentPausedAt })
      .from(users)
      .where(eq(users.id, agentUserId))
      .limit(1);
    if (agent?.pausedAt) return { status: "paused" };
    const stale = eq(focusSessions.status, "stale");
    // Went stale inside the window: a stale session's latest status move is
    // its move INTO `stale`, so "moved inside the window" is "went stale
    // inside it" (the transition log, read by the one shared predicate).
    const staleInWindow = await movedWithinDaysSql(
      "focus_session",
      focusSessions.id,
      HANDED_STALE_RESUME_DAYS
    );
    const rows = await db
      .select({
        id: focusSessions.id,
        goal: focusSessions.goal,
        startedAt: focusSessions.startedAt,
        status: focusSessions.status,
        channelId: focusSessions.channelId,
        expectedOutputs: focusSessions.expectedOutputs,
        handedAt: sessionHandedAtSql(agentUserId),
        handedRole: sessionHandedRoleSql(agentUserId),
      })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.userId, userId),
          or(
            inArray(focusSessions.status, [...IN_FLIGHT_SESSION_STATUSES]),
            and(stale, staleInWindow)
          ),
          // THE "handed to" rule, nobody-running's too.
          sessionHandedToAgentSql(agentUserId)
        )
      )
      // SESSION-KIND-LENS-EXEMPT: a roster read for ONE agent — every kind the
      // person put it on is work it was given. Open work first.
      .orderBy(asc(drizzleSql`(${stale})`), desc(focusSessions.startedAt))
      .limit(HANDED_TO_YOU_READ_CAP);
    // The roles the agent was handed these sessions in, ONE read for all
    // (`readHandedRoles`, never throws), beside the quiet times and the
    // newest input for the agent on each (`readSessionSignalAt`, throws: the
    // section is then unavailable, never "nothing new").
    const { readHandedRoles } = await import("../focus-sessions/hand-role.js");
    const { readSessionSignalAt } =
      await import("../focus-sessions/session-signal-at.js");
    const [quietSince, { refs, roles }, signalAt] = await Promise.all([
      readQuietSince(
        userId,
        rows.filter((r) => r.status === "stale")
      ),
      readHandedRoles(
        userId,
        rows.map((r) => r.handedRole)
      ),
      readSessionSignalAt({ ownerId: userId, agentUserId, sessions: rows }),
    ]);
    return {
      count: rows.length,
      countIsLowerBound: rows.length >= HANDED_TO_YOU_READ_CAP,
      ...(Object.keys(roles).length > 0 ? { roles } : {}),
      items: rows.map((r) => ({
        id: r.id,
        goal: r.goal,
        startedAt: r.startedAt ? new Date(r.startedAt).toISOString() : null,
        // When THIS agent was last put on the roster (`sessionHandedAtSql`).
        handedAt: new Date(r.handedAt).toISOString(),
        // The newest input for this agent on it (an answer, the owner's
        // words, a hand-off post, a decided proposal), null when none: a
        // worker restarts a run that ended before it (finding f426e7ef).
        signalAt: signalAt.get(r.id) ?? null,
        // The role it was handed this work in (`handedRole`): its words are
        // in `roles`, once per slug.
        ...(r.handedRole && refs.get(r.handedRole)
          ? { role: refs.get(r.handedRole)! }
          : {}),
        ...(r.status === "stale"
          ? { resume: true as const, quietSince: quietSince.get(r.id) ?? null }
          : {}),
      })),
    };
  } catch (err) {
    logger.warn(
      { err, agentUserId },
      "orient: handed-to-you NOT read — unavailable"
    );
    return UNAVAILABLE;
  }
}

/**
 * "Quiet since" for stale sessions: the newest activity the liveness rule
 * measures (`loadSessionLiveness`, decision D1), else the moment the session
 * went stale (its latest transition). Null only when neither is known.
 */
async function readQuietSince(
  userId: string,
  sessions: Array<{
    id: string;
    channelId: string | null;
    expectedOutputs: unknown;
    startedAt: Date | null;
  }>
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (sessions.length === 0) return out;
  const [{ loadSessionLiveness }, { lastTransitionAt }] = await Promise.all([
    import("../runs/session-liveness.js"),
    import("../status/status-facts.js"),
  ]);
  const [live, staleAt] = await Promise.all([
    loadSessionLiveness({ userId, roster: false }, sessions),
    lastTransitionAt(
      sessions.map((s) => ({ type: "focus_session" as const, id: s.id }))
    ),
  ]);
  for (const s of sessions) {
    const last = live.get(s.id)?.lastAt ?? staleAt.get(`focus_session:${s.id}`);
    out.set(s.id, last ? new Date(last).toISOString() : null);
  }
  return out;
}

/** What the person owes; a failed read is `unavailable`, never "nothing". */
export async function readOwedByPerson(
  userId: string
): Promise<StartHere["owedByPerson"]> {
  try {
    const { foldOwedByPerson, readOwedByPersonSlots } =
      await import("./owed-by-person.js");
    return foldOwedByPerson({
      ...(await readOwedByPersonSlots(userId)),
      link: (id) => openLink(id),
    });
  } catch (err) {
    logger.warn({ err }, "orient: owed-by-person NOT read — unavailable");
    return UNAVAILABLE;
  }
}

async function readSessionsOwingGrade(
  userId: string
): Promise<StartHere["sessionsOwingGrade"]> {
  try {
    const { listSessionsOwingGrade } =
      await import("../focus-sessions/session-nudges.js");
    return await listSessionsOwingGrade(userId);
  } catch {
    return UNAVAILABLE;
  }
}

/** A listed profile row as the ranking and the space brief read it. */
export type LensProfile = RankableProfile & {
  profileKind?: string;
  parentProfileId?: string | null;
  uiHints?: unknown;
};

/**
 * THE lens's profile listing, ranked by usage AT that lens — read once and
 * shared by `topKinds` and the space brief's `keyKinds` (a pinned orient
 * computes both from this one read). THROWS on a failed read; each consumer
 * decides how to surface it.
 */
export async function readRankedLensProfiles(p: {
  caller: HubProtocolCaller;
  userId: string;
  workspaceId?: string;
}): Promise<Array<RankedProfile<LensProfile>>> {
  const res = await p.caller.profiles.listProfiles({
    userId: p.userId,
    ...(p.workspaceId ? { workspaceId: p.workspaceId } : {}),
  });
  const profiles = ((res as { profiles?: unknown }).profiles ??
    []) as LensProfile[];
  // Rank the WHOLE listing — so a kind's `rank` is the same number
  // `GET /discover?summary=true` gives it at the same lens.
  const { ranked } = await rankProfilesByUsage({
    userId: p.userId,
    workspaceId: p.workspaceId,
    profiles: profiles.filter((row) => Boolean(row.slug)),
  });
  return ranked;
}

async function readTopKinds(p: {
  caller: HubProtocolCaller;
  userId: string;
  workspaceId?: string;
  ranked?: Promise<Array<RankedProfile<LensProfile>>>;
}): Promise<StartHere["topKinds"]> {
  try {
    const ranked = await (p.ranked ?? readRankedLensProfiles(p));
    return ranked
      .filter(
        (r) => r.score > 0 && (r.profile.profileKind ?? "kind") === "kind"
      )
      .slice(0, USED_MOST_LIMIT)
      .map((r) => ({
        slug: r.profile.slug,
        name: profileDisplayName(r.profile),
        entityCount: r.entityCount,
        lastActivityAt: r.lastActivityAt,
        rank: r.rank,
      }));
  } catch {
    return UNAVAILABLE;
  }
}

/**
 * The ready goal templates, by name and what each is for, and the one call
 * that finds the one that fits a person's words. `undefined` = nothing to
 * start, or a key that does not read playbooks.
 */
async function readCouldStart(p: {
  userId: string;
  agentUserId?: string | null;
}): Promise<StartHere["couldStart"]> {
  try {
    const { readStartables, startableLine, STARTABLE_GOALS_LISTED } =
      await import("../playbooks/startable.js");
    const found = await readStartables(p);
    if (!found || found.goals.length + found.work.length === 0)
      return undefined;
    const listed = found.goals.slice(0, STARTABLE_GOALS_LISTED);
    return {
      howTo:
        "The person wants something to be true or done? Before you plan it yourself, call match_playbooks with their words: it lists these goals and the ready playbooks, each with the call that starts it. Take the one that fits; if none does, say so and make your own.",
      goals: listed.map((g) => {
        const line = startableLine(g.description);
        return line ? `${g.name}: ${line}` : g.name;
      }),
      ...(found.goals.length > listed.length
        ? { moreGoals: found.goals.length - listed.length }
        : {}),
      playbooks: found.work.length,
    };
  } catch (err) {
    logger.warn({ err }, "orient: startable templates NOT read — unavailable");
    return UNAVAILABLE;
  }
}

async function readActions(p: {
  userId: string;
  workspaceId?: string;
}): Promise<StartHere["actions"]> {
  try {
    const [{ listCapabilities }, { projectRunnableActions }] =
      await Promise.all([
        import("../capabilities/capability-registry.js"),
        import("../capabilities/action-projection.js"),
      ]);
    // `workspaceId` reaching here was already checked against the caller's
    // accessible workspaces by `discover()` (the registry treats it as a LENS,
    // not an authorization). Unpinned = pod altitude, and the result says so.
    const actions = projectRunnableActions(
      await listCapabilities({
        workspaceId: p.workspaceId ?? null,
        userId: p.userId,
      })
    );
    return {
      count: actions.length,
      examples: actions.slice(0, 3).map((a) => a.label),
      lens: p.workspaceId ?? "pod",
    };
  } catch {
    return UNAVAILABLE;
  }
}

/**
 * Open blocker-class findings — defects in SYNAP ITSELF that an agent is about
 * to walk into.
 *
 * WHY THIS IS A FIELD ON `orient` AND NOT A PLAYBOOK. A playbook only runs if
 * the agent knows the playbook exists, and it will not. `orient` is the one
 * door every agent already calls at the start of every session, so a known
 * blocker reaches the agent BEFORE it spends a call discovering the blocker the
 * hard way — which is exactly how the 2026-09-20 dogfood session concluded that
 * entity deletion was impossible and told the user so.
 *
 * FILTERED BY SEVERITY, SURFACED WITH `surface`. "Filter to the door the agent
 * is about to use" is not knowable here — orient runs before the agent has
 * chosen a door. So every row carries its own `surface` and the agent matches
 * it. That is honest; guessing the door would drop findings that apply.
 *
 * Pod-wide on purpose: `finding` is a pod-scoped kind, and a defect in the MCP
 * surface is not a fact about the workspace lens the caller happens to hold.
 *
 * A failed read is `{ status: "unavailable" }` — NEVER an empty list. "No open
 * blockers" and "could not check for blockers" are different facts, and folding
 * the second into the first is how a broken lookup renders as a calm, confident
 * all-clear.
 */
async function readOpenFindings(
  userId: string
): Promise<StartHere["openFindings"]> {
  try {
    const { readOpenBlockerFindings, OPEN_FINDINGS_READ_CAP } =
      await import("./open-findings-door.js");
    const { blockers, openTotal } = await readOpenBlockerFindings(userId);
    const shown = blockers.slice(0, OPEN_FINDINGS_READ_CAP);
    return {
      count: shown.length,
      countIsLowerBound: blockers.length > OPEN_FINDINGS_READ_CAP,
      // NAME THE FILTER. `count` is blockers only; `openTotal` is every open
      // finding. Without both, an agent told to "check openFindings before
      // filing" dedupes against a filtered list and files a twin of a `minor`
      // finding while following the instruction exactly (finding 14005d59).
      severity: "blocker" as const,
      openTotal,
      items: shown.map((r) => {
        const props = (r.properties ?? {}) as Record<string, unknown>;
        const surface = props.surface;
        const workaround = props.workaround;
        return {
          id: r.id,
          title: r.title,
          link: openLink(r.id),
          surface: typeof surface === "string" ? surface : null,
          workaround: typeof workaround === "string" ? workaround : null,
        };
      }),
    };
  } catch {
    return UNAVAILABLE;
  }
}

/** The Library's health; a failed read is `unavailable`, never "0 waiting". */
async function readLibrary(userId: string): Promise<StartHere["library"]> {
  try {
    const { libraryHealth } = await import("../library/search.js");
    return await libraryHealth({ userId });
  } catch (err) {
    logger.warn(
      { err },
      "orient: Library health NOT read — reported unavailable"
    );
    return UNAVAILABLE;
  }
}

/**
 * The pinned space's or project's rollup; a failed read is `unavailable`, a
 * project the caller cannot see leaves it out.
 */
async function readStatusRollup(p: {
  userId: string;
  workspaceId?: string;
  projectId?: string;
}): Promise<StartHere["statusRollup"]> {
  try {
    const { readScopeRollup } = await import("../status/status-rollup.js");
    return (await readScopeRollup(p)) ?? undefined;
  } catch (err) {
    logger.warn({ err }, "orient: status rollup NOT read — unavailable");
    return UNAVAILABLE;
  }
}

async function readStatusOfSection(
  userId: string,
  ids: string[],
  include: readonly StatusOfInclude[] | undefined,
  agentUserId: string | null
): Promise<StartHere["statusOf"]> {
  try {
    const { readStatusOf } = await import("../status/status-read.js");
    return await readStatusOf(userId, ids, {
      ...(include ? { include } : {}),
      // Both orient doors (MCP, Hub REST) are Hub Protocol doors: no session
      // roster (`rosterReadFor`), so the stricter review verdict.
      viewer: { agentUserId, roster: false },
    });
  } catch (err) {
    logger.warn({ err }, "orient: statusOf NOT read — unavailable");
    return UNAVAILABLE;
  }
}

/** The pending-review state as `startHere.pendingReview` words it. */
export function foldPendingReview(
  pending: PendingReviewState
): StartHere["pendingReview"] {
  if (pending.status === "unavailable") return UNAVAILABLE;
  return pending.count > 0
    ? {
        count: pending.count,
        oldestDays: pending.oldestDays,
        ...(pending.oldestId ? { oldestLink: openLink(pending.oldestId) } : {}),
        lens: "authored",
        ...(pending.reviewLater > 0
          ? { reviewLater: pending.reviewLater }
          : {}),
      }
    : {
        count: 0,
        lens: "authored",
        ...(pending.reviewLater > 0
          ? { reviewLater: pending.reviewLater }
          : {}),
      };
}

/**
 * What is waiting on the person — the three `startHere` sections that answer
 * "what is waiting on me", read through the SAME readers orient uses.
 * `ask` calls this for a queue-type question; orient builds the same sections
 * inside `buildStartHere`.
 */
export async function readWaitingOnPerson(
  userId: string
): Promise<Pick<StartHere, "pendingReview" | "owedByPerson" | "openSessions">> {
  const [pending, owedByPerson, openSessions] = await Promise.all([
    readPendingReviewState(userId),
    readOwedByPerson(userId),
    readOpenSessions(userId),
  ]);
  return {
    pendingReview: foldPendingReview(pending),
    owedByPerson,
    openSessions,
  };
}

/**
 * What the pod is for, in the words every door uses (`podScopeText`). A
 * failed read is said as such, never as "unset".
 */
async function readPodScope(): Promise<PodScopeText | StartHereUnavailable> {
  try {
    const scope = podScopeText(await readPodPurpose());
    // A lab pod adds one line (UI loop D1); every other pod's block is as written.
    return isLabPod()
      ? { ...scope, block: [...scope.block, LAB_POD_LINE] }
      : scope;
  } catch (err) {
    logger.warn({ err }, "startHere: pod purpose unreadable");
    return { status: "unavailable" };
  }
}

export async function buildStartHere(p: {
  caller: HubProtocolCaller;
  userId: string;
  /** The calling agent, when an agent key calls — see `handedToYou`. */
  agentUserId?: string | null;
  workspaceId?: string;
  /** Orient scoped to one project — `openGoals` lists that project's. */
  projectId?: string;
  /** Ids to say where each stands (`statusOf`). */
  statusOf?: string[];
  /** What each `statusOf` answer carries beyond its status. */
  statusOfInclude?: readonly StatusOfInclude[];
  pending: PendingReviewState;
  learnMoreSkill: string;
  /** The lens listing, when the caller already started reading it. */
  ranked?: Promise<Array<RankedProfile<LensProfile>>>;
}): Promise<StartHere> {
  const [
    pod,
    owedByPerson,
    openSessions,
    sessionsOwingGrade,
    topKinds,
    actions,
    openFindings,
    handedToYou,
    looseEnds,
    library,
    openGoals,
    statusRollup,
    statusOf,
    couldStart,
  ] = await Promise.all([
    readPodScope(),
    readOwedByPerson(p.userId),
    readOpenSessions(p.userId),
    readSessionsOwingGrade(p.userId),
    readTopKinds(p),
    readActions(p),
    readOpenFindings(p.userId),
    p.agentUserId
      ? readHandedToYou(p.userId, p.agentUserId)
      : Promise.resolve(undefined),
    p.agentUserId
      ? readLooseEnds({ userId: p.userId, agentUserId: p.agentUserId })
      : Promise.resolve(undefined),
    readLibrary(p.userId),
    readOpenGoals(p.userId, p.projectId).then(async (goals) =>
      (await import("../status/status-rollup.js")).withGoalRollups(
        p.userId,
        goals
      )
    ),
    p.workspaceId || p.projectId
      ? readStatusRollup({
          userId: p.userId,
          workspaceId: p.workspaceId,
          projectId: p.projectId,
        })
      : Promise.resolve(undefined),
    p.statusOf?.length
      ? readStatusOfSection(
          p.userId,
          p.statusOf,
          p.statusOfInclude,
          p.agentUserId ?? null
        )
      : Promise.resolve(undefined),
    readCouldStart(p),
  ]);
  const pendingReview = foldPendingReview(p.pending);
  // Key order is the briefing order — pending review first, then the blockers
  // the agent is about to walk into, then its own open work.
  return {
    // What this pod is for leads (R4): it decides what belongs here at all.
    pod,
    // An explicit question comes next: the caller asked where these stand.
    ...(statusOf ? { statusOf } : {}),
    // Then what a person's wish can start: an agent that never learns a ready
    // goal exists writes its own (proof of 25 Dec 2026: 0 of 4 found one).
    ...(couldStart ? { couldStart } : {}),
    pendingReview,
    openFindings,
    // What the person owes, right after the blockers: the agent raises these
    // with the person before its own work (decisions it may be waiting on).
    owedByPerson,
    openSessions,
    // The goals the work serves, beside the open sessions: an agent starting
    // work files it into one (`trackId`) instead of opening a free session.
    openGoals,
    // The pinned space's or project's rollup, right after its goals.
    ...(statusRollup ? { statusRollup } : {}),
    ...(handedToYou ? { handedToYou } : {}),
    // The agent's OWN leftovers, right after the work handed to it: agents
    // keep the books (W-B2). Each row carries the call that ends it.
    ...(looseEnds ? { looseEnds } : {}),
    sessionsOwingGrade,
    topKinds,
    actions,
    library,
    learnMore: { skill: p.learnMoreSkill, writing: ORIENT_WRITING_SKILL },
    // ROUTING (founder, 2026-09-28): product problems go to the Synap TEAM via
    // the CP MCP `report_to_synap` tool (synap-control-plane-api
    // lib/agent-tickets.ts); only what THIS user must act on is a `finding`.
    // THE INSTRUCTION LIVES IN THE POD, NOT IN A PROMPT. This session produced
    // findings only because a human framed the session as dogfooding; an agent
    // doing ordinary work hits the same walls and says nothing, because nothing
    // asked it to. Put the ask where every agent already looks. In a prompt
    // instead, findings arrive only on the days someone remembers to ask —
    // which is the failure this is escaping.
    beforeYouFinish:
      "Before you finish, report what got in your way — routed by WHO must " +
      "act. (1) Synap ITSELF broke, was missing, cost you a wasted call or a " +
      "workaround, or you have an idea for the product: that is for the Synap " +
      "team — call `report_to_synap` on the Synap Control Plane connector " +
      "(no connector? tell the user what to report). (2) Something about THIS " +
      "user's data or setup — duplicates, missing grants or keys, their " +
      "config: that is theirs — tell the user, and file a `finding` entity " +
      "here only if this pod's `finding` kind models a `severity` (a problem " +
      "report; `list_profiles` shows it), never research-base's " +
      "validated-fact `finding`. Either way " +
      "quote VERBATIM evidence (the exact error string, failing input, " +
      "receipt line): a summary is worthless in three weeks. Before filing a " +
      "`finding`, dedupe against ALL open findings — " +
      "`startHere.openFindings.items` is the BLOCKER page only (`openTotal` " +
      "counts every severity), so list the rest with the entity-listing tool " +
      'this door exposes (`profileSlug: "finding"`).',
  };
}

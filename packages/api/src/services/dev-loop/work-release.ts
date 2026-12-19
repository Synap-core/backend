/**
 * readWorkRelease — THE Work › Ship read: "can I release, and what blocks it".
 *
 * Three reads, then the ONE fold (`foldWorkRelease`, `@synap-core/types/
 * work-release`), so tRPC `workRelease.get`, Hub `GET /work-release` and MCP
 * `synap_get_work_release` cannot disagree:
 *
 *  1. SNAPSHOTS — the newest `dev.repo_snapshot` per repo, under the reader's
 *     event floor (`eventVisibleWhere`, as `pr-state.ts`), from the last
 *     {@link SNAPSHOT_LOOKBACK_MS}. The pod reads no GitHub of its own: the
 *     devbox producer posts these. A failed read THROWS: there is nothing to
 *     draw, and a calm empty board would be a lie.
 *  2. SESSIONS — the reader's sessions a PR belongs to (`sessionReadableWhere`,
 *     the one session read rule): those a PR body names (`Pod session:`, the
 *     producer's `podSessionId`) and those that declared a PR as an outcome
 *     (`ref.url`, the PR → session resolver's first join). A failed read is
 *     `null` → `sources.sessions: "unavailable"`, never "no session".
 *  3. HOLDERS — who holds each of those sessions and whether they are working
 *     on it now. THE SIGNAL: the pod's own session activity
 *     (`loadSessionLiveness`: a running turn in its room, events recorded in
 *     it, proposals filed under it, asks handed back, room notes), judged by
 *     THE working-now rule (`isSessionWorkingNow`: a turn in flight or
 *     activity in the last 5 min). Not the agent's key liveness
 *     (`synap_list_agents`): every Claude Code session writes as ONE agent, so
 *     an agent being live says nothing about WHICH session it works on. Not the
 *     session runners (0342): only a client holding a change-feed wait stamps
 *     one, which a Claude Code session working on a PR rarely does. The label
 *     is the session's first agent's name, else its owner's. A failed read is
 *     `null` → `sources.holders: "unavailable"`.
 *  4. PR FACTS — what the pod recorded about every PR the snapshots name (open,
 *     merged today, depended on, fixing a main): THE PR read
 *     (`readPullRequestStates`, the same fold as the session packet), so a
 *     merge or a red the pod heard of seconds ago is not drawn as the
 *     snapshot of minutes ago. A failed read is `null` →
 *     `sources.pullRequests: "unavailable"` and the rows are the snapshot's.
 *
 * NARROWED for a key that does not read every subject unbounded (a pod app,
 * pinned to its spaces): `workReleaseReach` (access/grant-door-fence.ts) says
 * which snapshots and whether the sessions it reads, and which PR facts: all,
 * or only the merge facts of its snapshots' rows (`mergeFactsOnly`, an
 * allow-list: merged or closed, when, into main, live on this pod; never the
 * checks), or none; a part it does not reach
 * reads `withheld` in `sources`, and `narrowed` says what was covered. The
 * grant is the request's (`getRequestGrant`), so every door narrows the same.
 */

import {
  db,
  and,
  desc,
  drizzleSql,
  eq,
  focusSessions,
  getRequestGrant,
  inArray,
  or,
  repoState,
  users,
} from "@synap/database";
import { readEvents } from "@synap/database/read-events";
import { createLogger } from "@synap-core/core";
import { parsePullRequestRef, type PullRequestRef } from "@synap-core/types";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import {
  REPO_SNAPSHOT_EVENT_TYPE,
  foldWorkRelease,
  repoSnapshotEventSchema,
  type RepoSnapshotFact,
  type WorkReleaseHolderInput,
  type WorkReleaseNarrowing,
  type WorkReleaseRead,
  type WorkReleaseSessionInput,
} from "@synap-core/types/work-release";

import {
  eventVisibleWhere,
  type EventReader,
} from "../../access/event-visibility.js";
import {
  workReleaseReach,
  type WorkReleaseReach,
} from "../../access/grant-door-fence.js";
import { sessionReadableWhere } from "../../access/session-visibility.js";
import { loadSessionLiveness } from "../runs/session-liveness.js";
import { prFactsSinceUnanchored, readPullRequestStates } from "./pr-state.js";

const logger = createLogger({ module: "dev-loop/work-release" });

/** A repo with no snapshot this recent has left the board. */
export const SNAPSHOT_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
/** Liveness sources are read back this far (`lastActiveAt` beyond it is null). */
const LIVENESS_LOOKBACK_MS = 24 * 60 * 60_000;

export interface WorkReleaseReader extends EventReader {
  now?: Date;
}

/**
 * The newest valid snapshot per repo the reader may see, in `spaces` when a
 * key's grant narrows it (the event's own space column: a pod-wide snapshot is
 * in none). Throws on a failed read.
 */
export async function readRepoSnapshots(
  reader: EventReader,
  now: Date,
  database: typeof db = db,
  spaces: "all" | readonly string[] = "all"
): Promise<RepoSnapshotFact[]> {
  if (spaces !== "all" && spaces.length === 0) return [];
  // The newest snapshot of each projection key (`repo_state`, 0548: one
  // per repo, writer, space and session, the columns the floor reads), joined
  // to its event inside the window: every event of a key is visible or none
  // is, so this is the newest VISIBLE snapshot per repo, as the log answers.
  const rows = await readEvents(
    {
      types: [REPO_SNAPSHOT_EVENT_TYPE],
      since: new Date(now.getTime() - SNAPSHOT_LOOKBACK_MS),
    },
    (ev) =>
      database
        .selectDistinctOn([repoState.repo], { data: ev.c.data, id: ev.c.id })
        .from(repoState)
        .innerJoin(
          ev.from,
          and(
            eq(ev.c.id, repoState.eventId),
            eq(ev.c.timestamp, repoState.eventAt)
          )
        )
        .where(
          and(
            ev.where,
            eventVisibleWhere(reader),
            spaces === "all"
              ? undefined
              : inArray(ev.c.workspaceId, [...spaces])
          )
        )
        .orderBy(repoState.repo, desc(ev.c.timestamp))
  );
  const out: RepoSnapshotFact[] = [];
  for (const row of rows) {
    const parsed = repoSnapshotEventSchema.safeParse(row.data);
    if (parsed.success) {
      out.push(parsed.data);
    } else {
      // The door validated it; a row that no longer parses was recorded under
      // an older contract. Named, never drawn as a half-read repo.
      logger.warn(
        { eventId: row.id, issues: parsed.error.issues.slice(0, 3) },
        "work-release: a recorded dev.repo_snapshot no longer parses — skipped"
      );
    }
  }
  return out;
}

interface SessionRow {
  id: string;
  title: string | null;
  goal: string;
  userId: string;
  agentIds: string[] | null;
  channelId: string | null;
  expectedOutputs: unknown;
  startedAt: Date | null;
}

/** The PRs a session declared as outcomes (`ref.url`). */
function declaredPullRequests(expectedOutputs: unknown): PullRequestRef[] {
  if (!Array.isArray(expectedOutputs)) return [];
  const out: PullRequestRef[] = [];
  for (const slot of expectedOutputs) {
    const url = (slot as { ref?: { url?: unknown } } | null)?.ref?.url;
    if (typeof url !== "string") continue;
    const ref = parsePullRequestRef(url);
    if (ref) out.push(ref);
  }
  return out;
}

/** The sessions the snapshots' PRs may belong to. Throws on a failed read. */
async function readPrSessions(
  reader: EventReader,
  snapshots: readonly RepoSnapshotFact[],
  database: typeof db
): Promise<SessionRow[]> {
  const named = new Set<string>();
  const numbers = new Set<number>();
  for (const s of snapshots) {
    for (const p of [...s.prs, ...s.mergedToday]) {
      numbers.add(p.number);
      if (p.podSessionId) named.add(p.podSessionId.toLowerCase());
    }
  }
  if (numbers.size === 0) return [];
  // A text prefilter, as the resolver's: rows that mention one of these PR
  // numbers at all. The exact match (repo, number, any spelling) is the fold's.
  const mentionsPr = drizzleSql`${focusSessions.expectedOutputs}::text ~ ${`/pull/(${[...numbers].join("|")})([^0-9]|$)`}`;
  return database
    .select({
      id: focusSessions.id,
      title: focusSessions.title,
      goal: focusSessions.goal,
      userId: focusSessions.userId,
      agentIds: focusSessions.agentIds,
      channelId: focusSessions.channelId,
      expectedOutputs: focusSessions.expectedOutputs,
      startedAt: focusSessions.startedAt,
    })
    .from(focusSessions)
    .where(
      and(
        sessionReadableWhere({ userId: reader.userId, roster: reader.roster }),
        named.size > 0
          ? or(inArray(focusSessions.id, [...named]), mentionsPr)
          : mentionsPr
      )
    );
}

/** Who holds each session, and its liveness facts. Throws on a failed read. */
async function readHolders(
  reader: EventReader,
  sessions: readonly SessionRow[],
  now: Date,
  database: typeof db
): Promise<WorkReleaseHolderInput[]> {
  if (sessions.length === 0) return [];
  const holderIdOf = (s: SessionRow) => s.agentIds?.[0] ?? s.userId;
  const ids = [...new Set(sessions.map(holderIdOf))];
  // Independent reads: run together (either one failing still throws).
  const [live, nameRows] = await Promise.all([
    loadSessionLiveness(
      { userId: reader.userId, roster: reader.roster },
      sessions,
      { since: new Date(now.getTime() - LIVENESS_LOOKBACK_MS) }
    ),
    database
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, ids)),
  ]);
  const names = new Map(nameRows.map((u) => [u.id, u.name]));
  return sessions.map((s) => {
    const facts = live.get(s.id);
    // `loadSessionLiveness` answers null for every session when its read
    // failed: that is "not measured", never "quiet".
    if (facts == null) throw new Error("session liveness read failed");
    return {
      sessionId: s.id,
      label: names.get(holderIdOf(s))?.trim() || "Unnamed",
      live: facts,
    };
  });
}

/** Every PR the snapshots name: open, merged today, depended on, fixing a main. */
function snapshotPullRequests(
  snapshots: readonly RepoSnapshotFact[]
): PullRequestRef[] {
  const out: PullRequestRef[] = [];
  for (const s of snapshots) {
    for (const p of [...s.prs, ...s.mergedToday]) {
      out.push({ repo: s.repo, number: p.number });
    }
    for (const p of s.prs) out.push(...(p.dependsOn ?? []));
    if (s.main.fixedBy) out.push(s.main.fixedBy);
  }
  return out;
}

/**
 * The PRs a key pinned to spaces already sees: the ROWS of the snapshots it
 * reads (open, merged today), whose number, title and url it holds. Not a
 * `dependsOn` or `fixedBy` ref: those read as the snapshot says.
 */
function rowRefs(
  snapshots: readonly {
    repo: string;
    prs: readonly { number: number }[];
    mergedToday: readonly { number: number }[];
  }[]
) {
  return snapshots.flatMap((s) =>
    [...s.prs, ...s.mergedToday].map((p) => ({
      repo: s.repo,
      number: p.number,
    }))
  );
}

/** What a narrowed read covered, in the pod's words. */
function narrowingOf(reach: WorkReleaseReach): WorkReleaseNarrowing {
  const withheld = [...reach.withheld];
  const spaces =
    reach.snapshotSpaces === "all" ? [] : [...reach.snapshotSpaces];
  const read =
    reach.snapshotSpaces === "all"
      ? "every repo snapshot"
      : spaces.length > 0
        ? "the repo snapshots recorded in the spaces this key may read"
        : "no repo snapshot (the key does not read dev events)";
  const sessions = withheld.includes("sessions")
    ? "no session (the key does not read sessions)"
    : "the sessions this key may read";
  return {
    snapshotSpaces: spaces,
    withheld,
    reason:
      `This key reads ${read} and ${sessions}. Who holds each pull ` +
      "request and whether they are working on it now are withheld: they " +
      "are measured from activity this key cannot all see." +
      (withheld.includes("pullRequests")
        ? " Each pull request reads as its repo snapshot says: the facts the " +
          "pod recorded about it come from spaces this key cannot all read" +
          (spaces.length > 0
            ? ", and this key may record such facts itself."
            : ".")
        : reach.factsRead === "merge"
          ? " Of the facts the pod recorded about each one listed, only " +
            "whether it merged or closed, when, and whether this pod runs " +
            "the merge are read; its checks read as its snapshot says."
          : ""),
  };
}

export async function readWorkRelease(
  reader: WorkReleaseReader,
  database: typeof db = db
): Promise<WorkReleaseRead> {
  const now = reader.now ?? new Date();
  const reach = workReleaseReach(getRequestGrant());
  const withheld = new Set(reach.withheld);
  const snapshots = await readRepoSnapshots(
    reader,
    now,
    database,
    reach.snapshotSpaces
  );

  // Two independent chains, each needing only the snapshots: the sessions and
  // then their holders, and the PR facts. They run together; each part still
  // fails alone (`null` → its source reads `unavailable`).
  const sessionsAndHolders = async (): Promise<{
    sessionRows: SessionRow[] | null;
    holders: WorkReleaseHolderInput[] | null;
  }> => {
    let sessionRows: SessionRow[] | null;
    try {
      sessionRows = withheld.has("sessions")
        ? []
        : await readPrSessions(reader, snapshots, database);
    } catch (err) {
      logger.error({ err }, "work-release: the sessions read failed");
      sessionRows = null;
    }
    let holders: WorkReleaseHolderInput[] | null = null;
    if (withheld.has("holders")) {
      holders = [];
    } else if (sessionRows) {
      try {
        holders = await readHolders(reader, sessionRows, now, database);
      } catch (err) {
        logger.error({ err }, "work-release: the holders read failed");
      }
    }
    return { sessionRows, holders };
  };
  const pullRequestFacts = async (): Promise<Awaited<
    ReturnType<typeof readPullRequestStates>
  > | null> => {
    if (withheld.has("pullRequests")) return new Map();
    // Anything but "all" reads the merge facts only: a reach whose two fields
    // ever disagreed would read less, never more, and never a calm empty map.
    const merge = reach.factsRead !== "all";
    try {
      const facts = await readPullRequestStates(
        merge ? rowRefs(snapshots) : snapshotPullRequests(snapshots),
        reader,
        database,
        // A snapshot's PRs are anchored by no session start: their facts are
        // read over the unanchored lookback (finding bd8582d0).
        { now, since: prFactsSinceUnanchored(now) }
      );
      if (!merge) return facts;
      // The MERGE facts only, by an ALLOW-LIST (a field added to the facts
      // later is never handed to a pinned key): merged or closed, when, into
      // the default branch, and whether this pod runs it. Never its checks:
      // the verdict stays the snapshot's.
      const mergeFactsOnly: typeof facts = new Map();
      for (const [key, f] of facts) {
        mergeFactsOnly.set(key, {
          state: f.state,
          at: f.at,
          ...(f.intoDefault !== undefined
            ? { intoDefault: f.intoDefault }
            : {}),
          ...(f.liveOnPod !== undefined ? { liveOnPod: f.liveOnPod } : {}),
          ...(f.liveOnPodUnknown
            ? { liveOnPodUnknown: f.liveOnPodUnknown }
            : {}),
        });
      }
      return mergeFactsOnly;
    } catch (err) {
      logger.error({ err }, "work-release: the PR facts read failed");
      return null;
    }
  };
  const [{ sessionRows, holders }, pullRequests] = await Promise.all([
    sessionsAndHolders(),
    pullRequestFacts(),
  ]);
  const sessions: WorkReleaseSessionInput[] | null =
    sessionRows?.map((s) => ({
      id: s.id,
      title: resolveSessionTitle(s) || null,
      pullRequests: declaredPullRequests(s.expectedOutputs),
    })) ?? null;

  const read = foldWorkRelease(snapshots, sessions, holders, {
    now,
    pullRequests,
    withheld: reach.withheld,
  });
  return reach.full ? read : { ...read, narrowed: narrowingOf(reach) };
}

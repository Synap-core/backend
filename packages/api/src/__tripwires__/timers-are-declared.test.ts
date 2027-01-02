/**
 * TRIPWIRE: every timer is declared, with its kind and its reason.
 *
 * A new timer that re-checks product state is a second way around the event
 * chain: it sees the change late, records no cause and runs on every pod
 * forever. To wait for something (a date, a status, an answer), use
 * `createWait`; to react to a change, a row of `BUILT_IN_REACTIONS`.
 *
 * DERIVED from backend source (`packages/*\/src`, `apps/api/src`; tests and
 * the pod-admin UI excluded, comments stripped):
 *   - every pg-boss schedule: `scheduleSafe(boss, <name>` , named as written;
 *   - every other `.schedule(` call, so no schedule skips that door;
 *   - every `setInterval(`, counted per file.
 *
 * `debt` = it re-checks product state the chain should carry. It is listed so
 * it is seen, not because it is right. The others: `sweeper` (a net under a
 * delivery, or a death or a silence that records nothing), `retention`, `external poll`
 * (the other side sends nothing), `heartbeat`, `cache`, `calendar` (the
 * promise is the time), `batch` (mines history; no single change triggers it).
 *
 * WHAT IT CANNOT SEE:
 *   - a `setTimeout` or a job's `startAfter` that re-arms itself;
 *   - `setInterval` taken as a value, or a timer inside a library;
 *   - a new poll added inside an existing worker or interval;
 *   - whether the kind given to an entry is true: that is review.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

type Kind =
  | "sweeper"
  | "retention"
  | "external poll"
  | "heartbeat"
  | "cache"
  | "calendar"
  | "batch"
  | "debt";

interface Declared {
  kind: Kind;
  why: string;
}

/** pg-boss schedules, by the name `cron.ts` passes. */
const SCHEDULES: Record<string, Declared> = {
  '"search-bulk-index"': {
    kind: "sweeper",
    why: "re-indexes what Typesense could not take when written",
  },
  AUTOMATION_RUN_REAPER_QUEUE: {
    kind: "sweeper",
    why: "closes runs orphaned by a dead worker: a death records no fact",
  },
  FOCUS_SESSION_REAPER_QUEUE: {
    kind: "sweeper",
    why: "marks sessions with no activity as stale: silence records no fact",
  },
  PLAYBOOK_RUN_REAPER_QUEUE: {
    kind: "sweeper",
    why: "fails runs whose agent never reported back",
  },
  CHAT_TURN_REAPER_QUEUE: {
    kind: "sweeper",
    why: "fails turns cut off by a crashed process",
  },
  LIFECYCLE_TRANSITION_SWEEPER_QUEUE: {
    kind: "sweeper",
    why: "delivers owed transitions a failed dispatch left",
  },
  INBOUND_DELIVERY_SWEEPER_QUEUE: {
    kind: "sweeper",
    why: "delivers stored webhooks the door could not queue",
  },
  WAITS_QUEUE: {
    kind: "sweeper",
    why: "THE Wait tick: dates, lapses, and the net under the reactions",
  },
  LIBRARY_LIGHT_READ_SWEEP_QUEUE: {
    kind: "sweeper",
    why: "retries items held over the AI budget",
  },
  SESSION_RECALL_SWEEP_QUEUE: {
    kind: "sweeper",
    why: "retries a recall that failed",
  },
  DOCUMENT_PASSAGES_SWEEP_QUEUE: {
    kind: "sweeper",
    why: "rebuilds passages an edit's missed event left old",
  },
  DEGRADED_CAPTURE_SWEEP_QUEUE: {
    kind: "sweeper",
    why: "retries captures saved raw while the AI was away",
  },
  COMPUTE_LEASE_SWEEPER_QUEUE: {
    kind: "sweeper",
    why: "destroys rented machines past their time to live",
  },
  SCRIPT_ONCE_SWEEPER_QUEUE: {
    kind: "sweeper",
    why: "erases the key of a script run once when no computer leases and nobody reads: expiry records no fact",
  },
  '"doc-autosave"': {
    kind: "sweeper",
    why: "snapshots documents on a cadence",
  },
  '"whiteboard-autosave"': {
    kind: "sweeper",
    why: "snapshots whiteboards on a cadence",
  },
  PRESENCE_CHALLENGE_SWEEP_QUEUE: {
    kind: "retention",
    why: "deletes expired presence challenges",
  },
  '"notification-cleanup"': {
    kind: "retention",
    why: "expires and deletes old notifications",
  },
  FEDERATION_RECEIPT_CLEANUP_QUEUE: {
    kind: "retention",
    why: "deletes expired single-use receipts",
  },
  API_USAGE_RETENTION_QUEUE: {
    kind: "retention",
    why: "keeps 30 days of API usage",
  },
  FRAME_READ_LOG_RETENTION_QUEUE: {
    kind: "retention",
    why: "keeps 30 days of frame reads",
  },
  PERF_RETENTION_QUEUE: {
    kind: "retention",
    why: "keeps 30 days of performance intervals",
  },
  WRITE_RECEIPTS_RETENTION_QUEUE: {
    kind: "retention",
    why: "keeps 24 hours of write receipts",
  },
  DOCUMENT_PURGE_QUEUE: {
    kind: "retention",
    why: "removes documents deleted over 30 days ago, with their files",
  },
  PUSH_DEVICE_SWEEP_QUEUE: {
    kind: "retention",
    why: "stops pushing to phones unused for 90 days",
  },
  '"memory-decay"': {
    kind: "retention",
    why: "ages remembered facts once a day",
  },
  '"intelligence-health-check"': {
    kind: "external poll",
    why: "pings the AI services: they send nothing when they die",
  },
  EXTERNAL_AGENT_POLL_QUEUE: {
    kind: "external poll",
    why: "reads the status of runs dispatched to outside agents",
  },
  '"feed-scheduler"': {
    kind: "external poll",
    why: "fetches the sources that are due",
  },
  '"sync-push"': {
    kind: "external poll",
    why: "pod-to-pod replication catch-up",
  },
  '"sync-pull"': {
    kind: "external poll",
    why: "pod-to-pod replication catch-up",
  },
  '"sync-push-files"': {
    kind: "external poll",
    why: "pod-to-pod file replication",
  },
  '"sync-push-supplementary"': {
    kind: "external poll",
    why: "pod-to-pod replication of non-event data",
  },
  '"mail-feed-cron"': { kind: "external poll", why: "reads mail" },
  '"cal-backfill-cron"': {
    kind: "external poll",
    why: "reads bookings a webhook missed",
  },
  FIREFLIES_BACKFILL_CRON_QUEUE: {
    kind: "external poll",
    why: "reads transcripts a webhook missed",
  },
  MESSAGING_WEBHOOK_ENSURE_QUEUE: {
    kind: "external poll",
    why: "keeps the provider's webhook registered",
  },
  LINKEDIN_REACH_SWEEP_QUEUE: {
    kind: "external poll",
    why: "reads the requests still waiting at the provider",
  },
  '"event-sync-cron"': {
    kind: "external poll",
    why: "mirrors events to Discord",
  },
  CONNECTION_SYNC_RUN_QUEUE: {
    kind: "external poll",
    why: "syncs each connected account",
  },
  CP_CATALOG_SYNC_QUEUE: {
    kind: "external poll",
    why: "reads the Control Plane catalog",
  },
  CP_PROJECT_SYNC_QUEUE: {
    kind: "external poll",
    why: "announces projects to the Control Plane",
  },
  CP_ENTITLEMENT_SYNC_QUEUE: {
    kind: "external poll",
    why: "reads the plan from the Control Plane",
  },
  ONBOARDING_MILESTONES_QUEUE: {
    kind: "external poll",
    why: "sends start milestones to the Control Plane",
  },
  TOOL_DEMAND_FORWARD_QUEUE: {
    kind: "external poll",
    why: "sends wanted tools to the Control Plane",
  },
  POD_HEALTH_QUEUE: {
    kind: "heartbeat",
    why: "reads the host and the pod against alert thresholds",
  },
  HEALTH_METRICS_QUEUE: {
    kind: "heartbeat",
    why: "samples the pod's health metrics",
  },
  PERF_SNAPSHOT_QUEUE: { kind: "heartbeat", why: "samples statement timings" },
  MORNING_BRIEF_QUEUE: {
    kind: "calendar",
    why: "each person's brief is due at their own time",
  },
  '"crm-daily-digest"': {
    kind: "calendar",
    why: "a daily digest at a fixed hour",
  },
  CONTEXT_CARD_REFRESH_QUEUE: {
    kind: "calendar",
    why: "a daily card refresh at a fixed hour",
  },
  LIBRARY_KEEP_ALIVE_QUEUE: {
    kind: "batch",
    why: "daily housekeeping over items unseen for days",
  },
  POD_HYGIENE_NEAR_DUP_QUEUE: {
    kind: "batch",
    why: "compares all records for near duplicates",
  },
  POD_HYGIENE_CLEANUP_PACK_QUEUE: {
    kind: "batch",
    why: "the weekly tidy-up pack",
  },
  GOVERNANCE_TIGHTEN_SCAN_QUEUE: {
    kind: "batch",
    why: "reads rejection patterns over weeks",
  },
  PROMPT_QUALITY_SCAN_QUEUE: {
    kind: "batch",
    why: "compares prompt versions' reject rates",
  },
  BLOCKED_SLOT_RECURRENCE_QUEUE: {
    kind: "batch",
    why: "finds a block that keeps coming back",
  },
  STRUCTURE_GUIDELINE_SCAN_QUEUE: {
    kind: "batch",
    why: "finds a correction that keeps coming back",
  },
  PLAYBOOK_LESSONS_QUEUE: {
    kind: "batch",
    why: "the weekly lessons from graded runs",
  },
  LIBRARIAN_ARCHIVER_QUEUE: {
    kind: "batch",
    why: "proposes archiving projects with nothing in them",
  },
  PAGERANK_CENTRALITY_QUEUE: {
    kind: "batch",
    why: "recomputes graph centrality",
  },
  '"api-key-rotation-check"': {
    kind: "calendar",
    why: "a daily log line, repeated until an overdue key is re-issued; it moves nothing",
  },
  SESSION_TITLER_QUEUE: {
    kind: "batch",
    why: "names a session from what built up in it, and asks again once the AI is back",
  },
  NEEDS_YOU_PROJECTION_QUEUE: {
    kind: "sweeper",
    why: "a runner gone quiet records no fact; also compares the table with the live read",
  },
  STATUS_WATCHER_QUEUE: {
    kind: "sweeper",
    why: "stuck, left green and overdue for review are the absence of a move; late is read over every dated thing, which nothing waits on",
  },
  INTERACTION_SWEEP_QUEUE: {
    kind: "batch",
    why: "re-reads a week of meeting dates, most of them set and moved by an outside calendar",
  },
  REPEAT_PAST_DUE_SCAN_QUEUE: {
    kind: "debt",
    why: "re-reads for a due date passed, and for room in a full series: a date Wait once every door that writes a date owes entity.update",
  },
  '"stale-proposal-cron"': {
    kind: "sweeper",
    why: "ends requests nobody decided: silence records no fact; also tells an owner who lost the space",
  },
};

/** `setInterval` calls per file. */
const INTERVALS: Record<string, Declared & { count: number }> = {
  "apps/api/src/routers/channel-gateway.ts": {
    count: 1,
    kind: "cache",
    why: "evicts in-memory rate entries",
  },
  "apps/api/src/middleware/usage-telemetry.ts": {
    count: 1,
    kind: "cache",
    why: "flushes counts held in memory",
  },
  "apps/api/src/middleware/security.ts": {
    count: 1,
    kind: "cache",
    why: "refreshes the pod's rate limits",
  },
  "apps/api/src/ws-auth.ts": {
    count: 1,
    kind: "cache",
    why: "evicts expired tickets",
  },
  "apps/api/src/process-role/background-starters.ts": {
    count: 1,
    kind: "sweeper",
    why: "rewrites the host's update-setting file after a failed write",
  },
  "apps/api/src/status/heal-events.ts": {
    count: 1,
    kind: "external poll",
    why: "reads the host's heal events file",
  },
  "apps/api/src/status/event-loop-watch.ts": {
    count: 1,
    kind: "heartbeat",
    why: "measures event loop delay",
  },
  "packages/realtime/src/ticket-sockets.ts": {
    count: 1,
    kind: "sweeper",
    why: "disconnects sockets whose ticket holder is gone",
  },
  "packages/realtime/src/device-sockets.ts": {
    count: 1,
    kind: "sweeper",
    why: "disconnects sockets of revoked devices",
  },
  "packages/realtime/src/presence-sweep.ts": {
    count: 1,
    kind: "sweeper",
    why: "re-checks each socket may still be in its rooms",
  },
  "packages/realtime/src/collaboration-manager.ts": {
    count: 1,
    kind: "cache",
    why: "drops silent presence sessions",
  },
  "packages/realtime/src/server.ts": {
    count: 1,
    kind: "heartbeat",
    why: "logs session counts",
  },
  "packages/api/src/access/door-report.ts": {
    count: 1,
    kind: "cache",
    why: "writes what the door report counted in memory, once per 15 minutes",
  },
  "packages/api/src/routers/mcp/tool-timings.ts": {
    count: 1,
    kind: "cache",
    why: "flushes timings held in memory",
  },
  "packages/api/src/routers/capture-progress-stream.ts": {
    count: 1,
    kind: "heartbeat",
    why: "keeps a stream open",
  },
  "packages/api/src/routers/hub-protocol/rest/events.ts": {
    count: 1,
    kind: "heartbeat",
    why: "keeps a stream open",
  },
  "packages/api/src/services/chat-turns/chat-turn-stop-listener.ts": {
    count: 1,
    kind: "sweeper",
    why: "re-reads a stop whose NOTIFY was lost",
  },
  "packages/api/src/middleware/ai-rate-limit.ts": {
    count: 1,
    kind: "cache",
    why: "evicts rate entries",
  },
  "packages/api/src/utils/event-stream-relay.ts": {
    count: 1,
    kind: "heartbeat",
    why: "checks the LISTEN is alive",
  },
  "packages/api/src/utils/session-changed-listener.ts": {
    count: 1,
    kind: "heartbeat",
    why: "checks the LISTEN is alive",
  },
  "packages/events/src/notify-listener.ts": {
    count: 1,
    kind: "heartbeat",
    why: "checks the LISTEN is alive",
  },
  "packages/api/src/utils/jwks-client.ts": {
    count: 1,
    kind: "cache",
    why: "evicts used token ids",
  },
  "packages/api/src/utils/hub-protocol-rate-limit.ts": {
    count: 1,
    kind: "cache",
    why: "evicts rate entries",
  },
  "packages/api/src/utils/sessionCache.ts": {
    count: 1,
    kind: "cache",
    why: "evicts expired entries",
  },
  "packages/api/src/services/external-user-mapping.ts": {
    count: 1,
    kind: "cache",
    why: "evicts last-used stamps",
  },
  "packages/api/src/services/proposals/approval-runs.ts": {
    count: 1,
    kind: "heartbeat",
    why: "says a running apply is alive",
  },
  "packages/jobs/src/workers/local-sync-driver.ts": {
    count: 4,
    kind: "external poll",
    why: "replication ticks of a local pod",
  },
};

/** `.schedule(` calls that are not a timer of their own. */
const SCHEDULE_CALLS: Record<string, number> = {
  // `scheduleSafe` itself (with and without options).
  "packages/jobs/src/cron.ts": 2,
  // An injected scheduler interface with no implementation here.
  "packages/feed-service/src/FeedService.ts": 1,
};

const BACKEND_ROOT = join(import.meta.dirname, "../../../..");
const SKIP = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__fixtures__",
  "__tripwires__",
  "tests",
  "test-e2e",
  "pod-admin",
]);

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (
      /\.(ts|mts|js|mjs)$/.test(name) &&
      !/\.(d|test|spec)\.(ts|mts|js|mjs)$/.test(name)
    ) {
      out.push(full);
    }
  }
  return out;
}

interface Timers {
  schedules: string[];
  scheduleCalls: Record<string, number>;
  intervals: Record<string, number>;
}

/** The timers in path -> stripped source. */
function timersIn(sources: ReadonlyMap<string, string>): Timers {
  const out: Timers = { schedules: [], scheduleCalls: {}, intervals: {} };
  for (const [file, src] of sources) {
    for (const m of src.matchAll(
      /(?<!function )\bscheduleSafe\(\s*boss,\s*([^,)]+?)\s*[,)]/g
    )) {
      out.schedules.push(m[1]!);
    }
    const calls = src.match(/\.schedule\(/g)?.length ?? 0;
    if (calls > 0) out.scheduleCalls[file] = calls;
    const intervals = src.match(/\bsetInterval\s*\(/g)?.length ?? 0;
    if (intervals > 0) out.intervals[file] = intervals;
  }
  return out;
}

/** What is on disk and not declared. */
function undeclared(t: Timers): string[] {
  return [
    ...t.schedules
      .filter((name) => !Object.hasOwn(SCHEDULES, name))
      .map((name) => `cron ${name}`),
    ...Object.entries(t.scheduleCalls)
      .filter(([file, n]) => n > (SCHEDULE_CALLS[file] ?? 0))
      .map(([file]) => `.schedule( outside scheduleSafe in ${file}`),
    ...Object.entries(t.intervals)
      .filter(([file, n]) => n > (INTERVALS[file]?.count ?? 0))
      .map(([file, n]) => `${n} setInterval in ${file}`),
  ];
}

const SOURCES = new Map(
  ["apps", "packages"]
    .flatMap((r) => walk(join(BACKEND_ROOT, r)))
    .map((f) => [relative(BACKEND_ROOT, f), f] as const)
    .filter(
      ([p]) =>
        p.startsWith("apps/api/src/") || /^packages\/[^/]+\/src\//.test(p)
    )
    .map(([p, f]) => [p, stripComments(readFileSync(f, "utf8"), "ts")])
);
const FOUND = timersIn(SOURCES);

describe("every timer is declared", () => {
  it("finds the timers (an empty scan is a blind guard)", () => {
    expect(SOURCES.size).toBeGreaterThan(1000);
    expect(FOUND.schedules.length).toBeGreaterThanOrEqual(50);
    expect(Object.keys(FOUND.intervals).length).toBeGreaterThanOrEqual(20);
  });

  it("no timer is undeclared", () => {
    expect(
      undeclared(FOUND),
      "A new timer. If it re-checks product state, do not add it: wait with createWait, or react with a row of BUILT_IN_REACTIONS. Otherwise declare it in this file with its kind and reason."
    ).toEqual([]);
  });

  it("no declaration outlives its timer (a removed one is deleted)", () => {
    const stale = [
      ...Object.entries(SCHEDULES)
        .filter(([name]) => !FOUND.schedules.includes(name))
        .map(([name]) => `cron ${name}`),
      ...Object.entries(INTERVALS)
        .filter(([file, d]) => (FOUND.intervals[file] ?? 0) < d.count)
        .map(([file]) => `setInterval in ${file}`),
    ];
    expect(stale, "Delete or lower these entries.").toEqual([]);
  });

  it("sees a new cron, a bare schedule and a new interval (synthetic)", () => {
    const found = timersIn(
      new Map([
        [
          "packages/jobs/src/x.ts",
          [
            "async function scheduleSafe(boss, name) {}",
            'await scheduleSafe(boss, "poll-things", "* * * * *", {});',
            "await scheduleSafe(\n  boss,\n  POLL_QUEUE,\n  POLL_CRON\n);",
            'await boss.schedule("sneaky", "* * * * *");',
            "let t: ReturnType<typeof setInterval>;",
            "t = setInterval(check, 1000);",
          ].join("\n"),
        ],
      ])
    );
    expect(undeclared(found)).toEqual([
      'cron "poll-things"',
      "cron POLL_QUEUE",
      ".schedule( outside scheduleSafe in packages/jobs/src/x.ts",
      "1 setInterval in packages/jobs/src/x.ts",
    ]);
  });
});

/**
 * Session runners (0342) — WHO IS ATTACHED to a session right now.
 *
 * A runner is a client conversation that holds the session's change-feed wait
 * (`waitForSessionChanges` / `waitForSessionAnswers`, i.e. MCP
 * `synap_wait_for_answer` and Hub `GET /focus-sessions/:id/answers/wait`)
 * while naming its OWN conversation — `X-Synap-Conversation:
 * <harness>:<id>`, which both key-auth doors fold into the request's client key
 * `key:<apiKeyId>|conv:<harness>:<id>` (`clientKeyForApiKey`). A Claude Code
 * session bound by synap-bridge is the first such client.
 *
 * WRITE: {@link stampSessionRunner}, called by the wait itself. Telemetry like
 * `api_keys.last_used_at` — no governance proposal: it records that a client
 * was listening and changes nothing a person owns. At most ONE write a minute
 * per (session, client key), enforced in SQL (the upsert's `WHERE`), so a
 * watcher looping 50-second waits costs one row write a minute. It never
 * touches `focus_sessions`: 0277's row trigger would NOTIFY the session channel
 * and wake the very wait that stamped it. A failed stamp is logged, never
 * thrown — presence is not worth failing the wait over.
 *
 * READ: {@link loadSessionRunnersFor} (many sessions in one query) and
 * {@link loadSessionRunners} (one). Keyed by session ids only: each caller
 * has already read its sessions through its own floor (the continuation
 * packet, the session holder, the path sections, `/computers/me/wakes`). The
 * access-layer rule for the table is `sessionRunnerReadableWhere`
 * (`access/registry.ts`).
 *
 * A runner is a conversation's OS PROCESS (0373): the client names its process
 * (`X-Synap-Process: <host>:<pid>:<startedAtMs>`), the primary key carries it,
 * and two live copies of one conversation are two rows. A client that names no
 * process keeps the one row per (session, client key) it always had
 * (`process_key = ''`); that row is never read as a twin. A twin is a SIGNAL
 * only ({@link markTwins}); what refuses a replaced run's writes is the run
 * fence (0510, `run-fence.ts`).
 *
 * A runner SAYS WHAT IT IS DOING (0384): `busy`, `idle`, `needs_permission`,
 * `needs_answer` or `ended` (`RUNNER_STATES`, @synap-core/types/units, with
 * the one urgency order `RUNNER_STATE_ORDER`), named by any harness adapter
 * on ANY key-auth call
 * (`X-Synap-Runner-State`, or `_meta["live.synap/runnerState"]` on MCP;
 * parsed in `request-write-context.ts`). ONE door, two writes:
 *   - the wait's stamp records it with the row ({@link stampSessionRunner});
 *     a state that changed is written at once, past the once-a-minute throttle;
 *   - every other call that carries it updates that conversation's process
 *     rows while they are live ({@link reportRunnerState}, called by both
 *     key-auth doors, off the request path) — so a turn that ends while the
 *     wait is held still reads `idle` within one call, not a minute.
 * `state_reported_at` orders reports: an older one (a 90-second wait's
 * re-stamp carries the state it was opened with) never overwrites a newer one.
 * Same posture as the stamp: telemetry, no governance, never thrown.
 * READ: a runner past the live window, or one that said `ended`, reads
 * `ended` and not live; a live one whose client names no state reads `null`
 * (unknown, never "idle"). {@link foldRunnerState} is the session-level word.
 *
 * A runner SAYS WHAT IT RUNS ON (0389): the model and the provider serving it
 * (`X-Synap-Model` / `X-Synap-Model-Provider`, parsed by `runWithReportedModel`,
 * `request-write-context.ts`). Facts the client claims, never identity
 * (decision 5e7c77dc). The wait's stamp records them; a call that names none
 * keeps what the row has, and a change is written at once, past the throttle.
 * READ: `null` = its client names none (unknown, never "anthropic").
 *
 * A WORKER'S RUN is recorded from start to end (0497): the run's MCP config
 * names its session (`X-Synap-Session`), so its first call creates its row
 * even when it only reads and posts ({@link reportRunnerState}, after checking
 * the session is the key's person's); the worker's poll names every live run
 * (`X-Synap-Running`) and keeps their rows live ({@link bumpRunningRunners});
 * the settle call says `ended` with the exit code and the verdict
 * (`X-Synap-Run-Exit` / `X-Synap-Run-Verdict`), recorded even when the row
 * left the live window long before. Parsed once in `request-write-context.ts`
 * (`parseRunReport`).
 *
 * A RUN SAYS WHY IT CANNOT RUN (0557, `reason_code`): a HELD code of the one
 * cannot-run vocabulary (`CANNOT_RUN_REASONS`), never a transient one. Two
 * writers: the end report, when its reason starts with a held code
 * (`"<CODE>: <message>"`, {@link runReasonCode}); and the pod itself, when
 * it refuses the live claimed run its GitHub pass ({@link recordRunPassReason}:
 * a held refusal is stored, a pass handed out or a transient refusal clears
 * it). A runner that comes back clears it. Read by "nobody is running it"
 * (`nobody-running.ts`) and the holder's runner.
 *
 * A RUN'S END IS A FACT (`focus_session.run_ended`): an end report that says
 * its verdict or exit, for a session the key's person owns, owes ONE fact in
 * the transaction of the runner rows' end write ({@link reportRunnerState}),
 * keyed on the run and what it said, so a repeated report owes nothing new.
 * It carries the verdict, the exit, the launcher, the reason, redacted
 * (`redactSecrets`), and whether the session still owes its person an ask
 * (`personAskOpen`, THE owed-slot rule): never a header, a key, a process or
 * a conversation id.
 * A lead, a reaction or a Wait acts on it instead of polling the runners.
 *
 * A WORKER'S RUN HOLDS THE SESSION until it is replaced (0510, the run fence,
 * `run-fence.ts`): its rows carry its `run_epoch` (its claim, else the lazy
 * claim {@link reportRunnerState} makes on its first call naming the session)
 * and, once replaced, `fenced_at` / `fenced_by`. A row written later for a run
 * inherits both ({@link stampSessionRunner}); a fenced run is never live, its
 * heartbeat moves nothing ({@link bumpRunningRunners}) and the loader reads it
 * `ended` with its `fenced` mark.
 *
 * A RUN'S END AND A PASS REFUSAL ARE ALSO THE SESSION'S BLOCKS
 * (`session-blocks.ts`): a held code opens one in the same transaction, a
 * `done` run or a handed-out pass lifts.
 *
 * A runner row carries the session's `clientKey` + `cwd` shape, so the ONE
 * resume derivation (`resolveAgentConversation`, @synap-core/types/agents)
 * reads it as it reads a session's metadata — never a second resume rule.
 */

import {
  db,
  claimRunAsAgent,
  focusSessions,
  sessionRunners,
  users,
  proposals,
  gt,
  isNotNull,
  eq,
  desc,
  drizzleSql,
  getRequestClientKey,
  getRequestConversationCwd,
  getRequestProcess,
  getRequestRunnerState,
  getRequestReportedModel,
  getRequestRunReport,
  getRequestApiKeyId,
  and,
  inArray,
  isNull,
  lt,
  lte,
  or,
  owedSlotWhere,
  RUNNER_STATES,
  runnerLiveSql,
  type RunnerState,
  personalRequestVisibleWhere,
} from "@synap/database";
import { alias } from "drizzle-orm/pg-core";
import { createLogger } from "@synap-core/core";
import { dispatchOwed, oweEvent, type OwedEvent } from "@synap/events";
import {
  loadInstalledAgentTemplates,
  type InstalledAgentTemplate,
} from "../agent-templates/installed.js";
import {
  parseModelProvider,
  resolveAgentConversation,
  type AgentConversationRef,
  type ModelProviderSlug,
} from "@synap-core/types/agents";
import {
  RUNNER_STATE_ORDER,
  type LiveRunnerState,
} from "@synap-core/types/units";
import {
  CANNOT_RUN_CODES,
  CANNOT_RUN_REASONS,
  heldCannotRunCodeOfReason,
  type CannotRunCode,
} from "@synap-core/types/vocabulary";
import { blockOfCannotRun } from "@synap-core/types/blocked";

import { stampTemplateTriedOnRunEnd } from "../agent-templates/tried.js";
import { redactSecrets } from "../../utils/redact-secrets.js";
import {
  FOCUS_SESSION_RUN_END_ACTION,
  FOCUS_SESSION_SUBJECT_TYPE,
} from "./lifecycle-events.js";
import {
  computerOf,
  lazyClaimRun,
  readRequestRunFence,
  runnerMachineSql,
} from "./run-fence.js";
import {
  liftSessionBlocks,
  openSessionBlock,
  readOpenBlocks,
} from "./session-blocks.js";

const logger = createLogger({ module: "session-runners" });

/** What the runner rows' state write runs on: the pool, or the end's transaction. */
type RunnerExecutor = Pick<typeof db, "update">;
/** The transaction a run's end is written and owed in. */
type RunnerTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Owe a run's end (`focus_session.run_ended`), in the transaction of the
 * runner rows' end write. Only for a session the key's person owns (read in
 * that transaction): another person's session gets no fact. Keyed on the
 * run (its session, client key and process) and what it said (verdict,
 * exit), so a repeated end report owes nothing new. The reason is the run's
 * own words, already bounded and stripped of control characters by the
 * request parser, and redacted here: a fact reaches reactions, never a
 * token. Returns null when nothing was owed.
 */
async function oweRunEnded(
  tx: RunnerTx,
  p: {
    sessionId: string;
    personId: string;
    agentUserId: string | null;
    clientKey: string;
    processKey: string;
    run: NonNullable<ReturnType<typeof getRequestRunReport>>;
    at: Date;
  }
): Promise<OwedEvent | null> {
  const [session] = await tx
    .select({
      workspaceId: focusSessions.workspaceId,
      // THE owed-slot rule: the session owes its person a slot (an ask
      // they must answer), read on the same row in the same transaction.
      personAskOpen: owedSlotWhere(),
    })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, p.sessionId),
        eq(focusSessions.userId, p.personId)
      )
    )
    .limit(1);
  if (!session) return null;
  const verdict = p.run.verdict ?? null;
  const exitCode = p.run.exitCode ?? null;
  return oweEvent(tx, {
    subjectType: FOCUS_SESSION_SUBJECT_TYPE,
    action: FOCUS_SESSION_RUN_END_ACTION,
    subjectId: p.sessionId,
    userId: p.personId,
    workspaceId: session.workspaceId ?? null,
    sessionId: p.sessionId,
    agentUserId: p.agentUserId,
    source: "api",
    at: p.at,
    // Holds while the outbox row is kept (pruned after delivery); a late,
    // stale end saying another verdict or exit owes a second fact.
    dedupeKey: `run_ended:${p.sessionId}:${p.clientKey}:${p.processKey}:${verdict ?? ""}:${exitCode ?? ""}`,
    data: {
      sessionId: p.sessionId,
      agentUserId: p.agentUserId,
      verdict,
      // Why, with the verdict (0537): never without one.
      reason: (() => {
        const reason = runEndReason(p.run);
        return reason ? redactSecrets(reason) : null;
      })(),
      exitCode,
      launchedBy: p.run.launchedBy ?? null,
      personAskOpen: session.personAskOpen === true,
      endedAt: p.at.toISOString(),
    },
    delivery: "full",
  });
}

/**
 * The reason code a FAILED end carries when the runner gave none
 * (`<CODE>: <message>`, the same shape as {@link runReasonCode} reads). Not a
 * cannot-run code: `heldCannotRunCodeOfReason` does not know it, so it holds
 * nothing; it only makes the blank a named, visible state.
 */
export const NO_REASON_REPORTED = "no_reason_reported";

/**
 * The reason a run's end is stored, served and owed with (0537): the
 * runner's own words; or, for a FAILED verdict that came with none (blank),
 * a plain "ended with exit code N, the runner gave no reason" under
 * {@link NO_REASON_REPORTED}, so the room never shows a blank failure. null
 * = no verdict (never a reason without one), or a verdict that needs none.
 */
export function runEndReason(
  run:
    | Pick<
        NonNullable<ReturnType<typeof getRequestRunReport>>,
        "verdict" | "reason" | "exitCode"
      >
    | null
    | undefined
): string | null {
  if (!run?.verdict) return null;
  if (run.reason && run.reason.trim()) return run.reason;
  if (run.verdict !== "failed") return null;
  const exit = run.exitCode ? `exit code ${run.exitCode}` : "no exit code";
  return `${NO_REASON_REPORTED}: the run ended failed with ${exit} and the runner gave no reason`;
}

/**
 * The HELD cannot-run code a run's end report names (0557): its reason,
 * given with its verdict, starts with one (`"<CODE>: <message>"`,
 * `heldCannotRunCodeOfReason`). null = none, or a transient or unknown code
 * (never stored as blocking).
 */
export function runReasonCode(
  run:
    | Pick<
        NonNullable<ReturnType<typeof getRequestRunReport>>,
        "verdict" | "reason"
      >
    | null
    | undefined
): CannotRunCode | null {
  return run?.verdict ? heldCannotRunCodeOfReason(run.reason) : null;
}

/**
 * What a run's end does to the session's blocks: `done` lifts them all; an end
 * naming a held code opens its block. In the transaction of the end's write.
 */
async function settleRunBlocks(
  tx: RunnerTx,
  p: {
    sessionId: string;
    agentUserId: string | null;
    run: NonNullable<ReturnType<typeof getRequestRunReport>>;
    at: Date;
  }
): Promise<OwedEvent[]> {
  if (p.run.verdict === "done") {
    return liftSessionBlocks(tx, {
      sessionId: p.sessionId,
      match: {},
      cause: "run_done",
    });
  }
  const code = runReasonCode(p.run);
  const block = code ? blockOfCannotRun(code, "run_refused") : null;
  if (!block) return [];
  const owed = await openSessionBlock(tx, {
    sessionId: p.sessionId,
    block,
    agentUserId: p.agentUserId,
    at: p.at,
  });
  return owed ? [owed] : [];
}

/**
 * The codes a handed-out GitHub pass speaks for: the held ones the pod's pass
 * or its Control Plane can refuse with (never a CLI's own).
 */
const PASS_BLOCK_CODES: CannotRunCode[] = CANNOT_RUN_CODES.filter(
  (code) =>
    CANNOT_RUN_REASONS[code].source !== "cli" &&
    CANNOT_RUN_REASONS[code].kind === "held"
);

/**
 * THE POD'S WORD on why a run cannot run (0557), from its GitHub pass
 * (`mintGithubPass`): `code` = the held code it refused the run with, or
 * null when the pass was handed out or refused for a transient reason (which
 * clears what an earlier refusal stored). Written on every row of the run
 * (its claim's row and its conversation's: the loader may read either), and
 * only while it is the session's LIVE CLAIMED run: the session's person's,
 * that epoch, not replaced, no newer claim on the session, live on one of
 * its rows. A run the pod cannot tie to such a row is left alone. Telemetry
 * like the verdict: no governance, no NOTIFY. Never throws (a refusal stays
 * the refusal it was).
 */
export async function recordRunPassReason(
  p: {
    sessionId: string;
    ownerId: string;
    apiKeyId: string;
    processKey: string;
    epoch: number;
    agentUserId?: string | null;
    code: CannotRunCode | null;
  },
  database: typeof db = db
): Promise<number> {
  try {
    const liveClaimedRun = [
      eq(sessionRunners.sessionId, p.sessionId),
      eq(sessionRunners.userId, p.ownerId),
      eq(sessionRunners.apiKeyId, p.apiKeyId.toLowerCase()),
      eq(sessionRunners.processKey, p.processKey),
      eq(sessionRunners.runEpoch, p.epoch),
      isNull(sessionRunners.fencedAt),
      drizzleSql`EXISTS (
        SELECT 1 FROM session_runners live_sr
        WHERE live_sr.session_id = session_runners.session_id
          AND live_sr.api_key_id = session_runners.api_key_id
          AND live_sr.process_key = session_runners.process_key
          AND ${runnerLiveSql("live_sr")})`,
      drizzleSql`NOT EXISTS (
        SELECT 1 FROM session_runners newer_sr
        WHERE newer_sr.session_id = session_runners.session_id
          AND newer_sr.run_epoch > ${p.epoch})`,
    ];
    // The reason and the session's block commit together.
    const { moved, owed } = await database.transaction(async (tx) => {
      const [live] = await tx
        .select({ sessionId: sessionRunners.sessionId })
        .from(sessionRunners)
        .where(and(...liveClaimedRun))
        .limit(1);
      if (!live) return { moved: 0, owed: [] as OwedEvent[] };
      const rows = await tx
        .update(sessionRunners)
        .set({ reasonCode: p.code })
        .where(
          and(
            ...liveClaimedRun,
            drizzleSql`${sessionRunners.reasonCode} IS DISTINCT FROM ${p.code}::text`
          )
        )
        .returning({ sessionId: sessionRunners.sessionId });
      if (!p.code) {
        const lifted = await liftSessionBlocks(tx, {
          sessionId: p.sessionId,
          match: { codes: PASS_BLOCK_CODES },
          cause: "cleared_by_fact",
        });
        return { moved: rows.length, owed: lifted };
      }
      const block = blockOfCannotRun(p.code, "run_refused");
      const opened = block
        ? await openSessionBlock(tx, {
            sessionId: p.sessionId,
            block,
            agentUserId: p.agentUserId ?? null,
          })
        : null;
      return { moved: rows.length, owed: opened ? [opened] : [] };
    });
    if (owed.length > 0) await dispatchOwed(owed);
    return moved;
  } catch (err) {
    logger.warn(
      { err, sessionId: p.sessionId },
      "run pass reason not recorded (non-fatal)"
    );
    return 0;
  }
}

/**
 * The agent a session waited on has a run on it now: its "never started" block
 * is lifted at once (the sweep, `session-block-sweep.ts`, is the backstop).
 * Never throws.
 */
async function liftNeverStarted(
  sessionId: string,
  agentUserId: string
): Promise<void> {
  try {
    const waited = (await readOpenBlocks([sessionId])).some(
      (b) => b.what === "never_started" && b.agentUserId === agentUserId
    );
    if (!waited) return;
    const owed = await db.transaction((tx) =>
      liftSessionBlocks(tx, {
        sessionId,
        match: { what: ["never_started"] },
        cause: "run_started",
      })
    );
    if (owed.length > 0) await dispatchOwed(owed);
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "session runner: the never-started block was not lifted (the sweep will)"
    );
  }
}

/** The most often a runner row is written (per session × client key). */
export const RUNNER_STAMP_INTERVAL_SECONDS = 60;

/** `key:<uuid>|conv:<conversation>` — the client key a key-auth door sets. */
const CLIENT_KEY_RE = /^key:([0-9a-f-]{36})\|conv:(.+)$/i;
/** A conversation the client NAMED: `<harness>:<id>` (the pod-minted
 *  `Mcp-Session-Id` fallback carries no harness prefix, so it never matches). */
const NAMED_CONVERSATION_RE = /^([a-z][a-z0-9-]{0,31}):(.+)$/;

export interface ParsedRunnerKey {
  apiKeyId: string;
  harness: string;
  conversationId: string;
}

/**
 * The runner identity in a client key, or null when the client did not name
 * its own conversation (key scope, an IS channel, a pod-minted MCP session id).
 */
export function parseRunnerClientKey(
  clientKey: string | null | undefined
): ParsedRunnerKey | null {
  const key = CLIENT_KEY_RE.exec(clientKey ?? "");
  if (!key) return null;
  const conv = NAMED_CONVERSATION_RE.exec(key[2]!);
  if (!conv) return null;
  return {
    apiKeyId: key[1]!.toLowerCase(),
    harness: conv[1]!,
    conversationId: conv[2]!,
  };
}

/**
 * A subagent's runner row (`<harness>-subagent`, e.g. `claude-code-subagent`,
 * synap-bridge#2): it runs inside its lead's process under the lead's agent
 * user, so it never says who holds the session nor where it runs.
 */
export function isSubagentHarness(harness: string | null | undefined): boolean {
  return typeof harness === "string" && harness.endsWith("-subagent");
}

/**
 * THIS request's runner: the client key it is recorded under, and its parts.
 * A client that named its conversation is that conversation. A worker's run
 * that never got one (it died before its harness printed its id, 0497) is
 * still a runner when it names its session (`X-Synap-Session`) and its
 * process: its row is keyed on the KEY (`key:<apiKeyId>`) with no
 * conversation (harness and conversation `''`, which no resume reads), so its
 * end is recorded too. `null` = neither.
 */
function requestRunner(): {
  clientKey: string;
  parsed: ParsedRunnerKey;
} | null {
  const clientKey = getRequestClientKey();
  const parsed = parseRunnerClientKey(clientKey);
  if (clientKey && parsed) return { clientKey, parsed };
  const apiKeyId = getRequestApiKeyId()?.toLowerCase();
  if (!apiKeyId || !getRequestProcess() || !getRequestRunReport()?.sessionId)
    return null;
  return {
    clientKey: `key:${apiKeyId}`,
    parsed: { apiKeyId, harness: "", conversationId: "" },
  };
}

/**
 * Record that THIS request's client conversation holds `sessionId`'s wait.
 * Reads the client key and cwd the key-auth door entered for the request; a
 * request with no named conversation stamps nothing. Returns whether a row was
 * written (false = nothing to stamp, or throttled). Never throws.
 */
export async function stampSessionRunner(p: {
  sessionId: string;
  /** The session owner (the wait's floor already proved it reads the session). */
  ownerId: string;
  /** The agent acting through the key, when an agent key is calling. */
  agentUserId?: string | null;
  /**
   * When the wait that stamps was OPENED. A runner that said `ended` before
   * then has come back (a resumed conversation waits again): its `ended` is
   * cleared — to the state this wait names, else unknown (`null`). A wait
   * opened before the `ended` (its re-stamp a minute later) never revives it.
   * Absent: nothing is revived.
   */
  waitOpenedAt?: Date;
  /** Claim the run handed to the agent (default true): an ended run does not. */
  claim?: boolean;
  /**
   * The run's END is written elsewhere, with its fact, in one transaction
   * ({@link reportRunnerState}): this stamp creates or refreshes the row and
   * leaves its state, exit and verdict alone, so that transaction is the one
   * end write (a crash between the two leaves the run unended, never ended
   * with no fact).
   */
  leaveEnd?: boolean;
}): Promise<boolean> {
  const runner = requestRunner();
  if (!runner) return false;
  const { clientKey, parsed } = runner;
  const cwd = getRequestConversationCwd() ?? null;
  const proc = getRequestProcess();
  const report = p.leaveEnd ? undefined : getRequestRunnerState();
  const ran = getRequestReportedModel();
  const said = getRequestRunReport();
  // Leaving the end: who launched it still rides, never its exit or verdict.
  const run: ReturnType<typeof getRequestRunReport> =
    p.leaveEnd && said
      ? {
          ...(said.sessionId ? { sessionId: said.sessionId } : {}),
          ...(said.launchedBy ? { launchedBy: said.launchedBy } : {}),
        }
      : said;
  const agentUserId = p.agentUserId ?? null;
  // The report is newer than the row's: it may move the state (0384).
  const fresher = drizzleSql`(excluded.state IS NOT NULL AND (${sessionRunners.stateReportedAt} IS NULL OR excluded.state_reported_at > ${sessionRunners.stateReportedAt}))`;
  // It names another model or provider than the row's (0389): written at once.
  const switched = drizzleSql`((excluded.model IS NOT NULL AND excluded.model IS DISTINCT FROM ${sessionRunners.model}) OR (excluded.provider IS NOT NULL AND excluded.provider IS DISTINCT FROM ${sessionRunners.provider}))`;
  // It says how the run ended, and the row does not hold that yet (0497).
  const endSaid = drizzleSql`((excluded.exit_code IS NOT NULL AND excluded.exit_code IS DISTINCT FROM ${sessionRunners.exitCode}) OR (excluded.verdict IS NOT NULL AND (excluded.verdict IS DISTINCT FROM ${sessionRunners.verdict} OR excluded.verdict_reason IS DISTINCT FROM ${sessionRunners.verdictReason})))`;
  // The runner said `ended`, and this wait was opened after it said so: it
  // is back. Without a state of its own the row reads unknown, never `ended`.
  const opened = p.waitOpenedAt ?? null;
  const revived = opened
    ? drizzleSql`(${sessionRunners.state} = 'ended' AND (${sessionRunners.stateReportedAt} IS NULL OR ${sessionRunners.stateReportedAt} < ${opened.toISOString()}::timestamptz) AND NOT ${fresher})`
    : drizzleSql`false`;
  try {
    // The computer: the agent's host (`users.host_user_id`), or the agent
    // itself when the key belongs to a `machine` agent user.
    const machine = runnerMachineSql(agentUserId);
    // A row written for a run that already has rows on the session (its
    // claim, another conversation shape) carries the run's epoch and fence
    // (0510): one run, one answer, however many rows.
    const ofThisRun = proc?.key
      ? drizzleSql`FROM session_runners sr WHERE sr.session_id = ${p.sessionId}::uuid AND sr.api_key_id = ${parsed.apiKeyId}::uuid AND sr.process_key = ${proc.key}`
      : null;
    const written = await db
      .insert(sessionRunners)
      .values({
        sessionId: p.sessionId,
        clientKey,
        userId: p.ownerId,
        agentUserId,
        apiKeyId: parsed.apiKeyId,
        harness: parsed.harness,
        conversationId: parsed.conversationId,
        cwd,
        machineUserId: machine,
        processKey: proc?.key ?? "",
        processHost: proc?.host ?? null,
        processStartedAt: proc?.startedAt ?? null,
        state: report?.state ?? null,
        stateSince: report?.reportedAt ?? null,
        stateReportedAt: report?.reportedAt ?? null,
        model: ran?.model ?? null,
        provider: ran?.provider ?? null,
        exitCode: run?.exitCode ?? null,
        // How it ended, with why (0537, never a reason without a verdict).
        // A row of a run already replaced (fenced) takes neither: the end
        // the session reads is its replacement's, not the run's late word.
        ...(run?.verdict && ofThisRun
          ? {
              verdict: drizzleSql`CASE WHEN (SELECT max(sr.fenced_at) ${ofThisRun}) IS NULL THEN ${run.verdict}::text END`,
              verdictReason: drizzleSql`CASE WHEN (SELECT max(sr.fenced_at) ${ofThisRun}) IS NULL THEN ${runEndReason(run)}::text END`,
              reasonCode: drizzleSql`CASE WHEN (SELECT max(sr.fenced_at) ${ofThisRun}) IS NULL THEN ${runReasonCode(run)}::text END`,
            }
          : {
              verdict: run?.verdict ?? null,
              verdictReason: runEndReason(run),
              reasonCode: runReasonCode(run),
            }),
        launchedBy: run?.launchedBy ?? null,
        ...(ofThisRun
          ? {
              runEpoch: drizzleSql`(SELECT max(sr.run_epoch) ${ofThisRun})`,
              fencedAt: drizzleSql`(SELECT max(sr.fenced_at) ${ofThisRun})`,
              fencedBy: drizzleSql`(SELECT sr.fenced_by ${ofThisRun} AND sr.fenced_at IS NOT NULL ORDER BY sr.fenced_at LIMIT 1)`,
              // Who fenced it (0538) travels with what fenced it: the same row.
              fencedByUserId: drizzleSql`(SELECT sr.fenced_by_user_id ${ofThisRun} AND sr.fenced_at IS NOT NULL ORDER BY sr.fenced_at LIMIT 1)`,
              fencedByAgentId: drizzleSql`(SELECT sr.fenced_by_agent_id ${ofThisRun} AND sr.fenced_at IS NOT NULL ORDER BY sr.fenced_at LIMIT 1)`,
            }
          : {}),
      })
      .onConflictDoUpdate({
        target: [
          sessionRunners.sessionId,
          sessionRunners.clientKey,
          sessionRunners.processKey,
        ],
        set: {
          lastSeenAt: drizzleSql`now()`,
          cwd: drizzleSql`coalesce(excluded.cwd, ${sessionRunners.cwd})`,
          agentUserId: drizzleSql`excluded.agent_user_id`,
          machineUserId: drizzleSql`coalesce(excluded.machine_user_id, ${sessionRunners.machineUserId})`,
          model: drizzleSql`coalesce(excluded.model, ${sessionRunners.model})`,
          provider: drizzleSql`coalesce(excluded.provider, ${sessionRunners.provider})`,
          launchedBy: drizzleSql`coalesce(excluded.launched_by, ${sessionRunners.launchedBy})`,
          runEpoch: drizzleSql`coalesce(${sessionRunners.runEpoch}, excluded.run_epoch)`,
          fencedAt: drizzleSql`coalesce(${sessionRunners.fencedAt}, excluded.fenced_at)`,
          fencedBy: drizzleSql`coalesce(${sessionRunners.fencedBy}, excluded.fenced_by)`,
          // Who fenced it (0538) moves only with the fence itself: a row
          // already fenced keeps its own (NULL is a fact there: the person
          // acted directly, or a newer run's claim).
          fencedByUserId: drizzleSql`CASE WHEN ${sessionRunners.fencedAt} IS NULL THEN excluded.fenced_by_user_id ELSE ${sessionRunners.fencedByUserId} END`,
          fencedByAgentId: drizzleSql`CASE WHEN ${sessionRunners.fencedAt} IS NULL THEN excluded.fenced_by_agent_id ELSE ${sessionRunners.fencedByAgentId} END`,
          // A runner that came back is no longer ended: its old end is history.
          exitCode: drizzleSql`CASE WHEN ${revived} THEN NULL ELSE coalesce(excluded.exit_code, ${sessionRunners.exitCode}) END`,
          // A replaced (fenced) row keeps the end it has: a late word of
          // the run it stopped never lands on it.
          verdict: drizzleSql`CASE WHEN ${revived} THEN NULL WHEN ${sessionRunners.fencedAt} IS NOT NULL THEN ${sessionRunners.verdict} ELSE coalesce(excluded.verdict, ${sessionRunners.verdict}) END`,
          // The reason belongs to the verdict it came with: a new verdict
          // brings its own (or none), and it is cleared with it.
          verdictReason: drizzleSql`CASE WHEN ${revived} THEN NULL WHEN ${sessionRunners.fencedAt} IS NOT NULL THEN ${sessionRunners.verdictReason} WHEN excluded.verdict IS NOT NULL THEN excluded.verdict_reason ELSE ${sessionRunners.verdictReason} END`,
          // Why it cannot run (0557): a held code its end names replaces the
          // one the row holds; an end naming none keeps it (the pod may have
          // written it, `recordRunPassReason`); a runner that came back has
          // none.
          reasonCode: drizzleSql`CASE WHEN ${revived} THEN NULL WHEN ${sessionRunners.fencedAt} IS NOT NULL THEN ${sessionRunners.reasonCode} ELSE coalesce(excluded.reason_code, ${sessionRunners.reasonCode}) END`,
          state: drizzleSql`CASE WHEN ${fresher} THEN excluded.state WHEN ${revived} THEN NULL ELSE ${sessionRunners.state} END`,
          stateSince: drizzleSql`CASE WHEN ${fresher} AND excluded.state IS DISTINCT FROM ${sessionRunners.state} THEN excluded.state_since WHEN ${revived} THEN now() ELSE ${sessionRunners.stateSince} END`,
          stateReportedAt: drizzleSql`CASE WHEN ${fresher} THEN excluded.state_reported_at WHEN ${revived} THEN now() ELSE ${sessionRunners.stateReportedAt} END`,
        },
        // THE throttle: at most one write a minute per row — unless the
        // runner says something new, came back, names another model or
        // provider, or says how it ended, which is written at once.
        setWhere: drizzleSql`${sessionRunners.lastSeenAt} < now() - make_interval(secs => ${RUNNER_STAMP_INTERVAL_SECONDS}) OR (${fresher} AND excluded.state IS DISTINCT FROM ${sessionRunners.state}) OR ${revived} OR ${switched} OR ${endSaid}`,
      })
      .returning({ sessionId: sessionRunners.sessionId });
    // The row may have moved (a revived `ended`): the next report is news.
    if (written.length > 0) {
      lastReported.delete(`${clientKey}\u0000${proc?.key ?? ""}`);
      if (agentUserId) await liftNeverStarted(p.sessionId, agentUserId);
    }
    // An agent waiting on the session's answers is working it: its claim on
    // the run handed to it. A replaced run (0510) claims nothing.
    if (
      agentUserId &&
      p.claim !== false &&
      !(run?.sessionId === p.sessionId && (await readRequestRunFence()))
    ) {
      await claimRunAsAgent(db, p.sessionId, agentUserId).catch(
        (err: unknown) =>
          logger.warn(
            { err, sessionId: p.sessionId },
            "session runner: the run's claim was not written"
          )
      );
    }
    return written.length > 0;
  } catch (err) {
    logger.warn(
      { err, sessionId: p.sessionId },
      "session runner stamp failed (non-fatal)"
    );
    return false;
  }
}

/**
 * WHO WORKS IT NOW (sessions cockpit C3): record that THIS request's OS
 * process wrote to `sessionId`. A runner used to be created only by a held
 * wait, so a lane that wrote to its own session but waited on its lead's read
 * `runner: null`; a write is the surest sign a process works a session.
 *
 * Called by THE write-attribution point every AI write door shares — the
 * governance gate (`checkPermissionOrPropose`, where the write's session is
 * resolved and `recordWriteSessionFiling` runs) — with `void`, off the
 * request path. Reads never reach the gate, so a read never stamps. It stamps
 * only when the request NAMES ITS PROCESS (`X-Synap-Process`) and its
 * conversation (`X-Synap-Conversation`): without a process the row could not
 * be told from the wait's legacy `''` row (0373).
 *
 * Cost: at most one stamp per (session, conversation, process) per
 * {@link RUNNER_STAMP_INTERVAL_SECONDS} in this pod process — a capture that
 * writes 1,600 rows costs one stamp — then the stamp's own SQL throttle. The
 * session must be the owner's (`ownerId`, the gate's subject): a write filed
 * on another person's session records no runner. Never throws.
 */
export async function stampWritingRunner(p: {
  sessionId: string | null | undefined;
  /** The person whose data is in scope (the gate's `userId`). */
  ownerId: string;
  agentUserId?: string | null;
  /**
   * The state the request reports, when the stamp is a run NAMING its
   * session (0497, {@link reportRunnerState}): a new state is read at once,
   * past this process's minute, and an `ended` run claims nothing.
   */
  state?: RunnerState;
  /** The end is the caller's transaction's to write (`stampSessionRunner`). */
  leaveEnd?: boolean;
  database?: typeof db;
  nowMs?: number;
}): Promise<boolean> {
  let key: string | undefined;
  try {
    if (!p.sessionId) return false;
    const proc = getRequestProcess();
    const runner = requestRunner();
    if (!proc || !runner) return false;
    key = `${p.sessionId}\u0000${runner.clientKey}\u0000${proc.key}${p.state ? `\u0000${p.state}` : ""}`;
    const nowMs = p.nowMs ?? Date.now();
    const last = lastWriteStamp.get(key);
    if (
      last !== undefined &&
      nowMs - last < RUNNER_STAMP_INTERVAL_SECONDS * 1000
    )
      return false;
    rememberWriteStamp(key, nowMs);
    const [owned] = await (p.database ?? db)
      .select({ id: focusSessions.id })
      .from(focusSessions)
      .where(
        and(
          eq(focusSessions.id, p.sessionId),
          eq(focusSessions.userId, p.ownerId)
        )
      )
      .limit(1);
    if (!owned) {
      logger.info(
        { sessionId: p.sessionId, personId: p.ownerId },
        "the session is not the key's person's: no runner recorded"
      );
      return false;
    }
    return await stampSessionRunner({
      sessionId: p.sessionId,
      ownerId: p.ownerId,
      agentUserId: p.agentUserId ?? null,
      // An ended run claims nothing: it is no longer working the session.
      claim: p.state !== "ended",
      ...(p.leaveEnd ? { leaveEnd: true } : {}),
    });
  } catch (err) {
    // Called with `void` by the gate: it must never reject. The failed stamp
    // is not remembered, so the next write tries again; every OTHER
    // throttle stands.
    if (key !== undefined) lastWriteStamp.delete(key);
    logger.warn(
      { err, sessionId: p.sessionId },
      "writing runner stamp failed (non-fatal)"
    );
    return false;
  }
}

/** Write stamps remembered per pod process (oldest dropped first). */
const WRITE_STAMP_MAX = 5_000;
/** session + client key + process → when this pod process last stamped it. */
const lastWriteStamp = new Map<string, number>();

function rememberWriteStamp(key: string, at: number): void {
  lastWriteStamp.delete(key);
  lastWriteStamp.set(key, at);
  if (lastWriteStamp.size > WRITE_STAMP_MAX) {
    const oldest = lastWriteStamp.keys().next().value;
    if (oldest !== undefined) lastWriteStamp.delete(oldest);
  }
}

/**
 * Record what THIS request's runner says it is doing (0384) on its process's
 * LIVE rows — every session whose wait it holds — when the state differs and
 * the report is newer. Both key-auth doors call it on every request, off the
 * request path; a request that names no state, or no conversation, costs no
 * query. Returns how many rows moved. Never throws.
 *
 * A worker's run (0497) adds three things, each its own write:
 *   - it NAMES its session (`X-Synap-Session`): the row is created or
 *     refreshed through {@link stampSessionRunner}, so a run that only reads
 *     and posts has one — when the session is the key's person's
 *     (`personId`); another person's session is refused, logged, never
 *     thrown;
 *   - `ended` is recorded on the process's rows even past the live window: a
 *     run that went quiet for minutes still records its end, with the exit
 *     code and the verdict when it says them; on EVERY row of that process
 *     on the calling key (its claim's row included, 0510); a subagent's end
 *     moves its own rows only, its lead's process goes on;
 *   - a worker's poll naming its live runs (`X-Synap-Running`) keeps their
 *     rows live ({@link bumpRunningRunners}).
 */
export async function reportRunnerState(
  opts: {
    /** The person the calling key acts for (the door's data floor). */
    personId?: string | null;
    /** The agent acting through the key, when an agent key calls. */
    agentUserId?: string | null;
    database?: typeof db;
    nowMs?: number;
  } = {}
): Promise<number> {
  let debounceKey: string | undefined;
  try {
    const run = getRequestRunReport();
    const nowMs = opts.nowMs ?? Date.now();
    if (run?.running) {
      await bumpRunningRunners({
        running: run.running,
        database: opts.database,
        nowMs,
      });
    }
    const report = getRequestRunnerState();
    const runner = requestRunner();
    if (!report || !runner) return 0;
    const { clientKey } = runner;
    const processKey = getRequestProcess()?.key ?? "";
    const ended = report.state === "ended";
    const endSaid = !!(run?.exitCode || run?.verdict);
    // A run's end that says how it ended, on a session the key's person
    // owns: written, with its fact, in ONE transaction below.
    const runEnd =
      ended && endSaid && run?.sessionId && opts.personId
        ? { sessionId: run.sessionId, personId: opts.personId, run }
        : null;
    if (run?.sessionId && processKey && opts.personId) {
      // The run's own row, created when it has none yet: a run that died
      // before its first call is recorded by its end report. Its end is the
      // transaction's to write, never this stamp's.
      await stampWritingRunner({
        sessionId: run.sessionId,
        ownerId: opts.personId,
        agentUserId: opts.agentUserId ?? null,
        state: report.state,
        ...(runEnd ? { leaveEnd: true } : {}),
        database: opts.database,
        nowMs,
      });
      // The run's epoch, for a CLI that did not claim it (0510): its first
      // call naming the session is its claim.
      await lazyClaimRun({
        sessionId: run.sessionId,
        apiKeyId: runner.parsed.apiKeyId,
        processKey,
        database: opts.database,
      });
    }
    // The debounce: a runner repeats its state on EVERY call; the same word
    // from the same process inside the window costs no query. An end that
    // names its exit or verdict is never skipped.
    debounceKey = `${clientKey}\u0000${processKey}`;
    const last = lastReported.get(debounceKey);
    if (
      !endSaid &&
      last &&
      last.state === report.state &&
      nowMs - last.at < RUNNER_REPORT_DEBOUNCE_MS
    ) {
      return 0;
    }
    rememberReport(debounceKey, report.state, nowMs);
    const database = opts.database ?? db;
    const writeState = (executor: RunnerExecutor) =>
      executor
        .update(sessionRunners)
        .set({
          state: report.state,
          stateSince: drizzleSql`CASE WHEN ${sessionRunners.state} IS DISTINCT FROM ${report.state}::text THEN ${report.reportedAt.toISOString()}::timestamptz ELSE ${sessionRunners.stateSince} END`,
          stateReportedAt: report.reportedAt,
          ...(ended && run?.exitCode ? { exitCode: run.exitCode } : {}),
          // A replaced run (fenced: stopped, taken over) keeps the end its
          // replacement wrote: its own late verdict and reason never land on
          // the row the session may still read as its newest.
          ...(ended && run?.verdict
            ? {
                verdict: drizzleSql`CASE WHEN ${sessionRunners.fencedAt} IS NULL THEN ${run.verdict}::text ELSE ${sessionRunners.verdict} END`,
                verdictReason: drizzleSql`CASE WHEN ${sessionRunners.fencedAt} IS NULL THEN ${runEndReason(run)}::text ELSE ${sessionRunners.verdictReason} END`,
              }
            : {}),
          // Why it cannot run (0557): only a held code its end names, never
          // over a replaced run's row; an end naming none keeps the row's.
          ...(ended && runReasonCode(run)
            ? {
                reasonCode: drizzleSql`CASE WHEN ${sessionRunners.fencedAt} IS NULL THEN ${runReasonCode(run)}::text ELSE ${sessionRunners.reasonCode} END`,
              }
            : {}),
          // Which program launched it, when this call says (0497).
          ...(run?.launchedBy ? { launchedBy: run.launchedBy } : {}),
        })
        .where(
          and(
            // An END that names its process ends EVERY row of that run on this
            // key (0510): its claim's row (`key:<id>`, written before the run
            // had a conversation) is the same run, and left live it would hold
            // the session (RUN_HELD) for the next claim, a resume right after.
            // Never a subagent's: it shares its lead's process, which goes on.
            ended && processKey && !isSubagentHarness(runner.parsed.harness)
              ? or(
                  eq(sessionRunners.clientKey, clientKey),
                  eq(sessionRunners.apiKeyId, runner.parsed.apiKeyId)
                )
              : eq(sessionRunners.clientKey, clientKey),
            eq(sessionRunners.processKey, processKey),
            // A live row moves (THE runner rule); an END is recorded however
            // long the run was quiet (0497): its row left the window, its end
            // is still news.
            ended ? undefined : runnerLiveSql(),
            ended && endSaid
              ? drizzleSql`(${sessionRunners.state} IS DISTINCT FROM ${report.state}::text OR ${sessionRunners.exitCode} IS DISTINCT FROM ${run?.exitCode ?? null}::text OR ${sessionRunners.verdict} IS DISTINCT FROM ${run?.verdict ?? null}::text${run?.verdict ? drizzleSql` OR ${sessionRunners.verdictReason} IS DISTINCT FROM ${runEndReason(run)}::text` : drizzleSql``})`
              : drizzleSql`${sessionRunners.state} IS DISTINCT FROM ${report.state}`,
            or(
              isNull(sessionRunners.stateReportedAt),
              lt(sessionRunners.stateReportedAt, report.reportedAt)
            )
          )
        )
        .returning({ sessionId: sessionRunners.sessionId });
    // The end and its fact commit together, or neither does. A replaced
    // run's end (0510) is telemetry only: its late verdict never lands on its
    // row, so it owes no fact either.
    const owesEnd =
      runEnd && !(await readRequestRunFence(opts.database)) ? runEnd : null;
    const owed: OwedEvent[] = [];
    const moved = owesEnd
      ? await database.transaction(async (tx) => {
          const rows = await writeState(tx);
          const agentUserId = opts.agentUserId ?? null;
          const end = await oweRunEnded(tx, {
            ...owesEnd,
            agentUserId,
            clientKey,
            processKey,
            at: report.reportedAt,
          });
          if (!end) return rows;
          owed.push(end);
          // A repeated end report says nothing new about the blocks either.
          if (!end.duplicate) {
            owed.push(
              ...(await settleRunBlocks(tx, {
                sessionId: owesEnd.sessionId,
                agentUserId,
                run: owesEnd.run,
                at: report.reportedAt,
              }))
            );
          }
          return rows;
        })
      : await writeState(database);
    if (owed.length > 0) await dispatchOwed(owed);
    // A run that ended `done` proves its template's wake and run on this pod;
    // the stamp reads the ledger row, so it holds only for an owned session.
    if (ended && run?.verdict === "done") {
      await stampTemplateTriedOnRunEnd({
        personId: opts.personId,
        agentUserId: opts.agentUserId,
        clientKey,
        processKey,
      });
    }
    return moved.length;
  } catch (err) {
    // Called with `void` by the doors: it must never reject. The failed write
    // must not be debounced: the next call tries again. Only ITS key is
    // forgotten; every other process's debounce and write throttle stand.
    if (debounceKey !== undefined) lastReported.delete(debounceKey);
    logger.warn({ err }, "runner state report failed (non-fatal)");
    return 0;
  }
}

/**
 * The HEARTBEAT (0497): a worker's poll names each live run's process
 * (`X-Synap-Running`); their rows ON THE CALLING KEY move `last_seen_at` to
 * now, at most once a minute per row (in SQL), never an ended or a replaced
 * (fenced, 0510) one. A key can
 * only keep its own runs live. Returns how many rows moved. Never throws.
 */
export async function bumpRunningRunners(p: {
  running: readonly string[];
  database?: typeof db;
  nowMs?: number;
}): Promise<number> {
  try {
    const apiKeyId = getRequestApiKeyId();
    if (!apiKeyId || p.running.length === 0) return 0;
    const nowMs = p.nowMs ?? Date.now();
    const key = `${apiKeyId}\u0000${[...p.running].sort().join(",")}`;
    const last = lastHeartbeat.get(key);
    if (
      last !== undefined &&
      nowMs - last < RUNNER_STAMP_INTERVAL_SECONDS * 1000
    )
      return 0;
    lastHeartbeat.set(key, nowMs);
    if (lastHeartbeat.size > WRITE_STAMP_MAX) {
      const oldest = lastHeartbeat.keys().next().value;
      if (oldest !== undefined) lastHeartbeat.delete(oldest);
    }
    const moved = await (p.database ?? db)
      .update(sessionRunners)
      .set({ lastSeenAt: drizzleSql`now()` })
      .where(
        and(
          eq(sessionRunners.apiKeyId, apiKeyId),
          inArray(sessionRunners.processKey, [...p.running]),
          drizzleSql`${sessionRunners.state} IS DISTINCT FROM 'ended'`,
          // A replaced run stays replaced (0510): a woken laptop's poll must
          // not make it live again.
          isNull(sessionRunners.fencedAt),
          drizzleSql`${sessionRunners.lastSeenAt} < now() - make_interval(secs => ${RUNNER_STAMP_INTERVAL_SECONDS})`
        )
      )
      .returning({ sessionId: sessionRunners.sessionId });
    return moved.length;
  } catch (err) {
    lastHeartbeat.clear();
    logger.warn({ err }, "runner heartbeat failed (non-fatal)");
    return 0;
  }
}

/** key + its live processes → when this pod process last bumped them. */
const lastHeartbeat = new Map<string, number>();

/**
 * How long one process's repeated report of the SAME state is skipped
 * ({@link reportRunnerState}). A missed move is caught within this window, or
 * at once by the wait's own stamp; a CHANGED state is never debounced.
 */
export const RUNNER_REPORT_DEBOUNCE_MS = 30_000;
/** Debounce entries kept per pod process (oldest dropped first). */
const RUNNER_REPORT_DEBOUNCE_MAX = 5_000;

/** client key + process → the last state reported and when (this pod process only). */
const lastReported = new Map<string, { state: RunnerState; at: number }>();

function rememberReport(key: string, state: RunnerState, at: number): void {
  lastReported.delete(key);
  lastReported.set(key, { state, at });
  if (lastReported.size > RUNNER_REPORT_DEBOUNCE_MAX) {
    const oldest = lastReported.keys().next().value;
    if (oldest !== undefined) lastReported.delete(oldest);
  }
}

/**
 * Test seam: forget what this pod process remembers of its runners (the
 * debounced reports, the heartbeats and the write stamps).
 */
export function resetRunnerReportDebounce(): void {
  lastReported.clear();
  lastHeartbeat.clear();
  lastWriteStamp.clear();
}

/** One other live copy of the same conversation (0373). */
export interface TwinCopy {
  /** The copy's `X-Synap-Process` value — what a client compares to its own. */
  processId: string;
  host: string | null;
  startedAt: string | null;
  lastSeenAt: string;
}

export interface SessionRunner {
  harness: string;
  conversationId: string;
  cwd: string | null;
  agentUserId: string | null;
  /** The computer hosting the agent (`users.id` of a `machine` agent user). */
  machineUserId: string | null;
  /**
   * Where it runs, as a person reads it: its computer's name, else the host
   * its process named (`computerOf`, the run fence's one reading); null =
   * unknown. Absent on a row not built by the loader.
   */
  computer?: string | null;
  /** The OS process holding the wait (`<host>:<pid>:<startedAtMs>`); '' when its client named none. */
  processId: string;
  /** That process's host and start time, as it named itself. */
  processHost: string | null;
  processStartedAt: string | null;
  /**
   * The OTHER live copies of this conversation on this session (never this
   * row); empty when there is no twin. Only rows that named a process count.
   */
  twin: TwinCopy[];
  /**
   * What it says it is doing (0384). `ended` when it said so, or when it left
   * the live window; `null` while live = its client names no state (unknown).
   */
  state: RunnerState | null;
  /** When it entered that state (for a runner gone quiet: when it was last seen). */
  stateSince: string | null;
  /** The model it says it runs on (0389); null = its client names none (unknown). */
  model: string | null;
  /** The provider serving that model (0389); null = unknown, never "anthropic". */
  provider: ModelProviderSlug | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /** Stamped within `RUNNER_LIVE_WINDOW_SECONDS` of `now`, and not `ended`. */
  live: boolean;
  /**
   * How the run ended, as its last call said (0497, `X-Synap-Run-Exit` /
   * `X-Synap-Run-Verdict`): the exit code (text, so a signal name fits) and
   * the verdict (`RUN_VERDICTS`). `null` = it said none; absent on a row not
   * built by the loader.
   */
  exitCode?: string | null;
  verdict?: string | null;
  /**
   * Why, with the verdict (0537, `X-Synap-Run-Reason`): the run's one-line
   * reason, at most 300 characters. `null` = it said none, or no verdict;
   * absent on a row not built by the loader.
   */
  verdictReason?: string | null;
  /**
   * Why the run cannot run (0557): a HELD code of the one cannot-run
   * vocabulary (`CANNOT_RUN_REASONS`), from its end report or the pod's
   * refusal of its GitHub pass. `null` = none known; absent on a row not
   * built by the loader.
   */
  reasonCode?: string | null;
  /**
   * Which run of the session this is (0510, the run fence): 1, 2, ... in
   * claim order; `null` = not a worker's run. Absent on a row not built by
   * the loader.
   */
  epoch?: number | null;
  /**
   * The run was REPLACED (0510): when, by what (`fenced_by`: the newer run's
   * process key, `handoff` or `closed`) and the epoch of the run that took
   * over (`null` = not a newer run, or not among the rows read). Absent = it
   * was not replaced. A fenced runner reads `ended` and not live.
   */
  fenced?: { at: string; by: string; epoch: number | null };
  /** The reopen door (`claude --resume …`), or null for a harness we cannot reopen. */
  conversation: AgentConversationRef | null;
}

/** One conversation a person's agents are running now, with the sessions it works. */
export interface LiveRunner extends SessionRunner {
  sessions: Array<{ id: string; title: string | null }>;
}

/** How long after its last write an agent with no runner is still shown. */
export const SEEN_WRITING_WINDOW_SECONDS = 300;

/**
 * An agent SEEN writing to a person's sessions, with no runner: it has a
 * program and a computer, no conversation, no state and nothing to reopen. It
 * is not a run, and says nothing about taking work.
 */
export interface SeenWriting {
  agentUserId: string;
  /** The agent's type, as a harness slug; null = it states none. */
  harness: string | null;
  computer: string | null;
  machineUserId: string;
  lastSeenAt: string;
  sessions: Array<{ id: string; title: string | null }>;
}

/**
 * The agents on a computer that wrote to the person's sessions in the last
 * {@link SEEN_WRITING_WINDOW_SECONDS}, DERIVED from the write receipts: the
 * gate files a `proposals` row (applied or waiting) for an agent's write, with
 * its session. Nothing is stored for this, so no reader of `session_runners`
 * has to tell it apart from a run.
 *
 * An agent with no computer (a hosted chat app) is left out: it is not running
 * anywhere. `without` = the agents already listed by a live runner.
 *
 * Cost: the newest end of `idx_proposals_created_at_id` (0288), so the pod's
 * writes of the window, whatever its history or the person's session count.
 * A failed read THROWS.
 */
export async function loadSeenWriting(
  userId: string,
  opts: { now?: Date; database?: typeof db; without?: Set<string> } = {}
): Promise<SeenWriting[]> {
  const since = new Date(
    (opts.now ?? new Date()).getTime() - SEEN_WRITING_WINDOW_SECONDS * 1000
  );
  const agent = alias(users, "seen_agent");
  const machine = alias(users, "seen_machine");
  const lastWrite = drizzleSql<string>`max(${proposals.createdAt})`;
  const rows = await (opts.database ?? db)
    .select({
      agentUserId: agent.id,
      harness: agent.agentType,
      machineUserId: agent.hostUserId,
      computer: machine.name,
      sessionId: focusSessions.id,
      title: focusSessions.title,
      lastWrite,
    })
    .from(proposals)
    .innerJoin(
      focusSessions,
      and(
        eq(focusSessions.id, proposals.sessionId),
        eq(focusSessions.userId, userId)
      )
    )
    .innerJoin(agent, eq(agent.id, proposals.agentUserId))
    .leftJoin(machine, eq(machine.id, agent.hostUserId))
    .where(
      and(
        gt(proposals.createdAt, since),
        isNotNull(agent.hostUserId),
        personalRequestVisibleWhere(userId)
      )
    )
    .groupBy(agent.id, machine.name, focusSessions.id)
    .orderBy(desc(lastWrite));
  const out = new Map<string, SeenWriting>();
  // Newest first: an agent's first row is its last write.
  for (const r of rows) {
    if (opts.without?.has(r.agentUserId)) continue;
    const seen = out.get(r.agentUserId) ?? {
      agentUserId: r.agentUserId,
      harness: r.harness,
      computer: r.computer,
      machineUserId: r.machineUserId!,
      lastSeenAt: new Date(r.lastWrite).toISOString(),
      sessions: [],
    };
    seen.sessions.push({ id: r.sessionId, title: r.title });
    out.set(r.agentUserId, seen);
  }
  return [...out.values()];
}

/**
 * Everything of a person's that is running NOW, across their sessions, most
 * recently seen first: one row per conversation and process (a conversation
 * that works two sessions has two rows in the ledger, one here). The same
 * projection as a session's runners ({@link loadSessionRunnersFor}), over the
 * sessions the person OWNS.
 *
 * NOT every conversation open on a computer: a runner exists only for one that
 * touched a session, and leaves after `RUNNER_LIVE_WINDOW_SECONDS` of silence.
 * A failed read THROWS.
 */
export async function loadLiveRunners(
  userId: string,
  opts: {
    now?: Date;
    database?: typeof db;
    templates?: readonly InstalledAgentTemplate[];
  } = {}
): Promise<LiveRunner[]> {
  const now = opts.now ?? new Date();
  const database = opts.database ?? db;
  const held = await database
    .selectDistinct({ id: focusSessions.id, title: focusSessions.title })
    .from(sessionRunners)
    .innerJoin(focusSessions, eq(focusSessions.id, sessionRunners.sessionId))
    .where(
      and(
        eq(sessionRunners.userId, userId),
        eq(focusSessions.userId, userId),
        runnerLiveSql("session_runners", { now })
      )
    );
  const bySession = await loadSessionRunnersFor(
    held.map((s) => s.id),
    { ...opts, now, limit: 100 }
  );
  const out = new Map<string, LiveRunner>();
  for (const session of held) {
    for (const r of bySession.get(session.id) ?? []) {
      if (!r.live) continue;
      // A run with no conversation id yet is told apart by its agent.
      const key = JSON.stringify([
        r.harness,
        r.conversationId || r.agentUserId,
        r.processId,
      ]);
      const seen = out.get(key);
      // The row seen last says what it is doing now.
      const latest = seen && seen.lastSeenAt >= r.lastSeenAt ? seen : r;
      out.set(key, {
        ...latest,
        sessions: [...(seen?.sessions ?? []), session],
      });
    }
  }
  return [...out.values()].sort((a, b) =>
    b.lastSeenAt.localeCompare(a.lastSeenAt)
  );
}

/**
 * The runners attached to a session, most recently seen first. Keyed by
 * session id only — the caller has read the session through its own floor. A
 * failed read THROWS (an empty list would read as "nobody is attached").
 * One session of {@link loadSessionRunnersFor}: the packet, the holder and the
 * list rows read runners through the same loader.
 */
export async function loadSessionRunners(
  sessionId: string,
  opts: { now?: Date; limit?: number; database?: typeof db } = {}
): Promise<SessionRunner[]> {
  return (await loadSessionRunnersFor([sessionId], opts)).get(sessionId) ?? [];
}

/**
 * The runners of MANY sessions in ONE query: each session's most recently
 * seen first, at most `limit` per session (default 20, at most 100). Every
 * asked id is in the map (an empty list = no runner ever attached). Keyed by
 * session ids the caller read through its own floor. THROWS on a failed read.
 */
export async function loadSessionRunnersFor(
  sessionIds: readonly string[],
  opts: {
    now?: Date;
    limit?: number;
    database?: typeof db;
    /** The installed templates, when the caller already read them (one read per request). */
    templates?: readonly InstalledAgentTemplate[];
  } = {}
): Promise<Map<string, SessionRunner[]>> {
  const ids = [...new Set(sessionIds)];
  const out = new Map<string, SessionRunner[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return out;
  const now = opts.now ?? new Date();
  const limit = Math.max(1, Math.min(opts.limit ?? 20, 100));
  const database = opts.database ?? db;
  // Each session's newest `limit` rows (rows are never deleted: a session's
  // old processes stay, so the cap is per session, in SQL).
  const ranked = database
    .select({
      sessionId: sessionRunners.sessionId,
      clientKey: sessionRunners.clientKey,
      apiKeyId: sessionRunners.apiKeyId,
      harness: sessionRunners.harness,
      conversationId: sessionRunners.conversationId,
      cwd: sessionRunners.cwd,
      agentUserId: sessionRunners.agentUserId,
      machineUserId: sessionRunners.machineUserId,
      machineName: users.name,
      machineMeta: users.agentMetadata,
      processKey: sessionRunners.processKey,
      processHost: sessionRunners.processHost,
      processStartedAt: sessionRunners.processStartedAt,
      state: sessionRunners.state,
      stateSince: sessionRunners.stateSince,
      model: sessionRunners.model,
      provider: sessionRunners.provider,
      firstSeenAt: sessionRunners.firstSeenAt,
      lastSeenAt: sessionRunners.lastSeenAt,
      exitCode: sessionRunners.exitCode,
      verdict: sessionRunners.verdict,
      verdictReason: sessionRunners.verdictReason,
      reasonCode: sessionRunners.reasonCode,
      runEpoch: sessionRunners.runEpoch,
      fencedAt: sessionRunners.fencedAt,
      fencedBy: sessionRunners.fencedBy,
      live: runnerLiveSql("session_runners", { now }).as("runner_live"),
      rank: drizzleSql<number>`row_number() OVER (PARTITION BY ${sessionRunners.sessionId} ORDER BY ${sessionRunners.lastSeenAt} DESC)`.as(
        "runner_rank"
      ),
    })
    .from(sessionRunners)
    // Its computer's name, in the same read (`computerOf`).
    .leftJoin(users, eq(users.id, sessionRunners.machineUserId))
    .where(inArray(sessionRunners.sessionId, ids))
    .as("ranked_runners");
  const rows = await database
    .select()
    .from(ranked)
    .where(lte(ranked.rank, limit))
    .orderBy(ranked.sessionId, desc(ranked.lastSeenAt));
  // The reopen door is the installed template's, else the floor's: read only
  // when there is a runner to draw one for (most sessions have none).
  const templates =
    rows.length === 0
      ? []
      : (opts.templates ?? (await loadInstalledAgentTemplates(database)));
  const bySession = new Map<string, SessionRunner[]>();
  // The key each row came in on, for the twin read only (never served).
  const keyOf = new Map<SessionRunner, string | null>();
  // A run's epoch by its process, per session: who took over a fenced run.
  const epochOf = new Map<string, number>();
  // A run's processes that also have a row naming its conversation, per session.
  const named = new Set<string>();
  for (const r of rows) {
    if (r.runEpoch != null && r.processKey)
      epochOf.set(`${r.sessionId}\u0000${r.processKey}`, Number(r.runEpoch));
    if (r.processKey && (r.harness !== "" || r.conversationId !== ""))
      named.add(`${r.sessionId}\u0000${r.processKey}`);
  }
  for (const r of rows) {
    // A claim's row (0510: written before the run had a conversation) is the
    // same run as its conversation's row: one runner, never two.
    if (
      r.harness === "" &&
      r.conversationId === "" &&
      named.has(`${r.sessionId}\u0000${r.processKey}`)
    )
      continue;
    const lastSeenAt = asDate(r.lastSeenAt);
    const said = parseStoredState(r.state);
    const live = r.live === true;
    const stateSince = r.stateSince ? asDate(r.stateSince) : null;
    const processStartedAt = r.processStartedAt
      ? asDate(r.processStartedAt)
      : null;
    const list = bySession.get(r.sessionId) ?? [];
    const runner: SessionRunner = {
      harness: r.harness,
      conversationId: r.conversationId,
      cwd: r.cwd,
      agentUserId: r.agentUserId,
      machineUserId: r.machineUserId,
      computer: computerOf(r),
      processId: r.processKey,
      processHost: r.processHost,
      processStartedAt: processStartedAt?.toISOString() ?? null,
      twin: [],
      state: live ? said : "ended",
      stateSince:
        live || said === "ended"
          ? (stateSince?.toISOString() ?? null)
          : lastSeenAt.toISOString(),
      model: r.model,
      // Read through the one rule: a slug dropped since reads `other`.
      provider: parseModelProvider(r.provider) ?? null,
      firstSeenAt: asDate(r.firstSeenAt).toISOString(),
      lastSeenAt: lastSeenAt.toISOString(),
      live,
      exitCode: r.exitCode ?? null,
      verdict: r.verdict ?? null,
      verdictReason: r.verdictReason ?? null,
      reasonCode: r.reasonCode ?? null,
      epoch: r.runEpoch == null ? null : Number(r.runEpoch),
      ...(r.fencedAt
        ? {
            fenced: {
              at: asDate(r.fencedAt).toISOString(),
              by: r.fencedBy ?? "closed",
              epoch:
                epochOf.get(`${r.sessionId}\u0000${r.fencedBy ?? ""}`) ?? null,
            },
          }
        : {}),
      conversation: resolveAgentConversation(
        { clientKey: r.clientKey, conversationCwd: r.cwd },
        templates
      ),
    };
    keyOf.set(runner, r.apiKeyId ?? null);
    list.push(runner);
    bySession.set(r.sessionId, list);
  }
  for (const [sessionId, list] of bySession) {
    out.set(
      sessionId,
      markTwins(list, (r) => keyOf.get(r) ?? null)
    );
  }
  return out;
}

/** A timestamp column read through a subquery: a Date, or the driver's string. */
function asDate(v: Date | string): Date {
  return v instanceof Date ? v : new Date(v);
}

/** A stored state the pod knows, else null (a row from before 0384, or a word dropped since). */
function parseStoredState(raw: string | null): RunnerState | null {
  return RUNNER_STATES.find((s) => s === raw) ?? null;
}

/** What a session's runners say, folded: the most urgent word among the LIVE ones. */
export interface RunnerStateFold {
  /**
   * The most urgent word in the one order (`RUNNER_STATE_ORDER`):
   * `needs_permission` over `needs_answer` over `busy` over `idle`;
   * null = no live runner named a state.
   */
  state: LiveRunnerState | null;
  /** When the longest-standing runner in that state entered it. */
  since: string | null;
}

/**
 * THE session-level runner word: a person waiting at the terminal (a
 * permission dialog, then a question) outranks an agent at work, which
 * outranks one at rest — the one order, `RUNNER_STATE_ORDER`. Only live
 * runners count (an ended one says nothing about now). Pure.
 */
export function foldRunnerState(
  runners: ReadonlyArray<Pick<SessionRunner, "live" | "state" | "stateSince">>
): RunnerStateFold {
  for (const state of RUNNER_STATE_ORDER) {
    const inState = runners.filter((r) => r.live && r.state === state);
    if (inState.length === 0) continue;
    const since = inState
      .map((r) => r.stateSince)
      .filter((s): s is string => s !== null)
      .sort()[0];
    return { state, since: since ?? null };
  }
  return { state: null, since: null };
}

/**
 * Mark a twin: two LIVE runners of one conversation (same harness and id, case
 * folded) whose processes differ. A worker's run that named no conversation
 * (0497: harness and id `''`) is one only with another run on the SAME key
 * (`apiKeyOf`): two keys' runs share no conversation. A runner with no
 * process (`processId ''`: a legacy client, or a row from before 0373) never
 * counts — it cannot be told apart from the copy that sent the header. A
 * stale copy is history, not a twin. Pure; the rows come back with `twin`
 * filled.
 */
export function markTwins(
  runners: SessionRunner[],
  apiKeyOf: (r: SessionRunner) => string | null = () => null
): SessionRunner[] {
  const twinKey = (r: SessionRunner): string | null => {
    if (!r.live || r.processId === "") return null;
    if (r.harness !== "" || r.conversationId !== "")
      return `${r.harness}:${r.conversationId.toLowerCase()}`;
    const key = apiKeyOf(r);
    return key ? `key:${key.toLowerCase()}` : null;
  };
  const groups = new Map<string, SessionRunner[]>();
  for (const r of runners) {
    const k = twinKey(r);
    if (k !== null) groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return runners.map((r) => {
    const k = twinKey(r);
    if (k === null) return r;
    const group = groups.get(k) ?? [];
    const others = group.filter((o) => o.processId !== r.processId);
    return others.length === 0
      ? r
      : {
          ...r,
          twin: others.map((o) => ({
            processId: o.processId,
            host: o.processHost,
            startedAt: o.processStartedAt,
            lastSeenAt: o.lastSeenAt,
          })),
        };
  });
}

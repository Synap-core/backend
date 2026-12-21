/**
 * Session Runners Schema (0342)
 *
 * WHO IS ATTACHED to a session right now: one row per (session, client
 * conversation) that held the session's change-feed wait
 * (`synap_wait_for_answer` / Hub `GET /focus-sessions/:id/answers/wait`)
 * while naming its own conversation (`X-Synap-Conversation:
 * <harness>:<id>`, e.g. a Claude Code session bound by synap-bridge).
 *
 * TELEMETRY, like `api_keys.last_used_at`: stamped server-side by the wait
 * itself (`services/focus-sessions/session-runners.ts`), at most once a
 * minute per row, never through governance — it records that a client was
 * listening, it changes nothing a person owns.
 *
 * Kept OFF the `focus_sessions` row on purpose: 0277's row trigger NOTIFYs
 * the session channel on every write there, which would wake the very wait
 * that stamped it — a loop.
 *
 * Since 0384 a row also carries what the runner SAYS it is doing (`state`:
 * busy / idle / needs_permission / needs_answer / ended), reported by any harness adapter on
 * any key-auth call (`X-Synap-Runner-State`).
 *
 * Since 0389 it also carries the model and provider the runner says it runs
 * on (`X-Synap-Model` / `X-Synap-Model-Provider`): facts, not identity.
 *
 * Since 0497 it also records how a worker's run ENDED: its exit code
 * (`X-Synap-Run-Exit`, text so a signal name fits), its verdict
 * (`X-Synap-Run-Verdict`: done / blocked / failed) and which program launched
 * it (`launched_by`, from `X-Synap-Runner`: worker / waker / bridge).
 *
 * Since 0510 a worker's run carries the RUN FENCE: which run of the session it
 * is (`run_epoch`, from its claim) and whether it was replaced (`fenced_at`,
 * `fenced_by`; since 0538 also who: `fenced_by_user_id`, `fenced_by_agent_id`).
 * A fenced run is never live and its writes are refused
 * (`services/focus-sessions/run-fence.ts`).
 *
 * Read floor = the session's (`sessionRunnerReadableWhere`,
 * `access/registry.ts`). `user_id` is the session owner, copied as the
 * visibility floor like `session_evaluations.user_id`.
 */

import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";
import { focusSessions } from "./focus-sessions.js";

export const sessionRunners = pgTable(
  "session_runners",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => focusSessions.id, { onDelete: "cascade" }),
    /**
     * The calling client: `key:<apiKeyId>|conv:<conversation>` — the same
     * value sessions stamp as `metadata.clientKey`, so
     * `resolveAgentConversation({ clientKey, conversationCwd: cwd })` reads a
     * runner row exactly as it reads a session.
     */
    clientKey: text("client_key").notNull(),
    /** The session owner — the visibility floor, copied from the session. */
    userId: text("user_id").notNull(),
    /** The agent user acting through the key; NULL for a person's key. */
    agentUserId: text("agent_user_id"),
    /** The key half of `client_key` (no FK: keys are revocable, this is history). */
    apiKeyId: uuid("api_key_id"),
    /** The conversation's harness — the prefix of its id (`claude-code`). */
    harness: text("harness").notNull(),
    /** The harness's own conversation id (Claude Code: the session UUID). */
    conversationId: text("conversation_id").notNull(),
    /** Where the conversation runs, when its client said so. Display only. */
    cwd: text("cwd"),
    /**
     * The computer hosting the agent (`users.id` of the `machine` agent user —
     * MACHINE-IDENTITY-PLAN), when the agent has a host. NULL otherwise.
     */
    machineUserId: text("machine_user_id"),
    /**
     * The OS process holding the wait: `<host>:<pid>:<startedAtMs>`
     * (`X-Synap-Process`, 0373), '' for a client that names none. Part of the
     * key: two live copies of one conversation are two rows. Kept out of
     * `client_key`, which a session also stamps and a resume reads.
     */
    processKey: text("process_key").notNull().default(""),
    /** The computer that process runs on, as it named itself. Display only. */
    processHost: text("process_host"),
    /** When that process started. Display only. */
    processStartedAt: timestamp("process_started_at", {
      mode: "date",
      withTimezone: true,
    }),
    /**
     * What the runner last said it is doing (0384): `busy`, `idle`,
     * `needs_permission`, `needs_answer` or `ended` (`RUNNER_STATES`,
     * `X-Synap-Runner-State`). Text, so a new word needs no migration.
     * NULL for a client that names none.
     */
    state: text("state"),
    /** When the runner entered {@link state}. */
    stateSince: timestamp("state_since", { mode: "date", withTimezone: true }),
    /**
     * When the pod heard the newest state report — the order key: an older
     * report (a long wait's re-stamp) never overwrites a newer one.
     */
    stateReportedAt: timestamp("state_reported_at", {
      mode: "date",
      withTimezone: true,
    }),
    /**
     * The model the runner says it runs on (0389, `X-Synap-Model`), as its
     * client names it. NULL = its client names none (unknown). Claimed, not
     * attested; never part of the agent's identity (decision 5e7c77dc).
     */
    model: text("model"),
    /**
     * The provider serving that model (0389, `X-Synap-Model-Provider`): a slug
     * of `MODEL_PROVIDERS` (`@synap-core/types/agents`), `other` for an
     * unlisted one. NULL = unknown, never "anthropic". Never a URL.
     */
    provider: text("provider"),
    /**
     * How the run's process ended (0497, `X-Synap-Run-Exit`): an integer exit
     * code or a signal name (`SIGTERM`). NULL = not ended, or none said.
     */
    exitCode: text("exit_code"),
    /** The run's verdict at its end (0497, `RUN_VERDICTS`); NULL = none said. */
    verdict: text("verdict"),
    /**
     * Why, with the verdict (0537, `X-Synap-Run-Reason`): the run's one-line
     * reason, decoded, at most 300 characters. NULL = none said, or no verdict.
     */
    verdictReason: text("verdict_reason"),
    /**
     * Why the run CANNOT run (0557): a HELD code of the one cannot-run
     * vocabulary (`CANNOT_RUN_REASONS`), from its end report's reason
     * (`"<CODE>: <message>"`) or written by the pod when it refuses the run
     * its GitHub pass. Never a transient code. NULL = no held reason known.
     */
    reasonCode: text("reason_code"),
    /** The program that launched it (0497, `RUN_LAUNCHERS`); NULL = unknown. */
    launchedBy: text("launched_by"),
    /**
     * Which run of the session this is (0510): 1, 2, ... in claim order (the
     * worker's claim, else its run's first call naming the session). NULL =
     * not a worker's run (the bridge, an interactive conversation): never
     * fenced. Every row of one process on one session carries the same epoch.
     */
    runEpoch: integer("run_epoch"),
    /** When the run was replaced (0510); NULL = it still holds the session. */
    fencedAt: timestamp("fenced_at", { mode: "date", withTimezone: true }),
    /**
     * What replaced it (0510): the newer run's process key, or a cause
     * (`RUN_FENCE_CAUSES`): `handoff` (its agent was taken off the session),
     * `closed` (the session ended), `stop` (a person stopped it), `takeover`
     * (a person took the session over), `reassign` (the session was handed
     * to another agent in the same act).
     */
    fencedBy: text("fenced_by"),
    /**
     * Who fenced it (0538): the person the act was for (who acted, or who
     * approved the agent's proposal). NULL = before 0538, or a newer run's
     * claim.
     */
    fencedByUserId: text("fenced_by_user_id"),
    /** The agent that acted or proposed the act (0538); NULL = the person acted directly. */
    fencedByAgentId: text("fenced_by_agent_id"),
    firstSeenAt: timestamp("first_seen_at", {
      mode: "date",
      withTimezone: true,
    })
      .notNull()
      .defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { mode: "date", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.sessionId, table.clientKey, table.processKey],
    }),
    sessionSeenIdx: index("idx_session_runners_session_seen").on(
      table.sessionId,
      table.lastSeenAt
    ),
    /** A conversation's process rows, for a state report on a call that is not the wait (0384). */
    clientIdx: index("idx_session_runners_client").on(
      table.clientKey,
      table.processKey
    ),
    /** A worker's processes, by key: its poll's heartbeat and fenced runs (0510). */
    processIdx: index("idx_session_runners_process").on(table.processKey),
    /**
     * A person's runs held by a cannot-run reason (0557): the grant door
     * clears them in one bounded UPDATE (`setAgentGithubPush`). Partial: most
     * rows hold none.
     */
    reasonCodeIdx: index("idx_session_runners_reason_code")
      .on(table.userId)
      .where(sql`${table.reasonCode} IS NOT NULL`),
  })
);

export type SessionRunnerRow = typeof sessionRunners.$inferSelect;
export type NewSessionRunnerRow = typeof sessionRunners.$inferInsert;

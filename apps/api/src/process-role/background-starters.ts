/**
 * Background starters: everything the backend starts besides answering HTTP,
 * each declaring the process roles it runs in (pod resilience plan P6).
 *
 * SYNAP_PROCESS_ROLE (`@synap/events` process-role.ts) picks the role; the
 * boot (index.ts) serves the HTTP app for `all`/`api` or the /health-only app
 * for `worker` (./worker-health.ts), then runs `startBackground(role, phase)`
 * for its two phases. Nothing else in index.ts may start background work: the
 * tripwire `__tripwires__/background-starters-declare-role.tripwire.test.ts`
 * derives every starter-shaped call in index.ts from source and refuses one
 * outside this table, so a new starter has to say where it runs.
 *
 * `runsIn` names each role explicitly, `all` included, so `all` is exactly
 * what one process ran before the split (the role switch test pins it) and a
 * starter that must run in ONE process of a split pod (a cron clock, a boot
 * one-shot, a writer under no lock) cannot run in both by accident.
 *
 * The roles of a split pod, and why:
 *   api    — the request side: HTTP/MCP, the startup hooks (they load the
 *            in-memory CORS origins and the readiness the API reports), the
 *            LISTENs whose consumers are its sockets and SSE streams, a
 *            pg-boss that only sends, and the boot backfills that wait on the
 *            startup hooks (marker-stamped, capped per boot).
 *   worker — every pg-boss worker, the cron clock and maintenance, the boot
 *            one-shots that notify (update outcome, heal notices).
 *   both   — the event-loop watch (each process measures its own), the side
 *            -effect reactors (an event is appended in both processes, and
 *            `fanOutSideEffects` runs its reactors where it is called), the jobs
 *            IoC slots (filled functions start nothing; a slot read by code in
 *            either process is filled in both), the skill runner warm-up
 *            (capabilities run from requests and from jobs).
 *
 * Code is moved here from index.ts unchanged, except: each block is a
 * function, `apiLogger` is `ctx.log`, and the pg-boss block of `all` is split
 * at its seams (workers, slots, one-shots, crons, backfills), in its order.
 * Every module is imported inside its starter, so this table loads cheaply
 * in a test.
 */

import type { ProcessRole } from "@synap/jobs";

export type BootPhase = "boot" | "listening";

export interface StarterLog {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  debug(obj: unknown, msg?: string): void;
}

export interface StarterContext {
  role: ProcessRole;
  localMode: boolean;
  log: StarterLog;
  /** Set by the pg-boss starter of this role once pg-boss is running. */
  boss: { started: boolean };
}

export interface BackgroundStarter {
  key: string;
  /** The roles this starter runs in: at least one, `all` named explicitly. */
  runsIn: readonly [ProcessRole, ...ProcessRole[]];
  /**
   * `boot`: right after `serve()` returns (where index.ts started its
   * module-level background work). `listening`: in serve()'s listen callback.
   */
  phase: BootPhase;
  /** Kicked off and not awaited: the next starter does not wait for it. */
  detached?: boolean;
  /** One line: why it runs where it runs. */
  why: string;
  start(ctx: StarterContext): void | Promise<void>;
}

const ALL_ROLES = ["all", "api", "worker"] as const;
const API_SIDE = ["all", "api"] as const;
const WORKER_SIDE = ["all", "worker"] as const;

export const BACKGROUND_STARTERS: readonly BackgroundStarter[] = [
  // ── boot phase ─────────────────────────────────────────────────────────────
  {
    key: "person-lookup",
    runsIn: ALL_ROLES,
    phase: "boot",
    why: "access floors are built in both processes (requests and jobs)",
    // Lets every access floor name a person's membership holder as a literal
    // once read, instead of a subquery Postgres plans on every statement
    // (`membershipHolderIds`, owner-person.ts). Until it runs, floors keep the
    // subquery.
    async start() {
      const { db, registerPersonLookup } = await import("@synap/database");
      registerPersonLookup(db);
    },
  },
  {
    key: "identity-lock",
    runsIn: ALL_ROLES,
    phase: "boot",
    why: "records are created by requests (capture, create) and by jobs (imports, feeds)",
    // One creation at a time per person and contact value, across processes
    // (`withIdentityLock`, identity-lock.ts). A registration: it starts
    // nothing, and the next starter does not wait on any work.
    async start() {
      const { postgresIdentityLock, registerIdentityLock } =
        await import("@synap/database");
      registerIdentityLock(postgresIdentityLock);
    },
  },
  {
    key: "event-loop-watch",
    runsIn: ALL_ROLES,
    phase: "boot",
    why: "each process measures its own event loop (/health eventLoop)",
    // The event-loop watch: a stall logs the requests that ran across it
    // (status/event-loop-watch.ts). Its timer is unref'd.
    async start() {
      const { eventLoopWatch } = await import("../status/event-loop-watch.js");
      const { registerEventLoopP99Reader } = await import("@synap/api");
      eventLoopWatch.start();
      // Pod health (plan P3 G10) reads the same event-loop delay /health
      // serves. Each process registers its own: on a split pod the pod-health
      // job runs in the worker and reads the WORKER's loop; the API's loop is
      // read by heal's /health probe.
      registerEventLoopP99Reader(() => {
        const delay = eventLoopWatch.snapshot().delay;
        return delay.state === "measured" ? delay.p99Ms : null;
      });
    },
  },
  {
    key: "kratos-cors-probe",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "a log-only probe of the config the API's sign-in depends on",
    // Kratos config coherence tripwire — non-fatal.
    //
    // Mirrors the schema check above but for `kratos.yml` drift. The most common
    // failure mode is: `.env`'s DOMAIN changed (CP-driven `configure-pod.sh`,
    // manual edit) but kratos.yml was never regenerated, so the running kratos
    // serves a stale `allowed_origins` list. Browsers calling pod-admin then see
    // CORS rejections that look like "no Access-Control-Allow-Origin header" —
    // hard to diagnose because the network 200/4xx pretends to be a CORS bug.
    //
    // We probe Kratos directly with a CORS preflight from the expected
    // pod-admin origin. If the running kratos echoes the Origin back in
    // Access-Control-Allow-Origin, its config is in sync; otherwise we log
    // loudly and emit a structured event the dashboard can surface.
    //
    // NOT fatal — drift here doesn't take down the API, and we don't want a
    // transient kratos restart to block backend boot. The operator's fix is:
    // `./synap start kratos` (which now regenerates kratos.yml).
    async start({ log }) {
      const { configuredPodAdminBase } = await import("../pod-admin-config.js");
      const domain = process.env.DOMAIN?.trim();
      if (!domain || domain === "localhost") return; // dev mode — skip

      const admin = configuredPodAdminBase();
      if (!admin.ok) {
        log.warn(
          { code: admin.code },
          "Kratos CORS coherence check skipped — Pod Admin URL is not configured"
        );
        return;
      }
      const expectedOrigin = admin.base.origin;
      const kratosPublicUrl =
        process.env.KRATOS_PUBLIC_URL?.replace(/\/$/, "") ||
        "http://kratos:4433";

      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3000);
        const probeUrl = `${kratosPublicUrl}/self-service/login/api`;
        const res = await fetch(probeUrl, {
          method: "OPTIONS",
          headers: {
            Origin: expectedOrigin,
            "Access-Control-Request-Method": "GET",
          },
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        const acao = res.headers.get("access-control-allow-origin") ?? "";
        if (acao !== expectedOrigin && acao !== "*") {
          log.warn(
            { expectedOrigin, kratosAcao: acao || "<missing>", probeUrl },
            "Kratos CORS coherence check FAILED — pod-admin will see CORS errors. " +
              "Run `./synap start kratos` on the pod host to regenerate kratos.yml."
          );
        } else {
          log.info({ expectedOrigin }, "Kratos CORS coherence check passed");
        }
      } catch (err) {
        // Don't block boot on a probe failure — kratos may be starting up
        // alongside us and we shouldn't gate the API on it.
        log.debug(
          { err: err instanceof Error ? err.message : String(err) },
          "Kratos CORS coherence probe could not reach kratos (will retry on next boot)"
        );
      }
    },
  },
  {
    key: "control-plane-issuer-probe",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "a log-only probe of the issuer the API's federated sign-in verifies",
    // Control Plane federation-issuer coherence tripwire — non-fatal.
    //
    // Mirrors the Kratos CORS check above, for a different drift class. The CP signs
    // federation assertions with `getControlPlaneIssuerUrl()` (its CP_ISSUER_URL /
    // api.${APP_DOMAIN} identity), which is DELIBERATELY independent from the pod's
    // CONTROL_PLANE_URL transport value. `seedControlPlaneIssuer` now discovers the
    // declared issuer via /federation/metadata so the seed self-corrects, but this
    // probe surfaces the divergence LOUDLY at boot so an operator can see it — the
    // symptom otherwise is silent 401s on every federated assertion the pod verifies.
    //
    // Read-only diagnostics: it fetches the CP's declared issuer and compares it to
    // the transport-derived origin. It does NOT mutate the trusted-issuer registry.
    // Skipped when CONTROL_PLANE_URL is unset (self-hosted without a CP).
    async start({ log }) {
      const { controlPlaneBaseUrl } =
        await import("@synap-core/core/control-plane-url");
      const { normalizeIssuerUrl, fetchFederationMetadata } =
        await import("@synap/api");
      const controlPlaneUrl = controlPlaneBaseUrl();
      if (!controlPlaneUrl) return; // self-hosted without a CP — nothing to probe

      const transportIssuer = normalizeIssuerUrl(controlPlaneUrl);
      try {
        const metadata = await fetchFederationMetadata(controlPlaneUrl);
        if (transportIssuer && metadata.issuer !== transportIssuer) {
          log.warn(
            {
              declaredIssuer: metadata.issuer,
              transportIssuer,
              controlPlaneUrl,
            },
            "Control Plane federation-issuer coherence: DRIFT — the CP signs with a " +
              "different issuer than CONTROL_PLANE_URL implies. Federated sign-in " +
              "relies on the DISCOVERED issuer (seeded from /federation/metadata); " +
              "verify the CP's CP_ISSUER_URL if this is unexpected."
          );
        } else {
          log.info(
            { issuer: metadata.issuer },
            "Control Plane federation-issuer coherence check passed"
          );
        }
      } catch (err) {
        // Don't block boot on a probe failure — the CP may be unreachable or too
        // old to serve /federation/metadata; the seed already fell back gracefully.
        log.debug(
          {
            err: err instanceof Error ? err.message : String(err),
            controlPlaneUrl,
          },
          "Control Plane federation-issuer coherence probe could not fetch metadata (non-fatal)"
        );
      }
    },
  },
  {
    key: "startup-hooks",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "they load the in-memory CORS origins and the readiness /health reports",
    // Run startup hooks after server is listening.
    async start({ log }) {
      const { runStartupHooks } = await import("../startup-hooks.js");
      await runStartupHooks().catch((err) => {
        log.error({ err }, "Startup hooks failed (non-fatal)");
      });
    },
  },
  {
    key: "skill-runtime-warm",
    runsIn: ALL_ROLES,
    phase: "boot",
    detached: true,
    why: "code skills run from requests (MCP) and from jobs (automations)",
    // Code skills run on this pod (default since R2): start one runner process now, so
    // /health's `skillRuntime` answers at boot whether it can. Never throws.
    async start() {
      const { warmSkillRuntime } = await import("@synap/api");
      void warmSkillRuntime();
    },
  },
  {
    key: "document-title-backfill",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "waits on the startup hooks, which run on the API side; once per version",
    async start({ log }) {
      const { startupHooksSettled } = await import("../startup-hooks.js");
      // One-title BACKFILL (founder 2026-10-19): documents written before the create
      // door applied the one-title rule lose a leading heading equal to their name,
      // ONCE, as a new revision each (rollback-able). Rides the boot pass beside the
      // media backfills, but outside the pg-boss block so local-mode pods run it too.
      // Stamped on pod_settings (versioned); a later boot is a no-op. Off the boot path.
      await startupHooksSettled
        .then(async () => {
          const { backfillDocumentTitleHeadings } = await import("@synap/api");
          const r = await backfillDocumentTitleHeadings();
          if (r.status !== "already-complete")
            log.info(r, "Document title backfill ran");
        })
        .catch((err) =>
          log.warn(
            { err },
            "Document title backfill failed (non-fatal; resumes next boot)"
          )
        );
    },
  },
  {
    key: "retire-unasked-decision-asks",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "waits on the startup hooks, which run on the API side; once (marker)",
    async start({ log }) {
      const { startupHooksSettled } = await import("../startup-hooks.js");
      // Decision asks NOBODY ASKED: open asks the old reactor raised on a person's
      // own proposed decision retire `not_asked`, and the Decide sessions it opened
      // for them close through the one close door. Runs ONCE (a pod_settings
      // marker, written only after a pass with no failure); later boots return at
      // the marker. Off the boot path.
      await startupHooksSettled
        .then(async () => {
          const { retireUnaskedDecisionAsks } = await import("@synap/api");
          await retireUnaskedDecisionAsks();
        })
        .catch((err) =>
          log.warn(
            { err },
            "Retiring unasked decision asks failed (non-fatal; resumes next boot)"
          )
        );
    },
  },
  {
    key: "older-pages-base-text",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "waits on the startup hooks, which run on the API side; once (marker)",
    async start({ log }) {
      const { startupHooksSettled } = await import("../startup-hooks.js");
      // The base text of pages and slides made before `madeFrom.bases` existed:
      // the document's text kept and named on the page, where it can be proved
      // (never guessed). The page itself is not changed. Small batches with a
      // pause, resumable; runs ONCE (a pod_settings marker, written as it goes
      // and completed only when nothing is left to retry). Off the boot path.
      await startupHooksSettled
        .then(async () => {
          const { recordOlderPagesBaseText } = await import("@synap/api");
          const r = await recordOlderPagesBaseText();
          if (r.status !== "already-complete")
            log.info(r, "Older pages base text ran");
        })
        .catch((err) =>
          log.warn(
            { err },
            "Older pages base text failed (non-fatal; resumes next boot)"
          )
        );
    },
  },
  {
    key: "update-setting-host-sync",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "only the API service mounts the host's update-setting folder read-write",
    // The pod's auto-update setting reaches the host through a file the
    // backend writes (state/update-setting/updates.json; founder, 11 Dec
    // 2026, options A+C). The save writes it; this pass, now and every
    // 10 min, rewrites it when it differs from the DB (a failed save write,
    // a restored pod, a folder heal only just gave to the backend). The
    // timer is unref'd and the process exits on SIGTERM, so it needs no stop.
    async start({ localMode, log }) {
      if (localMode) return; // a local pod has no host update timer
      const { readPodUpdateSettingsRaw } =
        await import("../routers/pod-updates-deps.js");
      const { reconcileHostUpdateSetting } =
        await import("../pod-updates/index.js");
      let lastProblem: string | null = null;
      const pass = async () => {
        try {
          const r = await reconcileHostUpdateSetting({
            readSettingsRaw: readPodUpdateSettingsRaw,
          });
          if (r === "written")
            log.info("Pod update setting written to the host's setting file");
          lastProblem = null;
        } catch (err) {
          const code =
            (err as { code?: unknown } | null)?.code ??
            (err instanceof Error ? err.message : String(err));
          const problem = String(code);
          // ENOENT: no update-setting folder (a dev machine, a compose
          // without the mount). Said once per kind of failure, not every pass.
          if (problem !== lastProblem)
            log.warn(
              { problem },
              "Could not sync the pod update setting to the host's setting file (retried every 10 min)"
            );
          lastProblem = problem;
        }
      };
      await pass();
      setInterval(() => void pass(), 10 * 60_000).unref();
    },
  },
  {
    key: "session-changed-listener",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "its consumers are the API's long-polls; the DB trigger sees every writer",
    async start({ log }) {
      const { startSessionChangedListener } = await import("@synap/api");
      // Live session updates: the ONE producer of `focus_session:updated` — LISTENs
      // on the migration-0277 row trigger, so every session writer pushes. Never
      // throws; polling is the floor if the LISTEN is down.
      startSessionChangedListener().catch((err) => {
        log.error(
          { err },
          "Session changed listener failed to start (non-fatal)"
        );
      });
    },
  },
  {
    key: "chat-turn-stop-listener",
    runsIn: API_SIDE,
    phase: "boot",
    detached: true,
    why: "the API runs the chat turns; a stop another API process took reaches this one by NOTIFY",
    async start({ log }) {
      const { startChatTurnStopListener } = await import("@synap/api");
      startChatTurnStopListener().catch((err) => {
        log.error(
          { err },
          "Chat turn stop listener failed to start (non-fatal, a stop reaches only the process that took it)"
        );
      });
    },
  },
  {
    key: "event-stream-relay-listener",
    runsIn: ["api"],
    phase: "boot",
    detached: true,
    why: "a split API holds the hub SSE streams; the worker's events reach them by NOTIFY",
    // utils/event-stream-relay.ts. A one-process pod broadcasts locally and
    // has no relay to listen to.
    async start({ log }) {
      const { startEventStreamRelayListener } = await import("@synap/api");
      startEventStreamRelayListener().catch((err) => {
        log.error(
          { err },
          "Event stream relay listener failed to start (non-fatal)"
        );
      });
    },
  },

  // ── listening phase (serve()'s callback) ───────────────────────────────────
  {
    key: "side-effect-reactors",
    runsIn: ALL_ROLES,
    phase: "listening",
    why: "the fan-out runs its reactors in the process that appends the event",
    async start() {
      const api = await import("@synap/api");
      // Every reactor of every package registers HERE, in every role
      // (finding 89d03b7b). `fanOutSideEffects` runs only the reactors
      // registered in the process that emits: on a split pod the API emits
      // the moves it makes and the worker the ones its jobs make, so a
      // reactor registered in one process only is silently skipped in the
      // other. The tripwire `background-starters-declare-role` derives every
      // `registerReactor` call of packages/*/src and refuses one this
      // starter does not reach; `__tests__/split-reactors-*.test.ts` boot
      // each role and read the registry.
      // (A proposal of no space reaching the pod's owner and admins, a
      // proposal's decision settling its bell rows and telling its room,
      // the proposals a move made moot retired, and an import run with no
      // proposal left to decide closed are built-in rules now,
      // `builtin:pod-wide-proposal-told`,
      // `builtin:decided-proposal-settles`, `builtin:moot-proposals-retire`
      // (and its slot sibling),
      // `builtin:declined-import-run-closes`, their effects registered with
      // the reactions' effects.)
      // (A session's run end and close wake whoever waits on the news, write
      // its closing report, grade an ended run and move its goal on built-in
      // rules now, their effects registered with the reactions' effects
      // below.)
      // (A child run working a step of another run settles that step on its
      // own Wait now, `settle_stage_child`, registered with the Waits'
      // effects below: W5a.)
      // (A lane closed done meets its parent's output on a built-in rule
      // now, `builtin:lane-delivers-to-parent`, its effect registered with
      // the reactions' effects below: R5b.)
      // (A blocked run's question, and the answers to "Choose an agent",
      // "Nobody started this run", the self-healing card and the pod-care
      // card, go through the question kinds on built-in rules now, their
      // effects registered with the reactions' effects below: R5c.)
      // Any content save (a person's autosave, a restore, an approval): re-check
      // which embeds will not render, stamped with the revision it checked.
      api.registerDocumentDiagnosticsReactor();
      // An html page created: queue its small picture (updates are heard by
      // the after-save reactor above).
      api.registerPagePreviewHook();
      // Any entity create/update (applied, never proposed): copy the external
      // images it names into the pod — off the request path.
      api.registerEntityMediaCopyReactor();
      // A fact that changes a needs-you row: one projection job (off unless
      // the pod setting `needsYouProjection` is true).
      api.registerNeedsYouProjectionReactor();
      // (An agent's hand-off is pushed on a built-in rule now,
      // `builtin:handed-to-you-is-pushed`.)
      // A refused agent's session is marked blocked; the person's Allow (the
      // owed `access_request.decided`) lifts it.
      api.registerAccessBlockReactor();
      // An observation (`dev.*`, `ci.*`) owed by its door: its automation
      // trigger (rate-limited). Only reactors that opt in hear an observation
      // (plan c9b5b7ac D5a); the rules engine is one.
      api.registerObservationReactors();
      // A stored code-host delivery (`inbound_deliveries`, source
      // `github-app`) is acted on from its row by this handler, in the door's
      // inline attempt and in the sweeper's retries, whichever process runs it.
      api.registerCodeHostDeliveryHandler();
      // The same for the provider webhooks (Cal.com and its siblings).
      api.registerInboundWebhookHandlers();
      const { registerChannelGatewayHandler } =
        await import("../routers/channel-gateway.js");
      registerChannelGatewayHandler();
      // The reactors @synap/jobs owns: they only enqueue (the worker runs
      // their jobs), and they must see the moves the API makes. Last, as
      // when the pg-boss workers starter registered them, so `all` keeps its
      // order.
      const { registerHoldResumeReactor } =
        await import("@synap/jobs/workers/hold-resume.js");
      const { registerReactionsReactor } =
        await import("@synap/jobs/workers/reactions.js");
      const { registerWaitsReactor } =
        await import("@synap/jobs/workers/waits.js");
      // Every transition: the holds that wait on the thing that moved.
      registerHoldResumeReactor();
      // Every move some rule listens to: one reactions job.
      registerReactionsReactor();
      // Every transition: its fact keys, for the Waits that wait on it, and
      // a pause's Wait its birth check (Waits plan W2, the dual-run).
      registerWaitsReactor();
    },
  },
  {
    key: "local-sync-driver",
    runsIn: WORKER_SIDE,
    phase: "listening",
    why: "LOCAL_MODE's scheduler (no pg-boss); LOCAL_MODE runs only as `all`",
    async start({ localMode, log }) {
      if (!localMode) return;
      // Local mode: pg-boss is disabled (untested on PGlite and would
      // double-fire sync workers alongside the local sync driver).
      // The local sync driver handles all scheduling instead.
      log.info(
        "Local mode: pg-boss disabled; local sync driver handles scheduling"
      );
      const { startLocalSyncDriver } = await import("@synap/jobs");
      startLocalSyncDriver();
      log.info("Local sync driver started (LOCAL_MODE)");
    },
  },
  {
    key: "pg-boss-send",
    runsIn: ["api"],
    phase: "listening",
    why: "a split API enqueues jobs but works none: no supervision, no cron clock",
    // boss.ts builds this role's pg-boss with supervise:false, schedule:false.
    // The queues are created here too: pg-boss v10 refuses a send to a queue
    // that does not exist, and the worker may boot after the API.
    async start(ctx) {
      if (ctx.localMode) return;
      try {
        const { startBoss, createAllQueues } = await import("@synap/jobs");
        await startBoss();
        await createAllQueues();
        ctx.boss.started = true;
        ctx.log.info("pg-boss started to send only (SYNAP_PROCESS_ROLE=api)");
      } catch (err) {
        ctx.log.error(
          { err },
          "Failed to start pg-boss (non-fatal, side-effects will be unavailable)"
        );
      }
    },
  },
  {
    key: "jobs-ioc-slots",
    runsIn: ALL_ROLES,
    phase: "listening",
    why: "filled functions start nothing; jobs code read in either process finds its slot",
    async start({ localMode, log }) {
      if (localMode) return;
      // IoC: fill the import-corpus handler slot owned by @synap/jobs with
      // the orchestrator binding. jobs owns the queue + worker; api (which
      // alone may import the orchestrator) fills the slot here at boot —
      // respecting the one-way api → jobs dependency. The corpus analyze
      // files a governed import graph PROPOSAL (`capture.graph`, never a
      // direct write); the job
      // says in the run session when it starts, finishes or fails
      // (services/import/import-corpus-job.ts).
      {
        const { registerImportCorpusHandler } =
          await import("@synap/jobs/workers/import-corpus-worker.js");
        const { runImportCorpusJob } = await import("@synap/api");
        registerImportCorpusHandler((p, meta) => runImportCorpusJob(p, meta));
        log.info("Registered import-corpus handler (IoC)");
      }

      // IoC: the store-first bulk import (`POST /import/enqueue-units`). jobs
      // owns the `import-units` queue; the unit door (the governed create,
      // then the attach gate) lives in api, so the handler is filled here.
      {
        const { registerImportUnitsHandler } =
          await import("@synap/jobs/workers/import-units-worker.js");
        const { runImportUnitsJob } = await import("@synap/api");
        registerImportUnitsHandler((p) => runImportUnitsJob(p));
        log.info("Registered import-units handler (IoC)");
      }

      // IoC: a LARGE approval, applied in the background. jobs owns the
      // `proposal-approve` queue; the approval door lives in api, so the
      // handler is filled here. Every gate already ran in the approve
      // request (services/proposals/approval-runs.ts).
      {
        const { registerProposalApproveHandler } =
          await import("@synap/jobs/workers/proposal-approve-worker.js");
        const { runApprovalJob } = await import("@synap/api");
        registerProposalApproveHandler((p) => runApprovalJob(p));
        log.info("Registered proposal-approve handler (IoC)");
      }

      // IoC: an owed ask back from the person's Later (founder D3). jobs owns
      // the `ask-later-return` queue; the slot read and the one needs-you
      // producer live in api, so the handler is filled here.
      {
        const { registerAskLaterReturnHandler } =
          await import("@synap/jobs/workers/ask-later-return-worker.js");
        const { runAskLaterReturn } = await import("@synap/api");
        registerAskLaterReturnHandler((p) => runAskLaterReturn(p));
        log.info("Registered ask-later-return handler (IoC)");
      }

      // IoC: the Library light read (one item) and its hourly sweep. jobs
      // owns both queues; the readers, the IS client and the AI budget live
      // in api, so the handlers are filled here.
      {
        const {
          registerLibraryLightReadHandler,
          registerLibraryLightReadSweepHandler,
        } = await import("@synap/jobs/workers/library-light-read-worker.js");
        const { runLibraryLightReadJob, sweepLibraryLightReads } =
          await import("@synap/api");
        registerLibraryLightReadHandler((p) => runLibraryLightReadJob(p));
        registerLibraryLightReadSweepHandler(() => sweepLibraryLightReads());
        log.info("Registered library light-read handlers (IoC)");
      }

      // IoC: after each official catalog sync (10 min), converge the
      // installed capabilities whose template a publish changed — the
      // boot reconcile's door, narrowed. A new version waits, said in one line.
      {
        const { registerOfficialCatalogSyncedHandler } =
          await import("@synap/jobs/workers/cp-catalog-sync.js");
        const {
          reconcileChangedCapabilityTemplates,
          syncSpaceUpdateNotices,
          installOfficialAgentTemplates,
          selfHealAgentTemplateLinks,
          syncRendererBundleUpdates,
        } = await import("@synap/api");
        const { readPodUpdateSettingsRaw } =
          await import("../routers/pod-updates-deps.js");
        const { resolvePodUpdateSettings } =
          await import("../pod-updates/index.js");
        registerOfficialCatalogSyncedHandler(async () => {
          // The catalog installs every official agent template on every pod
          // (founder decision D8), then links the agents whose program is
          // clear and asks the person once for the rest (D10). First, and
          // neither throws, so a failed capability converge below cannot
          // skip them.
          await installOfficialAgentTemplates();
          await selfHealAgentTemplateLinks();
          // Synap's renderer bundle: installed on a plan pod's first sync,
          // updated under the pod's ONE update setting after its soak. Its
          // own failure never stops the capability converge.
          try {
            let settings: { auto: boolean; channel: "stable" | "fast" } | null =
              null;
            try {
              settings = resolvePodUpdateSettings(
                await readPodUpdateSettingsRaw()
              );
            } catch (err) {
              log.warn(
                { err },
                "Could not read the pod's update setting: no renderer update applies on its own this run"
              );
            }
            const outcome = await syncRendererBundleUpdates({ settings });
            log.info({ outcome }, "Renderer bundle update pass");
          } catch (err) {
            log.error({ err }, "Renderer bundle update pass FAILED");
          }
          try {
            await reconcileChangedCapabilityTemplates();
          } finally {
            // An update may have just arrived: who can say yes is told, in one
            // line. Never throws.
            await syncSpaceUpdateNotices();
          }
        });
        log.info("Registered catalog-synced reconcile handler (IoC)");
      }

      // IoC: the Library keep-alive pass (daily). jobs owns the queue and
      // its cron; the pass writes notifications through NotificationService,
      // which lives in api, so the handler is filled here.
      {
        const { registerLibraryKeepAliveHandler } =
          await import("@synap/jobs/workers/library-keep-alive-worker.js");
        const { runLibraryKeepAlive, expireLibraryRelayFiles } =
          await import("@synap/api");
        registerLibraryKeepAliveHandler(async () => {
          // Pod files relayed to a computer library and never confirmed are
          // deleted after their expiry (wave d7da2a59): the same daily pass.
          try {
            const expired = await expireLibraryRelayFiles();
            if (expired > 0)
              log.info({ expired }, "Library relay files expired");
          } catch (err) {
            log.error({ err }, "Library relay file expiry FAILED");
          }
          const { archived, suggested, resurfaced } =
            await runLibraryKeepAlive();
          return { archived, suggested, resurfaced };
        });
        log.info("Registered library keep-alive handler (IoC)");
      }

      // IoC: the purge of documents deleted over 30 days ago (daily). jobs
      // owns the queue and its cron; the pass removes stored files through
      // the api's one delete door.
      {
        const { registerDocumentPurgeHandler } =
          await import("@synap/jobs/workers/document-purge-worker.js");
        const { purgeDeletedDocuments } = await import("@synap/api");
        registerDocumentPurgeHandler(() => purgeDeletedDocuments());
        log.info("Registered document purge handler (IoC)");
      }

      // IoC: the morning brief pass (every 15 min). jobs owns the queue
      // and its cron; the pass reads the needs-you rule and writes through
      // NotificationService, both in api, so the handler is filled here.
      {
        const { registerMorningBriefHandler } =
          await import("@synap/jobs/workers/morning-brief-worker.js");
        const { runMorningBriefs } = await import("@synap/api");
        registerMorningBriefHandler(() => runMorningBriefs());
        log.info("Registered morning brief handler (IoC)");
      }

      // IoC: the pod health check (every 2 min, plan P3 G10). jobs owns
      // the queue and its cron; the check reads pod settings and writes
      // through NotificationService, both in api.
      {
        const { registerPodHealthHandler } =
          await import("@synap/jobs/workers/pod-health-worker.js");
        const { runPodHealthCheck } = await import("@synap/api");
        registerPodHealthHandler(() => runPodHealthCheck());
        log.info("Registered pod health handler (IoC)");
      }

      // IoC: the pod health metrics tick (every 15 min, plan 8e355eba W1).
      // jobs owns the queue and its cron; the metrics read the pod through
      // api services and store their readings in health_snapshots.
      {
        const { registerHealthMetricsHandler } =
          await import("@synap/jobs/workers/health-metrics-worker.js");
        const { runHealthTick } = await import("@synap/api");
        registerHealthMetricsHandler(() => runHealthTick());
        log.info("Registered health metrics handler (IoC)");
      }

      // IoC: fill the capability / signal / feed-runner slots owned by
      // @synap/jobs with the @synap/api implementations. The pg-boss workers
      // run IN this process, but @synap/jobs can't statically import
      // @synap/api (circular dep) — so we inject here at boot. This replaces
      // the former /internal/* HTTP loopback + BRIDGE_SECRET: everything is a
      // direct in-process call now.
      {
        const {
          registerCapabilityExecutor,
          registerNeedVerbResolver,
          registerPlaybookRunner,
          registerPlaybookReadinessGate,
          registerSessionScheduler,
        } = await import("@synap/jobs/workers/automation-executor.js");
        const { registerAgentWaker } =
          await import("@synap/jobs/utils/agent-wake.js");
        const { registerMailFeedRunner } =
          await import("@synap/jobs/workers/mail-feed-cron.js");
        const { registerCalBackfillRunner } =
          await import("@synap/jobs/workers/cal-backfill-cron.js");
        const { registerDegradedCaptureSweepRunner } =
          await import("@synap/jobs/workers/degraded-capture-sweep.js");
        const {
          registerFirefliesIngestRunner,
          registerFirefliesBackfillRunner,
        } = await import("@synap/jobs/workers/fireflies-worker.js");
        const {
          registerMessagingHistoryImportRunner,
          registerMessagingWebhookEnsureRunner,
          registerLinkedinReachSweepRunner,
        } = await import("@synap/jobs/workers/messaging-sync.js");
        const { registerSessionRecallRunner } =
          await import("@synap/jobs/workers/session-recall-worker.js");
        const { registerEndedRunGrader } =
          await import("@synap/jobs/workers/ended-run-grade-worker.js");
        const { registerGoalCounter } =
          await import("@synap/jobs/workers/goal-count-worker.js");
        const { registerGoalLoopSweeper, registerSessionLifecycleSweeper } =
          await import("@synap/jobs/workers/focus-session-reaper.js");
        const { registerSessionBlockSweeper } =
          await import("@synap/jobs/workers/playbook-run-reaper.js");
        const { registerInboundAttachmentIngestRunner } =
          await import("@synap/jobs/workers/inbound-attachment-worker.js");
        const { registerEntityMediaCopyRunner } =
          await import("@synap/jobs/workers/entity-media-copy-worker.js");
        const { registerObservationDoor } =
          await import("@synap/jobs/utils/observation-door.js");
        const { registerEventSyncRunner } =
          await import("@synap/jobs/workers/event-sync-cron.js");
        const { registerConnectionSyncRunner } =
          await import("@synap/jobs/workers/connection-sync-run.js");
        const { registerStaleProposalRunner } =
          await import("@synap/jobs/workers/stale-proposal-cron.js");
        const { registerCleanupPackRunner } =
          await import("@synap/jobs/workers/pod-hygiene-cleanup-pack-cron.js");
        const { registerNotificationCreator } =
          await import("@synap/jobs/utils/notification-creator.js");
        const { registerParkedEventsSignal } =
          await import("@synap/jobs/workers/lifecycle-transition-sweeper.js");
        const { registerKeyGrantAudience } =
          await import("@synap/jobs/workers/webhook-worker.js");
        const { registerExternalAgentPoller } =
          await import("@synap/jobs/workers/external-agent-poll.js");
        const { registerComputeLeaseSweeper } =
          await import("@synap/jobs/workers/compute-lease-sweeper.js");
        const { registerTightenRecommender } =
          await import("@synap/jobs/workers/governance-tighten-cron.js");
        const { registerPromptVersionRegressionScanner } =
          await import("@synap/jobs/workers/prompt-quality-cron.js");
        const { registerSessionRecapRunner } =
          await import("@synap/jobs/workers/session-recap.js");
        const { registerNeedsYouProjector, registerNeedsYouShadowTick } =
          await import("@synap/jobs/workers/needs-you-projection.js");
        const { registerSessionCloser, registerStoppedSessionStaler } =
          await import("@synap/jobs/utils/session-close.js");
        const { registerHoldResumeFollowUp, registerAiHeldGateRegrader } =
          await import("@synap/jobs/workers/hold-resume.js");
        const {
          registerAskCloser,
          registerTemplateCurrentReader,
          registerWaitCoveragePass,
          registerWaitEffect,
          regradeGateWaitEffect,
        } = await import("@synap/jobs/workers/waits.js");
        const { registerReactionEffect } =
          await import("@synap/jobs/utils/reaction-effects.js");
        const { registerReactionSource, registerReactionStateSource } =
          await import("@synap/jobs/utils/reactions.js");
        const { registerStatusWatcherRunner } =
          await import("@synap/jobs/workers/status-watcher-cron.js");
        const { registerStageAdvancer } =
          await import("@synap/jobs/utils/stage-advance.js");
        const { registerRunTurnPersisted } =
          await import("@synap/jobs/utils/run-turn-persisted.js");
        const { registerAppliedApprovalFailureRecorder } =
          await import("@synap/jobs/utils/applied-approval-failure.js");
        const { registerSessionOutcomeDoor } =
          await import("@synap/jobs/utils/session-outcome-door.js");
        const { registerDoorReporter } =
          await import("@synap/jobs/utils/door-reporter.js");
        const { registerServiceHealthNotifier } =
          await import("@synap/jobs/workers/intelligence-health-check.js");
        const api = await import("@synap/api");
        // Every pending proposal belongs to a session: one filed with none is
        // bound to its person's standing Pod care session.
        const { registerProposalSessionBinder } =
          await import("@synap/database");
        registerProposalSessionBinder(api.bindProposalToStandingSession);
        registerCapabilityExecutor((input) => api.executeCapability(input));
        // ONE need resolver (0426): an automation `capability` node that names
        // a need runs the verb of the provider its space bound to it.
        registerNeedVerbResolver((input) => api.resolveNeedVerb(input));
        // ONE playbook-run spine: the scheduled path (@synap/jobs) delegates
        // to api's runPlaybook via this slot, so is-agent | external-agent |
        // hybrid all dispatch through the executor spine + triggerAutoRespond.
        registerPlaybookRunner((input) => api.runPlaybook(input));
        // ONE unattended readiness rule: a propose-mode rule checks the
        // playbook's skills with the spine's own preflight before it files
        // a run proposal (an unrunnable one is the enable request instead).
        registerPlaybookReadinessGate((input) =>
          api.checkUnattendedPlaybookReadiness(input)
        );
        // ONE appointment materializer: a `playbook_run` node whose mode is
        // "appointment" creates a `status:'scheduled'` focus_session that
        // WAITS for the human — it never reaches the runner above, so no
        // agent is dispatched at a session the person was meant to open.
        // This slot is the pod's ONLY producer of `FocusSessionStatus.SCHEDULED`.
        registerSessionScheduler((input) =>
          api.materializeScheduledSession(input)
        );
        // ONE session-close door: the reapers and the automation executor
        // used to stamp `status:'closed'` with a raw UPDATE, skipping the
        // review pack, the session-bound ephemeral expiry and both halves
        // of the close event (@synap-core/types/focus-sessions states the
        // invariant outright). They now call completeFocusSession through
        // this slot. Every close through it is automatic: the system's.
        registerSessionCloser((input) =>
          api.completeFocusSession({
            ...input,
            actor: { kind: "system", userId: input.userId },
          })
        );
        // ONE stopped-session door (decision E1): the hourly reaper stales
        // a session no agent moved for 7 days whose only owed items are
        // its agent's confirm / choose asks, and those asks end with it.
        registerStoppedSessionStaler((input) => api.staleStoppedSession(input));
        // A hold's resume (W4) owes what the api's doors do after the same
        // move: a goal's judgement notices, a stale session's runs.
        registerHoldResumeFollowUp((resumed) =>
          api.holdResumeFollowUp(resumed)
        );
        // A check gate held because AI was not available grades again when
        // the pod sees AI come back: a pass moves on (never a bare resume).
        registerAiHeldGateRegrader((held) => api.regradeAiHeldGate(held));
        // The blocks a clock raises or lifts (never started, AI back).
        registerSessionBlockSweeper(() => api.sweepSessionBlocks());
        // ... and its Wait grades it through the same slot (W-off-a): the
        // hold's Wait and hold-resume each claim that Wait first, so the
        // dual-run runs the judge once. Unfilled, the Wait stays
        // hold-resume's (`left_to_hold_resume`).
        registerWaitEffect("regrade_gate", regradeGateWaitEffect);
        // The same retry for criteria a judge could not grade on a session no
        // gate holds: it goes on, or has closed. Unfilled, the Wait waits.
        registerWaitEffect("regrade_checks", api.regradeChecksWaitEffect);
        // A decision's timeout arm, on time (W5c): its Wait at `answerBy`
        // settles it through the same door the hourly sweep uses (only the
        // person's default decides; anything else reminds).
        registerWaitEffect("settle_arms", api.decisionTimeoutWaitEffect);
        // A child run that works a step of another run settles that step when
        // it ends (W5a: its Wait, bound when it starts; it replaced the close
        // reactor): outputs handed back, the run moved on, or `onFail` taken.
        registerWaitEffect(
          "settle_stage_child",
          api.settleStageChildWaitEffect
        );
        // A `blocked_by` link releases itself when its blocker delivers
        // (R3b: its Wait, bound with the link): the row stays, released with
        // its reason. A blocker that ended without delivering keeps holding
        // until the dependent re-plans. Unfilled, the Wait stays waiting.
        registerWaitEffect("release_link", api.releaseLinkWaitEffect);
        // THE wake door as a Wait's effect (plan "One wake door"): a Wait
        // whose `then` is `wake_session` (a hold's `wake`, bound with the
        // pause) wakes the session's holder through `wakeSessionHolder`,
        // outside a transaction under the Wait's claim, so a crash after the
        // resume no longer loses it. Unfilled, the Wait stays waiting.
        registerWaitEffect("wake_session", api.wakeSessionWaitEffect);
        // THE RECONCILER's effects and coverage pass (slice 3): a `moot:`
        // proposal expires with its Wait's id on it (undoable), a stopped
        // session is marked stale. Every type is OFF until `WAIT_COVERAGE`
        // switches it on: off logs only, shadow records what it would do.
        registerWaitEffect("close_proposal", api.closeProposalWaitEffect);
        registerWaitEffect("stale_session", api.staleSessionWaitEffect);
        registerWaitCoveragePass("moot", (now) => api.coverMootWaits(now));
        // A cron automation's slot fires only from its Wait: `run_flow`
        // starts the slot's run, and the `schedule` pass arms a missing slot.
        const { coverScheduleWaits, scheduleRunFlowWaitEffect } =
          await import("@synap/jobs/workers/automation-schedule-waits.js");
        registerWaitEffect("run_flow", scheduleRunFlowWaitEffect);
        registerWaitCoveragePass("schedule", coverScheduleWaits);
        // An event's end moves the session bound to it to its `post` step;
        // the `event_end` pass arms an end that moved.
        registerWaitEffect("advance_stage", api.eventEndWaitEffect);
        registerWaitCoveragePass("event_end", (now) =>
          api.coverEventEndWaits(now)
        );
        // A record clause (a trigger's, a playbook start's, a find step's) is
        // compiled by the entity list's own door. Unfilled, whatever asks one
        // fails with its reason, never read as "no match".
        const { registerRecordClauseCompiler } =
          await import("@synap/jobs/utils/record-clause.js");
        registerRecordClauseCompiler(api.recordClauseWhere);
        // Whose a request is, read by the one insert door for a filer that
        // did not read it (a job, a service filing directly). Unfilled, such a
        // request files unread and the sweep reads it.
        const { registerRequestReader } = await import("@synap/database");
        registerRequestReader((request, executor) =>
          api.personWhoseAccountRequestUses(request, executor)
        );
        // An unverified fact no verified copy settled in time: the person is
        // asked once. Unfilled, the Wait stays waiting (never an act).
        registerWaitEffect("ask_about_fact", api.askAboutFactWaitEffect);
        // ... and the requests filed before the pod could ask GitHub itself.
        registerWaitCoveragePass("unverified_fact", (now) =>
          api.coverPendingAsks(now)
        );
        // A record's declared date owes `entity.date_reached`; the
        // `date_reached` pass gives each date within a day its Wait.
        registerWaitEffect("record_date", api.dateReachedWaitEffect);
        registerWaitCoveragePass("date_reached", (now) =>
          api.coverDateReachedWaits(now)
        );
        // A question's Wait (A7) closes it through THE slot door, in the
        // Wait's own transaction: its `resolvesWhen` happened (retired
        // `resolved`, never an answer written), or it lapsed back to the
        // agent. Unfilled, the Wait stays waiting (`effect_unavailable`).
        registerAskCloser((executor, input) =>
          api.closeAskOnWait(executor, input)
        );
        // A Wait on `template:<space>` reads template health, in every role
        // (the question doors judge it at birth).
        registerTemplateCurrentReader((workspaceId) =>
          api.isSpaceTemplateCurrent(workspaceId)
        );
        // The payers' notice when the pulled AI availability changes.
        const { registerAiAvailabilityNotifier } =
          await import("@synap/jobs/workers/cp-entitlement-sync.js");
        registerAiAvailabilityNotifier(async (change) => {
          await api.notifyAiAvailabilityChange(change);
        });
        // The reactions reactor: the effects whose door is api-side, one
        // array per area (`services/reactions/areas/<area>.ts`, api), all
        // registered here. Unfilled, a rule's job fails and is retried
        // (`effect_unavailable`).
        for (const effect of api.REACTION_AREA_EFFECTS) {
          registerReactionEffect(effect);
        }
        // The words of the notices built-in rules send (R5d), declared per
        // area beside its effects.
        for (const notice of api.REACTION_AREA_NOTICES) {
          api.registerReactionNotice(notice.type, notice.build);
        }
        // The relations' declarations (a parent's roll-up, pod default 1)
        // join the one list; and each rule's pause is its row in the rule
        // list (draft = paused), read back here.
        registerReactionSource(api.relationReactionSource);
        registerReactionStateSource(() => api.reactionEnabledStates());
        // The status watcher (W6): late, approaching, stuck and
        // hold-review signals, raised once per episode, owner told.
        registerStatusWatcherRunner(() => api.runStatusWatcher());
        // ONE stage-advance door: the automation `session_update` output
        // wrote `focus_sessions.current_stage` with a raw UPDATE and resolved
        // no stage gate, so an automation could advance a run straight past a
        // `gate: { kind: "human" }` approval. The slot is FAIL-CLOSED —
        // unregistered it throws rather than advancing ungated — so this
        // registration is what makes the automation stage-advance work at all.
        registerStageAdvancer((input) => api.advanceSessionStage(input));
        // A run turn's reply is saved: the pod judges what the turn did now,
        // when the turn's end was reported before its reply landed.
        registerRunTurnPersisted((input) => api.settleRunTurnPersisted(input));
        // A request already approved that a worker failed to apply (the
        // materializer refusing an unsent question): recorded like every
        // failed apply, handed back and its owner told.
        registerAppliedApprovalFailureRecorder((input) =>
          api.recordAppliedApprovalFailure(input)
        );
        // ONE set of session outcome doors (plan v5 T2): an automation's
        // GRANTED complete_outcome / post_evidence / reevaluate_criterion
        // reaches the same api functions the approval executor applies.
        // Fail-closed: unregistered, the step throws.
        registerSessionOutcomeDoor(api.sessionOutcomeDoor);
        // The door report counts an automation's ruled output steps.
        // Unfilled, the step just runs.
        registerDoorReporter(api.reportStepDoor);
        // ONE agent-wake spine: an automation's `channel_message` with
        // `wakeAgent: true` reaches `triggerAutoRespond` — the SAME door
        // every IS auto-respond uses (`a2ai-one-door` tripwire forbids a
        // second enqueue) — through this slot, because @synap/jobs cannot
        // import @synap/api. Unfilled, the slot refuses the wake BEFORE the
        // message is posted, so this registration is what makes the feature
        // reachable at all.
        registerAgentWaker((req) => api.triggerAutoRespond(req));
        registerMailFeedRunner(() => api.runMailFeed());
        registerCalBackfillRunner(() => api.runCalBackfill());
        // Captures saved without AI, structured once it answers again.
        registerDegradedCaptureSweepRunner(() => api.sweepDegradedCaptures());
        // Fireflies: webhook-triggered ingest + the backfill safety net both
        // delegate to api-side runners (executeCapability + recordInboundMessage).
        registerFirefliesIngestRunner((input) => api.runFirefliesIngest(input));
        registerFirefliesBackfillRunner(() => api.runFirefliesBackfill());
        // Messaging: the silent history import and the webhook
        // self-registration (messaging-sync.ts) run api-side code.
        registerMessagingHistoryImportRunner((input) =>
          api.runMessagingHistoryImport(input)
        );
        registerMessagingWebhookEnsureRunner(() =>
          api.runMessagingWebhookEnsure()
        );
        registerLinkedinReachSweepRunner(() => api.runLinkedinReachSweep());
        // Session recall (on start / the sweep floor) delegates to the
        // api-side runner — requested by session synap-68.
        registerSessionRecallRunner((d) => api.runSessionRecall(d));
        registerEndedRunGrader((d) => api.gradeEndedRun(d));
        registerGoalCounter((trackId) => api.recheckGoal(trackId));
        // The goal loop's hourly re-check (W4) rides the focus-session
        // reaper's tick: no scheduler of its own.
        registerGoalLoopSweeper(() => api.sweepGoalLoops());
        // The session lifecycle (C6) rides the same tick: met work closes,
        // work waiting on a merge is held, a week-stale unowed agent
        // session is cancelled, an ended run closes — and the stale sweeps
        // leave runs to their run (the kind's RUN predicate).
        registerSessionLifecycleSweeper({
          sweep: () => api.sweepSessionLifecycle(),
          runSessionWhere: () => api.runSessionWhere(),
        });
        // Inbound attachments: fetch bytes off the sensor path → GOVERNED
        // file door → link to channel + message (IoC across the api↔jobs dep).
        registerInboundAttachmentIngestRunner((input) =>
          api.runInboundAttachmentIngest(input)
        );
        // Entity media copy: the reactor enqueues after an entity write;
        // the api-side runner fetches + stores + records systemData.media.
        registerEntityMediaCopyRunner((input) => api.runEntityMediaCopy(input));
        // ONE observation writer: an automation's `record_observation`
        // step records an outside fact (a GitHub webhook read into
        // `dev.pr_merged`) through the observation door's own checks.
        // Fail-closed: unregistered, the step throws.
        registerObservationDoor((input) =>
          api.recordObservationFromAutomation(input)
        );
        // The Discord mirror pass. Google Calendar events reach it as Synap
        // `event` entities landed by the connection sync — never straight
        // to Discord.
        registerEventSyncRunner(() => api.runEventSync());
        // ONE connection sync door: a triggered job (connect / CP webhook
        // poke) names its provider + connection; the scheduled tick names
        // none and walks every sync-enabled connection.
        registerConnectionSyncRunner((data) =>
          data.provider
            ? api.runConnectionSync({
                provider: data.provider,
                connectionId: data.connectionId,
                workspaceId: data.workspaceId,
                reason: data.reason,
              })
            : api.runScheduledConnectionSyncs(data.reason ?? "cron")
        );
        // D7: a key-bound webhook's domain events are delivered only when
        // the key's grant reads the subject — the API's access layer.
        // Unfilled, the fan-out sends key-bound subscriptions nothing.
        registerKeyGrantAudience((s) => api.keyGrantReadsSubject(s));
        registerExternalAgentPoller(() => api.pollExternalAgentRuns());
        // Compute leases: destroy each machine at its time to live.
        registerComputeLeaseSweeper(() => api.releaseExpiredComputeLeases());
        // Learning loop: the tighten recommender (was verb-only) and the
        // prompt-version regression scan run on daily crons. Both slots
        // are fail-closed — unregistered, the job throws.
        registerTightenRecommender(() => api.recommendTightenForAllAgents());
        registerPromptVersionRegressionScanner(() =>
          api.notifyPromptVersionRegressions()
        );
        // ONE cron, two reasons to walk the pending table. `scanStale`
        // detects a workspace that disappeared; `expireLapsed` detects time
        // passing. Separate detections, deliberately sharing the 6h tick
        // rather than adding a second cron over the same rows.
        registerStaleProposalRunner(async () => {
          // Settled independently: a throw in one detection must not
          // silently switch the other off until someone reads the log.
          const [stale, lapsed] = await Promise.allSettled([
            api.scanStaleProposals(),
            api.expireLapsedProposals(),
          ]);
          for (const [name, r] of [
            ["scanStaleProposals", stale],
            ["expireLapsedProposals", lapsed],
          ] as const) {
            if (r.status === "rejected")
              log.error(
                { err: r.reason },
                `${name} failed on the stale-proposal tick`
              );
          }
          return { stale, lapsed };
        });
        registerCleanupPackRunner(() => api.fileCleanupPacks());
        // The ONE notification write door, reached from jobs. Until this
        // call, three jobs producers inserted into `notifications` directly,
        // so preferences never applied to them and they never pushed — and
        // because `agent.task_failed` and `ai.proactive.insight` ALSO have
        // compliant producers in packages/api, those two types were
        // PARTIALLY governed: a mute silenced some emissions and not
        // others, which reads as flakiness rather than as a bug.
        registerNotificationCreator((input) =>
          api.NotificationService.create(input)
        );
        registerSessionRecapRunner((input) => api.runSessionRecap(input));
        registerNeedsYouProjector((job) => api.projectNeedsYouTarget(job));
        registerNeedsYouShadowTick(() => api.runNeedsYouShadowTick());
        // The 2-minute IS health cron used to only log a degraded verdict.
        // It now nudges the operator through the SAME connector-health door
        // (in-app + Discord notice, 6h dedup) across the api↔jobs dep.
        registerServiceHealthNotifier((input) =>
          api.notifyIntelligenceServiceUnhealthy(input)
        );
        // A durable event parked after its 12th try: one bell card per type
        // per UTC day for the pod's owner and admins, its count bumped.
        registerParkedEventsSignal(async (types) => {
          await api.raiseParkedEventSignals(types);
        });
        log.info(
          "Registered capability / mail-feed / event-sync / session-recap / signal handlers (IoC)"
        );
      }
    },
  },
  {
    key: "pg-boss-workers",
    runsIn: WORKER_SIDE,
    phase: "listening",
    why: "the job workers, pg-boss maintenance and its cron clock run in one process; after the slots, so no job runs before the function it needs is filled",
    async start(ctx) {
      if (ctx.localMode) return;
      // Start pg-boss job queue
      try {
        const { startBoss, registerAllWorkers } = await import("@synap/jobs");
        await startBoss();
        await registerAllWorkers();
        ctx.boss.started = true;
      } catch (err) {
        ctx.log.error(
          { err },
          "Failed to start pg-boss (non-fatal, side-effects will be unavailable)"
        );
      }
    },
  },
  {
    key: "outbox-owed-listener",
    runsIn: ["all", "worker"],
    phase: "listening",
    detached: true,
    why: "delivers an owed fact right after its commit (migration 0552 NOTIFY) instead of at the sweeper; its reactors register in this phase",
    async start({ localMode, log }) {
      if (localMode) return;
      // Pollers-vs-push plan step 5: the ONE dispatcher of owed facts, on the
      // background side (the sweeper's own). The claim keeps it exactly-once
      // beside an inline dispatch and the sweeper, which stays the safety net.
      const { startOutboxOwedListener } = await import("@synap/events");
      startOutboxOwedListener().catch((err) => {
        log.error(
          { err },
          "Outbox owed listener failed to start (non-fatal, the sweeper delivers)"
        );
      });
    },
  },
  {
    key: "boot-one-shots",
    runsIn: WORKER_SIDE,
    phase: "listening",
    why: "once per boot of the background side: a split pod must not notify twice",
    async start({ boss, log }) {
      // 0530: the agent identity index without the role replaces 0395's once
      // no place holds two agents (the migration kept 0395's on a pod that
      // had some; each is shown to its person as a roster cleanup item).
      // Non-fatal and needs no pg-boss: the code works with either index.
      void import("@synap/database")
        .then(({ db, ensureAgentPlaceIndex }) => ensureAgentPlaceIndex(db))
        .then((r) => {
          if (r.state === "held")
            log.warn(
              { places: r.groups.length },
              "0530: places still hold several agents of one program; the place index waits until one agent per place is kept"
            );
          else if (r.state === "busy")
            log.warn(
              "0530: the users table stayed locked; the agent place index swap tries again at the next boot"
            );
          else if (r.state === "swapped")
            log.info("0530: the agent place index replaced 0395's");
        })
        .catch((err) =>
          log.warn({ err }, "0530: the agent place index check failed")
        );
      // Whose each personal request is: read at boot, undecided ones first,
      // so a request is shown to its person without waiting for the 6-hourly
      // sweep. A run is bounded; at boot it runs again while one stops at its
      // bound and still reads something (a request that cannot be read stays
      // behind and never holds the others back). Needs no pg-boss; a failed
      // sweep runs again with that tick.
      void import("@synap/api")
        .then(async ({ settlePersonalRequests }) => {
          const total = { read: 0, handedToPerson: 0, runs: 0 };
          for (;;) {
            const r = await settlePersonalRequests();
            total.read += r.read;
            total.handedToPerson += r.handedToPerson;
            total.runs++;
            if (!r.more || r.read + r.handedToPerson === 0) return total;
          }
        })
        .then((r) => {
          if (r.read > 0 || r.handedToPerson > 0)
            log.info(r, "Personal requests settled at boot");
        })
        .catch((err) =>
          log.warn({ err }, "Personal requests not settled at boot")
        );
      if (!boss.started) return;
      const { getBoss } = await import("@synap/jobs");
      const { MESSAGING_WEBHOOK_ENSURE_QUEUE } =
        await import("@synap/jobs/workers/messaging-sync.js");
      const { readLastUpdate } = await import("../pod-updates/index.js");
      const { startHealNoticeWatch } = await import("../status/heal-events.js");
      const api = await import("@synap/api");
      // Deferred and non-fatal: check the webhook a minute after boot
      // rather than waiting for the hourly cron.
      try {
        await getBoss().send(
          MESSAGING_WEBHOOK_ENSURE_QUEUE,
          {},
          { startAfter: 60 }
        );
      } catch (err) {
        log.warn(
          { err },
          "messaging-webhook-ensure boot check not queued (non-fatal)"
        );
      }
      // An automation the previous version turned off and had not announced.
      void api
        .announceUntoldBrokenAutomations()
        .then((told) => {
          if (told > 0) log.info({ told }, "Broken automations announced");
        })
        .catch((err) =>
          log.warn({ err }, "Broken automations not announced at boot")
        );
      // U4: a rollback recreates the backend, so this boot is when the
      // owner learns an update did not land. Once per update id per
      // admin (idempotent on the notification rows); a failed or absent
      // read notifies nobody — it is logged, never guessed.
      void readLastUpdate()
        .then((r) => {
          if (r.read === "failed") {
            log.warn(
              { error: r.error },
              "Could not read the last update outcome"
            );
            return;
          }
          if (r.read === "ok") {
            // A failure tells the owner; a success is a fact the pod
            // records (`dev.deployed`) so automations can follow it.
            return Promise.all([
              api.notifyPodUpdateOutcome(r.outcome),
              api.recordPodDeployed(r.outcome),
            ]).then(() => undefined);
          }
          return undefined; // read === "absent": no update recorded yet
        })
        .catch((err) =>
          log.warn({ err }, "Update outcome notification failed")
        );
      // G7b: the host's self-heal (`synap heal`) records each restart,
      // and why, in deploy/state/events.jsonl. Read now (a heal restart
      // of this backend is what led to this boot) and every 5 min (a
      // restart of another service, a spent budget); the owner and
      // admins are told once (`pod-heal-notice.ts`). The timer is
      // unref'd and the process exits on SIGTERM, so it needs no stop.
      startHealNoticeWatch({
        notify: (events) => api.notifyPodHealEvents(events),
        warn: (obj, msg) => log.warn(obj, msg),
      });
    },
  },
  {
    key: "cron-schedules",
    runsIn: WORKER_SIDE,
    phase: "listening",
    why: "the cron rows are written where the cron clock (pg-boss schedule) runs",
    async start({ boss, log }) {
      if (!boss.started) return;
      const { registerCronSchedules } = await import("@synap/jobs");
      await registerCronSchedules();
      log.info("pg-boss job queue started with all workers registered");
    },
  },
  {
    key: "media-backfills",
    runsIn: API_SIDE,
    phase: "listening",
    why: "they wait on the startup hooks (API side) and enqueue through pg-boss",
    async start({ boss, log }) {
      if (!boss.started) return;
      const { startupHooksSettled } = await import("../startup-hooks.js");
      // Media-copy BACKFILL: entities written before the reactor
      // existed never got a pod copy of their images. Once the startup
      // reconciles have stamped every kind's presentation, enqueue the
      // SAME per-entity copy job for each one that owes media — spread
      // out, resumable, stamped on pod_settings so a later boot is a
      // no-op until the media scope changes. Off the boot path.
      void startupHooksSettled
        .then(async () => {
          const { backfillEntityMediaCopies } = await import("@synap/api");
          const r = await backfillEntityMediaCopies();
          if (r.status === "completed")
            log.info(r, "Media-copy backfill enqueued");
        })
        .catch((err) =>
          log.warn(
            { err },
            "Media-copy backfill failed (non-fatal; resumes next boot)"
          )
        );

      // Library thumbnail BACKFILL: items read before the Library copied
      // media hold no pod copy, and clients draw a thumbnail only from one.
      // Their card image goes through the SAME copy door, one at a time,
      // rate-limited and capped per boot (resumes next boot); an expired
      // link is recorded on the item as a failed copy. Off the boot path.
      void startupHooksSettled
        .then(async () => {
          const { backfillLibraryItemMedia } = await import("@synap/api");
          const r = await backfillLibraryItemMedia();
          if (r.status !== "already-complete")
            log.info(r, "Library media backfill ran");
        })
        .catch((err) =>
          log.warn(
            { err },
            "Library media backfill failed (non-fatal; resumes next boot)"
          )
        );
    },
  },
];

/** The starters a role runs in one phase, in table order. */
export function startersFor(
  role: ProcessRole,
  phase: BootPhase,
  starters: readonly BackgroundStarter[] = BACKGROUND_STARTERS
): BackgroundStarter[] {
  return starters.filter(
    (s) => s.phase === phase && (s.runsIn as readonly string[]).includes(role)
  );
}

/**
 * Run a role's starters for one phase, in table order: a detached starter is
 * kicked off, any other is awaited. A failure is logged and never stops the
 * boot, as each of these was non-fatal in index.ts.
 */
export async function startBackground(
  ctx: StarterContext,
  phase: BootPhase,
  starters: readonly BackgroundStarter[] = BACKGROUND_STARTERS
): Promise<string[]> {
  const started: string[] = [];
  for (const s of startersFor(ctx.role, phase, starters)) {
    started.push(s.key);
    const fail = (err: unknown) =>
      ctx.log.error(
        { err, starter: s.key },
        "Background starter failed (non-fatal)"
      );
    if (s.detached) {
      void Promise.resolve()
        .then(() => s.start(ctx))
        .catch(fail);
      continue;
    }
    try {
      await s.start(ctx);
    } catch (err) {
      fail(err);
    }
  }
  return started;
}

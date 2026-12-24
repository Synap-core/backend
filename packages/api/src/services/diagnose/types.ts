/**
 * The `diagnose` door — output shapes.
 *
 * `diagnose` is the third canonical agent door (after `ask` = recall and
 * `capture` = write): "understand what's happening / what's wrong". Like
 * `capture`, its MODE is derived from the PAYLOAD shape, never from a tool name
 * the agent has to choose (see ./index.ts for the routing table).
 *
 * Every read underneath reuses an existing primitive (the runs substrate,
 * `collapseProposalsToClusters`, the pending-proposal reads); these types are
 * only the door's own composed view-models.
 */

import type {
  FlowType,
  UnifiedRun,
  UnifiedRunDetail,
  RunGroup,
} from "../runs/types.js";

/** A diagnosable class — the CLASS mode surfaces (`diagnose({ type })`). */
export type DiagnoseClass =
  | "proposal"
  | "session"
  | "capability"
  | "agent"
  | "entity"
  | "run"
  /**
   * The workspace LANDSCAPE — "do I have too many workspaces?", answered with
   * evidence (per-workspace kinds + counts, pairwise profile-slug overlap,
   * empty/duplicate-name/no-identity flags). Added because the pod could not
   * answer a structural question about its own organising dimension: the read
   * was only reachable by raw SQL against Postgres.
   */
  | "workspace"
  /**
   * API USAGE (0364) — calls per key / client / conversation / limiter class /
   * outcome over a window (`api_usage_buckets`). Pod admins only.
   */
  | "usage"
  /**
   * POD HEALTH sections (plan 8e355eba, W1): the stored readings of the
   * registered health metrics of the section, each with its daily trend,
   * and the section's mark (`./health-section.ts`). Pod admins only.
   */
  | "work"
  | "reactions";

/** The kinds `resolveObjectKind` can detect for a bare id. */
export type ObjectKind =
  | "proposal"
  | "session"
  | "capability"
  | "agent"
  | "automation_run"
  | "playbook_run"
  | "entity"
  /**
   * A saved VIEW and a DOCUMENT. Added when `/resolve/:id` (the `synap open
   * <bare-id>` door) stopped keeping its own second probe list and started
   * calling `resolveObjectKind`: those two kinds existed ONLY in that weaker,
   * unguarded list, so the union of the two lists is what this prober now owns.
   */
  | "view"
  | "document"
  /**
   * A WORKSPACE — the pod's own organising lens. It was the one kind the pod is
   * structured by that `diagnose` could not explain (`diagnose({id:<wsId>})`
   * answered "No diagnosable object found" on the live pod).
   */
  | "workspace"
  /**
   * A PROJECT (`projects` table), a CHANNEL (`channels`), a PLAYBOOK template
   * (`playbooks` — the definition, not a run) and an AUTOMATION definition
   * (`automations` — not a run). Added when the public `/open/:id` bounce
   * stopped keeping its own private probe list (2026-10-12): those ids had a
   * browser door but no resolver, so a bare `/open/<id>` for a playbook or an
   * automation dead-ended in the app, and a project/channel could only be
   * resolved by that unfloored public list.
   */
  | "project"
  | "channel"
  | "playbook"
  | "automation"
  /**
   * A GOAL (`project_tracks`; people say "Goal", the machine name stays
   * `track`). Every `/open/<id>` an agent hands out for a goal resolved to
   * `unknown` — pod-admin said "Nothing here" for a live goal, and the apps'
   * bare-id links dead-ended — though each app has a `track` door.
   */
  | "track"
  /**
   * A completed external-dispatch send (messaging.external.send / provider
   * proxy call) — resolved ONLY via its `correlationId` (there is no separate
   * row; see resolve-object-kind.ts's correlationId fallback). Wave 2 of the
   * universal-sink plan (`connectors/external-dispatch.ts`).
   */
  | "external_send";

/** A single global-health section verdict. */
export type HealthStatus = "ok" | "attention" | "degraded";

/** One section of the whole-pod health read. */
export interface HealthSection {
  key:
    | "stuck_runs"
    | "failed_flows"
    | "review_backlog"
    | "duplicate_proposals"
    | "capabilities"
    | "agent_activity"
    /**
     * How often the human says YES when the pod asks. Present only when the
     * signal was computed (see `GlobalSignals.reviewQueue`) — absent means
     * "not measured", never "0%".
     */
    | "review_queue"
    /**
     * System-profile schema vs the seed: undeclared base links, workspace
     * twins of system kinds, outstanding retirements. Present only when
     * computed (see `GlobalSignals.schemaContract`).
     */
    | "schema_contract"
    /**
     * What the pod accumulated and nothing retires: zero-entity kinds, twins,
     * duplicate relation types, never-run automations, long-idle work sessions,
     * long-waiting objectWork proposals. Present only when computed (see
     * `GlobalSignals.schemaHygiene`).
     */
    | "schema_hygiene"
    /**
     * Intake runs grouped by run-manifest prompt version: review outcomes and
     * newer-vs-previous regressions. Present only when computed (see
     * `GlobalSignals.qualityByPromptVersion`); an unreadable signal says so.
     */
    | "quality_by_prompt_version"
    /**
     * The pod's host and database resources against their alert thresholds
     * (plan P3, G10; `./resources.ts`). Present only for a pod admin (see
     * `GlobalSignals.resources`); an unreadable read says so.
     */
    | "resources";
  status: HealthStatus;
  /** Plain-language one-liner — honest-empty aware ("no stuck runs"). */
  headline: string;
  /** Structured evidence for the section (counts, samples). */
  detail: Record<string, unknown>;
}

/** GLOBAL mode — whole-pod health. */
export interface GlobalHealthReport {
  mode: "global";
  status: HealthStatus;
  /** One paragraph a human can read; says "all clear" when nothing is wrong. */
  summary: string;
  /** `idleMinutes` present only when the progress-based signal was computed. */
  thresholds: { stuckHours: number; idleMinutes?: number };
  scope: { workspaceId: string | null };
  sections: HealthSection[];
}

/** The pod-side, agent-system-agnostic behavioural scorecard. */
export interface AgentScorecard {
  mode: "agent";
  agentId: string;
  agentName: string | null;
  agentType: string | null;
  /**
   * Proposals counted on this card: every one the agent filed inside
   * `window` (the same number as `counts.total`). Counted in SQL, never capped.
   */
  sampled: number;
  /**
   * The period every count and rate on this card covers: the last
   * `days` days, from `from` to `to` (ISO timestamps). The same 7 days as the
   * Agents page's "N writes · 7d".
   */
  window: { from: string; to: string; days: number };
  /**
   * `rates.duplicateRate` alone is a SAMPLE: clustering needs every payload, so
   * it reads the newest `size` proposals of the window (at most `limit`). When
   * `size` < `counts.total`, older proposals of the window are not in it.
   */
  duplicateSample: { size: number; limit: number };
  counts: {
    total: number;
    pending: number;
    /** FULLY approved — every item of the package was applied. */
    approved: number;
    /**
     * Approved with at least one item DENIED (per-item dispositions). The row
     * stores plain `"approved"`; this is the only place the gutting shows.
     * Excluded from `approved` so a partial apply is never scored as a full
     * endorsement.
     */
    partiallyApproved: number;
    rejected: number;
    revised: number;
  };
  rates: {
    /** FULLY approved (incl. auto) / total — partial applies excluded. */
    approveRate: number;
    /** partially approved / total */
    partialApproveRate: number;
    /** rejected / total */
    rejectRate: number;
    /** share of proposals a human revised before it resolved */
    reviseRate: number;
    /** share of the `duplicateSample` landing in a same-shape cluster (size > 1) */
    duplicateRate: number;
  };
  /** Top rejection reasons, most frequent first. */
  rejectionReasons: Array<{ reason: string; count: number }>;
  /** Daily-cap posture. The cap is PER-AGENT (scales with this agent's own
   *  trust — see `agentProposalCap`), not shared across the owner's roster. */
  dailyCap: { pendingCount: number; cap: number; atOrOverCap: boolean };
}

/** CLASS mode — a diagnosable class as a product surface. */
export interface ClassReport {
  mode: "class";
  type: DiagnoseClass;
  summary: string;
  detail: Record<string, unknown>;
}

/** OBJECT mode — one object's state + why. */
export interface ObjectReport {
  mode: "object";
  kind: ObjectKind;
  id: string;
  summary: string;
  state: Record<string, unknown>;
  /** The "why" trace where one exists (run activity, rejection reason, …). */
  why: Record<string, unknown> | null;
}

/**
 * CAPABILITY-COMPOSITION mode — "what did this installed capability materialize,
 * and is it healthy?". Returned when OBJECT mode resolves a real `capabilities`
 * row (a container). FROZEN shape — a parallel frontend consumes it verbatim, so
 * do NOT reshape it. Members are the capability's `member_of` graph (now complete
 * with playbook/automation after the T5 wiring); `wired` flags a member missing
 * its own edges (a verb with no parent tool, an archived flow); `health` rolls up
 * run health over the materialized playbook/automation flows; `gaps` is the
 * human-readable list of what is unwired.
 */
export interface CapabilityComposition {
  id: string;
  name: string;
  /** The container's own `capabilities.description` column, verbatim.
   *  `null` when absent — never fabricated. */
  description: string | null;
  approved: boolean;
  /**
   * The container's own `capabilities.workspaceId` — `null` for a pod-wide
   * capability. ADDITIVE (optional: single-object callers that don't load it
   * simply omit it). Exists so the UI can label/distinguish two same-named
   * installs living in different workspaces (the "two identical Discord Bot
   * cards" bug) — never used to change which rows this builder returns.
   */
  workspaceId?: string | null;
  /**
   * Resolved `workspaces.name` for `workspaceId`, batched in LIST mode only
   * (`listCapabilityCompositions`) — cheap, one extra query for the whole
   * page. `undefined` when not resolved (single-object callers), `null` when
   * `workspaceId` is null (pod-wide).
   */
  workspaceName?: string | null;
  /**
   * ADD-ON (founder decision D6): the base capability this container extends
   * (`capability --extends--> capability`), batched in LIST mode only. `null`
   * when it is not an add-on, or its base is not visible to the reader;
   * `undefined` from single-object callers that do not load it.
   */
  extends?: { id: string; name: string } | null;
  provenance: { templateKey?: string; contentHash?: string } | null;
  members: Array<{
    kind: "tool" | "skill" | "playbook" | "automation";
    id: string;
    name: string;
    wired: boolean;
  }>;
  health: {
    status: "ok" | "degraded" | "failed" | "unknown";
    failedRuns: number;
    stuckRuns: number;
    lastRunAt?: string;
  };
  gaps: string[];
  /**
   * Producer mode — "standing" (always-on, e.g. a bridge) vs "callable"
   * (invoked per-run) vs "unknown". Lets a "Bridges" listing filter standing
   * capabilities without an N+1 (see `deriveCapabilityMode`).
   */
  mode: "standing" | "callable" | "unknown";
  modeSource: "declared" | "derived_transport" | "derived_produced" | "unknown";
  /**
   * Product classification — "does this capability maintain a real connection
   * to an external system?" (drives the Bridges LIST). DISTINCT from `mode`
   * (standing/callable, drives HEALTH semantics): a connected provider with no
   * produced channels (e.g. Google Workspace) is `isBridge:true` but may still
   * read `mode:'unknown'` (no liveness signal yet) — that split is correct, not
   * a bug. True iff ANY: declared `metadata.mode==='standing'`; a member tool
   * `config.transport==='bridge'`; the capability PRODUCES ≥1 channel; or a
   * member tool is a connected provider (`kind==='provider'`, a Nango OAuth
   * account) — never an invocable `'api'`/`'builtin'`/`'mcp'`/`'script'` tool.
   */
  isBridge: boolean;
  /**
   * Directional flow — the honest ingest/callable PAIR (distinct from `mode`,
   * which is a single standing/callable/unknown enum that NEVER concludes
   * callable). Lets a UI toggle (ingest / callable / both) and per-verb
   * placement render truthfully instead of guessing:
   *   - `ingest`   — the capability brings data IN: it is standing (`mode`),
   *                  declares `metadata.emits`, or PRODUCES ≥1 channel.
   *   - `callable` — the capability exposes ≥1 catalog verb (a resolved member
   *                  skill — the SAME `verbs[]` source `buildCapabilityCatalog`
   *                  folds into a card).
   *   - `kind`     — both → "both"; ingest only → "ingest"; callable only →
   *                  "callable"; NEITHER → "unknown" (honest fallback, never a
   *                  guessed default).
   * ADDITIVE: existing consumers that ignore it are unaffected.
   */
  direction: {
    ingest: boolean;
    callable: boolean;
    kind: "ingest" | "callable" | "both" | "unknown";
  };
  /**
   * Best-effort, NORMALIZED read of a member tool's provider-specific
   * extraction config (currently only the Discord bot template populates
   * this — `tools.metadata.discord.*`; see `normalizeExtractionPolicy` in
   * capability-composition.ts). Provider config shapes vary, so only keys
   * that are present and the right type are included; `null` when NONE of
   * the recognized keys are present anywhere across the member tools — the
   * rail then renders nothing rather than an empty shell. Never fabricated.
   */
  extractionPolicy: {
    reactCapture?: boolean;
    captureFlows?: number;
    eventSync?: boolean;
    captureChannel?: string | null;
  } | null;
}

/** Today's run-feed / per-run behaviour, preserved verbatim (back-compat). */
/**
 * One row of a run feed a key the grant fences reads: only fields the grant
 * bounds. No project, subject, room, replay or `where` (a computer's name),
 * which are read beside the bounded row.
 */
export interface GrantedRunRow {
  id: string;
  flowType: FlowType;
  flowId: string | null;
  flowName: string;
  status: UnifiedRun["status"];
  startedAt: Date;
  completedAt: Date | null;
  lastActivityAt: Date | null;
  workspaceId: string | null;
}

/** A run feed for a fenced key: said to be "of what the key reads", never a bare empty. */
export interface GrantedRunFeedReport {
  mode: "granted-run-feed";
  scope: string;
  runs: GrantedRunRow[];
}

export interface RunFeedReport {
  mode: "run-feed";
  runs: UnifiedRun[];
}
export interface RunDetailReport {
  mode: "run-detail";
  detail: UnifiedRunDetail;
}
export interface RunGroupsReport {
  mode: "run-groups";
  groups: RunGroup[];
}

export interface DiagnoseError {
  error: string;
}

/**
 * What a key the grant fences gets for `diagnose({})`: a summary over what its
 * grant reads (the review queue and the running sessions), each part either
 * counted or WITHHELD, never 0 for a part the key cannot read.
 */
export interface GrantedSummaryReport {
  mode: "granted-summary";
  summary: string;
  detail: { proposals: ClassReport; sessions: ClassReport };
}

export type DiagnoseResult =
  | GrantedSummaryReport
  | GrantedRunFeedReport
  | GlobalHealthReport
  | AgentScorecard
  | ClassReport
  | ObjectReport
  | CapabilityComposition
  | RunFeedReport
  | RunDetailReport
  | RunGroupsReport
  | DiagnoseError;

export type { FlowType };

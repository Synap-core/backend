/**
 * SPACE HEALTH — the space design rules as findings with evidence (space
 * contract lot L4; plan 97135f3c §5, founder spec 3c7c61cf).
 *
 * It lives INSIDE `synap_diagnose` (workspace object mode), not in a new tool.
 * The checks read the space CONTRACT (`readSpaceContract`, L1) and add only
 * what the contract does not carry: each playbook's schedule, the entity-id
 * properties of the space's kinds, the ignores. The statuses a stage names that
 * its lifecycle does not declare are `flow.of`'s own `undeclaredStatuses` (one
 * derivation: trimmed, `onApproved` read through `stageOnApproved`), carried on
 * the contract.
 * "Stuck" is the watcher's own fact (`flow.of` `states[].stuck`, carried on the
 * contract): this file never states a second stuck rule.
 *
 * Every check says where it stands, never folding one state into another:
 *   ok           the source was read and nothing deviates;
 *   findings     it deviates: each finding has a tier, evidence, a one-line fix;
 *   missing      the space declares nothing for the check (no lifecycle, no
 *                skill, no rule): a fact, never an error and never invented;
 *   cannot_tell  the read was capped or withheld: NOT "none";
 *   unavailable  the read FAILED. The other checks still ran.
 *
 * Tiers (errors only for what makes the machinery wrong, never style):
 *   error  a playbook stage names a status its kind's DECLARED lifecycle does
 *          not declare (the stage cannot move its subject). A kind with no
 *          lifecycle is not judged: `flow.of` derives nothing there;
 *   warn   the design drifts from the contract (overlap on one cadence, an
 *          unread rule, a relation that creates no link, a status nobody
 *          moves on the MAIN kind, more than 8 playbooks, two always-on
 *          skills, things stuck);
 *   info   worth a look, often deliberate (two playbooks entering one status
 *          may be a hand-off; an ownerless status on a helper kind).
 *
 * An IGNORE is `settings.healthIgnores[<finding key | check id>] =
 * { reason }` on the space (an existing store: the space's own settings; no
 * table). An ignored finding is listed under `ignored` with its reason, never
 * dropped, with its tier, and `ignoredTiers` counts them (a reader sees
 * "error: 0 (1 ignored)"). An ignore by check id never covers an `error`
 * (say so, ignore the error by its own key); an ignore with no reason is
 * refused; an ignore on a check that was not evaluated says "not evaluated".
 *
 * CHANGES: a read door stores nothing, so there is no last-run diff. `changes`
 * says which findings rest on a definition touched since `since` (default 7
 * days): derived from the evidence's own `updatedAt`.
 *
 * UNJUDGED: beside `tiers`, `unjudged` counts the checks that could not judge
 * (`missing`, `cannot_tell`), so "0 warnings" is never read as "all judged".
 * A check that could not judge is still not a warning: tiers are unchanged.
 *
 * PRODUCED vs DECLARED: what a playbook says it makes (its `expectedOutputs`,
 * playbook and stage level, through the ONE rule `playbookOutputKinds`) against
 * what its recent runs made (each record a run creates gets a session→entity
 * `produced` link). A run is one that ENDED: closed or failed (a failed run
 * is a run that made nothing it owed, never invisible); a cancelled run is
 * not counted. The window is the last {@link OUTPUT_WINDOW_RUNS} runs within
 * {@link OUTPUT_WINDOW_DAYS} days, whichever is smaller. A playbook that
 * declares nothing, or had no run in the window, is not judged.
 *
 * OUTPUTS UNDECLARED (founder, decision D3 option A): ONE targeted warning for
 * a space that works (its own playbook or an automation) yet declares no
 * output anywhere: no `intent.produces` (nor `intent.primary`) and no
 * `expectedOutputs` on any of its playbooks. A library (no playbook, no
 * automation) never fires. This is not "missing is a warning": every other
 * check still reports a missing declaration as a fact.
 *
 * SURFACE OVER BUDGET (design aa6166ee, observe only): the frames drawn in
 * this space (cells and pages whose reads the frame read door logged in it)
 * whose p90 reads per LOAD over the last {@link FRAME_LOAD_WINDOW_DAYS} days
 * pass the default read budget (`CELL_BRIDGE_DEFAULT_READ_BUDGET`: 20 calls,
 * depth 4). Only rows with a load id count (a read logged without one is not
 * a load); no load at all is `cannot_tell`, never "ok". Tier INFO
 * (principled default, named so it can be overridden): the budget is
 * observed, not enforced, and a surface declares no budget of its own yet,
 * so a heavy surface is worth a look, not yet drift from a contract.
 */

import { TERMINAL_LIFECYCLE_CATEGORIES } from "@synap-core/types/lifecycle";
import type { ContractKindPath, SpaceContract } from "./space-contract.js";

const TERMINAL: readonly string[] = TERMINAL_LIFECYCLE_CATEGORIES;

export type HealthTier = "info" | "warn" | "error";

export const HEALTH_CHECK_IDS = [
  "playbook-overlap",
  "playbook-budget",
  "rule-without-reader",
  "relation-as-property",
  "status-without-owner",
  "playbook-undeclared-status",
  "always-on-skills",
  "items-stuck",
  "produced-vs-declared",
  "outputs-undeclared",
  "surface-over-budget",
] as const;
export type HealthCheckId = (typeof HEALTH_CHECK_IDS)[number];

/**
 * The ONE reading of an ignore request, shared by the router (before the gate)
 * and the proposal executor (at approval): the trimmed key, and the trimmed
 * reason (`null` = remove the ignore). A reason is required to record one.
 */
export function normalizeHealthIgnore(input: {
  key: string;
  reason?: unknown;
  clear?: unknown;
}): { key: string; reason: string | null } | { refusal: string } {
  const key = typeof input.key === "string" ? input.key.trim() : "";
  const refusal = healthIgnoreKeyRefusal(key);
  if (refusal) return { refusal };
  if (input.clear === true) return { key, reason: null };
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason === "")
    return {
      refusal:
        "A reason is required: say why this finding is accepted (the health check does not apply an ignore without one).",
    };
  return { key, reason };
}

/** Checks whose only finding key is the check id itself. */
const SINGLE_FINDING_CHECKS: readonly string[] = [
  "playbook-budget",
  "always-on-skills",
  "outputs-undeclared",
];

/**
 * Is `key` a key an ignore can name: a check id, or a finding key
 * `<check id>:<rest>` (the grammar the checks above build their keys with)?
 * `null` when it is, else the refusal, listing the valid forms: a typo is
 * refused when it is recorded instead of sitting unmatched ("matches no
 * current finding") forever. It cannot say the finding exists NOW: a finding
 * can appear later, and the reader names an ignore that matches nothing.
 */
export function healthIgnoreKeyRefusal(key: string): string | null {
  const forms = `Valid forms: a check id (${HEALTH_CHECK_IDS.join(", ")}) or a finding key "<check id>:<detail>" as synap_diagnose lists it (e.g. "relation-as-property:deal.owner").`;
  const id = HEALTH_CHECK_IDS.find((c) => key === c || key.startsWith(`${c}:`));
  if (!id) return `"${key}" is not a space health finding key. ${forms}`;
  const rest = key.slice(id.length + 1);
  if (key !== id && rest.trim() === "")
    return `"${key}" names no finding after "${id}:". ${forms}`;
  if (key !== id && SINGLE_FINDING_CHECKS.includes(id))
    return `"${id}" has one finding, keyed "${id}" with nothing after it. ${forms}`;
  if (id === "relation-as-property" && key !== id && !rest.includes("."))
    return `"${key}" is not a relation-as-property key: it reads "relation-as-property:<kind>.<property>". ${forms}`;
  return null;
}

/**
 * Soft lint on the playbooks a space owns. The floor of 5 is never checked.
 * Founder answer 5 Dec 2026 (tier by declared kinds): the warn threshold is 8,
 * or 12 for a space that handles 3 or more kinds.
 */
export const PLAYBOOK_BUDGET = 8;
export const PLAYBOOK_BUDGET_MANY_KINDS = 12;
/** A space handling this many kinds or more earns the larger budget. */
export const MANY_KINDS = 3;

/** The warn threshold for a space that handles `kinds` kinds. */
export function playbookBudgetFor(kinds: number): number {
  return kinds >= MANY_KINDS ? PLAYBOOK_BUDGET_MANY_KINDS : PLAYBOOK_BUDGET;
}
export const DEFAULT_SINCE_DAYS = 7;
/** The produced-vs-declared window: at most this many ended runs (closed or failed) per playbook... */
export const OUTPUT_WINDOW_RUNS = 5;
/** ...closed within this many days (a constant time bound on the read). */
export const OUTPUT_WINDOW_DAYS = 14;
/** Findings and evidence a check carries before it sheds whole lines. */
export const FINDINGS_PER_CHECK = 6;
export const EVIDENCE_PER_FINDING = 5;
export const IGNORED_SHOWN = 8;
/**
 * The report's own size, in characters of JSON (the MCP reply cap is 16 KB).
 * 6500 since the eleventh check (`surface-over-budget`, 11 Dec 2026): 6000
 * held ten checks.
 */
export const HEALTH_MAX_CHARS = 6500;
/** The surface-over-budget window: a constant bound on the frame read log read. */
export const FRAME_LOAD_WINDOW_DAYS = 7;

export interface HealthEvidence {
  kind:
    | "playbook"
    | "rule"
    | "property"
    | "status"
    | "skill"
    | "kind"
    | "automation"
    | "surface";
  id?: string;
  name: string;
  note?: string;
  updatedAt?: string | null;
}

export interface HealthFinding {
  /** Stable: an ignore names it. */
  key: string;
  tier: HealthTier;
  what: string;
  evidence: HealthEvidence[];
  evidenceTotal: number;
  fix: string;
  /** Rests on a definition touched since `changes.since`. */
  recent?: true;
}

export interface HealthCheck {
  id: HealthCheckId;
  status: "ok" | "findings" | "missing" | "cannot_tell" | "unavailable";
  reason?: string;
  /** Facts about what was and was not checked (kinds not read, ...). */
  notes: string[];
  findings: HealthFinding[];
  /** Findings the check produced and not ignored (`findings` may be shed). */
  total: number;
}

export interface HealthIgnored {
  key: string;
  check: HealthCheckId;
  tier: HealthTier;
  what: string;
  reason: string;
}

export interface SpaceHealth {
  workspaceId: string;
  name: string;
  derivedAt: string;
  /** The contract's own freshness stamp: this rests on that picture. */
  contractDerivedAt: string;
  tiers: { error: number; warn: number; info: number };
  /** Findings an ignore hides, by tier: an ignored error is never invisible. */
  ignoredTiers: { error: number; warn: number; info: number };
  /** Checks that could not judge (`missing`, `cannot_tell`): "0 warnings, 3 not judged". */
  unjudged: { missing: number; cannot_tell: number };
  checks: HealthCheck[];
  ignored: HealthIgnored[];
  ignoredTotal: number;
  /** Ignores refused (no reason, bad shape) and ignores matching nothing. */
  ignoreProblems: string[];
  changes: { since: string; recentFindings: number; note: string };
  /** Whole entries dropped to fit; `overflow`: still over the cap after every step. */
  shed?: {
    evidence: number;
    findings: number;
    ignored: number;
    notes: number;
    problems: number;
    overflow?: true;
  };
}

// ── inputs ──────────────────────────────────────────────────────────────────

export type Read<T> = { ok: true; value: T } | { ok: false; error: string };

export interface HealthPlaybook {
  id: string;
  name: string;
  updatedAt: string | null;
  /** The kind it works; null = none. */
  subjectProfile: string | null;
  /** Cron of its schedule while it FIRES (`playbookScheduleOf`); null = none or not firing. */
  cron: string | null;
  podWide: boolean;
  /** The kinds of output it declares (`playbookOutputKinds`); empty = none. */
  outputKinds: string[];
}

/** What one playbook's runs in the window made. */
export interface HealthPlaybookOutputs {
  playbookId: string;
  /** Its ended runs in the window, closed or failed (at most {@link OUTPUT_WINDOW_RUNS}). */
  runs: number;
  /** Of those, the runs that failed. */
  failedRuns: number;
  /** Per kind, how many of those runs produced at least one record of it. */
  produced: Array<{ kind: string; runs: number }>;
}

export interface HealthAutomationsRead {
  rows: Array<{ id: string; name: string; updatedAt: string | null }>;
  truncated: boolean;
  /** Why the key's grant does not read the space's automations whole; null = read. */
  withheld: string | null;
}

export interface HealthOutputsRead {
  /** One row per declaring playbook with at least one run in the window. */
  rows: HealthPlaybookOutputs[];
  /**
   * The declared kinds that are RECORD kinds of this space (a kind profile,
   * pod-wide or the space's own) and that the reader may read. A declared word
   * that names no kind (`document`, `pull_request`) creates no record: not judged.
   */
  recordKinds: string[];
  /** Declared record kinds the key's grant does not read: not judged. */
  withheldKinds: string[];
  /** The grouped read stopped at its cap: a produced kind may be missing. */
  truncated: boolean;
}

/** The p90 reads per load of one surface logged in the space (loads with a load id only). */
export interface HealthSurfaceLoads {
  surfaceKind: string;
  surfaceKey: string;
  /** Distinct load ids in the window. */
  loads: number;
  p90Calls: number;
  /** Null when none of its loads carried a depth. */
  p90Depth: number | null;
}

export interface HealthFrameLoadsRead {
  /** One row per surface with at least one load in the window, heaviest first. */
  rows: HealthSurfaceLoads[];
  /** The read stopped at its cap: a surface past it is not judged. */
  truncated: boolean;
  /** Why the key's grant does not read this space's frame read log; null = read. */
  withheld: string | null;
  /** The budget the rows are judged against. */
  budget: { calls: number; depth: number };
}

export interface HealthRelationProperty {
  id: string;
  slug: string;
  kind: string;
  updatedAt: string | null;
}

export interface SpaceHealthInputs {
  now: Date;
  since: Date;
  contract: SpaceContract;
  playbooks: Read<{
    rows: HealthPlaybook[];
    truncated: boolean;
    /** Why schedules were not read (a key's grant, a failed read); null = read. */
    schedulesUnread: string | null;
  }>;
  relationProperties: Read<{
    rows: HealthRelationProperty[];
    truncated: boolean;
  }>;
  /** `settings.healthIgnores` as stored (any shape: it is parsed here). */
  ignores: Read<unknown>;
  /** What the declaring playbooks' recent runs (closed or failed) made. */
  outputs: Read<HealthOutputsRead>;
  /** The space's own automations (not archived), a few of them. */
  automations: Read<HealthAutomationsRead>;
  /** The frames logged in this space, per load (`surface-over-budget`). */
  frameLoads: Read<HealthFrameLoadsRead>;
  /**
   * Why the reader's key may not read this space's playbooks whole (its
   * grant), or absent/null when it may. The playbook rows, and the contract's
   * own playbook-derived parts (statuses an owner holds, readers of a rule),
   * are then a PARTIAL picture: every check that rests on them says
   * `cannot_tell` with this reason, never `ok` and never a count of 0.
   */
  playbooksWithheld?: string | null;
}

/** The checks that rest on the space's playbooks (rows or the contract's reads of them). */
const PLAYBOOK_DERIVED: ReadonlySet<HealthCheckId> = new Set([
  "playbook-overlap",
  "playbook-budget",
  "rule-without-reader",
  "status-without-owner",
  "playbook-undeclared-status",
  "produced-vs-declared",
  "outputs-undeclared",
]);

// ── helpers ─────────────────────────────────────────────────────────────────

const TIER_RANK: Record<HealthTier, number> = { error: 0, warn: 1, info: 2 };

function finding(
  f: Omit<HealthFinding, "evidenceTotal" | "evidence"> & {
    evidence: HealthEvidence[];
  },
  since: Date
): HealthFinding {
  const sorted = [...f.evidence].sort((a, b) => a.name.localeCompare(b.name));
  const recent = sorted.some(
    (e) => e.updatedAt && new Date(e.updatedAt) >= since
  );
  return {
    ...f,
    evidence: sorted,
    evidenceTotal: sorted.length,
    ...(recent ? { recent: true as const } : {}),
  };
}

/** How often a cron runs, in the words a person uses. */
export function cadenceOf(cron: string): string {
  const f = cron.trim().split(/\s+/);
  if (f.length < 5) return "custom";
  const [m, h, dom, , dow] = f as [string, string, string, string, string];
  if (dom !== "*" && dom !== "?") return "monthly";
  if (dow !== "*" && dow !== "?") return "weekly";
  if (h === "*") return /[*/,-]/.test(m) ? "sub-hourly" : "hourly";
  // `0 */6 * * *` runs 4 times a day: it is its own cadence, not "daily".
  return /[/,-]/.test(h) ? `by-hour:${h}` : "daily";
}

function kindPaths(contract: SpaceContract): ContractKindPath[] | null {
  return contract.objects.status === "derived" ? contract.objects.value : null;
}

const NO_KINDS = (c: SpaceContract) =>
  c.objects.status === "unavailable"
    ? { status: "unavailable" as const, reason: c.objects.error }
    : {
        status: "missing" as const,
        reason:
          c.objects.status === "missing"
            ? c.objects.reason
            : "The space contract carries no kinds.",
      };

type Partial_ = Pick<HealthCheck, "status" | "reason" | "notes"> & {
  findings: HealthFinding[];
};

const done = (notes: string[], findings: HealthFinding[]): Partial_ => ({
  status: findings.length > 0 ? "findings" : "ok",
  notes,
  findings,
});

// ── the eleven checks ───────────────────────────────────────────────────────

function overlap(i: SpaceHealthInputs): Partial_ {
  if (!i.playbooks.ok)
    return {
      status: "unavailable",
      reason: i.playbooks.error,
      notes: [],
      findings: [],
    };
  const notes: string[] = [];
  const doubts: string[] = [];
  if (i.playbooks.value.truncated) {
    notes.push("playbook read stopped at its cap: overlaps may be missed");
    doubts.push("the playbook read stopped at its cap");
  }
  const unread = i.playbooks.value.schedulesUnread;
  if (unread) {
    notes.push(
      `schedules not read (${unread}): same-cadence overlaps not checked`
    );
    doubts.push(`schedules not read (${unread})`);
  }
  const rows = i.playbooks.value.rows;
  const updatedOf = new Map(rows.map((p) => [p.id, p.updatedAt]));
  const byKind = new Map<string, HealthPlaybook[]>();
  for (const p of rows)
    if (p.subjectProfile)
      byKind.set(p.subjectProfile, [
        ...(byKind.get(p.subjectProfile) ?? []),
        p,
      ]);
  const out: HealthFinding[] = [];
  for (const [kind, pbs] of [...byKind].sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    const byCadence = new Map<string, HealthPlaybook[]>();
    for (const p of pbs)
      if (p.cron)
        byCadence.set(cadenceOf(p.cron), [
          ...(byCadence.get(cadenceOf(p.cron)) ?? []),
          p,
        ]);
    for (const [cad, group] of [...byCadence].sort()) {
      if (group.length < 2) continue;
      out.push(
        finding(
          {
            key: `playbook-overlap:${kind}:${cad}`,
            tier: "warn",
            what: `${group.length} playbooks work "${kind}" on the same cadence (${cad}).`,
            evidence: group.map((p) => ({
              kind: "playbook" as const,
              id: p.id,
              name: p.name,
              ...(p.cron ? { note: p.cron } : {}),
              updatedAt: p.updatedAt,
            })),
            fix: `If they do one job, fold them into one playbook (a parameter for the difference) and archive the others; else ignore this with the reason.`,
          },
          i.since
        )
      );
    }
  }
  // The statuses each flow ENTERS are the contract's own (`flow.of` stages).
  for (const k of kindPaths(i.contract) ?? []) {
    if (k.lifecycle.status !== "derived") continue;
    const byStatus = new Map<string, Array<{ id: string; name: string }>>();
    for (const f of k.lifecycle.value.flows)
      for (const st of new Set(
        f.stages.flatMap((x) => (x.status ? [x.status] : []))
      ))
        byStatus.set(st, [
          ...(byStatus.get(st) ?? []),
          { id: f.id, name: f.name },
        ]);
    for (const [status, group] of [...byStatus].sort()) {
      if (group.length < 2) continue;
      out.push(
        finding(
          {
            key: `playbook-overlap:${k.profileSlug}:status:${status}`,
            tier: "info",
            what: `${group.length} playbooks enter the "${status}" status of "${k.profileSlug}": a hand-off, or two paths to one state.`,
            evidence: group.map((g) => ({
              kind: "playbook" as const,
              id: g.id,
              name: g.name,
              updatedAt: updatedOf.get(g.id) ?? null,
            })),
            fix: "If it is not a hand-off, keep one playbook for that status and archive the other.",
          },
          i.since
        )
      );
    }
  }
  if (out.length === 0 && doubts.length > 0)
    return {
      status: "cannot_tell",
      reason: `${doubts.join("; ")}: not "no overlap"`,
      notes,
      findings: [],
    };
  return done(notes, out);
}

function budget(i: SpaceHealthInputs): Partial_ {
  if (!i.playbooks.ok)
    return {
      status: "unavailable",
      reason: i.playbooks.error,
      notes: [],
      findings: [],
    };
  const { rows, truncated } = i.playbooks.value;
  // The space's own playbooks: its owner can fix those. Pod-wide ones usable
  // in the space are shown beside, never counted against it.
  const owned = rows.filter((p) => !p.podWide);
  const podWide = rows.length - owned.length;
  // The kinds the space handles: every entry of `intent.produces` (helpers
  // included, deduplicated) and the primary when it is not among them, as the
  // contract counts them (`totals.kinds.total`). A space the contract could not
  // read says nothing about its kinds: the budget never tightens on a failed
  // read (an empty result and a failed read are different facts).
  const kindsRead = i.contract.objects.status !== "unavailable";
  const kinds = i.contract.totals.kinds.total;
  const budgetOf = kindsRead ? playbookBudgetFor(kinds) : PLAYBOOK_BUDGET;
  if (
    !kindsRead &&
    owned.length > PLAYBOOK_BUDGET &&
    owned.length <= PLAYBOOK_BUDGET_MANY_KINDS
  )
    return {
      status: "cannot_tell",
      reason: `the space's kinds were not read: ${owned.length} playbooks is within budget only for a space that handles 3 or more kinds (up to ${PLAYBOOK_BUDGET_MANY_KINDS}), above it for one that handles fewer (up to ${PLAYBOOK_BUDGET}): not "within budget"`,
      notes: [],
      findings: [],
    };
  if (owned.length <= budgetOf) {
    return truncated
      ? {
          status: "cannot_tell",
          reason: `the playbook read stopped at its cap after ${owned.length} of this space's own: not "within budget"`,
          notes: [],
          findings: [],
        }
      : done([], []);
  }
  const tier = !kindsRead
    ? `this space's kinds were not read: the guideline is up to ${PLAYBOOK_BUDGET}, or ${PLAYBOOK_BUDGET_MANY_KINDS} for a space that handles ${MANY_KINDS} or more kinds`
    : kinds === 0
      ? `this space declares no kind: the guideline is up to ${budgetOf}`
      : `this space handles ${kinds} kind${kinds === 1 ? "" : "s"}: the guideline is up to ${budgetOf}`;
  return done(
    [],
    [
      finding(
        {
          key: "playbook-budget",
          tier: "warn",
          what: `${owned.length}${truncated ? "+" : ""} playbooks belong to this space${podWide > 0 ? ` (${podWide} pod-wide ones are also usable in it, not counted)` : ""}; ${tier}.`,
          evidence: owned.map((p) => ({
            kind: "playbook" as const,
            id: p.id,
            name: p.name,
            updatedAt: p.updatedAt,
          })),
          fix: "Merge playbooks that work one kind, archive the unused; or ignore this with a reason (a soft lint, never a refusal).",
        },
        i.since
      ),
    ]
  );
}

/** Does a guidance ref read this rule key? (slug equals the key or ends `/<key>`) */
export function refReadsRule(ref: string, key: string): boolean {
  const slug = ref.slice(ref.indexOf(":") + 1);
  return slug === key || slug.endsWith(`/${key}`);
}

function ruleReaders(i: SpaceHealthInputs): Partial_ {
  const r = i.contract.rules;
  if (r.status === "unavailable")
    return { status: "unavailable", reason: r.error, notes: [], findings: [] };
  if (r.status === "missing")
    return { status: "missing", reason: r.reason, notes: [], findings: [] };
  const t = i.contract.totals.readers;
  const complete = t.shown === t.total && !t.atLeast;
  // A reader of a rule is a playbook guidance ref (`skill:`, `kind:`...) whose
  // slug names the rule (equals its key or ends `/<key>`): `refReadsRule`.
  const unread = r.value.declared.filter(
    (key) => !r.value.readers.some((x) => refReadsRule(x.ref, key))
  );
  if (unread.length === 0) return done([], []);
  // `entity:<id>` refs name an entity by id, and the contract carries rule
  // KEYS only: one of them may be this rule. `space-start` matches on the raw
  // `skill:<key>` alone; here the doubt lowers the tier instead.
  const viaEntity = r.value.readers.some((x) => x.ref.startsWith("entity:"));
  if (!complete)
    return {
      status: "cannot_tell",
      reason: `The contract lists ${t.shown} of ${t.atLeast ? "at least " : ""}${t.total} readers: ${unread.length} rule(s) have none in the part shown, which is not "none".`,
      notes: [],
      findings: [],
    };
  return done(
    [],
    unread.map((key) =>
      finding(
        {
          key: `rule-without-reader:${key}`,
          tier: viaEntity ? ("info" as const) : ("warn" as const),
          what: `The space declares the rule "${key}" but no playbook names it in a guidance ref${viaEntity ? " (some read an entity ref, which may be it)" : ""}.`,
          evidence: [{ kind: "rule", name: key }],
          fix: `Add a guidance ref to the playbook that must follow it (skill:<slug of ${key}>, or a kind: ref whose slug is ${key}), or drop the rule.`,
        },
        i.since
      )
    )
  );
}

function relationProps(i: SpaceHealthInputs): Partial_ {
  if (!i.relationProperties.ok)
    return {
      status: "unavailable",
      reason: i.relationProperties.error,
      notes: [],
      findings: [],
    };
  const notes: string[] = [];
  if (i.relationProperties.value.truncated)
    notes.push("property read stopped at its cap");
  if (i.contract.totals.kinds.total > i.contract.totals.kinds.shown)
    notes.push(
      `only ${i.contract.totals.kinds.shown} of ${i.contract.totals.kinds.total} kinds were read`
    );
  return done(
    notes,
    i.relationProperties.value.rows.map((p) =>
      finding(
        {
          key: `relation-as-property:${p.kind}.${p.slug}`,
          tier: "warn",
          what: `"${p.kind}.${p.slug}" holds an entity id but no relation: writing it creates no link.`,
          evidence: [
            {
              kind: "property",
              id: p.id,
              name: `${p.kind}.${p.slug}`,
              updatedAt: p.updatedAt,
            },
          ],
          fix: `Declare \`relation: <slug>\` on the property in the template (or set the property def's relation def).`,
        },
        i.since
      )
    )
  );
}

/** One note for the kinds with no usable lifecycle: it never grows with the kind count. */
function lifecycleNotes(kinds: ContractKindPath[], what: string): string[] {
  const missing = kinds
    .filter((k) => k.lifecycle.status === "missing")
    .map((k) => k.profileSlug);
  const failed = kinds
    .filter((k) => k.lifecycle.status === "unavailable")
    .map((k) => k.profileSlug);
  const names = (xs: string[]) =>
    `${xs.slice(0, 3).join(", ")}${xs.length > 3 ? `, +${xs.length - 3}` : ""}`;
  return [
    ...(missing.length > 0
      ? [
          `${missing.length} kind(s) declare no lifecycle (${names(missing)}): ${what}`,
        ]
      : []),
    ...(failed.length > 0
      ? [`${failed.length} kind(s) could not be read (${names(failed)})`]
      : []),
  ];
}

/** No derived lifecycle at all: `unavailable` if any read failed, else `missing`. */
function nothingRead(kinds: ContractKindPath[], what: string): Partial_ {
  return {
    status: kinds.some((k) => k.lifecycle.status === "unavailable")
      ? "unavailable"
      : "missing",
    reason:
      lifecycleNotes(kinds, what).join("; ") || "No kind declares a lifecycle.",
    notes: [],
    findings: [],
  };
}

function ownerless(i: SpaceHealthInputs): Partial_ {
  const kinds = kindPaths(i.contract);
  if (!kinds) return { ...NO_KINDS(i.contract), notes: [], findings: [] };
  const notes = lifecycleNotes(kinds, "reported, not invented");
  const out: HealthFinding[] = [];
  const byHand: string[] = [];
  let read = 0;
  for (const k of kinds) {
    if (k.lifecycle.status !== "derived") continue;
    read++;
    const states = k.lifecycle.value.states;
    // No playbook owns any status: the kind is moved by hand (a plain board).
    // That is a way of working, not a deviation: one note, no finding.
    if (!states.some((s) => s.owners.length > 0)) {
      byHand.push(k.profileSlug);
      continue;
    }
    // The contract carries no `initialStatus`: the first state stands for it.
    // A terminal status (done, lost) is closed by a person, so it is exempt.
    const unowned = states
      .slice(1)
      .filter(
        (s) =>
          s.owners.length === 0 &&
          !s.humanOnly &&
          !TERMINAL.includes(s.category)
      );
    if (unowned.length === 0) continue;
    out.push(
      finding(
        {
          key: `status-without-owner:${k.profileSlug}`,
          // Every kind the space handles but a helper is a main kind (a space may
          // declare several in `intent.produces`; `primary` is optional).
          tier: k.role !== "helper" ? "warn" : "info",
          what: `${unowned.length} status(es) of "${k.profileSlug}" are moved by nobody declared (no stage enters or reaches them, and they are not human-only): ${unowned.map((s) => s.key).join(", ")}.`,
          evidence: unowned.map((s) => ({
            kind: "status" as const,
            name: `${k.profileSlug}:${s.key}`,
            note: `${s.count} thing(s), movedBy: nobody declared`,
          })),
          fix: `Give a playbook stage each status (subjectStatus or onApproved), mark it human-only, or remove it from the lifecycle.`,
        },
        i.since
      )
    );
  }
  if (byHand.length > 0)
    notes.push(
      `${byHand.length} kind(s) have no playbook owning any status, so they are moved by hand (${byHand.slice(0, 3).join(", ")}${byHand.length > 3 ? `, +${byHand.length - 3}` : ""}): not judged`
    );
  if (read === 0) return nothingRead(kinds, "reported, not invented");
  return done(notes, out);
}

/**
 * A stage naming a status its lifecycle does not declare: `flow.of`'s own
 * `undeclaredStatuses` (trimmed, `onApproved` through `stageOnApproved`),
 * copied from the contract, never re-derived from the stages. A kind with no
 * declared lifecycle is not judged (`flow.of` derives nothing there).
 */
function undeclaredStatus(i: SpaceHealthInputs): Partial_ {
  const kinds = kindPaths(i.contract);
  if (!kinds) return { ...NO_KINDS(i.contract), notes: [], findings: [] };
  const updatedOf = new Map(
    i.playbooks.ok ? i.playbooks.value.rows.map((p) => [p.id, p.updatedAt]) : []
  );
  const notes = lifecycleNotes(kinds, "its stages' statuses are not judged");
  const out: HealthFinding[] = [];
  let read = 0;
  for (const k of kinds) {
    if (k.lifecycle.status !== "derived") continue;
    read++;
    for (const f of k.lifecycle.value.flows) {
      if (f.undeclaredStatuses.length === 0) continue;
      out.push(
        finding(
          {
            key: `playbook-undeclared-status:${f.id}`,
            tier: "error",
            what: `"${f.name}" names status ${f.undeclaredStatuses.map((x) => `"${x}"`).join(", ")} that the "${k.profileSlug}" lifecycle does not declare: its stages cannot move the subject.`,
            evidence: [
              {
                kind: "playbook",
                id: f.id,
                name: f.name,
                note: f.undeclaredStatuses.join(", "),
                updatedAt: updatedOf.get(f.id) ?? null,
              },
            ],
            fix: `Rename the stage's status to a declared one, or declare the status on the "${k.profileSlug}" lifecycle.`,
          },
          i.since
        )
      );
    }
  }
  if (read === 0)
    return nothingRead(kinds, "its stages' statuses are not judged");
  return done(notes, out);
}

function alwaysSkills(i: SpaceHealthInputs): Partial_ {
  const s = i.contract.skills;
  if (s.status === "unavailable")
    return { status: "unavailable", reason: s.error, notes: [], findings: [] };
  if (s.status === "missing")
    return { status: "missing", reason: s.reason, notes: [], findings: [] };
  const always = s.value.filter((x) => x.mode === "always");
  // The body size of each always-on skill stays in template-health.
  const notes = [
    "the body size of each always-on skill is checked by template-health",
  ];
  if (always.length <= 1) return done(notes, []);
  return done(notes, [
    finding(
      {
        key: "always-on-skills",
        tier: "warn",
        what: `${always.length} skills are always-on; every agent turn in this space pays for all of them.`,
        evidence: always.map((x) => ({ kind: "skill" as const, name: x.slug })),
        fix: "Keep one always-on skill (how we work here); set the others to on-demand.",
      },
      i.since
    ),
  ]);
}

function stuck(i: SpaceHealthInputs): Partial_ {
  const kinds = kindPaths(i.contract);
  if (!kinds) return { ...NO_KINDS(i.contract), notes: [], findings: [] };
  const notes = lifecycleNotes(kinds, "no stuck rule");
  const out: HealthFinding[] = [];
  let read = 0;
  for (const k of kinds) {
    const lc = k.lifecycle;
    if (lc.status !== "derived") continue;
    read++;
    for (const s of lc.value.states) {
      if (!s.stuck) continue;
      out.push(
        finding(
          {
            key: `items-stuck:${k.profileSlug}:${s.key}`,
            tier: "warn",
            what: `${s.stuck} "${k.profileSlug}" thing(s) are past the stuck rule of "${s.key}".`,
            evidence: [
              {
                kind: "status",
                name: `${k.profileSlug}:${s.key}`,
                note: `${s.stuck} stuck of ${s.count}`,
              },
            ],
            fix: `Open the "${s.key}" column (synap_get_flow, profile ${k.profileSlug}): move, unblock or close them.`,
          },
          i.since
        )
      );
    }
  }
  if (read === 0) return nothingRead(kinds, "no stuck rule");
  return done(notes, out);
}

/**
 * What each playbook declares it makes against what its recent runs made.
 * WARN: a declared record kind none of the runs in the window produced (with
 * at least one run, closed or failed: a playbook whose runs only failed is a
 * finding, and the text names the failed runs). INFO: a kind the runs
 * produced that neither the playbook nor the space (`intent.produces`, the
 * contract's kinds) declares. Not judged, and said: a playbook that declares
 * nothing, one with no run in the window, a declared word that names no
 * record kind, a kind the key's grant does not read.
 */
function producedVsDeclared(i: SpaceHealthInputs): Partial_ {
  if (!i.playbooks.ok)
    return {
      status: "unavailable",
      reason: i.playbooks.error,
      notes: [],
      findings: [],
    };
  if (!i.outputs.ok)
    return {
      status: "unavailable",
      reason: i.outputs.error,
      notes: [],
      findings: [],
    };
  const { rows, truncated: pbCapped } = i.playbooks.value;
  const out = i.outputs.value;
  // A run ended closed or failed; a cancelled one is not counted.
  const days = `within ${OUTPUT_WINDOW_DAYS} days`;
  const runsSaid = (r: HealthPlaybookOutputs) =>
    `${r.runs} run(s) ${days}${r.failedRuns > 0 ? `, ${r.failedRuns} failed` : ""}`;
  const notes: string[] = [];
  if (pbCapped)
    notes.push(
      "playbook read stopped at its cap: the playbooks past it are not judged"
    );
  const declaring = rows.filter((p) => p.outputKinds.length > 0);
  if (declaring.length === 0)
    return pbCapped
      ? {
          status: "cannot_tell",
          reason: `no playbook read declares an output kind, and the playbook read stopped at its cap: not "nothing declared"`,
          notes,
          findings: [],
        }
      : {
          status: "missing",
          reason:
            "No playbook of this space declares an output kind (expectedOutputs on the playbook or a stage).",
          notes,
          findings: [],
        };
  // A capped grouped read can lose a produced kind: a warning then would be a
  // guess, so nothing is judged.
  if (out.truncated)
    return {
      status: "cannot_tell",
      reason: `the read of what the runs made stopped at its cap: not "nothing produced"`,
      notes,
      findings: [],
    };
  const record = new Set(out.recordKinds);
  const withheld = new Set(out.withheldKinds);
  const spaceKinds = new Set(
    (kindPaths(i.contract) ?? []).map((k) => k.profileSlug)
  );
  if (i.contract.objects.status === "unavailable")
    notes.push(
      "the space's kinds were not read: kinds made but not declared are not judged"
    );
  const runsOf = new Map(out.rows.map((r) => [r.playbookId, r]));
  const findings: HealthFinding[] = [];
  const noRun: string[] = [];
  const notRecord = new Set<string>();
  const notRead = new Set<string>();
  let judged = 0;
  for (const p of declaring) {
    const r = runsOf.get(p.id);
    if (!r || r.runs === 0) {
      noRun.push(p.name);
      continue;
    }
    judged++;
    const declared = new Set(p.outputKinds);
    const made = new Map(r.produced.map((x) => [x.kind, x.runs]));
    const evidence = (note: string): HealthEvidence => ({
      kind: "playbook",
      id: p.id,
      name: p.name,
      note,
      updatedAt: p.updatedAt,
    });
    for (const k of p.outputKinds) {
      if (!record.has(k)) {
        (withheld.has(k) ? notRead : notRecord).add(k);
        continue;
      }
      if (made.has(k)) continue;
      findings.push(
        finding(
          {
            key: `produced-vs-declared:${p.id}:${k}`,
            tier: "warn",
            what: `"${p.name}" declares it makes "${k}": ${runsSaid(r)}; none produced "${k}".`,
            evidence: [
              evidence(
                `0 of ${r.runs} run(s) made "${k}"${r.failedRuns > 0 ? `; ${r.failedRuns} failed` : ""}`
              ),
              { kind: "kind", name: k },
            ],
            fix: `Open one of its recent runs (synap_diagnose with the run's id) to see why nothing was made${r.failedRuns > 0 ? " and why it failed" : ""}; or drop "${k}" from the playbook's expected outputs if it no longer makes it.`,
          },
          i.since
        )
      );
    }
    if (i.contract.objects.status === "unavailable") continue;
    for (const [k, n] of [...made].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (declared.has(k) || spaceKinds.has(k)) continue;
      findings.push(
        finding(
          {
            key: `produced-vs-declared:${p.id}:${k}`,
            tier: "info",
            what: `"${p.name}" made "${k}" in ${n} of its ${runsSaid(r)}, but neither it nor the space declares that kind.`,
            evidence: [
              evidence(`${n} of ${r.runs} run(s) made "${k}"`),
              { kind: "kind", name: k },
            ],
            fix: `Declare "${k}" in the playbook's expected outputs (or in the space's intent.produces), or stop making it.`,
          },
          i.since
        )
      );
    }
  }
  const names = (xs: string[]) =>
    `${xs.slice(0, 3).join(", ")}${xs.length > 3 ? `, +${xs.length - 3}` : ""}`;
  if (noRun.length > 0)
    notes.push(
      `${noRun.length} playbook(s) had no run ${days} (cancelled runs not counted) (${names(noRun)}): not judged`
    );
  if (notRecord.size > 0)
    notes.push(
      `${notRecord.size} declared output(s) name no record kind (${names([...notRecord].sort())}): not judged`
    );
  if (notRead.size > 0)
    notes.push(
      `${notRead.size} declared kind(s) this key's grant does not read (${names([...notRead].sort())}): not judged`
    );
  if (judged === 0)
    return {
      status: "cannot_tell",
      reason: `none of the ${declaring.length} playbook(s) that declare outputs had a run ${days} (cancelled runs not counted): not "nothing produced"`,
      notes,
      findings: [],
    };
  return done(notes, findings);
}

/**
 * A space that works (one of its OWN playbooks, the budget's count, or an
 * automation) and declares no output at all: no `intent.produces` (the
 * contract's kinds) and no `expectedOutputs` on any of its playbooks. WARN.
 * A library (neither) never fires. A failed read is `unavailable`; a capped or
 * withheld read that could hide a declaration or the work is `cannot_tell`.
 */
function outputsUndeclared(i: SpaceHealthInputs): Partial_ {
  const objects = i.contract.objects;
  if (objects.status === "unavailable")
    return {
      status: "unavailable",
      reason: objects.error,
      notes: [],
      findings: [],
    };
  // The space declares the kinds it handles: nothing to say here.
  if (objects.status === "derived") return done([], []);
  if (!i.playbooks.ok)
    return {
      status: "unavailable",
      reason: i.playbooks.error,
      notes: [],
      findings: [],
    };
  const { rows, truncated } = i.playbooks.value;
  const owned = rows.filter((p) => !p.podWide);
  if (owned.some((p) => p.outputKinds.length > 0)) return done([], []);
  if (truncated)
    return {
      status: "cannot_tell",
      reason: `the playbook read stopped at its cap, and a playbook past it may declare its outputs: not "undeclared"`,
      notes: [],
      findings: [],
    };
  if (!i.automations.ok)
    return owned.length > 0
      ? workless(i, owned, [], false, [
          `automations could not be read (${i.automations.error})`,
        ])
      : {
          status: "unavailable",
          reason: i.automations.error,
          notes: [],
          findings: [],
        };
  const autos = i.automations.value;
  if (owned.length === 0 && autos.rows.length === 0)
    return autos.withheld
      ? {
          status: "cannot_tell",
          reason: `no playbook of its own, and its automations were not read (${autos.withheld}): not "a library"`,
          notes: [],
          findings: [],
        }
      : done(
          [
            "no playbook of its own and no automation: a library declares no output on purpose",
          ],
          []
        );
  return workless(i, owned, autos.rows, autos.truncated);
}

/** The one finding of `outputs-undeclared`: what works in the space, declaring nothing. */
function workless(
  i: SpaceHealthInputs,
  owned: HealthPlaybook[],
  autos: HealthAutomationsRead["rows"],
  autosCapped: boolean,
  notes: string[] = []
): Partial_ {
  const what = [
    ...(owned.length > 0 ? [`${owned.length} playbook(s)`] : []),
    ...(autos.length > 0
      ? [`${autos.length}${autosCapped ? "+" : ""} automation(s)`]
      : []),
  ].join(" and ");
  return done(notes, [
    finding(
      {
        key: "outputs-undeclared",
        tier: "warn",
        what: `This space runs ${what} but declares no output: no kind in intent.produces and no expected output on any of its playbooks, so nothing can say whether its runs made what they should.`,
        evidence: [
          ...owned.map((p) => ({
            kind: "playbook" as const,
            id: p.id,
            name: p.name,
            updatedAt: p.updatedAt,
          })),
          ...autos.map((a) => ({
            kind: "automation" as const,
            id: a.id,
            name: a.name,
            updatedAt: a.updatedAt,
          })),
        ],
        fix: "List the kinds this space makes in its intent.produces, or declare expectedOutputs on the playbooks that make them; a library space has no playbook or automation of its own.",
      },
      i.since
    ),
  ]);
}

/**
 * The frames drawn in this space whose p90 reads per load pass the budget.
 * INFO each; no load with a load id in the window: `cannot_tell`.
 */
function surfaceOverBudget(i: SpaceHealthInputs): Partial_ {
  if (!i.frameLoads.ok)
    return {
      status: "unavailable",
      reason: i.frameLoads.error,
      notes: [],
      findings: [],
    };
  const { rows, truncated, withheld, budget } = i.frameLoads.value;
  // Compact words: eleven checks share the report's size cap.
  const days = `in ${FRAME_LOAD_WINDOW_DAYS} days`;
  if (withheld)
    return {
      status: "cannot_tell",
      reason: `${withheld}: not "within budget"`,
      notes: [],
      findings: [],
    };
  if (rows.length === 0)
    return {
      status: "cannot_tell",
      reason: `no frame load ${days}: not "within budget"`,
      notes: [],
      findings: [],
    };
  const notes = [
    `${rows.length}${truncated ? "+" : ""} surface(s) measured ${days}, p90 per load vs ${budget.calls} reads, depth ${budget.depth} (observe only)`,
  ];
  if (truncated) notes.push("capped: the lighter surfaces are not judged");
  const findings: HealthFinding[] = [];
  for (const r of rows) {
    const overCalls = r.p90Calls > budget.calls;
    const overDepth = r.p90Depth !== null && r.p90Depth > budget.depth;
    if (!overCalls && !overDepth) continue;
    const label = `${r.surfaceKind} ${r.surfaceKey}`;
    findings.push(
      finding(
        {
          key: `surface-over-budget:${r.surfaceKind}:${r.surfaceKey}`,
          tier: "info",
          what: `${label}: p90 ${r.p90Calls} reads${r.p90Depth !== null ? `, depth ${r.p90Depth}` : ""} per load over ${r.loads} load(s) ${days} (budget ${budget.calls}, depth ${budget.depth}).`,
          evidence: [
            {
              kind: "surface",
              ...(r.surfaceKind === "document" ? { id: r.surfaceKey } : {}),
              name: label,
            },
          ],
          fix: "Batch reads; ask together what needs no earlier answer (synap_inspect_surface: reads per load).",
        },
        i.since
      )
    );
  }
  return done(notes, findings);
}

// ── ignores ─────────────────────────────────────────────────────────────────

function parseIgnores(raw: Read<unknown>): {
  map: Map<string, string>;
  problems: string[];
} {
  const map = new Map<string, string>();
  const problems: string[] = [];
  if (!raw.ok) {
    problems.push(`ignores could not be read (${raw.error}): none applied`);
    return { map, problems };
  }
  if (raw.value == null) return { map, problems };
  if (typeof raw.value !== "object" || Array.isArray(raw.value)) {
    problems.push("settings.healthIgnores is not an object: none applied");
    return { map, problems };
  }
  for (const [key, v] of Object.entries(raw.value)) {
    const reason =
      v && typeof v === "object" && !Array.isArray(v)
        ? (v as Record<string, unknown>).reason
        : undefined;
    if (typeof reason === "string" && reason.trim() !== "")
      map.set(key, reason.trim());
    else problems.push(`ignore "${key}" has no reason: not applied`);
  }
  return { map, problems };
}

// ── assembly ────────────────────────────────────────────────────────────────

const RUN: Record<HealthCheckId, (i: SpaceHealthInputs) => Partial_> = {
  "playbook-overlap": overlap,
  "playbook-budget": budget,
  "rule-without-reader": ruleReaders,
  "relation-as-property": relationProps,
  "status-without-owner": ownerless,
  "playbook-undeclared-status": undeclaredStatus,
  "always-on-skills": alwaysSkills,
  "items-stuck": stuck,
  "produced-vs-declared": producedVsDeclared,
  "outputs-undeclared": outputsUndeclared,
  "surface-over-budget": surfaceOverBudget,
};

const NO_TIERS = () => ({ error: 0, warn: 0, info: 0 });

/** Run the eleven checks. A check that throws is `unavailable`; the rest still run. */
export function assembleSpaceHealth(i: SpaceHealthInputs): SpaceHealth {
  const { map: ignores, problems } = parseIgnores(i.ignores);
  const matched = new Set<string>();
  const ignored: HealthIgnored[] = [];
  const checkIdErrors = new Set<string>();
  const checks: HealthCheck[] = HEALTH_CHECK_IDS.map((id) => {
    let part: Partial_;
    try {
      part =
        i.playbooksWithheld && PLAYBOOK_DERIVED.has(id)
          ? {
              status: "cannot_tell",
              reason: `${i.playbooksWithheld}: not "ok" and not "none"`,
              notes: [],
              findings: [],
            }
          : RUN[id](i);
    } catch (e) {
      part = {
        status: "unavailable",
        reason: e instanceof Error ? e.message : String(e),
        notes: [],
        findings: [],
      };
    }
    const live: HealthFinding[] = [];
    for (const f of part.findings) {
      // An ignore by check id never covers an error: only its own key does.
      const byKey = ignores.has(f.key) ? f.key : null;
      const byCheck = ignores.has(id) && f.tier !== "error" ? id : null;
      if (ignores.has(id) && f.tier === "error" && !byKey)
        checkIdErrors.add(id);
      const hit = byKey ?? byCheck;
      if (hit) {
        matched.add(hit);
        ignored.push({
          key: f.key,
          check: id,
          tier: f.tier,
          what: f.what,
          reason: ignores.get(hit)!,
        });
      } else live.push(f);
    }
    live.sort(
      (a, b) =>
        TIER_RANK[a.tier] - TIER_RANK[b.tier] || a.key.localeCompare(b.key)
    );
    const status =
      part.status === "findings" && live.length === 0 ? "ok" : part.status;
    return {
      id,
      status,
      ...(part.reason ? { reason: part.reason } : {}),
      notes: part.notes,
      findings: live,
      total: live.length,
    };
  });
  for (const id of checkIdErrors)
    problems.push(
      `ignore "${id}" does not cover its errors: ignore each error by its own key`
    );
  const stale: string[] = [];
  const notEvaluated: string[] = [];
  for (const k of ignores.keys()) {
    if (matched.has(k)) continue;
    const check = checks.find((c) => k === c.id || k.startsWith(`${c.id}:`));
    if (
      check &&
      (check.status === "unavailable" || check.status === "cannot_tell")
    )
      notEvaluated.push(k);
    else stale.push(k);
  }
  const list = (xs: string[]) =>
    `${xs.slice(0, 3).join(", ")}${xs.length > 3 ? ", ..." : ""}`;
  if (notEvaluated.length > 0)
    problems.push(
      `${notEvaluated.length} ignore(s) were not evaluated (their check is unavailable or cannot tell): ${list(notEvaluated)}`
    );
  if (stale.length > 0)
    problems.push(
      `${stale.length} ignore(s) match no current finding: ${list(stale)}`
    );
  ignored.sort(
    (a, b) =>
      TIER_RANK[a.tier] - TIER_RANK[b.tier] || a.key.localeCompare(b.key)
  );
  const all = checks.flatMap((c) => c.findings);
  const count = (xs: Array<{ tier: HealthTier }>) => {
    const t = NO_TIERS();
    for (const x of xs) t[x.tier]++;
    return t;
  };
  return {
    workspaceId: i.contract.workspaceId,
    name: i.contract.name,
    derivedAt: i.now.toISOString(),
    contractDerivedAt: i.contract.derivedAt,
    tiers: count(all),
    ignoredTiers: count(ignored),
    unjudged: {
      missing: checks.filter((c) => c.status === "missing").length,
      cannot_tell: checks.filter((c) => c.status === "cannot_tell").length,
    },
    checks,
    ignored,
    ignoredTotal: ignored.length,
    ignoreProblems: problems,
    changes: {
      since: i.since.toISOString(),
      recentFindings: all.filter((f) => f.recent).length,
      note: "Findings resting on a definition touched since this date. A last-run diff needs a stored baseline: a read door stores none.",
    },
  };
}

// ── bounded output ──────────────────────────────────────────────────────────

/**
 * Fit the report to `maxChars` of JSON by shedding WHOLE entries, never
 * clipping text, step by step: evidence beyond a few per finding, findings
 * beyond a few per check (sorted error, warn, info, so errors stay), the
 * ignored list (errors first), notes and ignore problems, then harder caps.
 * Totals, tier counts and ignored tier counts always stay. `shed` says what
 * went, and `shed.overflow` is ALWAYS set when the report is still over the
 * cap after every step (a long `reason` is the one string that cannot go).
 */
export function fitSpaceHealth(
  h: SpaceHealth,
  maxChars = HEALTH_MAX_CHARS
): SpaceHealth {
  const size = (x: SpaceHealth) => JSON.stringify(x).length;
  const shed = { evidence: 0, findings: 0, ignored: 0, notes: 0, problems: 0 };
  const evidenceTo = (n: number) => (x: SpaceHealth) => ({
    ...x,
    checks: x.checks.map((c) => ({
      ...c,
      findings: c.findings.map((f) => {
        const kept = f.evidence.slice(0, n);
        shed.evidence += f.evidence.length - kept.length;
        return { ...f, evidence: kept };
      }),
    })),
  });
  const findingsTo = (n: number) => (x: SpaceHealth) => ({
    ...x,
    checks: x.checks.map((c) => {
      const kept = c.findings.slice(0, n);
      shed.findings += c.findings.length - kept.length;
      return { ...c, findings: kept };
    }),
  });
  const ignoredTo = (n: number) => (x: SpaceHealth) => {
    const kept = x.ignored.slice(0, n);
    shed.ignored += x.ignored.length - kept.length;
    return { ...x, ignored: kept };
  };
  const notesTo = (notes: number, problems: number) => (x: SpaceHealth) => {
    const kept = x.ignoreProblems.slice(0, problems);
    shed.problems += x.ignoreProblems.length - kept.length;
    return {
      ...x,
      ignoreProblems: kept,
      checks: x.checks.map((c) => {
        const keptNotes = c.notes.slice(0, notes);
        shed.notes += c.notes.length - keptNotes.length;
        return { ...c, notes: keptNotes };
      }),
    };
  };
  const steps = [
    evidenceTo(EVIDENCE_PER_FINDING),
    findingsTo(FINDINGS_PER_CHECK),
    ignoredTo(IGNORED_SHOWN),
    notesTo(2, 3),
    evidenceTo(1),
    findingsTo(2),
    ignoredTo(3),
    notesTo(0, 1),
    findingsTo(0),
    ignoredTo(0),
    notesTo(0, 0),
  ];
  let out: SpaceHealth = h;
  for (const step of steps) {
    if (size(out) <= maxChars) break;
    out = step(out);
  }
  const overflow = size(out) > maxChars;
  const dropped = Object.values(shed).some((n) => n > 0);
  return dropped || overflow
    ? {
        ...out,
        shed: { ...shed, ...(overflow ? { overflow: true as const } : {}) },
      }
    : out;
}

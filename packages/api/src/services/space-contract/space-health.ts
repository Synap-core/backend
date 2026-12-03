/**
 * SPACE HEALTH — the space design rules as findings with evidence (space
 * contract lot L4; plan 97135f3c §5, founder spec 3c7c61cf).
 *
 * It lives INSIDE `synap_diagnose` (workspace object mode), not in a new tool.
 * The checks read the space CONTRACT (`readSpaceContract`, L1) and add only
 * what the contract does not carry: each playbook's schedule and the statuses
 * its stages name, the entity-id properties of the space's kinds, the ignores.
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
 *   error  a playbook stage names a status its kind's lifecycle does not
 *          declare (the stage cannot move its subject);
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
 * dropped; an ignore with no reason is refused and said so; an ignore that
 * matches nothing is counted as stale.
 *
 * CHANGES: a read door stores nothing, so there is no last-run diff. `changes`
 * says which findings rest on a definition touched since `since` (default 7
 * days): derived from the evidence's own `updatedAt`.
 */

import type { ContractKindPath, SpaceContract } from "./space-contract.js";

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
] as const;
export type HealthCheckId = (typeof HEALTH_CHECK_IDS)[number];

/** Soft lint (founder guideline: 5 to 8 playbooks per space). */
export const PLAYBOOK_BUDGET = 8;
export const DEFAULT_SINCE_DAYS = 7;
/** Findings and evidence a check carries before it sheds whole lines. */
export const FINDINGS_PER_CHECK = 6;
export const EVIDENCE_PER_FINDING = 5;
export const IGNORED_SHOWN = 8;
/** The report's own size, in characters of JSON (the MCP reply cap is 16 KB). */
export const HEALTH_MAX_CHARS = 6000;

export interface HealthEvidence {
  kind: "playbook" | "rule" | "property" | "status" | "skill" | "kind";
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
  checks: HealthCheck[];
  ignored: HealthIgnored[];
  ignoredTotal: number;
  /** Ignores refused (no reason, bad shape) and ignores matching nothing. */
  ignoreProblems: string[];
  changes: { since: string; recentFindings: number; note: string };
  shed?: { evidence: number; findings: number; ignored: number };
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
  /** Statuses its stages enter / reach (`subjectStatus`, `onApproved`). */
  statuses: string[];
  podWide: boolean;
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
}

// ── helpers ─────────────────────────────────────────────────────────────────

const TIER_RANK: Record<HealthTier, number> = { error: 0, warn: 1, info: 2 };

/** Whole-line cap: the first `n` entries and how many exist. */
function pick<T>(items: T[], n: number): { shown: T[]; total: number } {
  return { shown: items.slice(0, n), total: items.length };
}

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
  const [, h, dom, , dow] = f as [string, string, string, string, string];
  if (dom !== "*" && dom !== "?") return "monthly";
  if (dow !== "*" && dow !== "?") return "weekly";
  return h === "*" || h.includes("/") ? "hourly" : "daily";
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

// ── the eight checks ────────────────────────────────────────────────────────

function overlap(i: SpaceHealthInputs): Partial_ {
  if (!i.playbooks.ok)
    return {
      status: "unavailable",
      reason: i.playbooks.error,
      notes: [],
      findings: [],
    };
  const notes: string[] = [];
  if (i.playbooks.value.truncated)
    notes.push("playbook read stopped at its cap: overlaps may be missed");
  const unread = i.playbooks.value.schedulesUnread;
  if (unread)
    notes.push(
      `schedules not read (${unread}): same-cadence overlaps not checked`
    );
  const byKind = new Map<string, HealthPlaybook[]>();
  for (const p of i.playbooks.value.rows)
    if (p.subjectProfile)
      byKind.set(p.subjectProfile, [
        ...(byKind.get(p.subjectProfile) ?? []),
        p,
      ]);
  const out: HealthFinding[] = [];
  const ev = (p: HealthPlaybook, note?: string): HealthEvidence => ({
    kind: "playbook",
    id: p.id,
    name: p.name,
    ...(note ? { note } : {}),
    updatedAt: p.updatedAt,
  });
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
            what: `${group.length} ${cad} playbooks work "${kind}" on the same cadence.`,
            evidence: group.map((p) => ev(p, p.cron ?? undefined)),
            fix: `Fold them into one ${cad} playbook (a parameter for the difference) and archive the others.`,
          },
          i.since
        )
      );
    }
    const byStatus = new Map<string, HealthPlaybook[]>();
    for (const p of pbs)
      for (const s of new Set(p.statuses))
        byStatus.set(s, [...(byStatus.get(s) ?? []), p]);
    for (const [status, group] of [...byStatus].sort()) {
      if (group.length < 2) continue;
      out.push(
        finding(
          {
            key: `playbook-overlap:${kind}:status:${status}`,
            tier: "info",
            what: `${group.length} playbooks name the "${status}" status of "${kind}": a hand-off, or two paths to one state.`,
            evidence: group.map((p) => ev(p)),
            fix: "If it is not a hand-off, keep one playbook for that status and archive the other.",
          },
          i.since
        )
      );
    }
  }
  if (out.length === 0 && unread)
    return {
      status: "cannot_tell",
      reason: `schedules not read (${unread}): not "no overlap"`,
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
  if (rows.length <= PLAYBOOK_BUDGET && !truncated) return done([], []);
  const count = `${rows.length}${truncated ? "+" : ""}`;
  return done(
    [],
    [
      finding(
        {
          key: "playbook-budget",
          tier: "warn",
          what: `${count} playbooks are usable in this space; the guideline is 5 to 8.`,
          evidence: rows.map((p) => ({
            kind: "playbook" as const,
            id: p.id,
            name: p.name,
            ...(p.podWide ? { note: "pod-wide" } : {}),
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
  const unread = r.value.declared.filter(
    (key) => !r.value.readers.some((x) => refReadsRule(x.ref, key))
  );
  if (unread.length === 0) return done([], []);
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
          tier: "warn",
          what: `The space declares the rule "${key}" but no playbook reads it (no guidance ref).`,
          evidence: [{ kind: "rule", name: key }],
          fix: `Add a guidance ref (skill:<slug of ${key}>) to the playbook that must follow it, or drop the rule.`,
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

function ownerless(i: SpaceHealthInputs): Partial_ {
  const kinds = kindPaths(i.contract);
  if (!kinds) return { ...NO_KINDS(i.contract), notes: [], findings: [] };
  const notes: string[] = [];
  const out: HealthFinding[] = [];
  let read = 0;
  for (const k of kinds) {
    const lc = k.lifecycle;
    if (lc.status === "missing") {
      notes.push(
        `"${k.profileSlug}" declares no lifecycle (reported, not invented)`
      );
      continue;
    }
    if (lc.status === "unavailable") {
      notes.push(`"${k.profileSlug}" lifecycle could not be read: ${lc.error}`);
      continue;
    }
    read++;
    // The first state is where things start: nobody "moves" a thing into it.
    for (const s of lc.value.states.slice(1)) {
      if (s.owners.length > 0 || s.humanOnly) continue;
      out.push(
        finding(
          {
            key: `status-without-owner:${k.profileSlug}:${s.key}`,
            tier: k.role === "main" ? "warn" : "info",
            what: `"${k.profileSlug}" status "${s.key}" is moved by nobody declared (no stage enters or reaches it, and it is not human-only).`,
            evidence: [
              {
                kind: "status",
                name: `${k.profileSlug}:${s.key}`,
                note: `${s.count} thing(s), movedBy: nobody declared`,
              },
            ],
            fix: `Give a playbook stage this status (subjectStatus or onApproved), mark it human-only, or remove it from the lifecycle.`,
          },
          i.since
        )
      );
    }
  }
  if (read === 0 && out.length === 0)
    return {
      status: kinds.some((k) => k.lifecycle.status === "unavailable")
        ? "unavailable"
        : "missing",
      reason: notes.join("; ") || "No kind declares a lifecycle.",
      notes: [],
      findings: [],
    };
  return done(notes, out);
}

function undeclaredStatus(i: SpaceHealthInputs): Partial_ {
  if (!i.playbooks.ok)
    return {
      status: "unavailable",
      reason: i.playbooks.error,
      notes: [],
      findings: [],
    };
  const kinds = kindPaths(i.contract);
  if (!kinds) return { ...NO_KINDS(i.contract), notes: [], findings: [] };
  const byKind = new Map(kinds.map((k) => [k.profileSlug, k]));
  const out: HealthFinding[] = [];
  let unchecked = 0;
  let cannot = 0;
  for (const p of i.playbooks.value.rows) {
    if (!p.subjectProfile || p.statuses.length === 0) continue;
    const k = byKind.get(p.subjectProfile);
    if (!k) {
      unchecked++;
      continue;
    }
    if (k.lifecycle.status === "unavailable") {
      cannot++;
      continue;
    }
    const declared =
      k.lifecycle.status === "derived"
        ? new Set(k.lifecycle.value.states.map((s) => s.key))
        : new Set<string>();
    const bad = [...new Set(p.statuses)].filter((s) => !declared.has(s));
    if (bad.length === 0) continue;
    out.push(
      finding(
        {
          key: `playbook-undeclared-status:${p.id}`,
          tier: "error",
          what:
            k.lifecycle.status === "missing"
              ? `"${p.name}" names status ${bad.map((s) => `"${s}"`).join(", ")} but "${p.subjectProfile}" declares no lifecycle: its stages cannot move the subject.`
              : `"${p.name}" names status ${bad.map((s) => `"${s}"`).join(", ")} that the "${p.subjectProfile}" lifecycle does not declare: its stages cannot move the subject.`,
          evidence: [
            {
              kind: "playbook",
              id: p.id,
              name: p.name,
              note: bad.join(", "),
              updatedAt: p.updatedAt,
            },
          ],
          fix: `Rename the stage's status to a declared one, or declare the status on the "${p.subjectProfile}" lifecycle.`,
        },
        i.since
      )
    );
  }
  const notes: string[] = [];
  if (unchecked > 0)
    notes.push(
      `${unchecked} playbook(s) work a kind the space does not make: not checked`
    );
  if (cannot > 0)
    notes.push(`${cannot} playbook(s) on a lifecycle that could not be read`);
  if (i.playbooks.value.truncated)
    notes.push("playbook read stopped at its cap");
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
  const notes: string[] = [];
  const out: HealthFinding[] = [];
  let read = 0;
  for (const k of kinds) {
    const lc = k.lifecycle;
    if (lc.status !== "derived") {
      notes.push(
        lc.status === "missing"
          ? `"${k.profileSlug}" declares no lifecycle: no stuck rule`
          : `"${k.profileSlug}" lifecycle could not be read`
      );
      continue;
    }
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
  if (read === 0)
    return {
      status: kinds.some((k) => k.lifecycle.status === "unavailable")
        ? "unavailable"
        : "missing",
      reason: notes.join("; ") || "No kind declares a lifecycle.",
      notes: [],
      findings: [],
    };
  return done(notes, out);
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
};

/** Run the eight checks. A check that throws is `unavailable`; the rest still run. */
export function assembleSpaceHealth(i: SpaceHealthInputs): SpaceHealth {
  const { map: ignores, problems } = parseIgnores(i.ignores);
  const matched = new Set<string>();
  const ignored: HealthIgnored[] = [];
  const checks: HealthCheck[] = HEALTH_CHECK_IDS.map((id) => {
    let part: Partial_;
    try {
      part = RUN[id](i);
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
      const hit = ignores.has(f.key) ? f.key : ignores.has(id) ? id : null;
      if (hit) {
        matched.add(hit);
        ignored.push({
          key: f.key,
          check: id,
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
  const stale = [...ignores.keys()].filter((k) => !matched.has(k));
  if (stale.length > 0)
    problems.push(
      `${stale.length} ignore(s) match no current finding: ${pick(stale, 3).shown.join(", ")}${stale.length > 3 ? ", ..." : ""}`
    );
  const all = checks.flatMap((c) => c.findings);
  const tiers = {
    error: all.filter((f) => f.tier === "error").length,
    warn: all.filter((f) => f.tier === "warn").length,
    info: all.filter((f) => f.tier === "info").length,
  };
  const recent = all.filter((f) => f.recent).length;
  return {
    workspaceId: i.contract.workspaceId,
    name: i.contract.name,
    derivedAt: i.now.toISOString(),
    contractDerivedAt: i.contract.derivedAt,
    tiers,
    checks,
    ignored,
    ignoredTotal: ignored.length,
    ignoreProblems: problems,
    changes: {
      since: i.since.toISOString(),
      recentFindings: recent,
      note: "Findings resting on a definition touched since this date. A last-run diff needs a stored baseline: a read door stores none.",
    },
  };
}

// ── bounded output ──────────────────────────────────────────────────────────

/**
 * Fit the report to `maxChars` of JSON by shedding WHOLE entries, never
 * clipping text: evidence beyond a few per finding, then findings beyond a few
 * per check (lowest tier last: they are sorted error, warn, info), then the
 * ignored list. Totals and tier counts always stay; `shed` says what went.
 */
export function fitSpaceHealth(
  h: SpaceHealth,
  maxChars = HEALTH_MAX_CHARS
): SpaceHealth {
  const size = (x: SpaceHealth) => JSON.stringify(x).length;
  const shed = { evidence: 0, findings: 0, ignored: 0 };
  let out: SpaceHealth = h;
  const steps: Array<(x: SpaceHealth) => SpaceHealth> = [
    (x) => ({
      ...x,
      checks: x.checks.map((c) => ({
        ...c,
        findings: c.findings.map((f) => {
          const kept = f.evidence.slice(0, EVIDENCE_PER_FINDING);
          shed.evidence += f.evidence.length - kept.length;
          return { ...f, evidence: kept };
        }),
      })),
    }),
    (x) => ({
      ...x,
      checks: x.checks.map((c) => {
        const kept = c.findings.slice(0, FINDINGS_PER_CHECK);
        shed.findings += c.findings.length - kept.length;
        return { ...c, findings: kept };
      }),
    }),
    (x) => {
      const kept = x.ignored.slice(0, IGNORED_SHOWN);
      shed.ignored += x.ignored.length - kept.length;
      return { ...x, ignored: kept };
    },
    (x) => ({
      ...x,
      checks: x.checks.map((c) => ({
        ...c,
        findings: c.findings.map((f) => {
          const kept = f.evidence.slice(0, 1);
          shed.evidence += f.evidence.length - kept.length;
          return { ...f, evidence: kept };
        }),
      })),
    }),
    (x) => ({
      ...x,
      checks: x.checks.map((c) => {
        const kept = c.findings.slice(0, 2);
        shed.findings += c.findings.length - kept.length;
        return { ...c, findings: kept };
      }),
    }),
  ];
  for (const step of steps) {
    if (size(out) <= maxChars) break;
    out = step(out);
  }
  return shed.evidence + shed.findings + shed.ignored > 0
    ? { ...out, shed }
    : out;
}

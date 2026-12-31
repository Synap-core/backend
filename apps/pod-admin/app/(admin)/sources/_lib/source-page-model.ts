/**
 * The Source page's derivations (`/sources/<connectionId>`, Sources design
 * be766def §4, slice S5), pure: (what the pod answered) → what the page shows.
 *
 * - `sourceState`: ONE state for the connection from its rows of
 *   `connectors.syncStatus` (one per kind), and the next move it owes.
 * - the rules draft of the panel: the person's rules beside the tool's
 *   suggestions, on/off, edited by their values only (a rule keeps the
 *   conditions of the rule it was made from: the page never writes a record
 *   path), saved whole through `connectors.setIntakeRules`.
 * - the feed's words: why a row was skipped, what a dry run found.
 *
 * Words are not here: the phase and outcome words come from the vocabulary
 * door, the sentences from `source-copy.ts`.
 */

import {
  humanizeToken,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "@synap-core/types/vocabulary";
import { remedyWaits, type SourceRemedy } from "@synap-core/types/failures";
import { DAY_MS } from "@synap-core/types/time";
import type { TFunction } from "@synap-core/types/i18n";
import type { en as sourceCopy } from "./source-copy";

// ─── The connection's state ─────────────────────────────────────────

/** How far the records inside a kind's records are (`syncStatus` → `members`). */
export interface SourceMembers {
  /** The members' own intake key. */
  kind: string;
  parents: { done: number; known: number };
  read: number;
  announced: number | null;
  filling: boolean;
  failed: number;
  /** The raw reason they stopped: the detail, never the headline. */
  error?: string;
}

/** A kind whose members are still missing, with the kind that lists them. */
export interface MissingMembers {
  parentKind: string;
  /** How far they are, without the raw reason: a sentence never prints it. */
  members: Omit<SourceMembers, "error">;
  /** They stopped, for the reason in `detail`. */
  stopped: boolean;
  /** The raw reason: shown only behind "Details". */
  detail: string | null;
}

/** One row of `connectors.syncStatus` (the fields this page reads). */
export interface SyncRowInput {
  provider: string;
  /** The ONE name of the source: the service the person knows (`sourceDisplayName`). */
  sourceName: string;
  kind: string;
  enabled: boolean;
  workspaceId: string | null;
  connectionId?: string;
  phase?: string;
  lastRunAt?: string;
  proposalId?: string;
  /** The raw error: the detail behind `failure.remedy`, never the headline. */
  error?: string;
  connectionState?: string | null;
  keepSyncing: { enabled: boolean; available: boolean };
  /** Where this kind's records land (derived from the kinds' declared scope). */
  landsScope?: "pod" | "workspace" | "channel";
  /** The person's decision on the import this kind last waited on. */
  lastImport?: { proposalId: string; decision: "approved" | "declined" };
  /** The first import stopped at its item limit: its window was not covered. */
  firstImportTruncated?: { itemLimit: number; windowDays: number };
  /** With the above: every later run reads the list on, so the rest arrives by itself. */
  firstImportContinues?: boolean;
  /** The person paused this kind's sync: nothing is read or written until they resume. */
  paused?: boolean;
  counts?: { unchanged?: number };
  /** The records inside this kind's records: how far bringing them in is. */
  members?: SourceMembers;
  failure?: {
    remedy?: SourceRemedy;
    retryAt?: string;
    setupUrl?: string;
    enableProposalId?: string;
    resolved?: true;
    next?: { kind: string; hint: string; url?: string };
  } | null;
}

/**
 * The connection's phase, a token the vocabulary names
 * (`resolveStatusLabel`): the most pressing of its kinds' phases. `waiting`:
 * its only failures clear by themselves (`remedyWaits`: the provider asked to
 * wait, a temporary problem): it is still progressing, never "Failed".
 */
export type SourcePhase =
  | "needs_reauth"
  | "failed"
  | "waiting"
  | "review_ready"
  | "fetching"
  | "synced"
  | "paused"
  | "not_started";

export type SourceTone = "healthy" | "stale" | "down" | "unknown";

const TONE: Record<SourcePhase, SourceTone> = {
  needs_reauth: "down",
  failed: "down",
  waiting: "unknown",
  review_ready: "stale",
  fetching: "unknown",
  synced: "healthy",
  paused: "unknown",
  not_started: "unknown",
};

/**
 * The ONE action of a failure's remedy (Sources wave 9783abbc, defect 5):
 *
 *   reconnect      → its connect door (`href`; null = none known: the
 *                    sentence says where)
 *   provider_setup → the provider's own setup link (`href`, for a pod admin;
 *                    a member is told to ask theirs)
 *   permission     → the enable request that waits for the person
 *   sync           → "Sync again" (`notBefore`: a rate limit's time; the
 *                    button waits until then)
 */
export type SourceFailureAction =
  | { kind: "reconnect"; href: string | null }
  | { kind: "provider_setup"; href: string | null }
  | { kind: "permission"; proposalId: string | null; href: string | null }
  | { kind: "sync"; notBefore: string | null };

/** A failed source, as the page says it: ONE remedy, ONE action, the raw text as detail. */
export interface SourceFailureView {
  remedy: SourceRemedy;
  action: SourceFailureAction;
  /** The raw error: shown only behind "Details". */
  detail: string | null;
  /** rate_limit: when the provider said to try again (ISO). */
  retryAt: string | null;
}

/** The next move the header offers; `none` = nothing to do here now. */
export type SourcePrimary =
  | { kind: "review"; proposalIds: string[] }
  | { kind: "remedy"; failure: SourceFailureView }
  | { kind: "choose" }
  | { kind: "none" };

export interface SourceStateView {
  phase: SourcePhase;
  tone: SourceTone;
  /** The newest run of any kind (ISO), null when none ran. */
  lastRunAt: string | null;
  /** What failed and what to do about it; null unless the source is failing. */
  failure: SourceFailureView | null;
  /**
   * What is still missing inside the records it brought, when nothing more
   * pressing is to be said (a failure, a review, a pause).
   */
  missing: MissingMembers | null;
  primary: SourcePrimary;
}

/** A connect door from a failure's next step, when it names one. */
function connectHref(
  next: { kind: string; url?: string } | undefined
): string | null {
  return next?.kind === "connect" && next.url ? next.url : null;
}

/**
 * A reconnect's connect link, naming the ONE broker connection it replaces.
 * Only Add a source's connect step reads it: any other door is left as is.
 */
export function replacingHref(href: string, replaces: string | null): string {
  const url = new URL(href, "http://relative.invalid");
  if (!replaces || !url.pathname.endsWith("/sources/add")) return href;
  url.searchParams.set("replaces", replaces);
  return url.host === "relative.invalid"
    ? `${url.pathname}${url.search}`
    : url.toString();
}

/**
 * The failure of one failed kind as ONE remedy and its action. A failure
 * nobody classified is ours (founder default 1); a permission already granted
 * since (`resolved`) only needs the next run, so it reads as temporary.
 */
export function sourceFailure(row: SyncRowInput): SourceFailureView {
  const f = row.failure ?? undefined;
  const remedy: SourceRemedy = f?.resolved
    ? "temporary"
    : (f?.remedy ?? "our_bug");
  const action: SourceFailureAction =
    remedy === "reconnect"
      ? { kind: "reconnect", href: connectHref(f?.next) }
      : remedy === "provider_setup"
        ? { kind: "provider_setup", href: f?.setupUrl ?? null }
        : remedy === "permission"
          ? {
              kind: "permission",
              proposalId: f?.enableProposalId ?? null,
              href: f?.next?.url ?? null,
            }
          : {
              kind: "sync",
              notBefore: remedy === "rate_limit" ? (f?.retryAt ?? null) : null,
            };
  return {
    remedy,
    action,
    detail: row.error?.trim() || null,
    retryAt: remedy === "rate_limit" ? (f?.retryAt ?? null) : null,
  };
}

/** This connection's rows, in the provider's kind order. */
export function connectionRows<T extends SyncRowInput>(
  rows: readonly T[],
  connectionIds: readonly string[]
): T[] {
  return rows.filter(
    (r) => !!r.connectionId && connectionIds.includes(r.connectionId)
  );
}

/** One of the caller's source connections, with its rows (one per kind). */
export interface SourceConnection<T extends SyncRowInput> {
  connectionId: string;
  provider: string;
  /** Its ONE name (every row of a connection carries the same). */
  sourceName: string;
  kinds: string[];
  rows: T[];
}

/**
 * The caller's source connections from `connectors.syncStatus`, in the order
 * the pod lists them. A row naming no connection (sync on, nothing connected)
 * is no source of theirs and is left out.
 */
export function sourceConnections<T extends SyncRowInput>(
  rows: readonly T[]
): SourceConnection<T>[] {
  const out = new Map<string, SourceConnection<T>>();
  for (const r of rows) {
    if (!r.connectionId) continue;
    const c = out.get(r.connectionId) ?? {
      connectionId: r.connectionId,
      provider: r.provider,
      sourceName: r.sourceName,
      kinds: [],
      rows: [],
    };
    if (!c.kinds.includes(r.kind)) c.kinds.push(r.kind);
    c.rows.push(r);
    out.set(r.connectionId, c);
  }
  return [...out.values()];
}

/**
 * The state of one connection from its rows (one per kind). `rulesOffered`:
 * the person has no rule on any kind and the tool suggests some, so the next
 * move, when nothing else waits, is to choose what comes in.
 */
export function sourceState(
  rows: readonly SyncRowInput[],
  opts: { rulesOffered: boolean }
): SourceStateView {
  const lastRunAt =
    rows
      .map((r) => r.lastRunAt)
      .filter((t): t is string => !!t)
      .sort()
      .pop() ?? null;
  // A kind turned off keeps its last failure as history: it never colours
  // the source (Sources wave 9783abbc, A7). A failure someone must act on
  // outranks a wait that clears by itself (Sources dogfood round 3).
  const failedRows = rows.filter((r) => r.enabled && r.phase === "failed");
  const failedRow =
    failedRows.find((r) => !remedyWaits(sourceFailure(r).remedy)) ??
    failedRows[0];
  const waiting = [
    ...new Set(
      rows
        .filter((r) => r.phase === "review_ready" && r.proposalId)
        .map((r) => r.proposalId!)
    ),
  ];

  let phase: SourcePhase;
  if (rows.some((r) => r.connectionState === "needs_reauth")) {
    phase = "needs_reauth";
  } else if (
    rows.some((r) => r.paused) &&
    rows.every((r) => r.paused || !r.enabled)
  ) {
    phase = "paused";
  } else if (failedRow) {
    phase = remedyWaits(sourceFailure(failedRow).remedy) ? "waiting" : "failed";
  } else if (rows.some((r) => r.phase === "review_ready")) {
    phase = "review_ready";
  } else if (
    rows.some((r) => r.phase === "fetching" || r.phase === "mapping")
  ) {
    phase = "fetching";
  } else if (rows.length > 0 && rows.every((r) => !r.enabled)) {
    phase = "paused";
  } else if (rows.some((r) => r.phase === "synced")) {
    phase = "synced";
  } else {
    phase = "not_started";
  }

  // "Up to date" is said only when what is inside the records is here too. One
  // that stopped is waiting (its reason is the detail), else it is coming in.
  const missing =
    phase === "synced" || phase === "fetching" ? missingMembers(rows) : null;
  if (missing && phase === "synced") {
    phase = missing.stopped ? "waiting" : "fetching";
  }

  // A dead sign-in is the connection's, whichever kind said it: reconnecting
  // fixes every kind.
  const failure: SourceFailureView | null =
    phase === "needs_reauth"
      ? {
          remedy: "reconnect",
          action: {
            kind: "reconnect",
            href:
              rows
                .map((r) => connectHref(r.failure?.next))
                .find((h) => h !== null) ?? null,
          },
          detail:
            rows.find((r) => r.connectionState === "needs_reauth")?.error ??
            null,
          retryAt: null,
        }
      : (phase === "failed" || phase === "waiting") && failedRow
        ? sourceFailure(failedRow)
        : null;
  let primary: SourcePrimary = { kind: "none" };
  if (failure) {
    primary = { kind: "remedy", failure };
  } else if (waiting.length > 0) {
    primary = { kind: "review", proposalIds: waiting };
  } else if (opts.rulesOffered && phase !== "paused") {
    primary = { kind: "choose" };
  }

  return {
    phase,
    tone: TONE[phase],
    lastRunAt,
    failure,
    missing,
    primary,
  };
}

/** The first kind still missing members, one that stopped before one coming in. */
function missingMembers(rows: readonly SyncRowInput[]): MissingMembers | null {
  const open = rows.flatMap((r) => (r.enabled ? (missingIn(r) ?? []) : []));
  return open.find((m) => m.stopped) ?? open[0] ?? null;
}

/** What one kind's records still miss inside them; null when nothing is missing. */
export function missingIn(
  row: Pick<SyncRowInput, "kind" | "members">
): MissingMembers | null {
  if (!row.members || !(row.members.error || row.members.filling)) return null;
  const { error, ...members } = row.members;
  return {
    parentKind: row.kind,
    members,
    stopped: !!error,
    detail: error?.trim() || null,
  };
}

/** Where the members are, in one or two plain sentences. */
export function membersSentence(
  { parentKind, members, stopped }: MissingMembers,
  t: TFunction<typeof sourceCopy>
): string {
  const words = {
    members: resolveObjectNounPlural(members.kind).toLowerCase(),
    parents: resolveObjectNounPlural(parentKind).toLowerCase(),
    ...members.parents,
  };
  const { read, announced, failed } = members;
  const where = stopped
    ? t("members.stopped", words)
    : members.parents.known === 0
      ? t("members.notStarted", words)
      : announced !== null && announced > read
        ? t("members.progressOf", { ...words, read, announced })
        : t("members.progress", { ...words, read });
  return failed > 0 ? `${where} ${t("members.failed", { n: failed })}` : where;
}

// ─── What comes in, per kind ────────────────────────────────────────

/** Where a kind lands, as the page says it (`landsScope`, else the tool's space). */
export type LandsIn =
  | { kind: "pod" }
  | { kind: "channel" }
  | { kind: "space"; workspaceId: string }
  | { kind: "unknown" };

/**
 * Where this kind's records land. `pod`: they belong to the whole pod (every
 * space sees them); `channel`: they land as conversations; `workspace`: in
 * the space its tool lives in. Never "in no space": a pod-wide kind is the
 * pod's (Sources wave 9783abbc, defect 10).
 */
export function landsIn(row: SyncRowInput): LandsIn {
  if (row.landsScope === "pod") return { kind: "pod" };
  if (row.landsScope === "channel") return { kind: "channel" };
  if (row.workspaceId) return { kind: "space", workspaceId: row.workspaceId };
  return row.landsScope === "workspace" ? { kind: "unknown" } : { kind: "pod" };
}

/**
 * Why the page invites to bring a kind in again: its first import stopped at
 * the item limit, or its last run was stopped by the provider's rate limit.
 * Null = no invitation (the quiet "Bring in again from…" stays under ⋯).
 */
export type RereadInvitation =
  | { reason: "truncated"; itemLimit: number; windowDays: number }
  | { reason: "continues"; itemLimit: number }
  | { reason: "rate_limited" }
  | null;

export function rereadInvitation(row: SyncRowInput): RereadInvitation {
  if (row.firstImportTruncated) {
    // A list read by offset keeps coming at each run: nothing was left out.
    if (row.firstImportContinues) {
      return {
        reason: "continues",
        itemLimit: row.firstImportTruncated.itemLimit,
      };
    }
    return { reason: "truncated", ...row.firstImportTruncated };
  }
  if (
    row.enabled &&
    row.phase === "failed" &&
    row.failure?.remedy === "rate_limit"
  ) {
    return { reason: "rate_limited" };
  }
  return null;
}

/**
 * The date "Bring in again from…" starts on, as `YYYY-MM-DD` in the person's
 * time zone: the start of the window a truncated first import did not cover
 * (the date that brings the rest); none otherwise (the person picks one).
 */
export function rereadDefaultDate(
  invitation: RereadInvitation,
  now: number = Date.now()
): string | null {
  if (invitation?.reason !== "truncated") return null;
  return localDate(now - invitation.windowDays * DAY_MS);
}

/** `YYYY-MM-DD` of an instant, in the local time zone. */
export function localDate(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The instant a picked `YYYY-MM-DD` starts, in the local time zone (ISO); null when not a date. */
export function startOfLocalDate(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const at = new Date(`${date}T00:00:00`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** "Checked {n}, nothing changed": the records the last run read again that changed nothing. */
export function unchangedCount(row: SyncRowInput | undefined): number {
  const n = row?.counts?.unchanged ?? 0;
  return n > 0 ? n : 0;
}

// ─── Intake rules ───────────────────────────────────────────────────

/** One condition of a rule, in the mapping's grammar (`sync-mapping.ts`). */
export interface RuleCondition {
  path: string;
  equals?: string;
  contains?: string;
  matches?: string | string[];
  any?: string;
}

export interface IntakeRuleInput {
  key: string;
  label: string;
  description?: string;
  when: RuleCondition[];
}

export interface KindIntakeInput {
  kind: string;
  exclude: IntakeRuleInput[];
  suggested: IntakeRuleInput[];
  error?: string;
  suggestedError?: string;
}

/** Whether the person has set no rule anywhere while the tool suggests some. */
export function rulesOffered(kinds: readonly KindIntakeInput[]): boolean {
  return (
    kinds.every((k) => k.exclude.length === 0) &&
    kinds.some((k) => k.suggested.length > 0)
  );
}

export interface RuleLine {
  rule: IntakeRuleInput;
  /** In the draft: it skips what it holds for. */
  on: boolean;
  /** Offered by the tool's author (else the person's own). */
  suggested: boolean;
}

/**
 * The panel's lines: the tool's suggestions in their order (on when the
 * draft holds one with the same key; the draft's copy, which may have been
 * edited, is the one shown), then the person's own rules.
 */
export function ruleLines(
  draft: readonly IntakeRuleInput[],
  suggested: readonly IntakeRuleInput[]
): RuleLine[] {
  const byKey = new Map(draft.map((r) => [r.key, r]));
  const offered = new Set(suggested.map((r) => r.key));
  return [
    ...suggested.map((s) => {
      const held = byKey.get(s.key);
      return { rule: held ?? s, on: !!held, suggested: true };
    }),
    ...draft
      .filter((r) => !offered.has(r.key))
      .map((rule) => ({ rule, on: true, suggested: false })),
  ];
}

/** The draft with `rule` turned on (appended, or kept in place) or off. */
export function toggleRule(
  draft: readonly IntakeRuleInput[],
  rule: IntakeRuleInput,
  on: boolean
): IntakeRuleInput[] {
  const without = draft.filter((r) => r.key !== rule.key);
  if (!on) return without;
  return draft.some((r) => r.key === rule.key) ? [...draft] : [...draft, rule];
}

/** The draft with `rule` written in place of `replacing` (or appended). */
export function upsertRule(
  draft: readonly IntakeRuleInput[],
  rule: IntakeRuleInput,
  replacing: string | null
): IntakeRuleInput[] {
  const at = replacing ? draft.findIndex((r) => r.key === replacing) : -1;
  if (at < 0) return [...draft.filter((r) => r.key !== rule.key), rule];
  const next = [...draft];
  next[at] = rule;
  return next;
}

const KEY_MAX = 64;

/** A rule key (`^[a-z0-9][a-z0-9-]{0,63}$`) from its name, unique among `taken`. */
export function ruleKeyFor(label: string, taken: ReadonlySet<string>): string {
  const base =
    label
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, KEY_MAX - 4)
      .replace(/-+$/g, "") || "rule";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const key = `${base}-${n}`;
    if (!taken.has(key)) return key;
  }
}

/** A value of a condition the person may change: what it is tested against. */
export interface EditableTest {
  /** The condition's place in the rule. */
  index: number;
  test: "matches" | "equals" | "contains";
  /** As the form shows it: patterns one per line. */
  value: string;
}

/** The values of a rule the form edits; a presence test has none. */
export function editableTests(rule: IntakeRuleInput): EditableTest[] {
  const out: EditableTest[] = [];
  rule.when.forEach((c, index) => {
    if (c.matches !== undefined) {
      const list = Array.isArray(c.matches) ? c.matches : [c.matches];
      out.push({ index, test: "matches", value: list.join("\n") });
    } else if (c.equals !== undefined) {
      out.push({ index, test: "equals", value: c.equals });
    } else if (c.contains !== undefined) {
      out.push({ index, test: "contains", value: c.contains });
    }
  });
  return out;
}

/** The rules a new one can start from: those with a value to change. */
export function ruleTemplates(
  rules: readonly IntakeRuleInput[]
): IntakeRuleInput[] {
  const seen = new Set<string>();
  return rules.filter((r) => {
    if (seen.has(r.key) || editableTests(r).length === 0) return false;
    seen.add(r.key);
    return true;
  });
}

function patternsOf(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

export type RuleFormProblem = "needsName" | "needsValue";

/** What keeps the form from making its rule, or null. */
export function ruleFormProblem(
  label: string,
  values: readonly EditableTest[]
): RuleFormProblem | null {
  if (label.trim().length === 0) return "needsName";
  for (const v of values) {
    if (
      v.test === "matches" ? patternsOf(v.value).length === 0 : !v.value.trim()
    )
      return "needsValue";
  }
  return null;
}

/**
 * The rule the form makes: `from`'s conditions with the values given, under
 * `label` and `key`. A description the form cannot vouch for is dropped.
 */
export function ruleFromForm(
  from: IntakeRuleInput,
  input: { key: string; label: string; values: readonly EditableTest[] }
): IntakeRuleInput {
  const when = from.when.map((c) => ({ ...c }));
  for (const v of input.values) {
    const c = when[v.index];
    if (!c) continue;
    if (v.test === "matches") c.matches = patternsOf(v.value);
    else if (v.test === "equals") c.equals = v.value.trim();
    else c.contains = v.value.trim();
  }
  const sameValues = JSON.stringify(when) === JSON.stringify(from.when);
  return {
    key: input.key,
    label: input.label.trim(),
    ...(from.description && sameValues && input.key === from.key
      ? { description: from.description }
      : {}),
    when,
  };
}

// ─── Skips and the dry run ──────────────────────────────────────────

const INTAKE_RULE = "intake_rule:";
const AUTHOR_RULE = "skip_when:";

/**
 * An author's rule that tests only that the record's own read failed: a
 * presence condition on an `error` field (`skip_when:error`,
 * `skip_when:detail.error`, the Gmail mapping's two). The provider could not
 * read that record (gone, refused, invalid): it "couldn’t be read", never "a
 * rule" (Sources dogfood round 3: 1,148 threads read as skipped "by its tool’s
 * own rules"). Pinned at both ends: a condition with a test (`=…`,
 * ` contains …`) or on any other field stays the tool's rule. It cannot see a
 * mapping that names a read failure another way.
 */
const UNREADABLE = /^skip_when:(?:[A-Za-z0-9_-]+\.)*error$/;

/** Whether a skip reason is a record its provider could not read. */
export function isUnreadableSkip(reason: string): boolean {
  return UNREADABLE.test(reason);
}

/** The pod's own cause (`SKIP_REASONS.removedFromPod`). */
const REMOVED_FROM_POD = "removed_from_pod";

/** Why one item was skipped, as the page words it. */
export type SkipWhy =
  /** Its own read failed. */
  | { kind: "unreadable" }
  /** A person removed its record from the pod: a sync never brings it back. */
  | { kind: "removed" }
  /** A rule (the person's, by name; the tool's own) or a cause, in words. */
  | { kind: "rule"; label: string };

/** Why an item was skipped: unreadable, or by which rule or cause. */
export function skipWhy(
  reason: string,
  ruleLabels: ReadonlyMap<string, string>,
  authorRule: string
): SkipWhy {
  if (reason === REMOVED_FROM_POD) return { kind: "removed" };
  return isUnreadableSkip(reason)
    ? { kind: "unreadable" }
    : { kind: "rule", label: skipReasonLabel(reason, ruleLabels, authorRule) };
}

/**
 * Why an item was skipped, in words: the person's rule by its name; the
 * tool's own rule (`skip_when:…`) as one phrase; any other cause humanized.
 */
export function skipReasonLabel(
  reason: string,
  ruleLabels: ReadonlyMap<string, string>,
  authorRule: string
): string {
  if (reason.startsWith(INTAKE_RULE)) {
    const key = reason.slice(INTAKE_RULE.length);
    return ruleLabels.get(key) ?? humanizeToken(key);
  }
  if (reason.startsWith(AUTHOR_RULE)) return authorRule;
  return humanizeToken(reason);
}

/** Rule key → its name, from every rule the page holds (the person's first). */
export function ruleLabelMap(
  kinds: readonly KindIntakeInput[]
): Map<string, string> {
  const out = new Map<string, string>();
  for (const k of kinds) {
    for (const r of [...k.exclude, ...k.suggested]) {
      if (!out.has(r.key)) out.set(r.key, r.label);
    }
  }
  return out;
}

export interface SkipPart {
  label: string;
  n: number;
}

/** Counts per reason as named parts, largest first, zeros left out. */
export function skipParts(
  byReason: Readonly<Record<string, number>>,
  name: (reason: string) => string
): SkipPart[] {
  return Object.entries(byReason)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([reason, n]) => ({ label: name(reason), n }));
}

/** One skipped item's reason, as its row says it. */
export function skipWhyWords(
  why: SkipWhy,
  t: TFunction<typeof sourceCopy>
): string {
  if (why.kind === "removed") return t("feed.removed");
  return why.kind === "unreadable"
    ? t("feed.unreadable")
    : t("feed.byRule", { rule: why.label });
}

/**
 * The feed's "its last run skipped" line: ONE plural message whose count and
 * parts' counts are formatted by the catalog (the value-format door), each
 * part its own message (unreadable, or by a rule). Null when nothing was
 * skipped.
 */
export function lastRunSkippedLine(
  byReason: Readonly<Record<string, number>>,
  why: (reason: string) => SkipWhy,
  t: TFunction<typeof sourceCopy>
): string | null {
  const parts = skipParts(byReason, (reason) => reason);
  const n = parts.reduce((sum, p) => sum + p.n, 0);
  if (n === 0) return null;
  const words = parts.map((p) => {
    const w = why(p.label);
    if (w.kind === "removed") return t("feed.skipPart.removed", { n: p.n });
    return w.kind === "unreadable"
      ? t("feed.skipPart.unreadable", { n: p.n })
      : t("feed.skipPart.rule", { n: p.n, rule: w.label });
  });
  return t("feed.lastRunSkipped", { n, parts: words.join(", ") });
}

export interface TrialInput {
  read: number;
  comeIn: number;
  skippedByMapping: number;
  skippedByRule: Record<string, number>;
}

export interface TrialView {
  read: number;
  comeIn: number;
  skipped: number;
  parts: SkipPart[];
}

/** A dry run's line: what came in, what was skipped and by which rule. */
export function trialView(
  trial: TrialInput,
  ruleLabels: ReadonlyMap<string, string>,
  byMapping: string
): TrialView {
  const parts = skipParts(
    trial.skippedByRule,
    (key) => ruleLabels.get(key) ?? humanizeToken(key)
  );
  if (trial.skippedByMapping > 0) {
    parts.push({ label: byMapping, n: trial.skippedByMapping });
  }
  return {
    read: trial.read,
    comeIn: trial.comeIn,
    skipped: trial.read - trial.comeIn,
    parts,
  };
}

// ─── The feed ───────────────────────────────────────────────────────

/** One row of `connectors.sourceFeed` (the fields this page reads). */
export interface FeedRowInput {
  id: string;
  at: string;
  kind: string | null;
  outcome: "created" | "updated" | "merged" | "waiting" | "skipped";
  item: {
    provider: string | null;
    externalId: string | null;
    url: string | null;
    /** skipped: the subject, title or name its sample kept. */
    title?: string;
    /** skipped: who it is from (a sender, an organiser). */
    from?: string;
  };
  landed: {
    type: "entity" | "channel";
    id: string;
    title: string | null;
    profileSlug: string | null;
    /** The record kind's own name ("Track"), as its kind says it. */
    kindName?: string | null;
    workspaceId: string | null;
    gone?: true;
    /** A recurring series landed as one record: its next occurrence (ISO). */
    repeats?: { next: string | null };
  } | null;
  via: "sync" | "first_import" | "review" | "intake";
  extractedFrom?: true;
  reason?: string;
  proposalId?: string;
  waitingItems?: number;
}

/**
 * The noun of a landed record: its kind's OWN name. A record kind's slug is
 * never an object noun (the declared kind `track` is not the goal the
 * vocabulary calls `track`), so a slug never goes to `resolveObjectNoun`: the
 * vocabulary answers only for a channel, and a row answered without
 * `kindName` reads its slug humanized.
 */
export function landedNoun(
  landed: NonNullable<FeedRowInput["landed"]>
): string {
  const named = landed.kindName?.trim();
  if (named) return named;
  return landed.profileSlug
    ? humanizeToken(landed.profileSlug)
    : resolveObjectNoun(landed.type);
}

/** A feed outcome's mark: what landed is healthy, what waits needs you. */
export function outcomeTone(outcome: FeedRowInput["outcome"]): SourceTone {
  switch (outcome) {
    case "waiting":
      return "stale";
    case "skipped":
      return "unknown";
    default:
      return "healthy";
  }
}

/** How a skipped row names its item; each part null when its sample kept none. */
export interface SkippedItemLabel {
  /** The row's title: the subject, title or name. */
  title: string | null;
  /** Who it is from. */
  from: string | null;
  /** Its id in the provider: only when the sample kept no name at all. */
  id: string | null;
}

/**
 * A skipped item by what its owner recognises (its sample's subject or title,
 * then its sender), never its provider id; the id only when the sample kept
 * neither (a sample stored before samples carried them).
 */
export function skippedItemLabel(item: FeedRowInput["item"]): SkippedItemLabel {
  const title = item.title?.trim() || null;
  const from = item.from?.trim() || null;
  return {
    title,
    from,
    id: title || from ? null : item.externalId,
  };
}

/**
 * The rows of one kind's tab: those the pod stamped with that kind. A row
 * whose kind the pod could not tell (an older multi-kind import) is shown
 * under no tab: the row's own kind is trusted, never the tab's.
 */
export function rowsOfKind<R extends Pick<FeedRowInput, "kind">>(
  rows: readonly R[],
  kind: string
): R[] {
  return rows.filter((r) => r.kind === kind);
}

/** Whether a row has a trail to read (`connectors.sourceFeedTrail`). */
export function hasTrail(row: FeedRowInput): boolean {
  return row.via === "sync" && !!row.landed && row.outcome !== "skipped";
}

/**
 * A connection that is only a key: `connectors.sources` says so (`keyOnly`),
 * and `connectors.syncStatus` has no row for it.
 */
export function isKeySource(row: {
  store: string;
  keyOnly?: boolean;
}): boolean {
  return row.store === "connection" && row.keyOnly === true;
}

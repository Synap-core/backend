/**
 * needs-you — the ONE shaping rule for a `signals.list` needs-you page, shared
 * by every surface (browser, relay). Pure; its only imports are this package's
 * own session-title and vocabulary leaves.
 *
 * The SERVER owns order (W2 contract: newest first across every kind, a
 * session's items contiguous at its newest item's position, recent before
 * older — `orderNeedsYou`, `@synap/api` `services/signals/needs-you-union.ts`).
 * This leaf never sorts. It only reads three fields the pod stamps on every
 * row and turns the flat page into what the reader sees:
 *
 * - `groupKey` — every row sharing a `session:<id>` key belongs to ONE
 *   session (adjacent or not — one session is never drawn twice): one row when it is a single item, one card when it is several
 *   ({@link needsYouRows}). Any other key, or none, is a row of its own.
 * - `ageBucket` — `'older'` rows (> 7 days) are split off into the "Older · N"
 *   fold. A fold, never a filter: they still count and still render when
 *   opened. The split is a STABLE partition, so it cannot reorder anything the
 *   server already put in place.
 * - `reviewLater` — EXCEPT untouched durable proposals (founder default,
 *   2026-10-26): a `proposal-cluster` row the pod marks `reviewLater` has
 *   waited 7 days and LEFT the headline count (`signals.count` counts it as
 *   `reviewLater`, never in `needsYou`). It renders in its own
 *   "Review later · N" fold, never in Recent or Older — the count and the fold
 *   read the ONE pod predicate (`isReviewLater`). An `owed-slot` row nobody
 *   answered for 7 days joins the same fold (`isAskReviewLater`, `../ask`) —
 *   unless its session still owes something fresh: a session is never split,
 *   so it stays one card where its freshest row is ({@link runsOf}). Still a
 *   fold: opened, it shows every row. The pod stamps such a row `ageBucket: 'older'` too, so a
 *   client older than this field folds it under Older, never in Recent.
 * - `repeatCount` / `count` — how many identical things one row stands for,
 *   drawn as "and N more like it" ({@link repeatLabel}). KIND-AWARE ({@link repeatOf}): a notification's repeats
 *   are `repeatCount`, a cluster's N proposals are `count`, and nothing else
 *   is a repeat — a draft-asks row's `count` is its number of DISTINCT asks.
 *
 * The three fields are typed REQUIRED, because the pod's `Signal` classifies
 * them universal (every producer, every kind). The reads below still tolerate
 * their absence, deliberately: a client ships ahead of the pods it talks to
 * (a self-hosted pod updates on its own schedule), and a pre-W2 pod omits
 * them. No `groupKey` reads as a group of one, no `ageBucket` as recent, no
 * `repeatCount` as 1 — the absent-field reading of an older wire, not a
 * failure fallback (a failed READ never reaches this leaf).
 */

import { resolveSessionTitle } from "../focus-sessions/title.js";
import {
  nounInSentence,
  resolveNeedsYouItemCount,
  resolveObjectNoun,
  resolveObjectNounPlural,
} from "../vocabulary/index.js";
import type { GoalConvertibleKind } from "../units/goal-entry.js";
import { NEEDS_YOU_FOLDS, type NeedsYouFold } from "./rule.js";

/** What a card must carry to exist: an answer to give or a door to open. */
export * from "./action.js";

/** `older` = occurred more than 7 days ago — stamped by the pod, never measured here. */
export type NeedsYouAgeBucket = "recent" | "older";

/** The fields of a needs-you `Signal` this leaf reads. */
export interface GroupableSignal {
  id: string;
  kind: string;
  /**
   * How many underlying things this row stands for: a cluster's proposals, a
   * draft-asks row's DISTINCT asks, a folded notification's repeats; 1
   * otherwise. Not every `count` is a repeat — {@link repeatOf} decides.
   */
  count: number;
  /** `session:<id>` | `proposal-cluster:<key>` | null. */
  groupKey: string | null;
  ageBucket: NeedsYouAgeBucket;
  /** How many identical notifications this ONE row folds (1 otherwise). */
  repeatCount: number;
  /** `owed-slot` / `draft-asks`: the session goal — the name's fallback. */
  sessionGoal?: string | null;
  /**
   * `owed-slot` / `draft-asks` / `session-review`: the session's display name
   * (`resolveSessionTitle`, stamped by the pod). Absent on an older pod, where
   * {@link needsYouRows} falls back to the goal's first line.
   */
  sessionTitle?: string | null;
  /** `owed-slot` / `draft-asks`: the session's project — a card's rail colour. */
  sessionProjectId?: string | null;
  /** `owed-slot`: what would unblock it — the unit a session card counts by. */
  blockedReason?: string | null;
  /** When it happened — a session card's `newestAt`. */
  occurredAt?: string | Date;
  /**
   * `proposal-cluster`: untouched for 7 days, out of the headline count —
   * drawn in the Review later fold. Stamped by the pod, never measured here.
   */
  reviewLater?: boolean;
  /**
   * THE needs-you rule's class for this row (`classifyOwedAsk` /
   * `classifyPendingProposal`, `./rule.ts`), stamped by the pod. Every class
   * but `needs_you` is out of the headline and ALSO carries `reviewLater`, so
   * a client older than this field draws it in its one out-of-headline fold
   * and the count still equals the rows above it. Absent on an older pod.
   */
  needsYouClass?: string | null;
}

/**
 * Which fold a row sits in — its class when the pod stamped one, else
 * `review_later` for a row flagged out of the headline by an older pod. `null`
 * = the headline (Recent / Older).
 */
export function needsYouFoldOf(
  signal: Pick<GroupableSignal, "reviewLater" | "needsYouClass">
): NeedsYouFold | null {
  const c = signal.needsYouClass;
  if (c && (NEEDS_YOU_FOLDS as readonly string[]).includes(c)) {
    return c as NeedsYouFold;
  }
  if (c === "needs_you") return null;
  return signal.reviewLater === true ? "review_later" : null;
}

/** One session's rows (or a lone row) — internal. */
interface Run<T extends GroupableSignal> {
  /** Stable React key: `session:<id>`, or the row's id. */
  key: string;
  /** Set only on a `session:<id>` run. */
  sessionId: string | null;
  items: T[];
}

const SESSION_PREFIX = "session:";

/** The session a group key names, or null when it names anything else. */
export function sessionIdOfGroupKey(
  groupKey: string | null | undefined
): string | null {
  if (!groupKey || !groupKey.startsWith(SESSION_PREFIX)) return null;
  const id = groupKey.slice(SESSION_PREFIX.length);
  return id.length > 0 ? id : null;
}

function pushInto<T extends GroupableSignal>(
  groups: Run<T>[],
  signal: T,
  bySession: Map<string, Run<T>>
): void {
  const sessionId = sessionIdOfGroupKey(signal.groupKey);
  // ONE row per session per fold (needs-you duplicate cause, lens grammar
  // 2026-10-04). The server emits a session's block in one run, so this is a
  // no-op on a well-formed page; when a page does carry the session again
  // after another row (a client merging pages, an older pod), the item joins
  // the session's EXISTING row at that row's position — a session drawn twice
  // is the defect, and the first position is where the server put its newest
  // item. Order inside the run stays the order received.
  if (sessionId) {
    const run = bySession.get(sessionId);
    if (run) {
      run.items.push(signal);
      return;
    }
    const fresh: Run<T> = {
      key: `session:${sessionId}`,
      sessionId,
      items: [signal],
    };
    bySession.set(sessionId, fresh);
    groups.push(fresh);
    return;
  }
  groups.push({ key: signal.id, sessionId: null, items: [signal] });
}

/**
 * Where an UNCLASSED row (or a headline row) would sit on its own: Recent,
 * Older, or Review later for a row an older pod flagged with no class.
 */
type Bucket = "recent" | "older" | "review_later";

function bucketOf(s: GroupableSignal): Bucket {
  if (s.reviewLater === true && !s.needsYouClass) return "review_later";
  return s.ageBucket === "older" ? "older" : "recent";
}

/** Freshest first: a session's unclassed rows sit where its freshest would. */
const BUCKET_RANK: Record<Bucket, number> = {
  recent: 0,
  older: 1,
  review_later: 2,
};

/**
 * Split a server-ordered page into one run per session + the Older partition,
 * the rule's folds, and their union (`reviewLater`, every row out of the
 * headline).
 *
 * THE RULE'S CLASS IS AUTHORITATIVE (decision E): a row the pod classed out of
 * the headline sits in its fold — Working, Stopped, Review later, From the
 * system, Changes to review — whatever else its session owes, so each fold's
 * rows are exactly what its count counts. INSIDE a place a session is ONE row
 * (`pushInto`). Resolve-XP's "a session folds where its freshest row would"
 * applies to everything else — the headline rows and the rows an older pod
 * flagged `reviewLater` with no class: a session that still owes something
 * fresh keeps its week-old unclassed ask in Recent with it.
 */
function runsOf<T extends GroupableSignal>(
  signals: readonly T[]
): {
  recent: Run<T>[];
  older: Run<T>[];
  reviewLater: Run<T>[];
  folds: Record<NeedsYouFold, Run<T>[]>;
} {
  /** A row the pod CLASSED out of the headline: its fold, else null. */
  const classedFold = (s: GroupableSignal): NeedsYouFold | null =>
    s.needsYouClass ? needsYouFoldOf(s) : null;
  const sessionBucket = new Map<string, Bucket>();
  for (const s of signals) {
    if (classedFold(s)) continue;
    const sessionId = sessionIdOfGroupKey(s.groupKey);
    if (!sessionId) continue;
    const own = bucketOf(s);
    const seen = sessionBucket.get(sessionId);
    if (!seen || BUCKET_RANK[own] < BUCKET_RANK[seen]) {
      sessionBucket.set(sessionId, own);
    }
  }
  const recent: Run<T>[] = [];
  const older: Run<T>[] = [];
  const reviewLater: Run<T>[] = [];
  const folds = Object.fromEntries(
    NEEDS_YOU_FOLDS.map((f) => [f, [] as Run<T>[]])
  ) as Record<NeedsYouFold, Run<T>[]>;
  const recentBySession = new Map<string, Run<T>>();
  const olderBySession = new Map<string, Run<T>>();
  const unionBySession = new Map<string, Run<T>>();
  const foldBySession = Object.fromEntries(
    NEEDS_YOU_FOLDS.map((f) => [f, new Map<string, Run<T>>()])
  ) as Record<NeedsYouFold, Map<string, Run<T>>>;
  for (const s of signals) {
    const sessionId = sessionIdOfGroupKey(s.groupKey);
    const fold: NeedsYouFold | null =
      classedFold(s) ??
      (((sessionId && sessionBucket.get(sessionId)) || bucketOf(s)) ===
      "review_later"
        ? "review_later"
        : null);
    if (fold) {
      pushInto(folds[fold], s, foldBySession[fold]);
      pushInto(reviewLater, s, unionBySession);
      continue;
    }
    const bucket = (sessionId && sessionBucket.get(sessionId)) || bucketOf(s);
    if (bucket === "older") pushInto(older, s, olderBySession);
    else pushInto(recent, s, recentBySession);
  }
  return { recent, older, reviewLater, folds };
}

/** The fields `repeatLabel` reads. Optional: a row from a pre-W2 pod may lack them. */
export interface RepeatableSignal {
  kind?: string | null;
  count?: number | null;
  repeatCount?: number | null;
}

/**
 * How many IDENTICAL things this ONE row stands for — kind-aware:
 *   - `notification` → `repeatCount` (the same news raised N times);
 *   - `proposal-cluster` → `count` (N identical-shape proposals);
 *   - `rule-run` → `repeatCount` (one rule, N runs in the window);
 *   - anything else → 1. A `draft-asks` row's `count` is its number of
 *     DISTINCT asks — "asks you 3 things", never a repeat of one thing — and an
 *     owed slot or an `access-request` is never a repeat.
 */
export function repeatOf(signal: RepeatableSignal): number {
  const n =
    signal.kind === "notification" || signal.kind === "rule-run"
      ? (signal.repeatCount ?? 1)
      : signal.kind === "proposal-cluster"
        ? (signal.count ?? 1)
        : 1;
  return Number.isFinite(n) && n > 1 ? Math.floor(n) : 1;
}

/**
 * The repeat in words, or null at 1 (a repeat of one says nothing). The ONE
 * wording for every surface (web, relay, Governance) — never a local "×N":
 *   - N identical things → "and N−1 more like it" (the row names one of them;
 *     validated canvas t02, founder 2026-10-22);
 *   - a `rule-run` row → "ran N times" (one rule, N runs — not N things).
 */
export function repeatLabel(signal: RepeatableSignal): string | null {
  const n = repeatOf(signal);
  if (n <= 1) return null;
  return signal.kind === "rule-run"
    ? `ran ${n} times`
    : `and ${n - 1} more like it`;
}

// ── One list (founder, 2026-09-28) ─────────────────────────────────────────
//
// The W2 session GROUP (a header over indented items) was rejected: "it was
// clearer to see one list", and retired from every surface. A needs-you page is ONE list of rows, where:
//   - a session owing exactly ONE thing is that thing's own row (an `item`),
//     carrying its session only as quiet provenance;
//   - a session owing TWO OR MORE things is ONE row (a `session` card) that
//     names the session and counts what it owes by kind, and opens the
//     session, where the items live under "Your turn".
// Same server order, same Older fold, one run per session (`runsOf`).

/** Which session a row came from — the provenance door of a single item. */
export interface NeedsYouSessionRef {
  id: string;
  /** Display name: the pod's `sessionTitle`, else the goal's first line. */
  title: string | null;
  projectId: string | null;
}

/** How many things of ONE kind a session owes ("2 decisions"). */
export interface NeedsYouCount {
  /** A {@link needsYouItemKind} key — resolved to words by the vocabulary. */
  kind: string;
  count: number;
}

export type NeedsYouRow<T extends GroupableSignal> =
  | {
      kind: "item";
      /** Stable React key: the signal's id. */
      key: string;
      signal: T;
      /** Set when the item belongs to a session — its provenance door. */
      session: NeedsYouSessionRef | null;
    }
  | {
      kind: "session";
      /** Stable React key: `session:<id>`. */
      key: string;
      sessionId: string;
      /** Display name: the pod's `sessionTitle`, else the goal's first line. */
      title: string | null;
      projectId: string | null;
      /**
       * ≥ 2, in server order — what the optional peek shows. In the Stopped
       * fold a session is ALWAYS this row, even for one item (see `verbs`).
       */
      items: T[];
      /**
       * The row's own verbs, as action keys for `resolveActionLabel`
       * (`@synap-core/types/vocabulary`). Set on a STOPPED session only
       * (decision E1): `["resume", "close"]` — no agent moved it for 7 days,
       * so the person resumes it or closes it; both open the session.
       */
      verbs?: readonly NeedsYouSessionVerb[];
      /** By kind, in order of first appearance. */
      counts: NeedsYouCount[];
      /** The newest item's `occurredAt` (null when no item carries one). */
      newestAt: string | Date | null;
    };

/** A session row's own verbs — see `NeedsYouRow.verbs`. */
export type NeedsYouSessionVerb = "resume" | "close";

/** A stopped session's verbs (decision E1): resume it, or close it. */
export const STOPPED_SESSION_VERBS: readonly NeedsYouSessionVerb[] = [
  "resume",
  "close",
];

/**
 * A stopped session's ONE inline verb on a lens row (`lensRowOfNeedsYou`):
 * the action key `resolveActionLabel` words "Resume or close". Opens the
 * session, where both {@link STOPPED_SESSION_VERBS} live.
 */
export const STOPPED_SESSION_VERB = "resume_or_close";

export interface NeedsYouRows<T extends GroupableSignal> {
  recent: NeedsYouRow<T>[];
  older: NeedsYouRow<T>[];
  /** ROWS under the Older fold — a session card is one (what "Older · N" states). */
  olderCount: number;
  /**
   * EVERY row out of the headline count, whatever its fold — what a surface
   * that draws one out-of-headline fold shows ("Review later · N"). Since the
   * needs-you rule (decision E) it is the union of {@link folds}.
   */
  reviewLater: NeedsYouRow<T>[];
  /** ROWS under the Review later fold (what "Review later · N" states). */
  reviewLaterCount: number;
  /**
   * The same rows split by the rule's fold (`./rule.ts`): Working ("asks you
   * when you can"), Stopped (one row per session, "Resume or close"), Review
   * later, From the system, Changes to review. A session is one row per fold.
   */
  folds: Record<NeedsYouFold, NeedsYouRow<T>[]>;
}

/**
 * The unit a session card counts one signal in: an owed slot by its blocked
 * reason (`owed` when it recorded none), a draft's asks as `ask`, a session
 * awaiting acceptance as `review`, a proposal cluster filed under the session
 * as `decision` (a pending proposal IS a decision), anything else by its
 * signal kind.
 */
export function needsYouItemKind(signal: GroupableSignal): string {
  if (signal.kind === "owed-slot") {
    return signal.blockedReason?.trim().toLowerCase() || "owed";
  }
  if (signal.kind === "draft-asks") return "ask";
  if (signal.kind === "session-review") return "review";
  if (signal.kind === "proposal-cluster") return "decision";
  return signal.kind;
}

/** How many units one signal contributes — a draft row stands for its N asks,
 *  a cluster for its N proposals. */
function unitsOf(signal: GroupableSignal): number {
  if (signal.kind === "draft-asks" || signal.kind === "proposal-cluster") {
    const n = signal.count;
    return Number.isFinite(n) && n > 1 ? Math.floor(n) : 1;
  }
  return 1;
}

function sessionRefOf<T extends GroupableSignal>(
  sessionId: string,
  items: readonly T[]
): NeedsYouSessionRef {
  let title: string | null = null;
  for (const s of items) {
    const t = s.sessionTitle?.trim();
    if (t) {
      title = t;
      break;
    }
  }
  if (!title) {
    for (const s of items) {
      const t = resolveSessionTitle({ goal: s.sessionGoal ?? null });
      if (t) {
        title = t;
        break;
      }
    }
  }
  const projectId = items.find((s) => s.sessionProjectId)?.sessionProjectId;
  return { id: sessionId, title, projectId: projectId ?? null };
}

function timeOf(at: string | Date | undefined): number {
  if (at === undefined) return Number.NaN;
  return (at instanceof Date ? at : new Date(at)).getTime();
}

function toRows<T extends GroupableSignal>(
  groups: readonly Run<T>[],
  /**
   * The Stopped fold: a session is ONE session row whatever its item count,
   * carrying its verbs — the person acts on the SESSION (resume or close),
   * never on one of its asks.
   */
  opts: { sessionVerbs?: readonly NeedsYouSessionVerb[] } = {}
): NeedsYouRow<T>[] {
  const rows: NeedsYouRow<T>[] = [];
  for (const g of groups) {
    if (!g.sessionId) {
      for (const signal of g.items) {
        rows.push({ kind: "item", key: signal.id, signal, session: null });
      }
      continue;
    }
    const ref = sessionRefOf(g.sessionId, g.items);
    if (g.items.length === 1 && !opts.sessionVerbs) {
      const signal = g.items[0]!;
      rows.push({ kind: "item", key: signal.id, signal, session: ref });
      continue;
    }
    const counts: NeedsYouCount[] = [];
    let newestAt: string | Date | null = null;
    for (const s of g.items) {
      const kind = needsYouItemKind(s);
      const hit = counts.find((c) => c.kind === kind);
      if (hit) hit.count += unitsOf(s);
      else counts.push({ kind, count: unitsOf(s) });
      const t = timeOf(s.occurredAt);
      if (!Number.isNaN(t) && (newestAt === null || t > timeOf(newestAt))) {
        newestAt = s.occurredAt!;
      }
    }
    rows.push({
      kind: "session",
      key: g.key,
      sessionId: g.sessionId,
      title: ref.title,
      projectId: ref.projectId,
      items: g.items,
      counts,
      newestAt,
      ...(opts.sessionVerbs ? { verbs: opts.sessionVerbs } : {}),
    });
  }
  return rows;
}

/**
 * Shape a server-ordered needs-you page into ONE list of rows + the Older
 * and Review later folds. Never sorts: a card sits exactly where its session's first item
 * sat, i.e. at its newest item's position.
 */
export function needsYouRows<T extends GroupableSignal>(
  signals: readonly T[]
): NeedsYouRows<T> {
  const shape = runsOf(signals);
  const older = toRows(shape.older);
  const reviewLater = toRows(shape.reviewLater);
  return {
    recent: toRows(shape.recent),
    older,
    olderCount: older.length,
    reviewLater,
    reviewLaterCount: reviewLater.length,
    folds: Object.fromEntries(
      NEEDS_YOU_FOLDS.map((f) => [
        f,
        toRows(
          shape.folds[f],
          f === "stopped" ? { sessionVerbs: STOPPED_SESSION_VERBS } : {}
        ),
      ])
    ) as Record<NeedsYouFold, NeedsYouRow<T>[]>,
  };
}

/**
 * Cap by ROWS (Home shows ≤ 5): a session card is one row, so a session's
 * items are never split across the cap.
 *
 * - `hiddenRows` — the ROWS left out (a card is one).
 * - `hiddenItems` — the same, in BADGE units: one per signal, a card counting
 *   its items. This is what "+K more" / "Show all N" states, so the number a
 *   reader follows adds up with the needs-you badge (`signals.count`, one per
 *   signal row). A card's own summary keeps its REAL units ("12 decisions"
 *   for a 12-proposal cluster) — that is the work, not the badge.
 */
export function capNeedsYouRows<T extends GroupableSignal>(
  rows: readonly NeedsYouRow<T>[],
  limit: number
): { shown: NeedsYouRow<T>[]; hiddenRows: number; hiddenItems: number } {
  const shown = rows.slice(0, Math.max(0, limit));
  const hidden = rows.slice(shown.length);
  return {
    shown,
    hiddenRows: hidden.length,
    hiddenItems: hidden.reduce(
      (n, r) => n + (r.kind === "session" ? r.items.length : 1),
      0
    ),
  };
}

/** A session card's summary: "2 decisions", "1 action · 1 decision". */
export function needsYouCountsLabel(counts: readonly NeedsYouCount[]): string {
  return counts
    .map((c) => resolveNeedsYouItemCount(c.kind, c.count))
    .join(" · ");
}

/**
 * "POSSIBILITIES", CAPPED — the most AI suggestions (`ai.proactive.*`,
 * `agent.insight`: registry role `suggestion`) any surface is ever handed at
 * once, newest first (V1 W7; founder: "connected tools feed 'possibilities',
 * capped"). Applied server-side, in the ONE partition both the `suggestions`
 * lens and its count read (`needs-you-union.ts`), so the section's number
 * always equals the rows it can show. Older unread suggestions stay in the
 * bell; they are simply not offered as possibilities. A suggestion decays —
 * the five newest are the ones worth a glance.
 */
export const SUGGESTIONS_CAP = 5;

/**
 * WHO is asking for access, on an `access-request` row — a pod-level request
 * that is not a proposal: an external service asking to be a TRUSTED ISSUER
 * (it would sign identity tokens this pod accepts), or an APPLICATION asking
 * that its browser origin may call this pod. Pod admins only; the pod reads
 * them from their own tables (`trusted_issuers`, application connection
 * requests), so they need no notification to exist.
 *
 * Carried on the row because they are two of the trust signals a reviewer
 * decides on — the asker's name and where it asks from — and a tray must be
 * able to say them without a second read.
 */
export interface NeedsYouAccessRequest {
  /**
   * A request to widen a key only: the permissions it asks, when the card's
   * title names every one of them. A row's Allow sends exactly these; absent,
   * the card opens the request's page instead.
   */
  asks?: readonly string[];
  /**
   * What would be granted: issuer trust, an application's browser origin, or
   * an API key one of the person's computers asked them for (`api_key`, read
   * for its person, not only for admins; decision 68d37853, answer 25).
   * `capability`: one of the person's OWN tool connections broke (every
   * connection of that tool needs a sign-in again, `secrets.connection_state
   * = 'needs_reauth'`); the ask is to reconnect it, read for its person.
   * `automation` / `playbook`: something a recent approval of the person's
   * landed whose next step is theirs alone (turn it on, enable what it uses).
   * `agent`: an AI whose key reaches more than its old limit allowed, held on
   * that old limit until its owner or an admin sets its access (one limit per
   * AI, founder decision 5): "Review" its access, never widened silently.
   * `decision`: an agent's decision still `proposed`, which only the person
   * accepts or rejects, on the decision itself (founder D1, 21 Dec 2026).
   */
  subject:
    | "issuer"
    | "application"
    | "api_key"
    | "capability"
    | "automation"
    | "playbook"
    | "agent"
    | "decision";
  /** The asker's display name (the issuer's host, the app's name; a key's requested name; the broken tool's name; the landed object's name). */
  name: string;
  /** Where it asks from: the issuer URL, the app's requested origin, the computer asking for a key; "" for a broken connection or a landed object. */
  from: string;
}

/**
 * An invite to ANOTHER space of this pod, addressed to the viewer's email, on
 * a `space-invite` row (founder, wave PQ 2026-10-22): joined IN the app, with
 * Accept on the row and Decline beside it. Read from the pod's own `invites`
 * table for this person only, so it needs no notification to exist.
 *
 * `token` is what `workspaces.acceptInvite` takes (the same value
 * `workspaces.listMyInvites` already hands this person); `id` is what
 * `workspaces.rejectInvite` takes.
 */
export interface NeedsYouInvite {
  id: string;
  token: string;
  /** The role the invite grants (`editor`, `viewer`, …). */
  role: string;
  /** `workspace` = one space; `pod` = every space of the pod. */
  scope: "workspace" | "pod";
  /** The space's name; null for a pod-wide invite or an unnamed space. */
  spaceName: string | null;
}

/**
 * One entity of a retired goal kind (Life OS `goal`, Enterprise `objective`,
 * Project Management `okr`) that was never made a goal, on the
 * `convertible-goals` card (founder decision D-3, 2026-10-26).
 */
export interface NeedsYouConvertibleGoal {
  entityId: string;
  /** The entity's title; null when it has none (the host names its kind). */
  title: string | null;
  kind: GoalConvertibleKind;
  /** The space it lives in; null for a pod-wide entity or an unnamed space. */
  spaceName: string | null;
  /**
   * The projects it is filed in that the viewer can see (`belongs_to_project`)
   * — where its goal lands by default, as "Make it a goal" does.
   */
  projectIds: string[];
}

/**
 * The pod's ONE "Make them goals" card (founder decision D-3, 2026-10-26): the
 * entities of a retired goal kind the viewer can read that were never made a
 * goal (no `promoted_to` edge to a track). The person reviews them and makes
 * them goals, each through the one convert door; nothing converts on its own.
 */
export interface NeedsYouConvertibleGoals {
  /** Newest first, at most the pod's scan cap. */
  entities: NeedsYouConvertibleGoal[];
  /** The scan hit its cap: there are more than `entities.length`. */
  truncated: boolean;
}

function joinedWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/**
 * The card's title, said once for every surface: "3 goals from Life OS can
 * become goals", "2 goals and 1 objective from Life OS and Enterprise OS can
 * become goals", "100+ goals and OKRs from 3 spaces can become goals".
 */
export function convertibleGoalsTitle(card: NeedsYouConvertibleGoals): string {
  const counts = new Map<GoalConvertibleKind, number>();
  for (const e of card.entities)
    counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  const plural = (k: string) => nounInSentence(resolveObjectNounPlural(k));
  const what = card.truncated
    ? `${card.entities.length}+ ${joinedWords([...counts.keys()].map(plural))}`
    : joinedWords(
        [...counts].map(([k, n]) =>
          n === 1
            ? `1 ${nounInSentence(resolveObjectNoun(k))}`
            : `${n} ${plural(k)}`
        )
      );
  const spaces = [
    ...new Set(
      card.entities.flatMap((e) =>
        e.spaceName?.trim() ? [e.spaceName.trim()] : []
      )
    ),
  ];
  const from =
    spaces.length === 0
      ? ""
      : spaces.length <= 2
        ? ` from ${joinedWords(spaces)}`
        : ` from ${spaces.length} ${nounInSentence(resolveObjectNounPlural("workspace"))}`;
  return `${what}${from} can become ${nounInSentence(resolveObjectNounPlural("track"))}`;
}

/** THE risk mark of a needs-you item, asks and requests alike — see `./risk.ts`. */
export * from "./risk.js";

/** The Inbox's four filters and its triage order — see `./buckets.ts`. */
export {
  NEEDS_YOU_BUCKETS,
  NEEDS_YOU_FILTERS,
  ROUTINE_BATCH_MIN,
  effectiveNeedsYouFilter,
  inReviewLater,
  isFailureSignal,
  needsYouBucketOf,
  needsYouBuckets,
  needsYouFilterView,
  needsYouFilters,
  needsYouProposalId,
  needsYouReasonOf,
  orderNeedsYouByBlocking,
  orderNeedsYouSignals,
  readNeedsYouFilter,
  type BucketableSignal,
  type NeedsYouBucket,
  type NeedsYouBucketed,
  type NeedsYouBucketOptions,
  type NeedsYouBuckets,
  type NeedsYouFilter,
  type NeedsYouFilterView,
} from "./buckets.js";

/** The needs-you pages' context strip — see `./context.ts`. */
export {
  NEEDS_YOU_CONTEXT_COPY,
  needsYouContextFromOwedSlot,
  needsYouContextFromProposal,
  type NeedsYouBlocks,
  type NeedsYouContext,
  type NeedsYouContextFrom,
  type NeedsYouContextLine,
  type NeedsYouContextRef,
  type NeedsYouContextStep,
  type NeedsYouContextUnblocks,
  type NeedsYouAiCanDoRead,
  type NeedsYouOutputsRead,
  type NeedsYouRead,
  type NeedsYouSessionRead,
  type OwedSlotContextInput,
  type ProposalContextInput,
} from "./context.js";

/** THE needs-you rule and its folds (decision E) — see `./rule.ts`. */
export * from "./rule.js";
export * from "./set-aside.js";
export * from "./priority.js";

/** One request as a story, and its row as three lines — see `./request-story.ts`, `./request-row.ts`. */
export * from "./request-context.js";
export {
  REQUEST_STORY_BEFORE_CAP,
  groupRequestEvents,
  requestStory,
  requestStoryLine,
  type RequestStory,
  type RequestStoryGroup,
  type RequestStoryHead,
  type RequestStoryNow,
  type RequestStoryStep,
} from "./request-story.js";
export {
  requestRow,
  type RequestRowAnswer,
  type RequestRowPart,
  type RequestRowView,
} from "./request-row.js";
export { needsYouCopy, needsYouT } from "./copy.js";
export { distinctKeyOf } from "./attention-key.js";

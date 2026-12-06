/**
 * A section's dashboard (decision 8ec6b558, rule 1: the present first), as
 * ONE pure model. `SectionDashboard` only draws what this returns, in the
 * fixed order:
 *
 *   1. needs  — "Needs you now": the rows Home builds (`buildNeedsYou` over
 *               `homeSections`), fed the diagnose sections the console
 *               places on this section's pages. Never a second needs-you rule.
 *   2. cards  — "Now": one card per page of the section, as `navFor` gives
 *               them to the viewer, each with a live number, a one-line
 *               caption and a tone, read from reads pod admin ALREADY makes.
 *               A page with no cheap existing read keeps its description
 *               line only (`about`).
 *   3. next   — "Coming up": what is set to happen, when something is.
 *   4. earlier — one quiet link to the past (the Audit log).
 *
 * An EMPTY result and a FAILED read are different facts: a card whose read
 * failed is `failed` (the page says "Couldn't read" with Retry), never a 0.
 */

import {
  DIAGNOSE_DESTINATION,
  navItem,
  navVisibleTo,
  type NavAudience,
  type NavId,
  type NavItem,
} from "../../../lib/console-nav";
import {
  buildNeedsYou,
  homeSections,
  type DiagnoseSection,
  type HealthStatus,
  type NeedsYouRow,
} from "../home/_lib/needs-you";
import {
  outcomeView,
  updateIssue,
  type PodUpdatesView,
} from "../updates/_lib/updates-model";

/** One read as the dashboard sees it: in flight, failed, or answered. */
export type ReadState<T> =
  { state: "loading" } | { state: "failed" } | { state: "ready"; value: T };

/**
 * Every read a section card may use. Each is a read pod admin already makes
 * on the page the card stands for (or on Home); none is new.
 */
export interface SectionReads {
  /** `diagnose.global` sections (Home's and the nav badges' cached query). */
  diagnose: ReadState<readonly DiagnoseSection[]>;
  /** `system.getDataPodStats`: row counts, never a downloaded list. */
  stats: ReadState<{
    entityCount: number;
    userCount: number;
    agentCount: number;
  }>;
  /** `system.getBackupStatus` (Backups, Home's glance). */
  backups: ReadState<{
    status: "ok" | "stale" | "never" | "error";
    lastBackupAt: Date | string | null;
  }>;
  /** `GET /api/pod-updates` (Updates); null = this pod has no such door yet. */
  updates: ReadState<PodUpdatesView | null>;
  /** `synapAi.status` (Intelligence, Keys, Agents). */
  intelligence: ReadState<{ connected: boolean; paused: boolean }>;
  /** `system.listServerFaults({ limit: 1 })`: the newest fault, or null. */
  latestError: ReadState<{ occurredAt: Date | string } | null>;
  /** `automations.listPage({ status: "error", limit: 1 })`: any in error? */
  automationsInError: ReadState<boolean>;
}

export type ReadKey = keyof SectionReads;

export type CardTone = HealthStatus | "neutral";

/** A caption with no argument, and one that says when (`{when}`). */
export type PlainCaptionKey =
  | "card.entities"
  | "card.members"
  | "card.agents"
  | "card.checks.ok"
  | "card.checks.attention"
  | "card.checks.degraded"
  | "card.automations.ok"
  | "card.automations.error"
  | "card.backups.never"
  | "card.updates.none"
  | "card.updates.rolledBack"
  | "card.updates.failed"
  | "card.intelligence.connected"
  | "card.intelligence.paused"
  | "card.intelligence.off"
  | "card.errors.none";

export type WhenCaptionKey =
  "card.backups.last" | "card.updates.landed" | "card.errors.latest";

export type Caption =
  { key: PlainCaptionKey } | { key: WhenCaptionKey; at: Date };

export type CardBody =
  /** A read it needs is in flight. */
  | { kind: "loading" }
  /** A read it needs failed: "Couldn't read", and Retry re-asks `retry`. */
  | { kind: "failed"; retry: ReadKey[] }
  /** A live state: a number when one is measured, a caption, a tone. */
  | { kind: "live"; count: number | null; caption: Caption; tone: CardTone }
  /** No cheap existing read: the page's description line only. */
  | { kind: "about" };

export interface NowCard {
  page: NavItem;
  body: CardBody;
}

/** Something set to happen, on the page that owns it. */
export interface NextItem {
  page: NavItem;
  key: "next.updates.auto";
  channel: "stable" | "fast";
}

export interface SectionDashboard {
  /**
   * Where "Needs you now" stands: still asking, the health checks failed
   * (said with Retry; any row already built still shows), or answered.
   */
  needsRead: "loading" | "failed" | "ready";
  needs: NeedsYouRow[];
  cards: NowCard[];
  next: NextItem[];
  /** The past, one quiet link; null when the viewer may not open it. */
  earlier: NavItem | null;
}

/**
 * Pages that ARE the past: never a "Now" card, they are the Earlier link
 * (the Audit log is the last page of Pod).
 */
export const PAST_PAGES: ReadonlySet<NavId> = new Set<NavId>(["audit"]);

/** A server error newer than this keeps the Errors card amber. */
export const RECENT_ERROR_HOURS = 24;

const HOUR_MS = 3_600_000;

// ── Which read each page's card uses ────────────────────────────────────────

/**
 * The reads each page's card reads. A page absent here has no cheap
 * existing read: its card keeps its description line (`about`).
 * `diagnose` cards read the `diagnose.global` sections the console places
 * on that page (`DIAGNOSE_DESTINATION`), the same table Home's rows use.
 */
export const CARD_READS: Readonly<Partial<Record<NavId, readonly ReadKey[]>>> =
  {
    kinds: ["diagnose"],
    entities: ["stats"],
    automations: ["automationsInError"],
    tools: ["diagnose"],
    members: ["stats"],
    agents: ["stats", "diagnose"],
    health: ["diagnose"],
    backups: ["backups"],
    updates: ["updates"],
    intelligence: ["intelligence"],
    errors: ["latestError"],
  };

/**
 * The reads a section's dashboard needs for these pages: `diagnose` always
 * (its Needs you rows), then each card's. The page enables only these.
 */
export function readsFor(pages: readonly NavItem[]): Set<ReadKey> {
  const keys = new Set<ReadKey>();
  if (pages.length === 0) return keys;
  keys.add("diagnose");
  // Pod updates' read also feeds its Needs you row and Coming up.
  for (const p of pages) {
    for (const k of CARD_READS[p.id as NavId] ?? []) keys.add(k);
  }
  return keys;
}

// ── Cards ───────────────────────────────────────────────────────────────────

/** The worst of the diagnose sections the console places on `page`. */
function diagnoseTone(
  sections: readonly DiagnoseSection[],
  page: NavId
): HealthStatus | null {
  const own = sections.filter((s) => DIAGNOSE_DESTINATION[s.key] === page);
  if (own.length === 0) return null;
  if (own.some((s) => s.status === "degraded")) return "degraded";
  if (own.some((s) => s.status === "attention")) return "attention";
  return "ok";
}

const CHECKS_CAPTION: Record<HealthStatus, PlainCaptionKey> = {
  ok: "card.checks.ok",
  attention: "card.checks.attention",
  degraded: "card.checks.degraded",
};

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

type Ready = { [K in ReadKey]: Extract<SectionReads[K], { state: "ready" }> };

/** The card's body from reads that are all answered. */
function liveBody(
  page: NavId,
  r: { [K in ReadKey]?: Ready[K]["value"] },
  now: number
): CardBody {
  switch (page) {
    case "kinds":
    case "tools":
    case "health": {
      const tone = diagnoseTone(r.diagnose ?? [], page);
      return tone
        ? {
            kind: "live",
            count: null,
            caption: { key: CHECKS_CAPTION[tone] },
            tone,
          }
        : { kind: "about" };
    }
    case "entities":
      return {
        kind: "live",
        count: r.stats?.entityCount ?? null,
        caption: { key: "card.entities" },
        tone: "neutral",
      };
    case "members":
      return {
        kind: "live",
        count: r.stats?.userCount ?? null,
        caption: { key: "card.members" },
        tone: "neutral",
      };
    case "agents": {
      const tone = diagnoseTone(r.diagnose ?? [], page);
      return {
        kind: "live",
        count: r.stats?.agentCount ?? null,
        caption: tone ? { key: CHECKS_CAPTION[tone] } : { key: "card.agents" },
        tone: tone ?? "neutral",
      };
    }
    case "automations":
      return r.automationsInError
        ? {
            kind: "live",
            count: null,
            caption: { key: "card.automations.error" },
            tone: "attention",
          }
        : {
            kind: "live",
            count: null,
            caption: { key: "card.automations.ok" },
            tone: "ok",
          };
    case "backups": {
      const b = r.backups;
      if (!b) return { kind: "about" };
      const tone: CardTone =
        b.status === "ok"
          ? "ok"
          : b.status === "error"
            ? "degraded"
            : "attention";
      return {
        kind: "live",
        count: null,
        caption:
          b.status === "never" || !b.lastBackupAt
            ? { key: "card.backups.never" }
            : { key: "card.backups.last", at: toDate(b.lastBackupAt) },
        tone,
      };
    }
    case "updates": {
      const u = r.updates;
      // An older pod has no updates door: nothing measured, the line only.
      if (!u) return { kind: "about" };
      const last = u.lastUpdate;
      if (last.kind === "unreadable")
        return { kind: "failed", retry: ["updates"] };
      if (last.kind === "none") {
        return {
          kind: "live",
          count: null,
          caption: { key: "card.updates.none" },
          tone: "neutral",
        };
      }
      const issue = updateIssue(last);
      if (issue) {
        return {
          kind: "live",
          count: null,
          caption: {
            key:
              outcomeView(last.outcome).token === "rolled_back"
                ? "card.updates.rolledBack"
                : "card.updates.failed",
          },
          tone: issue.kind === "down" ? "degraded" : "attention",
        };
      }
      return {
        kind: "live",
        count: null,
        caption: last.outcome.at
          ? { key: "card.updates.landed", at: toDate(last.outcome.at) }
          : { key: "card.updates.none" },
        tone: "ok",
      };
    }
    case "intelligence": {
      const ai = r.intelligence;
      if (!ai) return { kind: "about" };
      return ai.paused
        ? {
            kind: "live",
            count: null,
            caption: { key: "card.intelligence.paused" },
            tone: "attention",
          }
        : ai.connected
          ? {
              kind: "live",
              count: null,
              caption: { key: "card.intelligence.connected" },
              tone: "ok",
            }
          : {
              kind: "live",
              count: null,
              caption: { key: "card.intelligence.off" },
              tone: "neutral",
            };
    }
    case "errors": {
      const latest = r.latestError;
      if (!latest) {
        return {
          kind: "live",
          count: null,
          caption: { key: "card.errors.none" },
          tone: "ok",
        };
      }
      const at = toDate(latest.occurredAt);
      return {
        kind: "live",
        count: null,
        caption: { key: "card.errors.latest", at },
        tone:
          now - at.getTime() < RECENT_ERROR_HOURS * HOUR_MS
            ? "attention"
            : "ok",
      };
    }
    default:
      return { kind: "about" };
  }
}

function cardFor(page: NavItem, reads: SectionReads, now: number): NowCard {
  const keys = CARD_READS[page.id as NavId] ?? [];
  if (keys.length === 0) return { page, body: { kind: "about" } };
  const failed = keys.filter((k) => reads[k].state === "failed");
  if (failed.length > 0)
    return { page, body: { kind: "failed", retry: failed } };
  if (keys.some((k) => reads[k].state === "loading")) {
    return { page, body: { kind: "loading" } };
  }
  const values: { [K in ReadKey]?: Ready[K]["value"] } = {};
  for (const k of keys) {
    const read = reads[k];
    if (read.state === "ready") {
      (values as Record<ReadKey, unknown>)[k] = read.value;
    }
  }
  return { page, body: liveBody(page.id as NavId, values, now) };
}

// ── The dashboard ───────────────────────────────────────────────────────────

export function buildSectionDashboard({
  pages,
  reads,
  audience,
  now,
}: {
  /** The section's pages as `sectionFor(…, role).pages` gives them. */
  pages: readonly NavItem[];
  reads: SectionReads;
  audience: NavAudience;
  now: number;
}): SectionDashboard {
  const present = pages.filter((p) => !PAST_PAGES.has(p.id as NavId));
  const ids = new Set(present.map((p) => p.id));

  // Home's rows, fed only what belongs to this section's pages: the
  // diagnose sections the console places on them (`DIAGNOSE_DESTINATION`)
  // and, when Pod updates is one of them, the last update's outcome. A
  // section whose work left for the desktop app (`DIAGNOSE_IN_APP`) or a
  // failing sync peer belongs to no page: it stays on Home.
  const sections =
    reads.diagnose.state === "ready"
      ? reads.diagnose.value.filter((s) => {
          const page = DIAGNOSE_DESTINATION[s.key];
          return page !== undefined && ids.has(page);
        })
      : [];
  const updates =
    reads.updates.state === "ready" && ids.has("updates")
      ? reads.updates.value
      : null;
  const all = buildNeedsYou({
    sections: homeSections(sections),
    updateIssue: updates ? updateIssue(updates.lastUpdate) : null,
    audience,
  });
  // Ranked as Home ranks them; a section lists every one (no cap: it holds
  // only its own pages' few).
  const needs = [...all.rows, ...all.hiddenRows];

  const next: NextItem[] = [];
  if (updates?.settings.auto) {
    next.push({
      page: navItem("updates"),
      key: "next.updates.auto",
      channel: updates.settings.channel,
    });
  }

  const needsRead =
    reads.diagnose.state === "failed"
      ? "failed"
      : reads.diagnose.state === "loading" ||
          (ids.has("updates") && reads.updates.state === "loading")
        ? "loading"
        : "ready";

  const audit = navItem("audit");
  return {
    needsRead,
    needs,
    cards: present.map((p) => cardFor(p, reads, now)),
    next,
    earlier: pages.length > 0 && navVisibleTo(audit, audience) ? audit : null,
  };
}

/**
 * What a goal page draws, and in which order (design note 39964291 §5,
 * founder 21 Dec 2026: "a promise and its progress"). ONE function,
 * {@link goalPageLayout}, derives the sections and the ONE filled button from
 * the goal's status and what it holds (ui-composition §13: state is derived
 * once, never per section). The rail's Progress by space, the Produced
 * grouping and the wait chip's choices are the other pure parts here.
 * PURE: no React, no tRPC.
 */

import type { NeedsYouReason } from "@synap-core/types/units";
import { trackStatusCategory } from "@synap-core/types/units";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import type { GoalPillar } from "./goal-standing-model";
import type { GoalSessionRow } from "./goal-page-model";
import type { NextCriterion } from "./goal-next-model";
import { outputPreview, type GoalOutputItem } from "./output-preview-model";

// ── state → sections + primary ──────────────────────────────────────────────

export type GoalPageState =
  "created" | "waiting" | "moving" | "met" | "closed" | "unread";

export type GoalSectionKey =
  "done-when" | "needs-you" | "moving" | "produced" | "invite";

/** The ONE filled button, by state. `null`: no filled button. */
export type GoalPrimary =
  | { kind: "start" }
  | { kind: "ask"; reason: NeedsYouReason; sessionId: string }
  | { kind: "declare" }
  /** The next move of ONE criterion, drawn in its row (`goal-next-model.ts`). */
  | { kind: "criterion"; next: NextCriterion }
  | null;

/** What the page knows of the goal's sessions: `"unread"` when the read failed. */
export type GoalSessionFacts =
  | "unread"
  | {
      /** Every session filed in the goal, open or closed. */
      total: number;
      open: number;
      /** The goal's asks, first one first (read order). */
      asks: ReadonlyArray<{ sessionId: string; reason: NeedsYouReason }>;
    };

export interface GoalLayoutInput {
  /** The goal's status (`active`, `completed`, ...). */
  status: string;
  sessions: GoalSessionFacts;
  criteria: { met: number; total: number };
  /** The viewer may declare the goal done or dropped (`view.declare`). */
  mayDeclare: boolean;
  /** The criterion the page leads with, if one has a next move here. */
  next?: NextCriterion | null;
}

export interface GoalLayout {
  state: GoalPageState;
  /** Top to bottom in the main column. */
  sections: GoalSectionKey[];
  primary: GoalPrimary;
}

export function goalPageState(input: GoalLayoutInput): GoalPageState {
  const category = trackStatusCategory(input.status);
  if (category === "done" || category === "lost") return "closed";
  if (input.sessions === "unread") return "unread";
  const allMet =
    input.criteria.total > 0 && input.criteria.met === input.criteria.total;
  if (allMet && input.mayDeclare) return "met";
  if (input.sessions.asks.length > 0) return "waiting";
  if (input.sessions.total === 0) return "created";
  return "moving";
}

const SECTIONS: Record<GoalPageState, GoalSectionKey[]> = {
  created: ["done-when", "invite"],
  waiting: ["done-when", "needs-you", "moving", "produced"],
  moving: ["done-when", "moving", "produced"],
  met: ["done-when", "needs-you", "moving", "produced"],
  // What the promise came to first, then the verdict.
  closed: ["produced", "done-when"],
  // The sessions could not be read: the promise and the failure, no guess.
  unread: ["done-when", "moving", "produced"],
};

export function goalPageLayout(input: GoalLayoutInput): GoalLayout {
  const state = goalPageState(input);
  const next = input.next ?? null;
  let primary: GoalPrimary = null;
  if ((state === "created" || state === "moving") && next) {
    primary = { kind: "criterion", next };
  } else if (state === "created") primary = { kind: "start" };
  else if (state === "met") primary = { kind: "declare" };
  else if (state === "waiting" && input.sessions !== "unread") {
    const first = input.sessions.asks[0];
    if (first) {
      primary = {
        kind: "ask",
        reason: first.reason,
        sessionId: first.sessionId,
      };
    }
  }
  // The invitation is for a goal with no criterion to start from: two "start"
  // on one page would be two answers to one question.
  const sections =
    primary?.kind === "criterion"
      ? SECTIONS[state].filter((s) => s !== "invite")
      : SECTIONS[state];
  return { state, sections, primary };
}

/** The action verb a needs-you reason names (`resolveActionLabel` key). */
export const ASK_VERB_KEY: Record<NeedsYouReason, string> = {
  owed: "answer",
  decision: "decide",
  review: "review",
  permission: "approve",
};

// ── Progress by space ───────────────────────────────────────────────────────

export interface ProgressSession {
  status: string;
  workspaceId?: string | null;
  needsYou?: boolean;
}

export interface SpaceProgressRow {
  workspaceId: string;
  name: string;
  /** Open sessions of the goal in this space. */
  open: number;
  /** Of those, the ones that wait on the person. */
  asking: number;
}

export interface GoalSpaceProgress {
  rows: SpaceProgressRow[];
  /** Open sessions filed in a space that is none of the goal's pillars. */
  elsewhere: number;
}

const isOpen = (status: string): boolean =>
  (OPEN_SESSION_STATUSES as readonly string[]).includes(status);

/**
 * Each of the goal's pillars (spaces) with the open work of THIS goal in it:
 * `projects.get` pillars joined with `focusSessions.list({ trackId })` by
 * `workspaceId`. A pillar with no open work stays a row with 0 (the honest
 * picture); work in a space that is no pillar is counted apart, never lost.
 */
export function goalProgressBySpace(
  pillars: ReadonlyArray<GoalPillar>,
  sessions: ReadonlyArray<ProgressSession>
): GoalSpaceProgress {
  const rows: SpaceProgressRow[] = pillars.map((p) => ({
    workspaceId: p.workspaceId,
    name: p.name,
    open: 0,
    asking: 0,
  }));
  const byId = new Map(rows.map((r) => [r.workspaceId, r]));
  let elsewhere = 0;
  for (const s of sessions) {
    if (!isOpen(s.status)) continue;
    const row = s.workspaceId ? byId.get(s.workspaceId) : undefined;
    if (!row) {
      elsewhere += 1;
      continue;
    }
    row.open += 1;
    if (s.needsYou) row.asking += 1;
  }
  return { rows, elsewhere };
}

// ── Produced ────────────────────────────────────────────────────────────────

/** Groups whose newest items are drawn as cards; every other group is a count. */
export const PRODUCED_CARD_KEYS: readonly string[] = ["document", "page"];
/** Cards shown per card group. */
export const PRODUCED_CARDS = 3;

export interface ProducedGroup {
  key: string;
  label: string;
  /** Items read in this group, newest first. */
  items: GoalOutputItem[];
  card: boolean;
}

export interface GoalProduced {
  groups: ProducedGroup[];
  /** The read stopped at its limit: counts read "N+". */
  atLimit: boolean;
}

/** The group an output belongs to: its entity kind, an HTML page, else its own kind. */
function producedKey(item: GoalOutputItem): { key: string; label: string } {
  const profile = (
    item as {
      entityProfile?: {
        slug: string;
        plural: string | null;
        displayName: string | null;
      };
    }
  ).entityProfile;
  if (item.kind === "entity" && profile) {
    return {
      key: profile.slug,
      label: profile.plural ?? resolveObjectNounPlural(profile.slug),
    };
  }
  const preview = outputPreview({
    kind: item.ref.kind,
    refId: item.ref.id,
    media: item.media,
  });
  if (item.kind === "document" && preview.kind === "page") {
    return { key: "page", label: resolveObjectNounPlural("page") };
  }
  return { key: item.kind, label: resolveObjectNounPlural(item.kind) };
}

/**
 * What the goal's sessions produced, grouped by what it is, biggest group
 * first (ties: card groups, then the label). `limit` is the read's page: a
 * count at the limit is a floor, so the page says "N+".
 */
export function goalProduced(
  items: ReadonlyArray<GoalOutputItem>,
  limit: number
): GoalProduced {
  const groups = new Map<string, ProducedGroup>();
  const newestFirst = [...items].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
  for (const item of newestFirst) {
    const { key, label } = producedKey(item);
    const g = groups.get(key) ?? {
      key,
      label,
      items: [],
      card: PRODUCED_CARD_KEYS.includes(key),
    };
    g.items.push(item);
    groups.set(key, g);
  }
  return {
    groups: [...groups.values()].sort(
      (a, b) =>
        Number(b.card) - Number(a.card) ||
        b.items.length - a.items.length ||
        a.label.localeCompare(b.label)
    ),
    atLimit: items.length >= limit,
  };
}

// ── The wait chip ───────────────────────────────────────────────────────────

export const ALL_WAITS = "all";

export interface WaitChoice {
  key: string;
  label: string;
  n: number;
}

/** A moving session, in read order (most recently moved first). */
export interface MovingRow extends GoalSessionRow {
  /** A wait kind, or `none`. */
  wait: string;
}

/** The chip's menu: "All" first, then each wait with its count, in the vocabulary's order. */
export function waitChoices(
  rows: ReadonlyArray<MovingRow>,
  groups: ReadonlyArray<{ key: string; label: string }>,
  allLabel: string
): WaitChoice[] {
  const n = (key: string) => rows.filter((r) => r.wait === key).length;
  return [
    { key: ALL_WAITS, label: allLabel, n: rows.length },
    ...groups.map((g) => ({ key: g.key, label: g.label, n: n(g.key) })),
  ];
}

/** Moving rows under the chip's choice. An unknown choice reads as All. */
export function filterMoving(
  rows: ReadonlyArray<MovingRow>,
  choice: string
): MovingRow[] {
  return choice === ALL_WAITS
    ? [...rows]
    : rows.filter((r) => r.wait === choice);
}

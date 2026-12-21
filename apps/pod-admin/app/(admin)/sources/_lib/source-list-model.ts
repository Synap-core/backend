/**
 * The cards of the Sources list, from what the page already reads
 * (`connectors.syncStatus`, `connectors.allConnections`,
 * `sourceConfigs.list`). PURE: reads in, cards and filters out, tested at the
 * seam.
 *
 * ONE card per connection. Its state is ONE of six words, derived here and
 * nowhere else (`cardStateOfSource` for the caller's own sources, which carry
 * their rows; `cardStateOfConnection` for any other member's, which carry the
 * pod's one state token). Cards sort needs-you first.
 *
 *   needs_you     its sign-in died, an import waits for a decision, or its
 *                 tool was removed (the one move is to remove it)
 *   failing       a run failed and someone must act on it
 *   needs_moving  an older pod-level feed poller (`source_configs`), until
 *                 it becomes a connection
 *   waiting       the provider asked to wait; it clears by itself
 *   live          working, or about to start
 *   paused        every kind turned off
 */

import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import {
  gridConnectionView,
  type GridConnectionInput,
} from "./connection-grid-model";
import type { SourceConfigRow } from "./source-config-model";
import {
  sourceConnections,
  sourceState,
  type SourceTone,
  type SyncRowInput,
} from "./source-page-model";

export type CardState =
  "needs_you" | "failing" | "needs_moving" | "waiting" | "live" | "paused";

/** Needs-you first: the order of the list and of the state menu. */
export const CARD_STATES: readonly CardState[] = [
  "needs_you",
  "failing",
  "needs_moving",
  "waiting",
  "live",
  "paused",
];

const TONE: Record<CardState, SourceTone> = {
  needs_you: "stale",
  failing: "down",
  needs_moving: "stale",
  waiting: "unknown",
  live: "healthy",
  paused: "unknown",
};

export interface SourceCard {
  /** Its key: the registry id (its page), or `config:<id>` for a poller. */
  id: string;
  /** A loose service id for its mark (`google-mail`, `rss`). */
  service: string;
  /** Its ONE name: the service the person knows. */
  name: string;
  /** The kinds it brings in, in the provider's order; empty = not known. */
  kinds: string[];
  state: CardState;
  tone: SourceTone;
  workspaceId: string | null;
  workspaceName: string | null;
  /** The caller owns it. */
  mine: boolean;
  /** Its newest run (ISO or Date); null = nothing has arrived. */
  lastArrival: string | Date | null;
  /** Its page; null = it has none yet (a pod-level poller opens its drawer). */
  href: string | null;
}

/** A row of `connectors.allConnections` (the fields the cards read). */
export interface AllConnectionInput extends GridConnectionInput {
  providerId: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  lastSyncedAt: Date | string | null;
}

export type Whose = "mine" | "everyone";

const pageOf = (id: string) => `/sources/${encodeURIComponent(id)}`;

/** The card state of one of the caller's sources, from its rows. */
function cardStateOfSource(rows: readonly SyncRowInput[]): {
  state: CardState;
  lastRunAt: string | null;
} {
  const s = sourceState(rows, { rulesOffered: false });
  const state: CardState =
    s.phase === "needs_reauth" || s.phase === "review_ready"
      ? "needs_you"
      : s.phase === "failed"
        ? "failing"
        : s.phase === "waiting"
          ? "waiting"
          : s.phase === "paused"
            ? "paused"
            : "live";
  return { state, lastRunAt: s.lastRunAt };
}

/** The card state of any member's connection, from the pod's state token. */
function cardStateOfConnection(
  row: AllConnectionInput,
  ownSourceIds: ReadonlySet<string>
): CardState {
  if (row.orphan) return "needs_you";
  const status = gridConnectionView(row, ownSourceIds).status;
  switch (status) {
    case "needs_reauth":
      return "needs_you";
    case "error":
    case "failed":
      return "failing";
    case "waiting":
      return "waiting";
    case "paused":
      return "paused";
    default:
      return "live";
  }
}

export function buildCards(input: {
  mine: readonly SyncRowInput[];
  /** `connectors.allConnections`; null = not asked for (not an admin) or not read. */
  all: readonly AllConnectionInput[] | null;
  configs: readonly SourceConfigRow[];
  whose: Whose;
  /** Space names by id. */
  spaceNames: ReadonlyMap<string, string>;
}): SourceCard[] {
  const own = sourceConnections(input.mine);
  const ownById = new Map(own.map((c) => [c.connectionId, c] as const));
  const nameOf = (id: string | null) =>
    id ? (input.spaceNames.get(id) ?? null) : null;

  const fromOwn = (c: (typeof own)[number]): SourceCard => {
    const { state, lastRunAt } = cardStateOfSource(c.rows);
    const workspaceId = c.rows.find((r) => r.workspaceId)?.workspaceId ?? null;
    return {
      id: c.connectionId,
      service: c.provider,
      name: c.sourceName,
      kinds: c.kinds,
      state,
      tone: TONE[state],
      workspaceId,
      workspaceName: nameOf(workspaceId),
      mine: true,
      lastArrival: lastRunAt,
      href: pageOf(c.connectionId),
    };
  };

  let cards: SourceCard[];
  if (input.whose === "mine" || !input.all) {
    cards = own.map(fromOwn);
  } else {
    const ownIds = new Set(ownById.keys());
    cards = input.all.map((row) => {
      const matched = [row.registryConnectionId, ...row.registryConnectionIds]
        .map((id) => ownById.get(id))
        .find((c) => !!c);
      // An orphan is never read as its rows: its tool is gone.
      if (matched && !row.orphan) return fromOwn(matched);
      const state = cardStateOfConnection(row, ownIds);
      return {
        id: row.registryConnectionId,
        service: row.providerId ?? row.sourceName,
        name: row.sourceName,
        kinds: [],
        state,
        tone: TONE[state],
        workspaceId: row.workspaceId,
        workspaceName: row.workspaceName ?? nameOf(row.workspaceId),
        mine: row.ownedByCaller,
        lastArrival: row.lastSyncedAt,
        href: pageOf(row.registryConnectionId),
      };
    });
  }

  // Pod-level pollers are the caller's own (`sourceConfigs.list`).
  for (const c of input.configs) {
    cards.push({
      id: `config:${c.id}`,
      service: c.providerType,
      name: c.name,
      kinds: [],
      state: "needs_moving",
      tone: TONE.needs_moving,
      workspaceId: c.workspaceId ?? null,
      workspaceName: nameOf(c.workspaceId ?? null),
      mine: true,
      lastArrival: null,
      href: null,
    });
  }
  return sortCards(cards);
}

/** Needs-you first, then by name. */
export function sortCards(cards: readonly SourceCard[]): SourceCard[] {
  const rank = (c: SourceCard) => CARD_STATES.indexOf(c.state);
  return [...cards].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)
  );
}

/** A card that asks something of the person (the header's "needs you"). */
export function needsYou(card: SourceCard): boolean {
  return card.state === "needs_you" || card.state === "failing";
}

export interface CardFilters {
  query: string;
  kind: string | null;
  state: CardState | null;
  space: string | null;
}

const fold = (v: string) =>
  v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function filterCards(
  cards: readonly SourceCard[],
  f: CardFilters
): SourceCard[] {
  const words = fold(f.query).split(/\s+/).filter(Boolean);
  return cards.filter((c) => {
    if (f.kind && !c.kinds.includes(f.kind)) return false;
    if (f.state && c.state !== f.state) return false;
    if (f.space && c.workspaceId !== f.space) return false;
    if (words.length === 0) return true;
    const haystack = fold(
      [
        c.name,
        c.workspaceName,
        ...c.kinds.map((k) => resolveObjectNounPlural(k)),
      ]
        .filter(Boolean)
        .join(" ")
    );
    return words.every((w) => haystack.includes(w));
  });
}

/** The values of each filter, from the cards that exist: `[value, count]`. */
export function filterValues(cards: readonly SourceCard[]): {
  kinds: [string, number][];
  states: [CardState, number][];
  spaces: [string, string, number][];
} {
  const kinds = new Map<string, number>();
  const spaces = new Map<string, { name: string; n: number }>();
  for (const c of cards) {
    for (const k of c.kinds) kinds.set(k, (kinds.get(k) ?? 0) + 1);
    if (c.workspaceId && c.workspaceName) {
      const s = spaces.get(c.workspaceId) ?? { name: c.workspaceName, n: 0 };
      s.n += 1;
      spaces.set(c.workspaceId, s);
    }
  }
  return {
    kinds: [...kinds.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
    ),
    states: CARD_STATES.map(
      (s) =>
        [s, cards.filter((c) => c.state === s).length] as [CardState, number]
    ).filter(([, n]) => n > 0),
    spaces: [...spaces.entries()]
      .map(([id, s]) => [id, s.name, s.n] as [string, string, number])
      .sort((a, b) => a[1].localeCompare(b[1])),
  };
}

/** A value read from the address, kept only when it names a value that exists. */
export function pickParam<K extends string>(
  raw: string | null,
  allowed: readonly K[]
): K | null {
  return allowed.find((a) => a === raw) ?? null;
}

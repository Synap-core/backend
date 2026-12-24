/**
 * The cards of the Sources list, from `connectors.sources` (slice U2): ONE
 * read over the five stores that bring data in (connections, webhook sources,
 * tool webhooks, older feed pollers). PURE: rows in, cards and filters out,
 * tested at the seam.
 *
 * ONE card per SERVICE (`services[]`, Sources R2a): Google is one row however
 * many connections it holds; they are on its service page. An address that
 * names no service is its own row. A card's state is the worst of its
 * connections (derived once, on the server); the card only chooses its word
 * and tone. Cards sort needs-you first.
 *
 *   needs_you     its sign-in died, an import waits for a decision, or its
 *                 tool was removed (the one move is to remove it)
 *   failing       a run failed and someone must act on it
 *   needs_moving  an older pod-level feed poller (`source_configs`), until
 *                 it becomes a connection
 *   live          working, or about to start
 *   paused        every kind turned off
 */

import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import type { SourceTone } from "./source-page-model";

export type CardState =
  "needs_you" | "failing" | "needs_moving" | "live" | "paused";

/** Needs-you first: the order of the list and of the state menu. */
export const CARD_STATES: readonly CardState[] = [
  "needs_you",
  "failing",
  "needs_moving",
  "live",
  "paused",
];

const TONE: Record<CardState, SourceTone> = {
  needs_you: "stale",
  failing: "down",
  needs_moving: "stale",
  live: "healthy",
  paused: "unknown",
};

/**
 * The card state a connection's page phase reads as, so the SAME connection
 * wears the SAME word in the list and on its page (`sourceState().phase`
 * is the page's, the server row's `state` the list's).
 */
export function cardStateOfPhase(phase: string): CardState {
  switch (phase) {
    case "needs_reauth":
    case "review_ready":
    case "not_connected":
      return "needs_you";
    case "failed":
      return "failing";
    case "paused":
      return "paused";
    default:
      return "live";
  }
}

/** The tone of a card state (the chip beside its word). */
export const toneOfState = (state: CardState): SourceTone => TONE[state];

/** An intake with no declared type (a generic delivery): shown as "Anything sent". */
export const RAW_KIND = "raw";

export type ConnectionKind = "account" | "key" | "webhook" | "feed";

/** One way in, as `connectors.sources` → `services[].connections[]` returns it. */
export interface ConnectionInput {
  id: string;
  store:
    | "connection"
    | "webhook_subscription"
    | "tool_webhook"
    | "source_config"
    | "code_host";
  /** Its own exact mark id (`google-calendar`). */
  provider: string;
  kind: ConnectionKind;
  /** Its package for a key, the service for an account, the hook's own name. */
  name: string;
  account: string | null;
  workspaceId: string | null;
  ownerUserId: string | null;
  intakes: readonly {
    type: string;
    lastArrivalAt: string | null;
  }[];
  state: CardState;
  /** null = no page under /sources (a token-URL tool lives on its tool's page). */
  href: string | null;
}

/** One entry of `connectors.sources` → `services[]`. */
export interface ServiceInput {
  /** The family id (`google`), `capability:<id>` or `address:<id>`. */
  key: string;
  kind: "service" | "address";
  /** The family's mark id, or `generic`. */
  provider: string;
  name: string;
  /** The worst state of its connections (derived once, on the server). */
  state: CardState;
  connections: readonly ConnectionInput[];
}

/** ONE row of the list: a service (or one address), never one of its connections. */
export interface ServiceCard {
  key: string;
  kind: ServiceInput["kind"];
  /** The family's mark. */
  service: string;
  name: string;
  /** What comes in (intake types, deduped) across its connections. */
  kinds: string[];
  /** The worst state of its connections. */
  state: CardState;
  tone: SourceTone;
  connectionCount: number;
  workspaceIds: string[];
  /** The space names, for the search only (never drawn on the row). */
  workspaceNames: string[];
  /** The caller owns at least one of its connections. */
  mine: boolean;
  /** How many different members own its connections (0 = unknown). */
  owners: number;
  /** Its newest arrival (ISO); null = nothing has arrived. */
  lastArrival: string | null;
  /** Its service page; an address opens its one connection's own page. */
  href: string;
}

export type Whose = "mine" | "everyone";

/** The service page of an entry (`key` may hold `:`). */
export const serviceHref = (key: string) =>
  `/sources/service/${encodeURIComponent(key)}`;

/**
 * Where a connection's own detail is: a tool webhook opens the tool's page,
 * the others their `/sources/<id>` page; null = none.
 */
export function connectionDoor(c: ConnectionInput): string | null {
  return c.store === "tool_webhook" ? objectPage("tool", c.id) : c.href;
}

export function buildServiceCards(input: {
  services: readonly ServiceInput[];
  /** The ids the caller owns (the `mine` read): "Everyone" marks them. */
  mineIds: ReadonlySet<string>;
  /** Space names by id. */
  spaceNames: ReadonlyMap<string, string>;
}): ServiceCard[] {
  const cards = input.services.map((s): ServiceCard => {
    const intakes = s.connections.flatMap((c) => c.intakes);
    const arrivals = intakes
      .map((i) => i.lastArrivalAt)
      .filter((a): a is string => !!a)
      .sort();
    const workspaceIds = [
      ...new Set(
        s.connections.map((c) => c.workspaceId).filter((w): w is string => !!w)
      ),
    ];
    const own = s.kind === "address" ? s.connections[0] : undefined;
    return {
      key: s.key,
      kind: s.kind,
      service: s.provider,
      name: s.name,
      kinds: [...new Set(intakes.map((i) => i.type))],
      state: s.state,
      tone: TONE[s.state],
      connectionCount: s.connections.length,
      workspaceIds,
      workspaceNames: workspaceIds
        .map((w) => input.spaceNames.get(w))
        .filter((n): n is string => !!n),
      mine: s.connections.some((c) => input.mineIds.has(c.id)),
      owners: new Set(
        s.connections.map((c) => c.ownerUserId).filter((o): o is string => !!o)
      ).size,
      lastArrival: arrivals.at(-1) ?? null,
      href: (own && connectionDoor(own)) || serviceHref(s.key),
    };
  });
  return sortCards(cards);
}

/** Needs-you first, then by name. */
export function sortCards(cards: readonly ServiceCard[]): ServiceCard[] {
  const rank = (c: ServiceCard) => CARD_STATES.indexOf(c.state);
  return [...cards].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)
  );
}

/** Rows drawn before "Show all" (rules/page-grammar: a list is capped). */
export const LIST_CAP = 12;

export function capCards<T>(cards: readonly T[], showAll: boolean): T[] {
  return showAll ? [...cards] : cards.slice(0, LIST_CAP);
}

/**
 * The quiet mark of a row in the "Everyone's" lens: whose it is. `null` when
 * the lens is the caller's own (every row is theirs, saying so is noise).
 */
export function ownerMark(
  card: Pick<ServiceCard, "mine" | "owners">,
  whose: Whose
):
  | { key: "card.mine" | "card.notMine" }
  | { key: "card.members"; n: number }
  | null {
  if (whose !== "everyone") return null;
  if (card.owners > 1) return { key: "card.members", n: card.owners };
  return { key: card.mine ? "card.mine" : "card.notMine" };
}

/** A row that asks something of the person (the header's "needs you"). */
export function needsYou(card: { state: CardState }): boolean {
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
  cards: readonly ServiceCard[],
  f: CardFilters
): ServiceCard[] {
  const words = fold(f.query).split(/\s+/).filter(Boolean);
  return cards.filter((c) => {
    if (f.kind && !c.kinds.includes(f.kind)) return false;
    if (f.state && c.state !== f.state) return false;
    if (f.space && !c.workspaceIds.includes(f.space)) return false;
    if (words.length === 0) return true;
    const haystack = fold(
      [
        c.name,
        ...c.workspaceNames,
        ...c.kinds.map((k) =>
          k === RAW_KIND ? "raw" : resolveObjectNounPlural(k)
        ),
      ]
        .filter(Boolean)
        .join(" ")
    );
    return words.every((w) => haystack.includes(w));
  });
}

/** The values of each filter, from the cards that exist: `[value, count]`. */
export function filterValues(
  cards: readonly ServiceCard[],
  spaceNames: ReadonlyMap<string, string>
): {
  kinds: [string, number][];
  states: [CardState, number][];
  spaces: [string, string, number][];
} {
  const kinds = new Map<string, number>();
  const spaces = new Map<string, number>();
  for (const c of cards) {
    for (const k of c.kinds) kinds.set(k, (kinds.get(k) ?? 0) + 1);
    for (const w of c.workspaceIds) spaces.set(w, (spaces.get(w) ?? 0) + 1);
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
      .flatMap(([id, n]) => {
        const name = spaceNames.get(id);
        return name ? [[id, name, n] as [string, string, number]] : [];
      })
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

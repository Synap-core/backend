/**
 * The cards of the Sources list, from `connectors.sources` (slice U2): ONE
 * read over the five stores that bring data in (connections, webhook sources,
 * tool webhooks, older feed pollers). PURE: rows in, cards and filters out,
 * tested at the seam.
 *
 * ONE card per row. Its state is the row's own (derived once, on the server);
 * the card only chooses its word and tone. Cards sort needs-you first.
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

export interface SourceCard {
  /** Its key: the registry id (its page), or `config:<id>` for a poller. */
  id: string;
  /** Where it is stored; the page branches on it. */
  store: SourceRowInput["store"];
  /** A loose service id for its mark (`google-mail`, `rss`). */
  service: string;
  /** Its ONE name: the service the person knows. */
  name: string;
  /** What comes in (intake types), in the provider's order; empty = not known. */
  kinds: string[];
  state: CardState;
  tone: SourceTone;
  workspaceId: string | null;
  workspaceName: string | null;
  /** The caller owns it. */
  mine: boolean;
  /** Its newest arrival (ISO); null = nothing has arrived. */
  lastArrival: string | null;
  /** Its page; null = it has none yet (a pod-level poller opens its drawer). */
  href: string | null;
}

/**
 * Where a GitHub account is managed until the GitHub provider page (slice BE5):
 * Settings › Review, the code-host card.
 */
export const CODE_HOST_HREF = "/settings/review#code-host";

/** A row of `connectors.sources` (the fields the cards read). */
export interface SourceRowInput {
  id: string;
  store:
    | "connection"
    | "webhook_subscription"
    | "tool_webhook"
    | "source_config"
    | "code_host";
  provider: string;
  name: string;
  workspaceId: string | null;
  intakes: readonly {
    type: string;
    lastArrivalAt: string | null;
  }[];
  state: CardState;
  /** null = no page under /sources (a token-URL tool lives on its tool's page). */
  href: string | null;
}

export type Whose = "mine" | "everyone";

export function buildCards(input: {
  sources: readonly SourceRowInput[];
  /** The ids the caller owns (the `mine` read): "Everyone" marks them. */
  mineIds: ReadonlySet<string>;
  /** Space names by id. */
  spaceNames: ReadonlyMap<string, string>;
}): SourceCard[] {
  const cards = input.sources.map((r): SourceCard => {
    const poller = r.store === "source_config";
    const kinds = [...new Set(r.intakes.map((i) => i.type))];
    const arrivals = r.intakes
      .map((i) => i.lastArrivalAt)
      .filter((a): a is string => !!a)
      .sort();
    return {
      id: poller ? `config:${r.id}` : r.id,
      store: r.store,
      service: r.provider,
      name: r.name,
      kinds,
      state: r.state,
      tone: TONE[r.state],
      workspaceId: r.workspaceId,
      workspaceName: r.workspaceId
        ? (input.spaceNames.get(r.workspaceId) ?? null)
        : null,
      mine: input.mineIds.has(r.id),
      lastArrival: arrivals.at(-1) ?? null,
      // A poller opens its drawer; a tool webhook opens the tool's own page;
      // a GitHub account opens the code-host card.
      href: poller
        ? null
        : r.store === "tool_webhook"
          ? objectPage("tool", r.id)
          : r.store === "code_host"
            ? CODE_HOST_HREF
            : r.href,
    };
  });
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

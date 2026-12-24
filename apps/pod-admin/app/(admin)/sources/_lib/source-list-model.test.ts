import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildCards,
  filterCards,
  filterValues,
  needsYou,
  cardStateOfPhase,
  pickParam,
  type CardState,
  type SourceRowInput,
} from "./source-list-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";

/** A row of `connectors.sources`, as the server returns it. */
const row = (over: Partial<SourceRowInput>): SourceRowInput => ({
  id: "c1",
  store: "connection",
  provider: "google-mail",
  name: "Gmail",
  workspaceId: null,
  intakes: [{ type: "mail", lastArrivalAt: null }],
  state: "live",
  href: "/sources/c1",
  ...over,
});

const base = {
  mineIds: new Set<string>(),
  spaceNames: new Map<string, string>(),
};
const cardsOf = (sources: SourceRowInput[], over = {}) =>
  buildCards({ ...base, sources, ...over });

describe("a row becomes ONE card", () => {
  it("keeps its state, name, space and page; the kinds are its intakes", () => {
    const [card] = cardsOf(
      [
        row({
          workspaceId: "w1",
          state: "needs_you",
          intakes: [
            { type: "mail", lastArrivalAt: "2026-12-20T10:00:00Z" },
            { type: "event", lastArrivalAt: "2026-12-21T10:00:00Z" },
            { type: "mail", lastArrivalAt: null },
          ],
        }),
      ],
      { spaceNames: new Map([["w1", "Work"]]) }
    );
    expect(card).toMatchObject({
      id: "c1",
      name: "Gmail",
      state: "needs_you",
      kinds: ["mail", "event"],
      workspaceName: "Work",
      href: "/sources/c1",
      lastArrival: "2026-12-21T10:00:00Z",
    });
    expect(needsYou(card!)).toBe(true);
  });
  it("a row nothing has arrived on has no last arrival", () => {
    expect(cardsOf([row({})])[0]!.lastArrival).toBeNull();
  });
  it("every state of the server reaches a card with its own word", () => {
    const states: CardState[] = [
      "needs_you",
      "failing",
      "needs_moving",
      "live",
      "paused",
    ];
    const cards = cardsOf(
      states.map((state, i) => row({ id: `r${i}`, name: state, state }))
    );
    expect(cards.map((c) => c.state).sort()).toEqual([...states].sort());
  });
});

describe("others' connections bring their chips too", () => {
  it("an Everyone row of another member has its kinds and is not mine", () => {
    const cards = cardsOf(
      [
        row({ id: "mine1", name: "Calendar" }),
        row({
          id: "x9",
          name: "GitHub",
          provider: "github",
          intakes: [{ type: "code", lastArrivalAt: null }],
        }),
      ],
      { mineIds: new Set(["mine1"]) }
    );
    const by = Object.fromEntries(cards.map((c) => [c.id, c]));
    expect(by.x9!.kinds).toEqual(["code"]);
    expect(by.x9!.mine).toBe(false);
    expect(by.mine1!.mine).toBe(true);
  });
});

describe("webhook and tool webhook rows are cards like the others", () => {
  it("a webhook source shows as Anything sent, with its page", () => {
    const [card] = cardsOf([
      row({
        id: "wh1",
        store: "webhook_subscription",
        provider: "generic",
        name: "GitHub org",
        intakes: [{ type: "raw", lastArrivalAt: "2026-12-21T09:00:00Z" }],
        href: "/sources/wh1",
      }),
    ]);
    expect(card).toMatchObject({
      store: "webhook_subscription",
      kinds: ["raw"],
      href: "/sources/wh1",
    });
    expect(SOURCE_LIST_CATALOGS.en["kind.raw"]).toBe("Anything sent");
  });
  it("a tool webhook opens its tool's own page, never a /sources page", () => {
    const id = "6f1c2a3b-0000-4000-8000-000000000001";
    const [card] = cardsOf([row({ id, store: "tool_webhook", href: null })]);
    expect(card!.href).toBe(`/open/tool/${id}`);
  });
});

describe("a GitHub account", () => {
  it("is a card that opens its own /sources page (the GitHub account page)", () => {
    const [card] = cardsOf([
      row({
        id: "code_host:4242",
        store: "code_host",
        provider: "github",
        name: "GitHub · acme",
        intakes: [{ type: "code-activity", lastArrivalAt: null }],
        href: "/sources/code_host%3A4242",
      }),
    ]);
    expect(card).toMatchObject({
      store: "code_host",
      service: "github",
      name: "GitHub · acme",
      kinds: ["code-activity"],
      href: "/sources/code_host%3A4242",
    });
  });
});

describe("pod-level pollers", () => {
  it("show as cards that need moving, with no page of their own", () => {
    const [card] = cardsOf([
      row({
        id: "k1",
        store: "source_config",
        provider: "rss",
        name: "Feed",
        state: "needs_moving",
        intakes: [{ type: "raw", lastArrivalAt: null }],
        href: "/sources/k1",
      }),
    ]);
    expect(card).toMatchObject({
      state: "needs_moving",
      href: null,
      id: "config:k1",
    });
    expect(needsYou(card!)).toBe(false);
  });
});

describe("a store that could not be read is said, never silent", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./sources-list.tsx", import.meta.url)),
    "utf8"
  );
  it("the list names the unavailable stores above the cards, with Try again", () => {
    expect(src).toContain("read.data?.unavailable ?? []");
    expect(src).toContain("data-sources-unavailable");
    expect(src).toContain("t(`store.${u}`)");
    expect(src).toContain("void read.refetch()");
  });
  it("the page reads connectors.sources for both lenses, not the old doors", () => {
    expect(src).toContain('{ whose: "mine" }');
    expect(src).toContain('{ whose: "everyone" }');
    expect(src).not.toContain("connectors.syncStatus");
    expect(src).not.toContain("connectors.allConnections");
  });
  it("has the words, in both languages, for every store", () => {
    expect(catalogProblems(SOURCE_LIST_CATALOGS)).toEqual([]);
    for (const k of [
      "store.connection",
      "store.webhook_subscription",
      "store.tool_webhook",
      "store.source_config",
      "store.code_host",
      "unavailable",
    ]) {
      expect(SOURCE_LIST_CATALOGS.en).toHaveProperty(k);
      expect(SOURCE_LIST_CATALOGS.fr).toHaveProperty(k);
    }
  });
});

describe("order and filters", () => {
  const cards = cardsOf(
    [
      row({
        id: "live",
        name: "Calendar",
        intakes: [{ type: "event", lastArrivalAt: null }],
        workspaceId: "w1",
      }),
      row({ id: "bad", name: "Zoho", state: "failing" }),
      row({ id: "reauth", name: "Proton", state: "needs_you" }),
    ],
    { spaceNames: new Map([["w1", "Work"]]) }
  );

  it("sorts needs-you first, then failing, then live", () => {
    expect(cards.map((c) => c.id)).toEqual(["reauth", "bad", "live"]);
  });
  it("filters by what comes in, state and space, and by search", () => {
    const f = { query: "", kind: null, state: null, space: null };
    expect(
      filterCards(cards, { ...f, kind: "event" }).map((c) => c.id)
    ).toEqual(["live"]);
    expect(
      filterCards(cards, { ...f, state: "failing" }).map((c) => c.id)
    ).toEqual(["bad"]);
    expect(filterCards(cards, { ...f, space: "w1" }).map((c) => c.id)).toEqual([
      "live",
    ]);
    expect(
      filterCards(cards, { ...f, query: "pröton" }).map((c) => c.id)
    ).toEqual(["reauth"]);
    expect(
      filterCards(cards, { ...f, query: "work cal" }).map((c) => c.id)
    ).toEqual(["live"]);
  });
  it("offers only the values that exist, with counts", () => {
    const v = filterValues(cards);
    expect(v.states).toEqual([
      ["needs_you", 1],
      ["failing", 1],
      ["live", 1],
    ]);
    expect(v.spaces).toEqual([["w1", "Work", 1]]);
    expect(v.kinds.map(([k]) => k).sort()).toEqual(["event", "mail"]);
  });
  it("keeps only an address value that names a real value", () => {
    expect(pickParam("failing", ["failing", "live"])).toBe("failing");
    expect(pickParam("nope", ["failing", "live"])).toBeNull();
    expect(pickParam(null, ["failing"])).toBeNull();
  });
});

describe("one state word for one connection", () => {
  it("a page phase reads as the card state the list shows", () => {
    expect(cardStateOfPhase("needs_reauth")).toBe("needs_you");
    expect(cardStateOfPhase("review_ready")).toBe("needs_you");
    expect(cardStateOfPhase("failed")).toBe("failing");
    // A wait clears by itself: the page's sentence carries it, not the chip.
    expect(cardStateOfPhase("waiting")).toBe("live");
    expect(cardStateOfPhase("not_connected")).toBe("needs_you");
    expect(cardStateOfPhase("paused")).toBe("paused");
    expect(cardStateOfPhase("synced")).toBe("live");
    expect(cardStateOfPhase("not_started")).toBe("live");
  });
});

describe("the list never invites when a store could not be read", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./sources-list.tsx", import.meta.url)),
    "utf8"
  );
  it("an empty list with an unreadable store is the failed state with Try again", () => {
    const failed = src.indexOf("cards.length === 0 && unavailable.length > 0");
    const invite = src.indexOf("<Invitation />");
    expect(failed).toBeGreaterThan(-1);
    expect(failed).toBeLessThan(invite);
  });
  it("a filtered-empty list has one Clear filters button; a space link is kept", () => {
    expect(src).toContain("data-clear-filters");
    expect(src).toContain('params.get("space") || null');
  });
});

import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  LIST_CAP,
  buildServiceCards,
  capCards,
  ownerMark,
  filterCards,
  filterValues,
  needsYou,
  cardStateOfPhase,
  connectionDoor,
  pickParam,
  serviceHref,
  type CardState,
  type ConnectionInput,
  type ServiceInput,
} from "./source-list-model";
import { SOURCE_LIST_CATALOGS } from "./source-list-copy";
import { GOAL_ATTENTION_GROUP_LABELS } from "@synap-core/types/vocabulary";

/** A connection of `connectors.sources` → `services[]`, as the server returns it. */
const conn = (over: Partial<ConnectionInput>): ConnectionInput => ({
  id: "c1",
  store: "connection",
  provider: "google-mail",
  kind: "account",
  name: "Gmail",
  account: null,
  workspaceId: null,
  ownerUserId: null,
  intakes: [{ type: "mail", lastArrivalAt: null }],
  state: "live",
  href: "/sources/c1",
  ...over,
});
/** An entry, its state the worst of its connections (as the server derives it). */
const RANK: CardState[] = [
  "needs_you",
  "failing",
  "needs_moving",
  "live",
  "paused",
];
const service = (
  over: Partial<ServiceInput> & { connections: ConnectionInput[] }
): ServiceInput => ({
  key: "google",
  kind: "service",
  provider: "google",
  name: "Google",
  state: [...over.connections]
    .map((c) => c.state)
    .sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0]!,
  ...over,
});

const base = {
  mineIds: new Set<string>(),
  spaceNames: new Map<string, string>(),
};
const cardsOf = (services: ServiceInput[], over = {}) =>
  buildServiceCards({ ...base, services, ...over });

describe("ONE row per service, however many connections it holds", () => {
  const google = service({
    connections: [
      conn({
        id: "a",
        name: "Google",
        intakes: [{ type: "mail", lastArrivalAt: "2026-12-20T10:00:00Z" }],
      }),
      conn({
        id: "b",
        provider: "google-calendar",
        kind: "key",
        state: "needs_you",
        intakes: [
          { type: "event", lastArrivalAt: "2026-12-21T10:00:00Z" },
          { type: "mail", lastArrivalAt: null },
        ],
      }),
      conn({
        id: "c",
        provider: "google-drive",
        workspaceId: "w1",
        intakes: [{ type: "file", lastArrivalAt: null }],
      }),
    ],
  });
  const github = service({
    key: "github",
    provider: "github",
    name: "GitHub",
    connections: [
      conn({
        id: "g1",
        store: "code_host",
        provider: "github",
        name: "GitHub · acme",
        intakes: [{ type: "code-activity", lastArrivalAt: null }],
      }),
      conn({
        id: "g2",
        store: "webhook_subscription",
        kind: "webhook",
        provider: "github",
        name: "GitHub changes",
        intakes: [{ type: "raw", lastArrivalAt: null }],
      }),
    ],
  });

  it("Google with three connections and GitHub with two are two rows, not five", () => {
    const cards = cardsOf([google, github]);
    expect(cards.map((c) => c.key).sort()).toEqual(["github", "google"]);
    expect(cards.filter((c) => c.name === "Google")).toHaveLength(1);
  });
  it("the row carries the family mark, the count, the worst state and the last arrival", () => {
    const card = cardsOf([google]).find((c) => c.key === "google")!;
    expect(card).toMatchObject({
      service: "google",
      name: "Google",
      connectionCount: 3,
      state: "needs_you",
      tone: "stale",
      kinds: ["mail", "event", "file"],
      lastArrival: "2026-12-21T10:00:00Z",
      href: "/sources/service/google",
    });
    expect(needsYou(card)).toBe(true);
  });
  it("nothing arrived: no last arrival", () => {
    expect(cardsOf([github])[0]!.lastArrival).toBeNull();
  });
  it("the row names no connection of its own (the page does)", () => {
    const card = cardsOf([google])[0]!;
    expect(JSON.stringify(card)).not.toContain("google-calendar");
    expect(JSON.stringify(card)).not.toContain('"b"');
  });
  it("a key such as `capability:x` is one entry whose page address is encoded", () => {
    expect(serviceHref("capability:abc")).toBe(
      "/sources/service/capability%3Aabc"
    );
  });
  it("is mine when the caller owns any of its connections", () => {
    expect(cardsOf([google], { mineIds: new Set(["c"]) })[0]!.mine).toBe(true);
    expect(cardsOf([google])[0]!.mine).toBe(false);
  });
  it("every state of the server reaches a row with its own word", () => {
    const states: CardState[] = [
      "needs_you",
      "failing",
      "needs_moving",
      "live",
      "paused",
    ];
    const cards = cardsOf(
      states.map((state, i) =>
        service({
          key: `s${i}`,
          name: state,
          provider: "generic",
          connections: [conn({ id: `r${i}`, state })],
        })
      )
    );
    expect(cards.map((c) => c.state).sort()).toEqual([...states].sort());
  });
});

describe("an address that names no service is its own row", () => {
  const address = (over: Partial<ConnectionInput>) =>
    service({
      key: "address:wh1",
      kind: "address",
      provider: "generic",
      name: "Orders hook",
      connections: [
        conn({
          id: "wh1",
          store: "webhook_subscription",
          kind: "webhook",
          provider: "generic",
          name: "Orders hook",
          intakes: [{ type: "raw", lastArrivalAt: "2026-12-21T09:00:00Z" }],
          href: "/sources/wh1",
          ...over,
        }),
      ],
    });
  it("opens its one connection's own page, with no service page between", () => {
    const [card] = cardsOf([address({})]);
    expect(card).toMatchObject({
      kind: "address",
      service: "generic",
      kinds: ["raw"],
      href: "/sources/wh1",
      connectionCount: 1,
    });
    expect(SOURCE_LIST_CATALOGS.en["kind.raw"]).toBe("Anything sent");
  });
  it("a tool webhook opens its tool's own page, never a /sources page", () => {
    const id = "6f1c2a3b-0000-4000-8000-000000000001";
    const c = conn({ id, store: "tool_webhook", href: null });
    expect(connectionDoor(c)).toBe(`/open/tool/${id}`);
    expect(
      cardsOf([address({ id, store: "tool_webhook", href: null })])[0]!.href
    ).toBe(`/open/tool/${id}`);
  });
  it("a feed with no door falls back to the service page, never to nothing", () => {
    const [card] = cardsOf([address({ store: "source_config", href: null })]);
    expect(card!.href).toBe("/sources/service/address%3Awh1");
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
      service({
        key: "calendar",
        name: "Calendar",
        provider: "google-calendar",
        connections: [
          conn({
            id: "live",
            workspaceId: "w1",
            intakes: [{ type: "event", lastArrivalAt: null }],
          }),
        ],
      }),
      service({
        key: "zoho",
        name: "Zoho",
        provider: "zoho",
        connections: [conn({ id: "bad", state: "failing" })],
      }),
      service({
        key: "proton",
        name: "Proton",
        provider: "proton",
        connections: [conn({ id: "reauth", state: "needs_you" })],
      }),
    ],
    { spaceNames: new Map([["w1", "Work"]]) }
  );

  it("sorts needs-you first, then failing, then live", () => {
    expect(cards.map((c) => c.key)).toEqual(["proton", "zoho", "calendar"]);
  });
  it("filters by what comes in, state and space, and by search", () => {
    const f = { query: "", kind: null, state: null, space: null };
    expect(
      filterCards(cards, { ...f, kind: "event" }).map((c) => c.key)
    ).toEqual(["calendar"]);
    expect(
      filterCards(cards, { ...f, state: "failing" }).map((c) => c.key)
    ).toEqual(["zoho"]);
    expect(filterCards(cards, { ...f, space: "w1" }).map((c) => c.key)).toEqual(
      ["calendar"]
    );
    expect(
      filterCards(cards, { ...f, query: "pröton" }).map((c) => c.key)
    ).toEqual(["proton"]);
    expect(
      filterCards(cards, { ...f, query: "work cal" }).map((c) => c.key)
    ).toEqual(["calendar"]);
  });
  it("a space filter finds a service that holds a connection in that space", () => {
    const mixed = cardsOf(
      [
        service({
          connections: [
            conn({ id: "a" }),
            conn({ id: "b", workspaceId: "w1" }),
          ],
        }),
      ],
      { spaceNames: new Map([["w1", "Work"]]) }
    );
    expect(
      filterCards(mixed, { query: "", kind: null, state: null, space: "w1" })
    ).toHaveLength(1);
  });
  it("offers only the values that exist, with counts", () => {
    const v = filterValues(cards, new Map([["w1", "Work"]]));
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
    const invite = src.indexOf("<Invitation whose={whose} />");
    expect(failed).toBeGreaterThan(-1);
    expect(failed).toBeLessThan(invite);
  });
  it("a filtered-empty list has one Clear filters button; a space link is kept", () => {
    expect(src).toContain("data-clear-filters");
    expect(src).toContain('params.get("space") || null');
  });
});

describe("the list draws services, and the Show control is ONE chip for admins", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./sources-list.tsx", import.meta.url)),
    "utf8"
  );
  it("reads `services`, never one row per connection (`sources`)", () => {
    expect(src).toContain("read.data?.services");
    expect(src).not.toMatch(/buildCards|SourceRowInput/);
    // The list never splits a service back into one entry per connection.
    expect(src).not.toMatch(/connections:\s*\[\s*c\s*\]/);
  });
  it("Mine / Everyone's is a single filter chip shown only to a pod admin", () => {
    const chip = src.indexOf("<FilterChip<Whose>");
    expect(chip).toBeGreaterThan(-1);
    expect(src.lastIndexOf("{isAdmin && (", chip)).toBeGreaterThan(chip - 400);
    expect(src).toContain('param="whose"');
    expect(src).not.toContain("SegmentedChoice");
  });
});

describe("list caps, owner marks and state words", () => {
  it("draws LIST_CAP rows until Show all is asked for", () => {
    const rows = Array.from({ length: LIST_CAP + 5 }, (_, i) => i);
    expect(capCards(rows, false)).toHaveLength(LIST_CAP);
    expect(capCards(rows, true)).toHaveLength(LIST_CAP + 5);
  });
  it("marks whose a row is only in the Everyone's lens", () => {
    expect(ownerMark({ mine: true, owners: 1 }, "mine")).toBeNull();
    expect(ownerMark({ mine: true, owners: 1 }, "everyone")).toEqual({
      key: "card.mine",
    });
    expect(ownerMark({ mine: false, owners: 1 }, "everyone")).toEqual({
      key: "card.notMine",
    });
    expect(ownerMark({ mine: true, owners: 3 }, "everyone")).toEqual({
      key: "card.members",
      n: 3,
    });
  });
  it("counts the members that own a service's connections", () => {
    const [card] = buildServiceCards({
      services: [
        {
          key: "google",
          kind: "service",
          provider: "google",
          name: "Google",
          state: "live",
          connections: [
            conn({ id: "a", ownerUserId: "u1" }),
            conn({ id: "b", ownerUserId: "u2" }),
            conn({ id: "c", ownerUserId: "u2" }),
          ],
        },
      ],
      mineIds: new Set(["a"]),
      spaceNames: new Map(),
    });
    expect(card!.owners).toBe(2);
    expect(card!.mine).toBe(true);
  });
  it("English state words come from the vocabulary; French agrees with the header", () => {
    const en = SOURCE_LIST_CATALOGS.en;
    expect(en["state.needs_you"]).toBe(GOAL_ATTENTION_GROUP_LABELS.needs_you);
    expect(en["state.failing"]).toBe(GOAL_ATTENTION_GROUP_LABELS.failing);
    expect(SOURCE_LIST_CATALOGS.fr["state.needs_you"]).toBe("Vous attend");
  });
  it("keeps no dead copy keys", () => {
    for (const k of ["card.poller", "page.moving"]) {
      expect(k in SOURCE_LIST_CATALOGS.en).toBe(false);
    }
  });
});

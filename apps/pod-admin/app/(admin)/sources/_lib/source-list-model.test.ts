import { describe, expect, it } from "vitest";
import {
  buildCards,
  filterCards,
  filterValues,
  needsYou,
  pickParam,
  type AllConnectionInput,
} from "./source-list-model";
import type { SyncRowInput } from "./source-page-model";

const row = (over: Partial<SyncRowInput>): SyncRowInput => ({
  provider: "google-mail",
  sourceName: "Gmail",
  kind: "email",
  enabled: true,
  workspaceId: null,
  connectionId: "c1",
  phase: "synced",
  keepSyncing: { enabled: false, available: false },
  ...over,
});

const other = (over: Partial<AllConnectionInput>): AllConnectionInput => ({
  registryConnectionId: "r9",
  registryConnectionIds: ["r9"],
  sourceName: "GitHub",
  orphan: false,
  ownedByCaller: false,
  status: "active",
  failure: null,
  providerId: "github",
  workspaceId: null,
  workspaceName: null,
  lastSyncedAt: null,
  ...over,
});

const base = {
  all: null,
  configs: [],
  whose: "mine" as const,
  spaceNames: new Map<string, string>(),
};

describe("a card's one state, from the caller's own rows", () => {
  const stateOf = (rows: SyncRowInput[]) =>
    buildCards({ ...base, mine: rows })[0]!.state;

  it("a dead sign-in needs you", () => {
    expect(stateOf([row({ connectionState: "needs_reauth" })])).toBe(
      "needs_you"
    );
  });
  it("an import waiting for a decision needs you", () => {
    expect(stateOf([row({ phase: "review_ready", proposalId: "p1" })])).toBe(
      "needs_you"
    );
  });
  it("a failure someone must act on is failing", () => {
    expect(
      stateOf([
        row({ phase: "failed", failure: { remedy: "our_bug" }, error: "boom" }),
      ])
    ).toBe("failing");
  });
  it("a failure that clears by itself is waiting, never failing", () => {
    expect(
      stateOf([row({ phase: "failed", failure: { remedy: "rate_limit" } })])
    ).toBe("waiting");
  });
  it("every kind off is paused; a synced one is live", () => {
    expect(stateOf([row({ enabled: false, phase: undefined })])).toBe("paused");
    expect(stateOf([row({})])).toBe("live");
  });
  it("one connection is ONE card with its kinds, and its last run", () => {
    const cards = buildCards({
      ...base,
      mine: [
        row({ kind: "email", lastRunAt: "2026-12-20T10:00:00Z" }),
        row({ kind: "event", lastRunAt: "2026-12-21T10:00:00Z" }),
      ],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.kinds).toEqual(["email", "event"]);
    expect(cards[0]!.lastArrival).toBe("2026-12-21T10:00:00Z");
    expect(cards[0]!.href).toBe("/sources/c1");
  });
});

describe("Everyone", () => {
  it("a member's connection is derived from the pod's state token", () => {
    const cards = buildCards({
      ...base,
      whose: "everyone",
      mine: [],
      all: [
        other({
          registryConnectionId: "a",
          status: "error",
          failure: { remedy: "our_bug" },
        }),
        other({
          registryConnectionId: "b",
          status: "error",
          failure: { remedy: "rate_limit" },
        }),
        other({ registryConnectionId: "c", status: "paused" }),
        other({ registryConnectionId: "d", orphan: true, ownedByCaller: true }),
      ],
    });
    const by = Object.fromEntries(cards.map((c) => [c.id, c.state]));
    expect(by).toEqual({
      a: "failing",
      b: "waiting",
      c: "paused",
      d: "needs_you",
    });
    expect(cards.every((c) => c.kinds.length === 0)).toBe(true);
  });
  it("one of the caller's own sources keeps its kinds and richer state", () => {
    const [card] = buildCards({
      ...base,
      whose: "everyone",
      mine: [row({ connectionId: "r1", kind: "email" })],
      all: [
        other({
          registryConnectionId: "r1",
          registryConnectionIds: ["r1"],
          ownedByCaller: true,
        }),
      ],
    });
    expect(card!.kinds).toEqual(["email"]);
    expect(card!.mine).toBe(true);
  });
  it("Mine never lists another member's connection", () => {
    const cards = buildCards({ ...base, mine: [], all: [other({})] });
    expect(cards).toEqual([]);
  });
});

describe("pod-level pollers", () => {
  it("show as cards that need moving, with no page of their own", () => {
    const [card] = buildCards({
      ...base,
      mine: [],
      configs: [{ id: "k1", providerType: "rss", name: "Feed", enabled: true }],
    });
    expect(card).toMatchObject({
      state: "needs_moving",
      href: null,
      id: "config:k1",
    });
    expect(needsYou(card!)).toBe(false);
  });
});

describe("order and filters", () => {
  const cards = buildCards({
    ...base,
    spaceNames: new Map([["w1", "Work"]]),
    mine: [
      row({
        connectionId: "live",
        sourceName: "Calendar",
        kind: "event",
        workspaceId: "w1",
      }),
      row({
        connectionId: "bad",
        sourceName: "Zoho",
        phase: "failed",
        failure: { remedy: "our_bug" },
      }),
      row({
        connectionId: "reauth",
        sourceName: "Proton",
        connectionState: "needs_reauth",
      }),
    ],
  });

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
    expect(v.kinds.map(([k]) => k).sort()).toEqual(["email", "event"]);
  });
  it("keeps only an address value that names a real value", () => {
    expect(pickParam("failing", ["failing", "live"])).toBe("failing");
    expect(pickParam("nope", ["failing", "live"])).toBeNull();
    expect(pickParam(null, ["failing"])).toBeNull();
  });
});

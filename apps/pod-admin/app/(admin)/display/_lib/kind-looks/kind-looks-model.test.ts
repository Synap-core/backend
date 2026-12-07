import { describe, expect, it } from "vitest";
import {
  chosenByOf,
  kindLookRows,
  lookWriteOutcome,
  pickableCells,
  canResetFrom,
  resetScopeOf,
  slugPages,
  writeSpaceFor,
  type KindLookAnswer,
} from "./kind-looks-model";

const WORDS = { builtInCard: "Built-in card", builtInPage: "Built-in page" };
const cell = (cellKey: string) => ({ kind: "cell", cellKey, props: {} });

describe("who chose a look", () => {
  it("reads each pod source as a person would, and the kind's own default as the pod's", () => {
    expect(chosenByOf("user")).toBe("you");
    expect(chosenByOf("workspace")).toBe("space");
    expect(chosenByOf("pod")).toBe("pod");
    expect(chosenByOf("profile")).toBe("pod");
    expect(chosenByOf("default")).toBe("builtIn");
    expect(chosenByOf(null)).toBe(null);
  });

  it("resets at the scope that ANSWERED, and offers nothing when nobody chose", () => {
    expect(resetScopeOf("user")).toBe("user");
    expect(resetScopeOf("workspace")).toBe("workspace");
    // The kind's own default lives in the pod-wide store.
    expect(resetScopeOf("profile")).toBe("pod");
    expect(resetScopeOf("pod")).toBe("pod");
    expect(resetScopeOf("default")).toBe(null);
  });

  it("offers Reset only for a choice the pod can clear (never a pod-wide one)", () => {
    expect(canResetFrom("user")).toBe(true);
    expect(canResetFrom("workspace")).toBe(true);
    // The server refuses clearing a pod-scoped default (FX-9).
    expect(canResetFrom("pod")).toBe(false);
    expect(canResetFrom("profile")).toBe(false);
    expect(canResetFrom("default")).toBe(false);
    expect(canResetFrom(null)).toBe(false);
  });
});

describe("kindLookRows", () => {
  const profiles = [
    { id: "1", slug: "deal", displayName: "Deal", workspaceId: "w1" },
    // A twin on the same slug: one row, since a look is bound by slug.
    { id: "2", slug: "deal", displayName: "Deal (twin)", workspaceId: "w2" },
    {
      id: "3",
      slug: "client",
      displayName: "Client",
      workspaceId: null,
      profileKind: "role",
    },
    { id: "4", slug: "note", displayName: "Note", workspaceId: null },
    { id: "5", slug: "task", displayName: "Task", workspaceId: null },
    { id: "6", slug: "person", displayName: "Person", workspaceId: null },
  ];
  const answers = new Map<string, KindLookAnswer | "failed">([
    [
      "deal",
      {
        profileSlug: "deal",
        status: "ok",
        card: { ref: cell("deal-card"), source: "pod" },
        detail: { ref: cell("acme-deal-page"), source: "user" },
      },
    ],
    [
      "note",
      {
        profileSlug: "note",
        status: "ok",
        card: { ref: cell("__entity-block"), source: "default" },
        detail: { ref: cell("entity-detail"), source: "default" },
      },
    ],
    ["task", "failed"],
  ]);
  const names = new Map([["deal-card", "Pipeline card"]]);
  const rows = kindLookRows(profiles, answers, names, WORDS);

  it("lists one row per kind, never a role, sorted by name", () => {
    expect(rows.map((r) => r.slug)).toEqual(["deal", "note", "person", "task"]);
  });

  it("names each part from the cell registry, the key made readable, or the built-in look", () => {
    const deal = rows.find((r) => r.slug === "deal")!;
    expect(deal.look).not.toBe("failed");
    const look = deal.look as Exclude<typeof deal.look, "failed" | null>;
    expect(look.card.name).toBe("Pipeline card");
    expect(look.detail.name).toBe("Acme deal page");
    const note = rows.find((r) => r.slug === "note")!.look as typeof look;
    // The fallback cell key is never shown: nobody chose, so it is built-in.
    expect(note.card.name).toBe("Built-in card");
    expect(note.detail.name).toBe("Built-in page");
  });

  it("marks a kind by its NEAREST chooser (you › space › pod)", () => {
    expect(rows.find((r) => r.slug === "deal")!.chosenBy).toBe("you");
    expect(rows.find((r) => r.slug === "note")!.chosenBy).toBe("builtIn");
  });

  it("keeps a failed read and a read in flight apart from a look", () => {
    expect(rows.find((r) => r.slug === "task")!.look).toBe("failed");
    expect(rows.find((r) => r.slug === "person")!.look).toBe(null);
    expect(rows.find((r) => r.slug === "task")!.chosenBy).toBe(null);
  });
});

describe("the write", () => {
  it("pages slugs at the door's maximum", () => {
    const slugs = Array.from({ length: 120 }, (_, i) => `k${i}`);
    expect(slugPages(slugs).map((p) => p.length)).toEqual([50, 50, 20]);
    expect(slugPages([])).toEqual([]);
  });

  it("offers only the cells made for the part it changes", () => {
    const cells = [
      { typeKey: "b", name: "Board card", contentKind: "entity-card" },
      { typeKey: "a", name: "Account page", contentKind: "entity-detail" },
      { typeKey: "c", name: "Chart", contentKind: "widget" },
      {
        typeKey: "d",
        name: "Old card",
        contentKind: "entity-card",
        isActive: false,
      },
    ];
    expect(pickableCells(cells, "card").map((c) => c.typeKey)).toEqual(["b"]);
    expect(pickableCells(cells, "detail").map((c) => c.typeKey)).toEqual(["a"]);
  });

  it("sends a space-wide write in that space, else a space the viewer is in", () => {
    const mine = ["w1", "w2"];
    expect(
      writeSpaceFor({
        scope: "workspace",
        lens: "w9",
        kindWorkspaceId: null,
        mySpaceIds: mine,
      })
    ).toBe("w9");
    expect(
      writeSpaceFor({
        scope: "pod",
        lens: null,
        kindWorkspaceId: "w2",
        mySpaceIds: mine,
      })
    ).toBe("w2");
    expect(
      writeSpaceFor({
        scope: "pod",
        lens: null,
        kindWorkspaceId: "w7",
        mySpaceIds: mine,
      })
    ).toBe("w1");
    expect(
      writeSpaceFor({
        scope: "user",
        lens: null,
        kindWorkspaceId: null,
        mySpaceIds: [],
      })
    ).toBe(null);
  });

  it("never reads a proposal as done", () => {
    expect(lookWriteOutcome({ status: "proposed", proposalId: "p1" })).toEqual({
      kind: "proposed",
      proposalId: "p1",
    });
    expect(lookWriteOutcome({ status: "applied", proposalId: null })).toEqual({
      kind: "applied",
    });
  });
});

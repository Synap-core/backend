/**
 * The request row: three lines of marks and doors from THE shared lens row,
 * never a joined " · " string.
 */
import { describe, expect, it } from "vitest";
import { lensItemsOfClass } from "../lens/page-model.js";
import type { LensNeedsYouSignal } from "../lens/rows.js";
import { requestRow } from "./request-row.js";

const S = "11111111-1111-4111-8111-111111111111";

const owed = (over: Partial<LensNeedsYouSignal> = {}): LensNeedsYouSignal =>
  ({
    id: `slot:${S}:token`,
    kind: "owed-slot",
    title: "GitHub merge token",
    count: 1,
    repeatCount: 1,
    category: "ai",
    groupKey: `session:${S}`,
    ageBucket: "recent",
    occurredAt: "2026-11-13T09:00:00.000Z",
    sessionTitle: "Pod-run delivery",
    target: { kind: "session", id: S },
    by: { kind: "agent", id: "a1", label: "Claude Code" },
    ...over,
  }) as LensNeedsYouSignal;

const rowOf = (s: LensNeedsYouSignal) =>
  lensItemsOfClass([s], "blocking")[0]!.row;

describe("requestRow — what · what it holds · who and where", () => {
  it("line 1: the state mark, the kind tile, the ask, its age", () => {
    const row = rowOf(owed());
    const view = requestRow(row);
    expect(view.what.map((p) => p.kind)).toEqual([
      "state",
      "tile",
      "text",
      "age",
    ]);
    expect(view.what[0]).toEqual({ kind: "state", state: row.state });
    expect(view.what[1]).toMatchObject({
      kind: "tile",
      objectKind: row.objectKind,
    });
    expect(view.what[2]).toEqual({
      kind: "text",
      role: "title",
      text: row.title,
    });
    expect(view.what[3]).toEqual({
      kind: "age",
      at: "2026-11-13T09:00:00.000Z",
    });
  });

  it("line 2: the thing it holds, as a door, with its status now and next", () => {
    const view = requestRow(
      rowOf(
        owed({
          unblocks: "Merging the delivery PR",
          blocks: {
            thing: { id: "t1", name: "Pod-run delivery" },
            statusNow: { key: "ready", label: "Ready" },
            statusNext: { key: "shipped", label: "Shipped" },
          },
        })
      )
    );
    expect(view.holds).toEqual([
      { kind: "label", text: "Holds" },
      {
        kind: "door",
        role: "thing",
        label: "Pod-run delivery",
        door: { kind: "entity", id: "t1" },
      },
      {
        kind: "status",
        now: { key: "ready", label: "Ready" },
        next: { key: "shipped", label: "Shipped" },
      },
    ]);
  });

  it("line 2 without a thing: what the answer unblocks, in the agent's words", () => {
    const view = requestRow(
      rowOf(owed({ unblocks: "Merging the delivery PR" }))
    );
    expect(view.holds).toEqual([
      { kind: "label", text: "Holds" },
      { kind: "text", role: "unblocks", text: "Merging the delivery PR" },
    ]);
  });

  it("line 3: who asked and where from, as doors; the source hides on its own page", () => {
    const row = rowOf(owed());
    // An owed ask's asker opens the session it asked in (the lens row's rule).
    expect(requestRow(row).who).toEqual([
      {
        kind: "door",
        role: "by",
        label: "Claude Code",
        door: { kind: "session", id: S },
      },
      {
        kind: "door",
        role: "source",
        label: "Pod-run delivery",
        door: { kind: "session", id: S },
      },
    ]);
    const onItsSession = requestRow(row, {
      scope: { kind: "session", sessionId: S },
    });
    expect(onItsSession.who.map((p) => p.kind === "door" && p.role)).toEqual([
      "by",
    ]);
  });

  it("line 3 names the goal the work serves, as a door; never on that goal's own page (plan 25a50ba4 L2)", () => {
    const G = "22222222-2222-4222-8222-222222222222";
    const row = rowOf(
      owed({ goal: { id: G, name: "Mascotte Minerve en 3D" } })
    );
    expect(requestRow(row).who.at(-1)).toEqual({
      kind: "door",
      role: "goal",
      label: "Mascotte Minerve en 3D",
      door: { kind: "track", id: G },
    });
    // On the goal's page, or on a session filed in it, the goal is the scope.
    for (const scope of [
      { kind: "track" as const, trackId: G },
      { kind: "session" as const, sessionId: "other", trackId: G },
    ]) {
      expect(
        requestRow(row, { scope }).who.some(
          (p) => p.kind === "door" && p.role === "goal"
        )
      ).toBe(false);
    }
    // No goal: no door.
    expect(
      requestRow(rowOf(owed())).who.some(
        (p) => p.kind === "door" && p.role === "goal"
      )
    ).toBe(false);
  });

  it("a session card names its session's goal too", () => {
    const G = "22222222-2222-4222-8222-222222222222";
    const goal = { id: G, name: "Mascotte Minerve en 3D" };
    const card = lensItemsOfClass(
      [
        owed({ goal }),
        owed({ id: `slot:${S}:second`, title: "Second ask", goal }),
      ],
      "blocking"
    );
    const rows = card.map((c) => c.row);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.goal?.id === G)).toBe(true);
  });

  it("the row carries the picture its ask shows (the hand-back's show[0]); a session card, its first ask's", () => {
    const hero = {
      kind: "entity" as const,
      id: "33333333-3333-4333-8333-333333333333",
      title: "planche-34px.png",
      media: { mimeType: "image/png", documentId: "d1" },
    };
    expect(requestRow(rowOf(owed({ hero }))).hero).toEqual(hero);
    expect(requestRow(rowOf(owed())).hero).toBeUndefined();
    const rows = lensItemsOfClass(
      [
        owed({ id: `slot:${S}:first`, title: "First ask" }),
        owed({ id: `slot:${S}:second`, title: "Second ask", hero }),
      ],
      "blocking"
    ).map((c) => c.row);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.hero?.id === hero.id)).toBe(true);
  });

  it("no part is a joined sentence", () => {
    const view = requestRow(
      rowOf(owed({ unblocks: "Merging the delivery PR" }))
    );
    for (const part of [...view.what, ...view.holds, ...view.who]) {
      if (part.kind === "text" || part.kind === "label")
        expect(part.text).not.toContain(" · ");
    }
    expect(view.door).toEqual({ kind: "session", id: S });
  });

  describe("the question, its why and a confirm's answers", () => {
    const confirm = {
      mode: "confirm",
      prompt: "Ship the delivery PR to production?",
      yes: { label: "Yes, ship it", recommended: true },
      no: { label: "No, hold it" },
    };

    it("leads with the ask's question and says the why under it", () => {
      const row = rowOf(
        owed({
          title: "Ship approval",
          ask: confirm,
          why: "Staging has been green for two days.",
        } as Partial<LensNeedsYouSignal>)
      );
      const view = requestRow(row);
      expect(view.what[2]).toMatchObject({
        role: "title",
        text: "Ship the delivery PR to production?",
      });
      expect(view.detail).toBe("Staging has been green for two days.");
    });

    it("puts the confirm's own yes and no on the row", () => {
      const view = requestRow(
        rowOf(owed({ ask: confirm } as Partial<LensNeedsYouSignal>))
      );
      expect(view.answers.map((a) => [a.key, a.label])).toEqual([
        ["yes", "Yes, ship it"],
        ["no", "No, hold it"],
      ]);
      expect(view.answers[0]?.recommended).toBe(true);
    });

    it("falls back to the title and draws no answers without an ask", () => {
      const view = requestRow(rowOf(owed()));
      expect(view.what[2]).toMatchObject({ text: "GitHub merge token" });
      expect(view.detail).toBeNull();
      expect(view.answers).toEqual([]);
    });

    it("draws no yes / no for a choose ask", () => {
      const view = requestRow(
        rowOf(
          owed({
            ask: {
              mode: "choose",
              prompt: "Which region?",
              options: [
                { key: "eu", label: "EU" },
                { key: "us", label: "US" },
              ],
            },
          } as Partial<LensNeedsYouSignal>)
        )
      );
      expect(view.answers).toEqual([]);
    });
  });
});

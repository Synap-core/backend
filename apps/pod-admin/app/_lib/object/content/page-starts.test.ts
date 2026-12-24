/**
 * Pages held in this browser: who keeps notes (Synap's own installed board and
 * no other cell), for whom (one person's record is not another's), after what
 * (two unanswered starts in a row, never one), and through the REAL frame
 * host: the note goes in with `synap:context-update`, the next frame's
 * `synap:init` carries the filter `heldPages`. A frame given no part in it is
 * told of no page and changes none.
 */
import { describe, expect, it } from "vitest";
import {
  BOARD_CELL_KEY,
  START_UNDECIDED_MS,
  keepsPageStarts,
  pageStartsKey,
  pageStartsOf,
  type PageStarts,
} from "./page-starts";
import { createModuleFrameHost } from "./module-frame";

const PAGE = "11111111-1111-4111-8111-111111111111";
const DAY = 24 * 60 * 60 * 1000;

function memory() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}
const starting = { pageStart: { page: PAGE, state: "starting" } };
const answered = { pageStart: { page: PAGE, state: "answered" } };

describe("who keeps notes", () => {
  const board = {
    cellKey: BOARD_CELL_KEY,
    row: { trustLevel: "installed", workspaceId: null },
    review: false,
    local: false,
  };
  it("Synap's own board, as installed", () => {
    expect(keepsPageStarts(board)).toBe(true);
  });
  it("no other cell, none in review, none whose code changed after its install, no local pack", () => {
    for (const other of [
      { ...board, cellKey: "cell:acme:whiteboard" },
      { ...board, cellKey: "cell:synap-renderers:document" },
      { ...board, row: { trustLevel: "generated", workspaceId: null } },
      // A space's own row under Synap's key, and a row that does not say.
      { ...board, row: { trustLevel: "installed", workspaceId: "ws-1" } },
      { ...board, row: { trustLevel: "installed" } },
      { ...board, row: undefined },
      { ...board, review: true },
      { ...board, local: true },
    ])
      expect(keepsPageStarts(other)).toBe(false);
  });
});

describe("one person's record", () => {
  it("two people on one browser do not share it", () => {
    const store = memory();
    const marie = pageStartsOf("marie", store);
    marie.note(starting);
    marie.note(starting);
    expect(marie.held()).toEqual({ heldPages: [PAGE] });
    const paul = pageStartsOf("paul", store);
    expect(paul.held()).toEqual({});
    paul.note(answered);
    expect(marie.held()).toEqual({ heldPages: [PAGE] });
  });

  it("leaving the board while a page starts counts for nothing, however often; a page that stayed silent does", () => {
    const store = memory();
    let now = 1_800_000_000_000;
    const marie = pageStartsOf("marie", store, () => now);
    for (let i = 0; i < 3; i += 1) {
      marie.note(starting);
      now += START_UNDECIDED_MS - 1;
      marie.left();
    }
    expect(marie.held()).toEqual({});
    expect(store.items.size).toBe(0);
    // Silent past the time every healthy page answers in: that is a freeze,
    // and leaving early afterwards does not wash it off.
    for (let i = 0; i < 2; i += 1) {
      marie.note(starting);
      now += START_UNDECIDED_MS;
      marie.left();
      marie.note(starting);
      now += 1_000;
      marie.left();
    }
    expect(marie.held()).toEqual({ heldPages: [PAGE] });
  });

  it("is forgotten after 30 days", () => {
    const store = memory();
    let now = 1_800_000_000_000;
    const marie = pageStartsOf("marie", store, () => now);
    marie.note(starting);
    marie.note(starting);
    now += 29 * DAY;
    expect(marie.held()).toEqual({ heldPages: [PAGE] });
    now += DAY;
    expect(marie.held()).toEqual({});
  });

  it("other meta changes nothing; a broken or missing storage holds nothing and never throws", () => {
    const store = memory();
    pageStartsOf("marie", store).note({ mapSelection: null });
    expect(store.items.size).toBe(0);
    store.setItem(pageStartsKey("marie"), "{not json");
    expect(pageStartsOf("marie", store).held()).toEqual({});
    expect(pageStartsOf("marie", null).held()).toEqual({});
    expect(() => pageStartsOf("marie", null).note(starting)).not.toThrow();
  });
});

describe("the frame host carries it", () => {
  /** One run of a frame: what its init carried, and a way to post. */
  async function run(pageStarts?: PageStarts) {
    const posted: Array<Record<string, unknown>> = [];
    const frame = { postMessage: () => {} };
    const host = createModuleFrameHost({
      frameWindow: () => frame,
      client: {} as never,
      lens: { workspaceId: "w1" },
      identity: { typeKey: BOARD_CELL_KEY, viewId: "v1" },
      theme: () => "dark",
      ...(pageStarts ? { pageStarts } : {}),
    });
    const send = (data: unknown, ports: unknown[] = []) =>
      host({ source: frame, origin: "null", data, ports });
    await send({ type: "synap:hello" }, [
      { postMessage: (m: Record<string, unknown>) => void posted.push(m) },
    ]);
    await send({ type: "synap:ready" });
    const init = posted.find((m) => m.type === "synap:init") as {
      context: { filters?: { heldPages?: string[] } };
    };
    return {
      held: init.context.filters?.heldPages ?? [],
      say: (meta: unknown) => send({ type: "synap:context-update", meta }),
    };
  }

  it("a tab closed during a start accuses nobody; two unanswered in a row hold the page; one clean run frees it", async () => {
    const marie = pageStartsOf("marie", memory());
    const first = await run(marie);
    await first.say(starting);
    // The tab went, or the board stopped: nothing more came.
    const second = await run(marie);
    expect(second.held).toEqual([]);
    await second.say(starting);
    const third = await run(marie);
    expect(third.held).toEqual([PAGE]);
    await third.say(starting);
    await third.say(answered);
    expect((await run(marie)).held).toEqual([]);
  });

  it("a frame with no part in it is told of no page, and its notes go nowhere", async () => {
    const store = memory();
    const marie = pageStartsOf("marie", store);
    marie.note(starting);
    marie.note(starting);
    const other = await run();
    expect(other.held).toEqual([]);
    await other.say(answered);
    expect(marie.held()).toEqual({ heldPages: [PAGE] });
  });
});

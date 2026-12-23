/**
 * A page that never answered on a board is held at the next opening, through
 * the REAL frame host: the board's note goes in with `synap:context-update`,
 * and the next frame's `synap:init` carries it as the filter `heldPages`.
 */
import { describe, expect, it } from "vitest";
import { PAGE_STARTS_KEY, heldPagesFilter, notePageStart } from "./page-starts";
import { createModuleFrameHost } from "./module-frame";

const PAGE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function memory() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}
const starting = (page: string) => ({ pageStart: { page, state: "starting" } });
const answered = (page: string) => ({ pageStart: { page, state: "answered" } });

describe("pages held in this browser", () => {
  it("a start is kept until the page answered; other meta changes nothing", () => {
    const store = memory();
    notePageStart(starting(PAGE), store);
    notePageStart({ mapSelection: null }, store);
    expect(heldPagesFilter(store)).toEqual({ heldPages: [PAGE] });
    notePageStart(starting(OTHER), store);
    notePageStart(answered(OTHER), store);
    expect(heldPagesFilter(store)).toEqual({ heldPages: [PAGE] });
    notePageStart(answered(PAGE), store);
    expect(heldPagesFilter(store)).toEqual({});
    expect(store.items.has(PAGE_STARTS_KEY)).toBe(false);
  });

  it("a broken or missing storage holds nothing, and never throws", () => {
    const store = memory();
    store.setItem(PAGE_STARTS_KEY, "{not json");
    expect(heldPagesFilter(store)).toEqual({});
    expect(heldPagesFilter(null)).toEqual({});
    expect(() => notePageStart(starting(PAGE), null)).not.toThrow();
  });
});

describe("the frame host carries it", () => {
  /** One run of a board's frame: what its init carried, and a way to post. */
  async function run(store: ReturnType<typeof memory>) {
    const posted: Array<Record<string, unknown>> = [];
    const frame = { postMessage: () => {} };
    const host = createModuleFrameHost({
      frameWindow: () => frame,
      client: {} as never,
      lens: { workspaceId: "w1" },
      identity: { typeKey: "cell:synap-renderers:whiteboard", viewId: "v1" },
      theme: () => "dark",
      pageStarts: {
        held: () => heldPagesFilter(store),
        note: (meta) => notePageStart(meta, store),
      },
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

  it("held at the next run when it never answered, free after one clean run", async () => {
    const store = memory();
    const first = await run(store);
    expect(first.held).toEqual([]);
    await first.say(starting(PAGE));
    // The board stopped here: nothing more came.
    const second = await run(store);
    expect(second.held).toEqual([PAGE]);
    await second.say(starting(PAGE));
    await second.say(answered(PAGE));
    expect((await run(store)).held).toEqual([]);
  });
});

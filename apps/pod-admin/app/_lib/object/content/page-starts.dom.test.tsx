// @vitest-environment jsdom
/**
 * Whose notes reach the browser's record, from the cell as a page mounts it
 * (`CellByKey`) to `localStorage`, with the real module frame and host. Rows,
 * each ruling out a wrong outcome:
 *  - Synap's installed board keeps its notes, under the reader's own id;
 *  - another bundle's cell, a board in review, a board changed after its
 *    install and a space's own cell under Synap's key post the same note and keep nothing (rules out "any frame can
 *    forge a note or clear one").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const { state } = vi.hoisted(() => ({
  state: { cell: {} as Record<string, unknown>, user: "marie" },
}));
const answer = (data: unknown) => ({
  isLoading: false,
  error: null,
  data,
  refetch: () => {},
});
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
    users: { me: { useQuery: () => answer({ id: state.user }) } },
    widgetDefinitions: { get: { useQuery: () => answer(state.cell) } },
  },
}));
vi.mock("./use-host-modules", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useHostModules: () => ({
    state: "ready",
    modules: {
      react: "r",
      reactDom: "rd",
      reactDomClient: "rdc",
      jsxRuntime: "jsx",
      tokensCss: ":root{}",
    },
  }),
}));

import { CellByKey } from "./rendered-object";
import { BOARD_CELL_KEY, pageStartsKey } from "./page-starts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE = "11111111-1111-4111-8111-111111111111";
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  state.user = "marie";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Mount the cell, and let its frame say it starts a page. */
async function boardStartsAPage(o: {
  cellKey?: string;
  trustLevel?: string;
  rowSpace?: string;
  review?: boolean;
}) {
  const cellKey = o.cellKey ?? BOARD_CELL_KEY;
  state.cell = {
    typeKey: cellKey,
    rendererType: "frame",
    rendererSource: "export default function Board() { return null; }",
    workspaceId: o.rowSpace ?? null,
    trustLevel: o.trustLevel ?? "installed",
  };
  await act(async () =>
    root.render(
      <CellByKey
        cellKey={cellKey}
        identity={{ viewId: "22222222-2222-4222-8222-222222222222" }}
        workspaceId="ws-1"
        title="Board"
        fallback={<p>none</p>}
        {...(o.review ? { review: { runWithMyData: false } as never } : {})}
      />
    )
  );
  const frame = host.querySelector("iframe");
  expect(frame).not.toBeNull();
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame!.contentWindow,
        origin: "null",
        data: {
          type: "synap:context-update",
          meta: { pageStart: { page: PAGE, state: "starting" } },
        },
      })
    );
  });
}

describe("a frame's note of a page's start", () => {
  it("Synap's installed board: kept, under the reader's own id", async () => {
    await boardStartsAPage({});
    expect(Object.keys(localStorage)).toEqual([pageStartsKey("marie")]);
    expect(
      JSON.parse(localStorage.getItem(pageStartsKey("marie"))!)[PAGE].unanswered
    ).toBe(1);
  });

  it("leaving the page while it starts takes the note back", async () => {
    await boardStartsAPage({});
    act(() => root.unmount());
    expect(Object.keys(localStorage)).toEqual([]);
    root = createRoot(host);
  });

  it("closing the tab while it starts takes the note back", async () => {
    await boardStartsAPage({});
    window.dispatchEvent(new Event("pagehide"));
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it.each([
    ["another bundle's cell", { cellKey: "cell:acme:whiteboard" }],
    ["a board in review", { review: true }],
    ["a board changed after its install", { trustLevel: "generated" }],
    ["a space's own cell under Synap's key", { rowSpace: "ws-1" }],
  ])("%s: nothing is kept", async (_name, cell) => {
    await boardStartsAPage(cell);
    expect(Object.keys(localStorage)).toEqual([]);
  });
});

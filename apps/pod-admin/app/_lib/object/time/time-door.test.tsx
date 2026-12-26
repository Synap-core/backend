/**
 * The document's History control (D1 v2 / D2 v2, founder 7 Dec 2026): one
 * quiet control on the title row that opens the document's time beside it,
 * with a dot, said in words, while a change waits. The waiting read is the
 * object door's own (`pendingChangesInput`), so one cache answers both; a
 * read still loading or failed draws no dot (the page's chip says a failure).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const { state, opened } = vi.hoisted(() => ({
  state: {
    wide: true,
    beside: true,
    waiting: undefined as undefined | { items: unknown[] },
    asked: [] as unknown[],
  },
  opened: [] as Array<[string, string]>,
}));

vi.mock("../../beside/beside-host", () => ({
  useBeside: () =>
    state.beside
      ? {
          on: true,
          open: (kind: string, id: string) => opened.push([kind, id]),
        }
      : null,
}));

vi.mock("../../../../lib/use-media-query", () => ({
  SM_UP: "(min-width: 640px)",
  useMediaQuery: () => state.wide,
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    proposals: {
      list: {
        useQuery: (input: unknown) => {
          state.asked.push(input);
          return { data: state.waiting };
        },
      },
    },
  },
}));

import { TimeDoor } from "./time-panel";
import { pendingChangesInput } from "../proposed/proposed-changes-model";

const DOC = "66666666-6666-4666-8666-666666666666";
const render = () => renderToStaticMarkup(<TimeDoor documentId={DOC} />);

beforeEach(() => {
  state.wide = true;
  state.beside = true;
  state.waiting = undefined;
  state.asked = [];
  opened.length = 0;
});

describe("TimeDoor: the History control", () => {
  it("is named History", () => {
    state.waiting = { items: [] };
    const html = render();
    expect(html).toContain("data-time-door");
    expect(html).toContain("History");
  });

  it("reads the waiting changes through the object door's own read", () => {
    render();
    expect(state.asked).toEqual([pendingChangesInput(DOC)]);
  });

  it("a change waits: a dot, said in words", () => {
    state.waiting = { items: [{ id: "p1" }] };
    const html = render();
    expect(html).toContain("data-time-door-dot");
    expect(html).toContain("A change waits for you");
  });

  it("nothing waits, or the read has not answered: no dot", () => {
    state.waiting = { items: [] };
    expect(render()).not.toContain("data-time-door-dot");
    state.waiting = undefined;
    expect(render()).not.toContain("data-time-door-dot");
  });

  it("drawn only where the beside slot exists (a window of 640 px or more, where the panel opens over or beside the page)", () => {
    state.wide = false;
    expect(render()).toBe("");
    state.wide = true;
    state.beside = false;
    expect(render()).toBe("");
  });
});

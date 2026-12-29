// @vitest-environment jsdom
/**
 * The draft a question is about, drawn with it: a text change waiting on a
 * document the ask shows, or one the asker filed on a document it read. The
 * change is drawn by the request page's own body, handed the request's data;
 * inside a document it starts closed; a failed check is said.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  items: [] as unknown[],
  failed: false,
  asked: [] as unknown[],
  drawn: [] as Array<Record<string, unknown>>,
}));

vi.mock("../../../proposal/[id]/DocumentUpdateChanges", () => ({
  DocumentUpdateChanges: (props: Record<string, unknown>) => {
    state.drawn.push(props);
    return createElement("div", { "data-draft-body": "" });
  },
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    proposals: {
      list: {
        useQuery: (input: unknown) => {
          state.asked.push(input);
          return {
            data: state.failed ? undefined : { items: state.items },
            error: state.failed ? new Error("down") : null,
            refetch: () => undefined,
          };
        },
      },
    },
  },
}));

import type { Ask } from "@synap-core/types/ask";
import { pendingChangesInput } from "../../../_lib/object/proposed/proposed-changes-model";
import type { AskSlot } from "./ask-detail";
import { AskDrafts } from "./ask-draft";
// Read with the file, not inside the first test: its modules are many.
import "./ask-draft-body";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "d0000000-0000-4000-8000-000000000001";
const ASKER = "a0000000-0000-4000-8000-000000000001";

const change = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  createdAt: "2026-12-20T10:00:00.000Z",
  targetType: "document",
  targetId: DOC,
  agentUserId: ASKER,
  workspaceId: "ws-1",
  request: {
    data: {
      baseRevision: 4,
      preview: [
        { sectionId: null, title: null, before: "Old.", after: "New." },
      ],
    },
  },
  ...over,
});

const slot = (refs: Record<string, unknown>, askerId: string | null = ASKER) =>
  ({
    sessionId: "s-1",
    askerId,
    ask: { mode: "confirm", prompt: "Ship it?", ...refs } as unknown as Ask,
  }) as AskSlot;
const REF = [{ kind: "document", id: DOC, title: "Launch brief" }];

let root: Root;
let host: HTMLElement;

/** Drawn afresh, its lazily loaded body included. */
async function draw(s: AskSlot, folded = false): Promise<string> {
  act(() => root.render(null));
  act(() => root.render(<AskDrafts slot={s} folded={folded} />));
  // The render above asked for the body; let it arrive inside `act`.
  await act(async () => {
    await import("./ask-draft-body");
  });
  return host.innerHTML;
}

beforeEach(() => {
  state.items = [change("p-1")];
  state.failed = false;
  state.asked = [];
  state.drawn = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("the draft a question is about", () => {
  it("draws the waiting change with a door to review it on the page", async () => {
    const html = await draw(slot({ show: REF }));
    expect(state.asked[0]).toEqual(pendingChangesInput(DOC));
    expect(html).toContain('data-ask-draft="p-1"');
    expect(html).toContain("Launch brief");
    expect(html).toContain('href="/proposal/p-1"');
    await vi.waitFor(() =>
      expect(host.querySelector("[data-draft-body]")).not.toBeNull()
    );
    expect(state.drawn.at(-1)).toMatchObject({
      documentId: DOC,
      status: "pending",
      actionable: true,
      payload: { baseRevision: 4 },
    });
  });

  it("a document only read: the asker's own change, never another's", async () => {
    expect(await draw(slot({ lookedAt: REF }))).toContain(
      'data-ask-draft="p-1"'
    );
    state.items = [change("p-2", { agentUserId: "someone-else" })];
    expect(await draw(slot({ lookedAt: REF }))).toBe("");
    // Shown to the person, any change waiting on it is what they look at.
    expect(await draw(slot({ show: REF }))).toContain('data-ask-draft="p-2"');
  });

  it("the asker's own comes first, the others are counted", async () => {
    state.items = [
      change("p-0", {
        agentUserId: "someone-else",
        createdAt: "2026-12-01T10:00:00.000Z",
      }),
      change("p-1"),
    ];
    const html = await draw(slot({ show: REF }));
    expect(html).toContain('data-ask-draft="p-1"');
    expect(html).toContain("1 other change waits on this page.");
  });

  it("nothing waits, or the ask names no document: nothing drawn", async () => {
    state.items = [];
    expect(await draw(slot({ show: REF }))).toBe("");
    state.asked = [];
    expect(await draw(slot({ show: [{ kind: "entity", id: DOC }] }))).toBe("");
    expect(await draw(slot({ lookedAt: REF }, null))).toBe("");
    expect(state.asked).toEqual([]);
  });

  it("inside a document it starts closed", async () => {
    const html = await draw(slot({ show: REF }), true);
    expect(html).toContain('aria-expanded="false"');
    expect(state.drawn).toHaveLength(0);
  });

  it("a failed check is said, never read as nothing waiting", async () => {
    state.failed = true;
    expect(await draw(slot({ show: REF }))).toContain('role="alert"');
  });
});

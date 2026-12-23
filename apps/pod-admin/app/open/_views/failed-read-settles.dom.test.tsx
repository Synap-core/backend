// @vitest-environment jsdom
/**
 * A page that waits on a read, over a part that reads it too, SETTLES when
 * that read fails (the goal Home's fault, backend#2477): React Query asks a
 * failed read again when a new reader mounts, so a page that goes back to
 * waiting takes the part away and starts over. Mounted over the REAL React
 * Query; a stubbed `useQuery` cannot show it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "11111111-2222-4333-8444-555555555555";
const h = vi.hoisted(() => ({
  asked: 0,
  /** The read that fails; every other one answers from `answers`. */
  failing: "",
  answers: {} as Record<string, unknown>,
}));

vi.mock("../../../lib/trpc", () => {
  const door = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useUtils") return () => door("utils");
        if (key === "useQuery")
          return (_input: unknown, opts?: { enabled?: boolean }) =>
            // eslint-disable-next-line react-hooks/rules-of-hooks
            useQuery({
              queryKey: [path],
              enabled: opts?.enabled,
              retry: false,
              staleTime: Infinity,
              queryFn: async () => {
                if (path === h.failing) h.asked += 1;
                await new Promise((r) => setTimeout(r, 5));
                if (path === h.failing) throw new Error("sample failure");
                return h.answers[path] ?? null;
              },
            });
        return door(path ? `${path}.${String(key)}` : String(key));
      },
    });
  return { trpc: door("") };
});
vi.mock("../../_lib/object/views/use-reauth", () => ({
  useReauthOnUnauthorized: () => undefined,
}));
vi.mock("../../_lib/beside/room-arrival", () => ({
  useRoomArrivesBeside: () => undefined,
}));
vi.mock("../../_lib/object/room-messages", () => ({
  RoomMessages: () => <p>the transcript</p>,
}));
// The surface's own page reads the space names too, as `DocumentView` does.
vi.mock("./document-view", async () => {
  const { trpc } = await import("../../../lib/trpc");
  return {
    DocumentView: () => {
      trpc.workspaces.list.useQuery(undefined, { retry: false });
      return <p>the document body</p>;
    },
  };
});

import type { ObjectFrame } from "../../_lib/object/views/object-frame";
import { AttachedSurfaceView } from "./attached-surface-view";
import { ChannelView } from "./channel-view";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: ({ children }) => <div>{children}</div>,
  // A frame that can place a page cell is the one that waits for it.
  page: () => <p>the page cell</p>,
};

let root: Root;
let host: HTMLElement;
const show = async (node: ReactNode) => {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        {node}
      </QueryClientProvider>
    )
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 300));
  });
};

beforeEach(() => {
  h.asked = 0;
  h.answers = {};
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a page over a part that reads the same failed read", () => {
  it("a room whose renderers could not be read shows its messages, and asks once", async () => {
    h.failing = "renderers.status";
    h.answers = {
      "chat.getChannel": {
        channel: { id: DOC, title: "Planning", workspaceId: null },
      },
    };
    await show(<ChannelView id={DOC} frame={FRAME} />);
    expect(host.textContent).toContain("the transcript");
    expect(h.asked).toBe(1);
  });

  it("a space's surface opens when the space names could not be read", async () => {
    h.failing = "workspaces.list";
    h.answers = {
      "surfaces.forObject": {
        rows: [{ id: DOC, relation: "home", body: "document", title: "Plan" }],
        unavailable: [],
      },
    };
    await show(
      <AttachedSurfaceView
        anchor={{ kind: "workspace", id: DOC }}
        surfaceId={DOC}
      />
    );
    expect(host.textContent).toContain("the document body");
    // Once for the page, once more for the surface's own reader; then it rests.
    expect(h.asked).toBe(2);
  });
});

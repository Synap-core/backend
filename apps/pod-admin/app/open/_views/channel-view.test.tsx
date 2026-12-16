/**
 * A room drawn in a frame other than the receiver card (the beside panel,
 * founder 5 Dec 2026): `ChannelView` hands loading, a failed read and the
 * loaded room to its `frame`, and the room sits in the frame's body: the
 * bundle's `room` cell where the pod has one (frame contract 34: the person
 * talks there), else the read-only transcript (`RoomMessages`). A room the
 * viewer cannot see is the frame's own failure there, never the receiver's
 * full-page card (`BounceView`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ObjectFrame } from "../../_lib/object/views/object-frame";

const ID = "44444444-4444-4444-8444-444444444444";

type Read = {
  data: unknown;
  error: { data?: { code?: string } } | null;
  isLoading: boolean;
};
let channelRead: Read;
const messagesRead = {
  data: {
    messages: [
      {
        id: "m1",
        role: "assistant",
        authorType: "ai_agent",
        content: "TRANSCRIPT-HERE",
        timestamp: "2026-12-05T10:00:00.000Z",
      },
    ],
    hasMore: false,
  },
  error: null,
  isLoading: false,
  refetch: () => {},
};
/** Whether the receiver's bounce card asked for its read. */
let bounceAsked = false;
/** The pod's renderer status (`renderers.status`). */
let rendererStatus: Read;
/** Its refetch: what the room's Retry asks. */
const statusRefetch = vi.fn();
/** The Retry a failed room was handed (the stub below keeps it). */
const retries: Array<() => void> = [];
const NO_BUNDLE: Read = {
  data: { bundle: null, installed: [] },
  error: null,
  isLoading: false,
};
const WITH_ROOM: Read = {
  data: {
    bundle: {
      slug: "synap-renderers",
      version: "1.0.0",
      setSha256: "a".repeat(64),
      reactVersion: "19.0.0",
    },
    installed: [{ key: "cell:synap-renderers:room", runtime: "frame" }],
  },
  error: null,
  isLoading: false,
};

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    chat: {
      getChannel: { useQuery: () => ({ ...channelRead, refetch: () => {} }) },
      getMessages: { useQuery: () => messagesRead },
    },
    diagnose: {
      resolveOpen: {
        useQuery: () => {
          bounceAsked = true;
          return { data: undefined, error: null, isLoading: true };
        },
      },
    },
    workspaces: { list: { useQuery: () => ({ data: [] }) } },
    renderers: {
      status: {
        useQuery: () => ({ ...rendererStatus, refetch: statusRefetch }),
      },
    },
  },
}));

// The cell itself runs in a frame (its own tests): here, what it is handed.
vi.mock("../../_lib/object/content/rendered-object", () => ({
  CellByKey: (props: {
    cellKey: string;
    roomChannelId?: string;
    identity: { filters?: Record<string, string> };
  }) => (
    <p>
      CELL {props.cellKey} sends-in {props.roomChannelId} reads{" "}
      {props.identity.filters?.channelId}
    </p>
  ),
  // The failed draw (its own tests): here, that it is asked, with a Retry,
  // and what it keeps under it.
  FailedWithDoor: (props: {
    failure: { step: string };
    retry?: () => void;
    content?: import("react").ReactNode;
  }) => {
    if (props.retry) retries.push(props.retry);
    return (
      <div>
        <p>
          FAILED {props.failure.step} {props.retry ? "RETRY" : "NO-RETRY"}
        </p>
        {props.content}
      </div>
    );
  },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import { ChannelView } from "./channel-view";

/** A frame that says which of its three doors was asked. */
const FRAME: ObjectFrame = {
  loading: (label) => <p>FRAME-LOADING {label}</p>,
  failure: ({ kind, failure }) => (
    <p>
      FRAME-FAILURE {kind} {failure.chip}
    </p>
  ),
  object: (props) => (
    <section>
      FRAME-OBJECT {props.header.kind} {props.header.title}
      {props.children}
    </section>
  ),
};

beforeEach(() => {
  bounceAsked = false;
  channelRead = { data: undefined, error: null, isLoading: true };
  rendererStatus = NO_BUNDLE;
});

describe("a room in another frame (the beside panel)", () => {
  it("loading is the frame's", () => {
    const html = renderToStaticMarkup(<ChannelView id={ID} frame={FRAME} />);
    expect(html).toContain("FRAME-LOADING");
  });

  it("the loaded room is the frame's page, with its transcript in the body", () => {
    channelRead = {
      data: { channel: { id: ID, title: "Founder doors" }, linkedObject: null },
      error: null,
      isLoading: false,
    };
    const html = renderToStaticMarkup(<ChannelView id={ID} frame={FRAME} />);
    expect(html).toContain("FRAME-OBJECT channel Founder doors");
    // The transcript (`RoomMessages`) is the frame page's body: its list and
    // the message's row (who wrote it, when). Its markdown body renders once
    // the content renderer loads, after this static render.
    const body = html.slice(html.indexOf("FRAME-OBJECT"));
    expect(body).toContain('aria-label="Latest messages"');
    expect(body).toMatch(/<li[^>]*>.*>Agent<.*dateTime="2026-12-05T10:00:00/);
  });

  it("a room the viewer cannot see is the frame's failure, not the bounce card", () => {
    for (const code of ["FORBIDDEN", "NOT_FOUND"]) {
      bounceAsked = false;
      channelRead = {
        data: undefined,
        error: { data: { code } },
        isLoading: false,
      };
      const html = renderToStaticMarkup(<ChannelView id={ID} frame={FRAME} />);
      expect(html, code).toContain("FRAME-FAILURE channel");
      expect(bounceAsked, code).toBe(false);
    }
  });

  it("on its own page, a room the viewer cannot see is still the bounce card", () => {
    channelRead = {
      data: undefined,
      error: { data: { code: "FORBIDDEN" } },
      isLoading: false,
    };
    const html = renderToStaticMarkup(<ChannelView id={ID} />);
    expect(html).not.toContain("FRAME-FAILURE");
    expect(bounceAsked).toBe(true);
  });
});

describe("where the person talks: the bundle's room cell", () => {
  const loaded = () => {
    channelRead = {
      data: {
        channel: { id: ID, title: "Founder doors", workspaceId: null },
        linkedObject: null,
      },
      error: null,
      isLoading: false,
    };
  };

  it("draws the room cell, sending in and reading THIS page's channel", () => {
    loaded();
    rendererStatus = WITH_ROOM;
    const html = renderToStaticMarkup(<ChannelView id={ID} frame={FRAME} />);
    expect(html).toContain(
      `CELL cell:synap-renderers:room sends-in ${ID} reads ${ID}`
    );
    expect(html).toContain('data-testid="channel-room"');
    // The transcript is the cell's fallback, not drawn beside it.
    expect(html).not.toContain('aria-label="Latest messages"');
  });

  it("a pod with no room cell keeps the read-only transcript", () => {
    loaded();
    rendererStatus = {
      ...WITH_ROOM,
      data: {
        ...(WITH_ROOM.data as object),
        installed: [{ key: "cell:synap-renderers:board", runtime: "frame" }],
      },
    };
    const html = renderToStaticMarkup(<ChannelView id={ID} frame={FRAME} />);
    expect(html).not.toContain("CELL ");
    expect(html).toContain('aria-label="Latest messages"');
  });

  it("a failed read of the renderer status says so, with Retry, above the transcript", () => {
    loaded();
    retries.length = 0;
    statusRefetch.mockClear();
    rendererStatus = {
      data: undefined,
      error: { data: { code: "INTERNAL_SERVER_ERROR" } },
      isLoading: false,
    };
    const html = renderToStaticMarkup(<ChannelView id={ID} frame={FRAME} />);
    // Never silently the read-only transcript (review of the renderers wave,
    // ui-podadmin #2): the failure is said, then the transcript under it.
    expect(html).toContain("FAILED resolve RETRY");
    expect(html.indexOf("FAILED resolve")).toBeLessThan(
      html.indexOf('aria-label="Latest messages"')
    );
    expect(retries).toHaveLength(1);
    retries[0]!();
    expect(statusRefetch).toHaveBeenCalledTimes(1);
  });

  it("a pod with no room cell is quiet: the transcript alone, no failure", () => {
    loaded();
    rendererStatus = NO_BUNDLE;
    const html = renderToStaticMarkup(<ChannelView id={ID} frame={FRAME} />);
    expect(html).not.toContain("FAILED");
    expect(html).toContain('aria-label="Latest messages"');
  });
});

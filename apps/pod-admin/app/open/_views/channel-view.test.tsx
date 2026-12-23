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
/** Its refetch: what the room's Try again asks. */
const statusRefetch = vi.fn();
/** The Try again a failed room was handed (the stub below keeps it). */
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
    page?: {
      placement: string;
      hostInset: { start: number; end: number };
    } | null;
  }) => (
    <p>
      CELL {props.cellKey} sends-in {props.roomChannelId} reads{" "}
      {props.identity.filters?.channelId}
      {props.page
        ? ` PLACED ${props.page.placement} ${props.page.hostInset.start}/${props.page.hostInset.end}`
        : " IN-A-BOX"}
    </p>
  ),
  // The failed draw (its own tests): here, that it is asked, with a Try again,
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

/** What the room cell declared (`presentation`), as its definition read says. */
let roomPresentation:
  | { state: "loading" }
  | { state: "failed" }
  | { state: "ready"; presentation: "content" | "control" | "page" };
/** The cells whose declaration was asked. */
const presentationAsked: string[] = [];
vi.mock("../../_lib/object/content/page-cell-read", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../_lib/object/content/page-cell-read")
    >();
  return {
    ...real,
    WithCellPresentation: (props: {
      cellKey: string;
      children: (read: typeof roomPresentation) => import("react").ReactNode;
    }) => {
      presentationAsked.push(props.cellKey);
      return <>{props.children(roomPresentation)}</>;
    },
  };
});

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

/** A frame that also places a page cell, as the panel and full screen do. */
const PAGE_PLACE = {
  placement: "side" as const,
  hostInset: { start: 0, end: 84 },
};
const PAGE_FRAME: ObjectFrame = {
  ...FRAME,
  page: (page) => (
    <main>
      FRAME-PAGE {page.kind} {page.id} {page.title}
      {page.cell(PAGE_PLACE)}
    </main>
  ),
};

beforeEach(() => {
  bounceAsked = false;
  channelRead = { data: undefined, error: null, isLoading: true };
  rendererStatus = NO_BUNDLE;
  roomPresentation = { state: "ready", presentation: "content" };
  presentationAsked.length = 0;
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

  it("a failed read of the renderer status says so, with Try again, above the transcript", () => {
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

describe("a room cell that IS the conversation's page (frame contract 37)", () => {
  const loaded = () => {
    channelRead = {
      data: {
        channel: {
          id: ID,
          title: "Founder doors",
          workspaceId: null,
          updatedAt: "2026-12-05T10:00:00.000Z",
        },
        linkedObject: { type: "focus_session", id: "s-1", title: "Doors" },
      },
      error: null,
      isLoading: false,
    };
    rendererStatus = WITH_ROOM;
  };

  it("is placed by frame.page: no object page around it, the room told where it sits", () => {
    loaded();
    roomPresentation = { state: "ready", presentation: "page" };
    const html = renderToStaticMarkup(
      <ChannelView id={ID} frame={PAGE_FRAME} />
    );
    expect(presentationAsked).toEqual(["cell:synap-renderers:room"]);
    expect(html).toContain(`FRAME-PAGE channel ${ID} Founder doors`);
    expect(html).not.toContain("FRAME-OBJECT");
    // No header facts, no "Belongs to" chip: the cell draws its own page.
    expect(html).not.toContain("Updated");
    expect(html).not.toContain('role="group"');
    expect(html).toContain(
      `CELL cell:synap-renderers:room sends-in ${ID} reads ${ID} PLACED side 0/84`
    );
    // The room fills its region: no fixed-height box.
    expect(html).toContain('data-room-page="side"');
    expect(html).not.toContain("72vh");
  });

  it("an older bundle's room (it declares nothing) keeps today's object page and box", () => {
    loaded();
    roomPresentation = { state: "ready", presentation: "content" };
    const html = renderToStaticMarkup(
      <ChannelView id={ID} frame={PAGE_FRAME} />
    );
    expect(html).toContain("FRAME-OBJECT channel Founder doors");
    expect(html).not.toContain("FRAME-PAGE");
    expect(html).toContain(" IN-A-BOX");
    expect(html).toContain("72vh");
  });

  it("while the room's declaration is read: the frame's loading, never an object page that then vanishes", () => {
    loaded();
    roomPresentation = { state: "loading" };
    const html = renderToStaticMarkup(
      <ChannelView id={ID} frame={PAGE_FRAME} />
    );
    expect(html).toContain("FRAME-LOADING");
    expect(html).not.toContain("FRAME-OBJECT");
    expect(html).not.toContain("FRAME-PAGE");
  });

  it("while the pod's renderers are read: the frame's loading too", () => {
    loaded();
    rendererStatus = { data: undefined, error: null, isLoading: true };
    const html = renderToStaticMarkup(
      <ChannelView id={ID} frame={PAGE_FRAME} />
    );
    expect(html).toContain("FRAME-LOADING");
    expect(presentationAsked).toEqual([]);
  });

  it("a declaration that could not be read keeps the object page (the cell says its failure there)", () => {
    loaded();
    roomPresentation = { state: "failed" };
    const html = renderToStaticMarkup(
      <ChannelView id={ID} frame={PAGE_FRAME} />
    );
    expect(html).toContain("FRAME-OBJECT channel");
  });

  it("a frame with no page member never asks: today's object page", () => {
    loaded();
    roomPresentation = { state: "ready", presentation: "page" };
    const html = renderToStaticMarkup(<ChannelView id={ID} frame={FRAME} />);
    expect(html).toContain("FRAME-OBJECT channel");
    expect(presentationAsked).toEqual([]);
  });

  it("a pod with no room cell keeps the object page and the transcript", () => {
    loaded();
    rendererStatus = NO_BUNDLE;
    roomPresentation = { state: "ready", presentation: "page" };
    const html = renderToStaticMarkup(
      <ChannelView id={ID} frame={PAGE_FRAME} />
    );
    expect(html).toContain("FRAME-OBJECT channel");
    expect(html).toContain('aria-label="Latest messages"');
  });
});

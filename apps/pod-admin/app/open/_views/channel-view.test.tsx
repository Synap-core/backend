/**
 * A room drawn in a frame other than the receiver card (the beside panel,
 * founder 5 Dec 2026): `ChannelView` hands loading, a failed read and the
 * loaded room to its `frame`, and the room's transcript (`RoomMessages`)
 * sits in the frame's body. A room the viewer cannot see is the frame's own
 * failure there, never the receiver's full-page card (`BounceView`).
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

vi.mock("../../../lib/trpc", () => ({
  POD_URL: "",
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

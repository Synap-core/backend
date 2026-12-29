/**
 * `comments.threads` (frame contract 67): one document's `comments.list`
 * projected to the lean answer the frame's comment rail draws. Each row
 * rules out a wrong outcome:
 *  - a thread that asks keeps its ask whole, a plain thread has none (rules
 *    out the question dropped, or an empty ask drawn on every thread);
 *  - the anchor keeps only its place (rules out the document id, the
 *    revision or anything else of the stored anchor reaching the frame);
 *  - replies are cut, `replyCount` never (rules out an unbounded answer and
 *    a count that lies);
 *  - an author is the agent when one wrote, named, else null (rules out the
 *    person credited for an AI's comment, and an id shown as a name);
 *  - no resolve right travels (a frame resolves nothing).
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PUBLISHABLE_READ_OPS,
  CELL_BRIDGE_READ_OPS,
  DOCUMENT_THREADS_REPLIES_MAX,
  documentThreadsAnswer,
  documentThreadsAuthorIds,
  isCellBridgeSynapOnlyReadOp,
  pickBridgeParams,
  type DocumentThreadsListingRow,
} from "./index.js";

const DOC = "66666666-6666-4666-8666-666666666666";
const at = new Date("2026-12-28T10:00:00.000Z");
const ask = {
  sessionId: "s1",
  slotKey: "price",
  askVersion: 2,
  state: "open",
  answer: null,
  closed: null,
  settledBy: null,
  canAnswer: true,
};
const reply = (i: number) => ({
  id: `r${i}`,
  content: `Reply ${i}`,
  userId: "u2",
  authorType: "human",
  agentUserId: null,
  timestamp: at,
});

const listing: DocumentThreadsListingRow = {
  channelId: "c1",
  counts: { open: 2, resolved: 1 },
  threads: [
    {
      id: "m1",
      content: "Which price should we pick?",
      userId: "u1",
      authorType: "ai_agent",
      agentUserId: "agent-1",
      timestamp: at,
      anchor: {
        kind: "document",
        documentId: DOC,
        quote: "the price",
        offset: { start: 10, end: 19 },
        revision: 4,
      },
      resolvedAt: null,
      replyCount: 1,
      replies: [reply(1)],
      ask,
    },
    {
      id: "m2",
      content: "Typo here",
      userId: "u2",
      authorType: "human",
      agentUserId: null,
      timestamp: at.toISOString(),
      anchor: {
        kind: "document",
        documentId: DOC,
        blockRef: { kind: "heading", text: "Pricing", occurrence: 0 },
      },
      resolvedAt: null,
      replyCount: 0,
      replies: [],
    },
  ],
};
const names = new Map([["agent-1", "Claude"]]);

describe("documentThreadsAnswer", () => {
  it("keeps a thread's ask, gives a plain thread none, and keeps only the anchor's place", () => {
    const answer = documentThreadsAnswer(listing, "open", names);
    expect(answer.state).toBe("open");
    expect(answer.channelId).toBe("c1");
    expect(answer.counts).toEqual({ open: 2, resolved: 1 });
    const [asking, plain] = answer.threads;
    expect(asking).toEqual({
      id: "m1",
      authorId: "agent-1",
      authorName: "Claude",
      authorType: "ai_agent",
      timestamp: at.toISOString(),
      content: "Which price should we pick?",
      anchor: {
        kind: "document",
        quote: "the price",
        offset: { start: 10, end: 19 },
      },
      resolvedAt: null,
      replyCount: 1,
      replies: [
        {
          id: "r1",
          authorId: "u2",
          authorName: null,
          authorType: "human",
          timestamp: at.toISOString(),
          content: "Reply 1",
        },
      ],
      ask,
    });
    expect(plain).not.toHaveProperty("ask");
    expect(plain!.anchor).toEqual({
      kind: "document",
      blockRef: { kind: "heading", text: "Pricing", occurrence: 0 },
    });
    expect(plain!.authorId).toBe("u2");
    expect(plain!.authorName).toBeNull();
    // A frame resolves nothing: no resolve right, no document id, no revision.
    expect(JSON.stringify(answer)).not.toContain("canResolve");
    expect(JSON.stringify(answer)).not.toContain(DOC);
    expect(JSON.stringify(answer)).not.toContain("revision");
  });

  it("cuts the replies, never the reply count", () => {
    const many = Array.from(
      { length: DOCUMENT_THREADS_REPLIES_MAX + 5 },
      (_, i) => reply(i)
    );
    const answer = documentThreadsAnswer(
      {
        ...listing,
        threads: [
          { ...listing.threads[1]!, replyCount: many.length, replies: many },
        ],
      },
      "open"
    );
    expect(answer.threads[0]!.replies).toHaveLength(
      DOCUMENT_THREADS_REPLIES_MAX
    );
    expect(answer.threads[0]!.replies[0]!.id).toBe("r0");
    expect(answer.threads[0]!.replyCount).toBe(many.length);
  });

  it("drops a malformed ask and reads a resolved thread's time", () => {
    const answer = documentThreadsAnswer(
      {
        ...listing,
        threads: [
          {
            ...listing.threads[1]!,
            ask: { sessionId: "s1" },
            resolvedAt: at,
          },
        ],
      },
      "resolved"
    );
    expect(answer.state).toBe("resolved");
    expect(answer.threads[0]).not.toHaveProperty("ask");
    expect(answer.threads[0]!.resolvedAt).toBe(at.toISOString());
  });

  it("answers no threads as an empty list, not an error", () => {
    expect(
      documentThreadsAnswer(
        { channelId: null, counts: { open: 0, resolved: 0 }, threads: [] },
        "open"
      )
    ).toEqual({
      state: "open",
      channelId: null,
      counts: { open: 0, resolved: 0 },
      threads: [],
    });
  });

  it("names the agent who wrote, else the person, once each", () => {
    expect(documentThreadsAuthorIds(listing).sort()).toEqual(["agent-1", "u2"]);
  });
});

describe("the comments.threads read", () => {
  it("takes only a state (never a document), is unaffected by a project filter, Synap's own and never published", () => {
    expect(CELL_BRIDGE_READ_OPS["comments.threads"]).toEqual(["state"]);
    expect(
      pickBridgeParams("comments.threads", {
        state: "resolved",
        documentId: DOC,
      })
    ).toEqual({ state: "resolved" });
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["comments.threads"]).toBe(
      "unaffected"
    );
    expect(isCellBridgeSynapOnlyReadOp("comments.threads")).toBe(true);
    expect(CELL_BRIDGE_PUBLISHABLE_READ_OPS.has("comments.threads")).toBe(
      false
    );
  });
});

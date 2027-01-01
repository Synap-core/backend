/**
 * The banner's Comment, pure (`local-pack-comment-model.ts`):
 *  1. TARGET: a session only when the dev server's `/status` names one;
 *  2. ANCHOR: what `comments.create` receives carries the screen (what is
 *     shown, the route, the build seen, the viewport), and the contract's
 *     own schema accepts it;
 *  3. LIST: a failed read is `failed`, never `empty`; threads newest first,
 *     capped at 3; an agent's reply is the agent's even under its person's id.
 */
import { describe, expect, it } from "vitest";
import { SessionAnchorSchema } from "@synap-core/types/comment-anchor";
import {
  commentListView,
  commentTargetOf,
  objectCommentInput,
  pastedPicture,
  sessionCommentInput,
  storePicture,
  type CommentListFacts,
  type CommentTarget,
} from "./local-pack-comment-model";
import type { LocalPackConnection, LocalPackRead } from "./local-pack-model";

const SESSION = "ec135c9f-2a8a-4aa8-a821-7020407315a2";
const SHA = "a".repeat(64);
const DOC = "0b6c1f4e-7d2a-4c11-9e3b-5f8a2d6c4e10";

function read(session: { id: string } | null): LocalPackRead {
  return {
    status: {
      bundle: {
        slug: "synap-renderers",
        version: "0.4.2",
        setSha256: SHA,
        reactVersion: "19",
      },
      defaults: {},
      installed: [],
      requires: null,
      build: { state: "ok", version: "0.4.2", at: "", warnings: [] },
      session,
    },
    manifest: { setSha256: SHA, kitExports: [], modules: [] },
    unmet: [],
    builtAt: null,
  };
}

const drawing = (session: { id: string } | null): LocalPackConnection => ({
  state: "drawing",
  read: read(session),
});

describe("commentTargetOf: the session a comment goes to", () => {
  it("is the dev server's session, with the build seen", () => {
    expect(commentTargetOf(drawing({ id: SESSION }))).toEqual({
      sessionId: SESSION,
      build: { source: "local-pack", version: "0.4.2", setSha256: SHA },
    });
  });

  it("is null without a session, or before a read", () => {
    expect(commentTargetOf(drawing(null))).toBeNull();
    expect(commentTargetOf({ state: "connecting" })).toBeNull();
    expect(commentTargetOf({ state: "off" })).toBeNull();
  });
});

describe("sessionCommentInput: the sent anchor carries the screen", () => {
  const target: CommentTarget = {
    sessionId: SESSION,
    build: { source: "local-pack", version: "0.4.2", setSha256: SHA },
  };

  it("stamps the object shown, the route, the build and the viewport", () => {
    const input = sessionCommentInput(
      target,
      {
        pathname: `/open/document/${DOC}`,
        search: "?at=3",
        width: 1440.4,
        height: 900,
      },
      "  The title wraps badly.  ",
      "req-1"
    );
    expect(input).toEqual({
      anchor: {
        kind: "session",
        sessionId: SESSION,
        screen: {
          shown: { kind: "document", id: DOC },
          route: `/open/document/${DOC}?at=3`,
          build: { source: "local-pack", version: "0.4.2", setSha256: SHA },
          viewport: { w: 1440, h: 900 },
        },
      },
      content: "The title wraps badly.",
      clientRequestId: "req-1",
    });
    expect(SessionAnchorSchema.safeParse(input!.anchor).success).toBe(true);
  });

  it("names a console page as the page", () => {
    const input = sessionCommentInput(
      target,
      { pathname: "/display/renderers", search: "", width: 390, height: 844 },
      "Too dense on a phone.",
      "req-2"
    );
    expect(input?.anchor.screen.shown).toEqual({ kind: "page" });
    expect(input?.anchor.screen.route).toBe("/display/renderers");
    expect(input?.anchor.screen.viewport).toEqual({ w: 390, h: 844 });
  });

  it("keeps the path when the query would not read back", () => {
    const input = sessionCommentInput(
      target,
      { pathname: "/home", search: "?q=it's", width: 800, height: 600 },
      "x",
      "req-3"
    );
    expect(input?.anchor.screen.route).toBe("/home");
  });

  it("sends nothing for an empty comment", () => {
    expect(
      sessionCommentInput(
        target,
        { pathname: "/", search: "", width: 1, height: 1 },
        "   ",
        "req-4"
      )
    ).toBeNull();
  });
});

describe("commentListView: what the popover draws", () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 26, 10, m));
  const thread = (
    id: string,
    m: number,
    replies: CommentListFacts["threads"][number]["replies"] = []
  ) => ({
    id,
    content: `comment ${id}`,
    userId: "me",
    authorType: "human",
    agentUserId: null,
    timestamp: at(m),
    replies,
  });

  it("a failed read is failed, never empty", () => {
    expect(commentListView({ isError: true, data: undefined }, "me")).toEqual({
      state: "failed",
    });
  });

  it("loading, then empty when the session has no screen comment", () => {
    expect(commentListView({ isError: false, data: undefined }, "me")).toEqual({
      state: "loading",
    });
    expect(
      commentListView(
        { isError: false, data: { counts: { open: 0 }, threads: [] } },
        "me"
      )
    ).toEqual({ state: "empty" });
  });

  it("newest first, capped at 3, with every open thread counted", () => {
    const view = commentListView(
      {
        isError: false,
        data: {
          counts: { open: 4 },
          threads: [
            thread("a", 1),
            thread("b", 2),
            thread("c", 3),
            thread("d", 4),
          ],
        },
      },
      "me"
    );
    expect(view.state).toBe("threads");
    if (view.state !== "threads") return;
    expect(view.threads.map((t) => t.id)).toEqual(["d", "c", "b"]);
    expect(view.total).toBe(4);
    expect(view.stale).toBe(false);
  });

  it("an agent's reply is the agent's, even filed under its person's id", () => {
    const view = commentListView(
      {
        isError: false,
        data: {
          counts: { open: 1 },
          threads: [
            thread("a", 1, [
              {
                id: "r1",
                content: "Fixed, look again.",
                userId: "me",
                authorType: "human",
                agentUserId: "agent-1",
                timestamp: at(2),
              },
            ]),
          ],
        },
      },
      "me"
    );
    if (view.state !== "threads") throw new Error(view.state);
    expect(view.threads[0]!.author).toBe("you");
    expect(view.threads[0]!.replies[0]!.author).toBe("agent");
  });
});

describe("a picture on the comment", () => {
  const target: CommentTarget = {
    sessionId: SESSION,
    build: { source: "local-pack" },
  };
  const screen = { pathname: "/projects", search: "", width: 390, height: 844 };

  it("is named by the anchor, and only when there is one", () => {
    const sent = (screenshot?: string) =>
      sessionCommentInput(target, { ...screen, screenshot }, "Look", "r1")
        ?.anchor.screen;
    expect(sent(DOC)?.screenshot).toBe(DOC);
    expect(sent()).not.toHaveProperty("screenshot");
  });

  it("is read back on its thread; a thread without one has none", () => {
    const thread = (id: string, screenshot?: string) => ({
      id,
      content: "Look",
      userId: "me",
      authorType: "human",
      agentUserId: null,
      timestamp: "2026-12-30T20:00:00.000Z",
      anchor: sessionCommentInput(target, { ...screen, screenshot }, "x", "r")
        ?.anchor,
      replies: [],
    });
    const view = commentListView(
      {
        isError: false,
        data: { counts: { open: 2 }, threads: [thread("a", DOC), thread("b")] },
      },
      "me"
    );
    expect(
      view.state === "threads" && view.threads.map((t) => t.picture)
    ).toEqual([DOC, null]);
  });

  it("pasted: an image is taken, words stay words", () => {
    const png = new File(["x"], "image.png", { type: "image/png" });
    const clip = (files: File[], text = "") =>
      ({
        files: files as unknown as FileList,
        getData: () => text,
      }) as Pick<DataTransfer, "files" | "getData">;
    expect(pastedPicture(clip([png]))).toBe(png);
    expect(pastedPicture(clip([png], "copied words"))).toBeNull();
    expect(
      pastedPicture(
        clip([new File(["x"], "a.pdf", { type: "application/pdf" })])
      )
    ).toBeNull();
  });

  it("stored: in the session's space, and every refusal is said", async () => {
    const uploads: string[] = [];
    const store = (workspaceId: string | null, status = 200) =>
      storePicture({
        readSession: async () => ({ workspaceId }),
        upload: async (ws) => {
          uploads.push(ws);
          return status === 200
            ? { ok: true, fileId: DOC }
            : { ok: false, status };
        },
      });
    expect(await store("ws-1")).toEqual({ ok: true, fileId: DOC });
    expect(await store("ws-1", 413)).toMatchObject({
      ok: false,
      words: { key: "attach.refused.size" },
    });
    expect(await store(null)).toEqual({
      ok: false,
      words: { key: "attach.noSpace" },
    });
    expect(uploads).toEqual(["ws-1", "ws-1"]);
  });
});

describe("a comment on a view or a page itself", () => {
  const view = { object: { type: "view", id: DOC } } as const;
  const page = { object: { type: "document", id: DOC } } as const;

  it("names the thing, with its picture, and nothing when there are no words", () => {
    expect(objectCommentInput(view, SESSION, " Cut off ", "r1")).toEqual({
      anchor: { kind: "view", viewId: DOC, screenshot: SESSION },
      content: "Cut off",
      clientRequestId: "r1",
    });
    expect(
      objectCommentInput(page, undefined, "Cut off", "r1")?.anchor
    ).toEqual({ kind: "document", documentId: DOC });
    expect(objectCommentInput(view, SESSION, "  ", "r1")).toBeNull();
  });

  it("every thread is drawn, each with its picture: no other page holds the rest", () => {
    const threads = [view, page, view, page].map((target, i) => ({
      id: `t${i}`,
      content: "Look",
      userId: "me",
      authorType: "human",
      agentUserId: null,
      timestamp: `2026-12-30T20:0${i}:00.000Z`,
      anchor: objectCommentInput(target, SESSION, "x", "r")?.anchor,
      replies: [],
    }));
    const drawn = commentListView(
      { isError: false, data: { counts: { open: 4 }, threads } },
      "me",
      Infinity
    );
    expect(
      drawn.state === "threads" && drawn.threads.map((t) => t.picture)
    ).toEqual([SESSION, SESSION, SESSION, SESSION]);
  });
});

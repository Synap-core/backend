import { describe, expect, it } from "vitest";
import {
  isPodRoute,
  readCommentAnchor,
  ScreenLocatorSchema,
  sessionCommentWake,
} from "./index.js";

const SESSION = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const screen = {
  shown: { kind: "page" },
  route: "/display/board?pack=local#top",
  build: { source: "local-pack", setSha256: "a".repeat(64) },
  viewport: { w: 1440, h: 900 },
} as const;

describe("isPodRoute: a path on the pod's own origin, nothing else", () => {
  it.each([
    "/",
    "/display/board",
    "/display/board?pack=local&slot=3",
    "/open/session/abc#surface",
    "/a%20b",
  ])("accepts %s", (route) => expect(isPodRoute(route)).toBe(true));

  it.each([
    "",
    "display/board",
    "//evil.test/x",
    "/x//y",
    "https://evil.test/",
    "javascript:alert(1)",
    "/a'b",
    '/a"b',
    "/a<b>",
    "/a\\b",
    "/a b",
    "/a\nb",
    "/a/../b",
    "/é",
  ])("refuses %j", (route) => expect(isPodRoute(route)).toBe(false));
});

describe("ScreenLocatorSchema", () => {
  it("takes a local-pack or a preview build, strictly", () => {
    expect(ScreenLocatorSchema.safeParse(screen).success).toBe(true);
    expect(
      ScreenLocatorSchema.safeParse({
        ...screen,
        shown: { kind: "entity", id: SESSION },
        build: { source: "preview", tag: "slot-3", sha: "abc1234" },
        selection: { text: "Keep" },
      }).success
    ).toBe(true);
    for (const build of [
      { source: "local-pack", setSha256: "XYZ" },
      { source: "preview" },
      { source: "preview", tag: "slot-3", setSha256: "a".repeat(64) },
      { source: "prod" },
    ]) {
      expect(ScreenLocatorSchema.safeParse({ ...screen, build }).success).toBe(
        false
      );
    }
    expect(
      ScreenLocatorSchema.safeParse({ ...screen, screenshot: SESSION }).success
    ).toBe(true);
    expect(
      ScreenLocatorSchema.safeParse({ ...screen, screenshot: "crop.png" })
        .success
    ).toBe(false);
  });
});

describe("readCommentAnchor", () => {
  it("classifies a session anchor, and returns null for anything else", () => {
    expect(
      readCommentAnchor({ kind: "session", sessionId: SESSION, screen })
    ).toEqual({
      kind: "session",
      anchor: { kind: "session", sessionId: SESSION, screen },
    });
    for (const raw of [
      undefined,
      null,
      "session",
      42,
      [],
      {},
      { kind: "board", boardId: SESSION },
      { kind: "view", viewId: "roadmap" },
      { kind: "view", viewId: SESSION, screenshot: "crop.png" },
      { kind: "session", sessionId: SESSION },
      { kind: "session", sessionId: SESSION, screen, extra: true },
    ]) {
      expect(readCommentAnchor(raw)).toBeNull();
    }
  });
});

describe("a comment on a saved view or a document", () => {
  it("reads a view, and a picture on either", () => {
    const view = { kind: "view", viewId: SESSION, screenshot: SESSION };
    const page = { kind: "document", documentId: SESSION, screenshot: SESSION };
    expect(readCommentAnchor(view)).toEqual({ kind: "view", anchor: view });
    expect(readCommentAnchor(page)).toEqual({ kind: "document", anchor: page });
  });
});

describe("sessionCommentWake", () => {
  it("names the thread and how to reply in it, on both doors", () => {
    const wake = sessionCommentWake({
      threadId: SESSION,
      reply: true,
      screen: ScreenLocatorSchema.parse(screen),
    });
    expect(wake.replyWith.mcp.arguments.comment.replyTo).toBe(SESSION);
    expect(wake.replyWith.hub).toEqual({
      method: "POST",
      path: "/api/hub/comments",
      body: { parentId: SESSION },
    });
    expect(wake.reply).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  homeOrigin,
  previewCommentHref,
  readArrivingComment,
  readPreviewBuild,
} from "./preview-comment-model";

const SESSION = "50347346-cb05-41bb-89e3-5332bdb1954c";
const SHA = "ba7b53169f3c7dd93795fc32a32a4c684dca0e17";
const RAW = `pr-3269-ba7b531 ${SHA} ${SESSION}`;
const HOME = "https://admin.example.com";
const screen = {
  pathname: "/open/view/7c527ec6-50b4-44e8-8dc8-1aee0238af35",
  search: "?a=1&b=2",
  width: 390,
  height: 844,
};

describe("readPreviewBuild", () => {
  it("reads the image's own words", () => {
    expect(readPreviewBuild(RAW)).toEqual({
      sessionId: SESSION,
      build: { source: "preview", tag: "pr-3269-ba7b531", sha: SHA },
    });
  });

  it("a release, or a PR that names no session, is no preview to comment on", () => {
    for (const raw of [undefined, "", `pr-3269-ba7b531 ${SHA}`, `${RAW} x`]) {
      expect(readPreviewBuild(raw)).toBeNull();
    }
    expect(readPreviewBuild(`pr-3269-ba7b531 ${SHA} not-a-uuid`)).toBeNull();
  });
});

describe("homeOrigin", () => {
  it("keeps the https origin, whatever page was pasted", () => {
    expect(homeOrigin(" admin.example.com ")).toBe(HOME);
    expect(homeOrigin("https://admin.example.com/home?x=1")).toBe(HOME);
  });

  it("refuses what is not an https site", () => {
    for (const typed of [
      "",
      "admin",
      "http://admin.example.com",
      "javascript://admin.example.com/%0aalert(1)",
      "https://a:b@admin.example.com",
    ]) {
      expect(homeOrigin(typed)).toBeNull();
    }
  });
});

describe("the link, written and read back", () => {
  const preview = readPreviewBuild(RAW)!;
  const url = new URL(previewCommentHref(HOME, preview, screen));

  it("opens the work session on the person's pod with the screen seen", () => {
    expect(url.origin).toBe(HOME);
    expect(readArrivingComment(url.pathname, url.search)).toEqual({
      target: preview,
      screen,
    });
  });

  it("is ignored on any other page, or once anything in it is not the contract's", () => {
    expect(readArrivingComment("/home", url.search)).toBeNull();
    expect(readArrivingComment(url.pathname, "")).toBeNull();
    expect(readArrivingComment(url.pathname, "?comment=%7B")).toBeNull();
    expect(readArrivingComment(url.pathname, "?comment=null")).toBeNull();
    const base = JSON.parse(url.searchParams.get("comment")!);
    const read = (change: object) =>
      readArrivingComment(
        url.pathname,
        `?comment=${encodeURIComponent(JSON.stringify({ ...base, ...change }))}`
      );
    expect(read({})).not.toBeNull();
    expect(read({ pathname: "//evil.example/x" })).toBeNull();
    expect(read({ pathname: "https://evil.example" })).toBeNull();
    expect(read({ tag: "latest" })).toBeNull();
    expect(read({ width: "390" })).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import { externalTargetFor, linkDoorFor } from "./external-target.js";

describe("externalTargetFor", () => {
  it("google calendar: passes the stored htmlLink through", () => {
    const htmlLink = "https://www.google.com/calendar/event?eid=abc123";
    expect(externalTargetFor("google", htmlLink)).toEqual({ webUrl: htmlLink });
    expect(
      externalTargetFor(
        "google",
        "https://calendar.google.com/calendar/r/eventedit/abc"
      )
    ).toEqual({
      webUrl: "https://calendar.google.com/calendar/r/eventedit/abc",
    });
  });

  it("the target is exactly { webUrl } — one https path, nothing else", () => {
    const t = externalTargetFor(
      "google",
      "https://www.google.com/calendar/event?eid=1"
    );
    expect(t).not.toBeNull();
    expect(Object.keys(t!)).toEqual(["webUrl"]);
  });

  it("gmail and notion: no mapper stores their urls, so none is accepted", () => {
    expect(
      externalTargetFor(
        "google",
        "https://mail.google.com/mail/#all/18c2f0a1b2c3d4e5"
      )
    ).toBeNull();
    expect(
      externalTargetFor(
        "notion",
        "https://www.notion.so/My-page-0123456789abcdef"
      )
    ).toBeNull();
  });

  it("provider matching is case/whitespace tolerant", () => {
    expect(
      externalTargetFor(
        " Google ",
        "https://www.google.com/calendar/event?eid=1"
      )
    ).not.toBeNull();
  });

  describe("returns null — never guesses", () => {
    it("no stored url", () => {
      expect(externalTargetFor("google", undefined)).toBeNull();
      expect(externalTargetFor("google", null)).toBeNull();
      expect(externalTargetFor("google", "  ")).toBeNull();
    });

    it("unknown provider", () => {
      expect(
        externalTargetFor(
          "discord",
          "https://www.google.com/calendar/event?eid=1"
        )
      ).toBeNull();
    });

    it("non-https schemes", () => {
      for (const url of [
        "http://www.google.com/calendar/event?eid=1",
        "javascript:alert(1)",
        "file:///etc/passwd",
        "data:text/html,<script>1</script>",
        "googlegmail:///co?to=a",
      ]) {
        expect(externalTargetFor("google", url)).toBeNull();
      }
    });

    it("an off-provider host (a stored url cannot become a phishing link)", () => {
      for (const url of [
        "https://evil.example/calendar/event?eid=1",
        "https://calendar.google.com.evil.example/",
        "https://www.google.com/search?q=x", // www.google.com only under /calendar/
        "https://www.notion.so/page",
      ]) {
        expect(externalTargetFor("google", url)).toBeNull();
      }
    });

    it("an unparseable url", () => {
      expect(externalTargetFor("google", "not a url")).toBeNull();
    });
  });
});

describe("linkDoorFor — what a person may click", () => {
  const track = "https://open.spotify.com/track/1";

  it("opens a known provider on its own hosts, naming none", () => {
    expect(linkDoorFor("spotify", track)).toEqual({
      url: track,
      host: "open.spotify.com",
      provider: "spotify",
      pinned: true,
    });
    expect(externalTargetFor("spotify", track)).toEqual({ webUrl: track });
  });

  it("gives a known provider no door off its hosts", () => {
    for (const url of [
      "https://open.spotify.com.evil.example/track/1",
      "https://evil.example/track/1",
      "http://open.spotify.com/track/1",
    ]) {
      expect(linkDoorFor("spotify", url)).toBeNull();
      expect(linkDoorFor(" Spotify ", url)).toBeNull();
    }
  });

  it("opens a tool it does not know as stored, never without a click", () => {
    for (const url of [
      "https://app.acme.example/things/7",
      "http://devbox:3006/things/7",
    ]) {
      expect(linkDoorFor("acme", url)).toEqual({
        url,
        host: new URL(url).host,
        provider: "acme",
        pinned: false,
      });
      expect(externalTargetFor("acme", url)).toBeNull();
    }
    for (const bad of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "https://open.spotify.com@evil.example/",
      "",
      null,
    ]) {
      expect(linkDoorFor("acme", bad)).toBeNull();
    }
  });

  it("answers for an address with no service", () => {
    expect(linkDoorFor(null, "https://a.example/x")).toEqual({
      url: "https://a.example/x",
      host: "a.example",
      provider: null,
      pinned: false,
    });
  });

  it("is not fooled by a provider named like an object member", () => {
    expect(linkDoorFor("constructor", "https://a.example/")?.pinned).toBe(
      false
    );
  });
});

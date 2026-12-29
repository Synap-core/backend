/**
 * Where an app may send the person back after they connect a tool: an https
 * address whose ORIGIN is the origin of one of the app's registered redirect
 * URIs, nothing else. Pure; the registered list is read by
 * `registeredRedirectUrisOf` (proven below against a stubbed app row).
 */
import { describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  app: null as null | Record<string, unknown>,
  client: null as null | { redirectUris: string[] },
}));

vi.mock("../routers/oauth/app-client.js", () => ({
  loadPersonTokenApp: vi.fn(async () => h.app),
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (h.client ? [h.client] : []) }),
        }),
      }),
    },
  })
);

import {
  allowedAppReturn,
  appReturnFor,
  registeredRedirectUrisOf,
} from "./app-return.js";

const REGISTERED = [
  "https://menteo.example/auth/callback",
  "https://menteo.example/other",
  "https://app.second.example/cb",
];

describe("allowedAppReturn: the app's own address", () => {
  it.each([
    "https://menteo.example/",
    "https://menteo.example/settings/tools?done=1#top",
    "https://menteo.example",
    "https://MENTEO.example/Path",
    "https://menteo.example:443/x",
    "https://app.second.example/anywhere",
    "https://menteo.example/%2F%2Fevil.example",
  ])("follows %s", (raw) => {
    expect(allowedAppReturn(raw, REGISTERED)).toBe(new URL(raw).href);
  });
});

describe("allowedAppReturn: never an open redirect", () => {
  it.each([
    ["another origin", "https://evil.example/"],
    ["a look-alike host", "https://menteo.example.evil.example/"],
    ["a look-alike prefix", "https://menteo.example.evil.example"],
    ["a look-alike suffix", "https://evilmenteo.example/"],
    ["a sibling subdomain", "https://x.menteo.example/"],
    ["another port", "https://menteo.example:8443/"],
    ["http", "http://menteo.example/"],
    ["javascript:", "javascript:alert(1)"],
    [
      "javascript: dressed as the host",
      "javascript://menteo.example/%0aalert(1)",
    ],
    ["data:", "data:text/html,<script>alert(1)</script>"],
    ["a protocol-relative address", "//menteo.example/"],
    ["a protocol-relative other host", "//evil.example/"],
    ["a path", "/sources"],
    ["userinfo naming the other host", "https://menteo.example@evil.example/"],
    ["userinfo naming the app", "https://evil.example@menteo.example/"],
    ["password userinfo", "https://user:pw@menteo.example/"],
    ["an encoded userinfo", "https://menteo.example%40evil.example/"],
    ["an encoded slash in the host", "https://menteo.example%2F@evil.example/"],
    ["an encoded scheme", "https%3A%2F%2Fmenteo.example%2F"],
    ["a backslash", "https://menteo.example\\@evil.example/"],
    ["a backslash path", "https:\\\\evil.example"],
    ["a tab inside", "https://menteo.exa\tmple/"],
    ["a newline", "https://menteo.example/\nhttps://evil.example"],
    ["a null byte", "https://menteo.example\u0000.evil.example/"],
    ["a space", "https://menteo.example /"],
    ["extra slashes before another host", "https:///evil.example"],
    ["no scheme", "menteo.example/"],
    ["an unparseable address", "https://"],
    ["an empty string", ""],
  ])("refuses %s", (_why, raw) => {
    expect(allowedAppReturn(raw, REGISTERED)).toBeNull();
  });

  it("refuses an over-long address", () => {
    expect(
      allowedAppReturn(`https://menteo.example/${"a".repeat(2001)}`, REGISTERED)
    ).toBeNull();
  });

  it("refuses everything when the app registered nothing", () => {
    expect(allowedAppReturn("https://menteo.example/", [])).toBeNull();
  });

  it("an http or malformed registered URI never widens the list", () => {
    expect(
      allowedAppReturn("https://menteo.example/", [
        "http://menteo.example/cb",
        "not a url",
        "javascript:alert(1)",
      ])
    ).toBeNull();
  });

  it("refuses null and undefined", () => {
    expect(allowedAppReturn(null, REGISTERED)).toBeNull();
    expect(allowedAppReturn(undefined, REGISTERED)).toBeNull();
  });
});

describe("the app's registered redirect URIs", () => {
  it("a Synap-registered app: its own list", async () => {
    h.app = { mode: "specific", redirectUris: ["https://a.example/cb"] };
    expect(await registeredRedirectUrisOf("app_1")).toEqual([
      "https://a.example/cb",
    ]);
    expect(await appReturnFor("app_1", "https://a.example/x")).toBe(
      "https://a.example/x"
    );
    expect(await appReturnFor("app_1", "https://b.example/x")).toBeNull();
  });

  it("a pod app connection: the client metadata document's list", async () => {
    h.app = { mode: "oauth", oauthClientId: "https://menteo.example/c.json" };
    h.client = { redirectUris: ["https://menteo.example/cb"] };
    expect(await appReturnFor("app_2", "https://menteo.example/done")).toBe(
      "https://menteo.example/done"
    );
    expect(await appReturnFor("app_2", "https://evil.example/")).toBeNull();
  });

  it("an app that is unknown, revoked or whose document no longer holds: nothing", async () => {
    h.app = null;
    expect(await registeredRedirectUrisOf("app_3")).toEqual([]);
    expect(await appReturnFor("app_3", "https://menteo.example/")).toBeNull();
  });

  it("a connection with no client row: nothing", async () => {
    h.app = { mode: "oauth", oauthClientId: "x" };
    h.client = null;
    expect(await registeredRedirectUrisOf("app_4")).toEqual([]);
  });
});

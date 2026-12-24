/**
 * What a browser is told about the console: who may frame a page (the proxy's
 * real response) and, on every response, `nosniff` plus HSTS over https
 * (`next.config.ts` `headers()`, matched by Next's own matcher).
 *
 * Does not cover: a running server, or what a proxy in front adds or removes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import nextConfig from "../next.config";
import { proxy } from "../proxy";
import {
  FRAME_ANCESTORS_ENV,
  FRAME_CSP_ENV,
  frameAncestorsRule,
} from "./frame-csp";

const CSP = "content-security-policy";
const HUB = "frame-ancestors 'self' https://hub.synap.live";
const ORIGIN = "https://admin.pod.test";

describe("who may frame a page", () => {
  beforeEach(() => {
    // An unreachable pod: a gated page answers 503 through the same door.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    vi.stubEnv(FRAME_CSP_ENV, "");
    vi.stubEnv(FRAME_ANCESTORS_ENV, "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const csp = async (path: string) =>
    (await proxy(new NextRequest(new URL(path, ORIGIN)))).headers.get(CSP);

  const PAGES = ["/home", "/open/abc", "/open/proposal/abc", "/login", "/d/t"];

  it("is the console and the Hub, on every kind of page", async () => {
    for (const path of PAGES) {
      expect(await csp(path), path).toBe(`frame-src 'none'; ${HUB}`);
    }
  });

  it("is nobody on the confirm sheet, whatever the settings say", async () => {
    vi.stubEnv(FRAME_ANCESTORS_ENV, "https://other.example");
    for (const mode of ["", "off"]) {
      vi.stubEnv(FRAME_CSP_ENV, mode);
      expect(await csp("/proposal/abc?sheet=1")).toContain(
        "frame-ancestors 'none'"
      );
      expect(await csp("/proposal/abc?sheet=1")).not.toContain("example");
    }
  });

  it("follows the setting, which replaces the Hub and keeps 'self'", async () => {
    vi.stubEnv(
      FRAME_ANCESTORS_ENV,
      "http://localhost:3020 https://hub.preview.example/"
    );
    for (const path of PAGES) {
      expect(await csp(path), path).toBe(
        "frame-src 'none'; frame-ancestors 'self' http://localhost:3020 https://hub.preview.example"
      );
    }
  });

  it("stays when the frame-source switch is off", async () => {
    vi.stubEnv(FRAME_CSP_ENV, "off");
    for (const path of PAGES) {
      expect(await csp(path), path).toBe(HUB);
    }
  });
});

describe("frameAncestorsRule", () => {
  it("'self' alone closes the console to other origins", () => {
    expect(frameAncestorsRule("'self'")).toBe("frame-ancestors 'self'");
  });

  it("drops what is not one origin, and keeps the default when none is left", () => {
    for (const raw of ["", "  ", "*", "hub.synap.live", "https://a.test;x"]) {
      expect(frameAncestorsRule(raw), raw).toBe(HUB);
    }
    expect(frameAncestorsRule("https://a.test/path https://b.test:8443")).toBe(
      "frame-ancestors 'self' https://b.test:8443"
    );
  });

  it("is a key deploy/.env accepts and compose passes on", () => {
    const deploy = (name: string) =>
      readFileSync(join(__dirname, "../../../deploy", name), "utf8");
    expect(deploy("env.schema")).toMatch(
      new RegExp(`^${FRAME_ANCESTORS_ENV}\\s`, "m")
    );
    expect(deploy("docker-compose.yml")).toContain(
      `${FRAME_ANCESTORS_ENV}: \${${FRAME_ANCESTORS_ENV}:-}`
    );
  });
});

describe("next.config headers()", () => {
  const PATHS = ["/home", "/_next/static/chunks/a.js", "/favicon.ico", "/"];

  const headers = async (path: string, proto: string) =>
    (
      await unstable_getResponseFromNextConfig({
        url: `${ORIGIN}${path}`,
        nextConfig,
        headers: { "x-forwarded-proto": proto },
      })
    ).headers;

  it("sends nosniff and the edge's HSTS on every https response", async () => {
    const caddy = readFileSync(
      join(__dirname, "../../../deploy/Caddyfile"),
      "utf8"
    );
    const hsts = caddy.match(/>Strict-Transport-Security "([^"]+)"/)?.[1];
    expect(hsts, "the edge's HSTS value").toBeDefined();
    for (const path of PATHS) {
      const sent = await headers(path, "https");
      expect(sent.get("x-content-type-options"), path).toBe("nosniff");
      expect(sent.get("strict-transport-security"), path).toBe(hsts);
    }
  });

  it("sends no HSTS over plain http", async () => {
    for (const path of PATHS) {
      const sent = await headers(path, "http");
      expect(sent.get("x-content-type-options"), path).toBe("nosniff");
      expect(sent.get("strict-transport-security"), path).toBeNull();
    }
  });
});

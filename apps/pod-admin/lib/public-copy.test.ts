/**
 * The public copy page's address and what the proxy does with it
 * (`lib/public-copy.ts`, `proxy.ts`, `app/d/[token]/page.tsx`):
 *   - exactly `/d/<one segment>` is public; `/device`, `/display`, `/d`,
 *     `/d/` and `/d/a/b` are not (a prefix rule, as the matcher's, would
 *     strip the gate from every page that starts with a d);
 *   - the proxy lets it through UNGATED (no sign-in redirect) with
 *     `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, no-store and
 *     the frame policy; its request carries the public-page mark and none of
 *     the identity headers a client could forge;
 *   - the page's metadata says noindex and no-referrer too, and its title is
 *     in the reader's language.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ acceptLanguage: "" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "accept-language": h.acceptLanguage }),
}));

import { proxy } from "../proxy";
import { FRAME_CSP_ENV, FRAME_CSP_POLICY } from "./frame-csp";
import {
  PUBLIC_COPY_RESPONSE_HEADERS,
  PUBLIC_PAGE_COPY,
  PUBLIC_PAGE_HEADER,
  isPublicCopyPath,
} from "./public-copy";
import { isBannedAdminPath, routeAccess } from "./route-policy";

afterEach(() => {
  delete process.env[FRAME_CSP_ENV];
  h.acceptLanguage = "";
});

describe("isPublicCopyPath: exactly /d/<one segment>", () => {
  it("is public", () => {
    for (const path of ["/d/tok", "/d/AbC_-123", "/d/a%2Fb"]) {
      expect(isPublicCopyPath(path), path).toBe(true);
      expect(routeAccess(path), path).toBe("public");
    }
  });

  it("nothing else is, least of all a page that starts with a d", () => {
    for (const path of [
      "/d",
      "/d/",
      "/d/a/b",
      "/device",
      "/display",
      "/data",
      "/dd/x",
    ]) {
      expect(isPublicCopyPath(path), path).toBe(false);
      expect(routeAccess(path), path).not.toBe("public");
    }
  });

  it("no admin page may live under /d/", () => {
    expect(isBannedAdminPath("/d/anything")).toBe(true);
    // `/display` is an admin page that starts with a d: still allowed.
    expect(isBannedAdminPath("/display")).toBe(false);
  });
});

const run = (path: string, headers?: Record<string, string>) =>
  proxy(
    new NextRequest(new URL(path, "https://admin.pod.test"), {
      headers,
    })
  );

describe("the proxy on /d/<token>", () => {
  it("passes ungated, with noindex, no-referrer, no-store and the frame policy", async () => {
    const res = await run("/d/tok-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    for (const [name, value] of Object.entries(PUBLIC_COPY_RESPONSE_HEADERS)) {
      expect(res.headers.get(name), name).toBe(value);
    }
    expect(res.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toBe(FRAME_CSP_POLICY);
  });

  it("marks the request for the public providers and drops forged identity", async () => {
    const res = await run("/d/tok-1", {
      "x-pod-admin-id": "forged",
      "x-pod-console-role": "admin",
    });
    expect(res.headers.get(`x-middleware-request-${PUBLIC_PAGE_HEADER}`)).toBe(
      PUBLIC_PAGE_COPY
    );
    const overridden = (
      res.headers.get("x-middleware-override-headers") ?? ""
    ).split(",");
    expect(overridden).toContain(PUBLIC_PAGE_HEADER);
    expect(overridden).not.toContain("x-pod-admin-id");
    expect(overridden).not.toContain("x-pod-console-role");
  });
});

describe("the page's metadata", () => {
  it("never indexed, never followed, never a referrer; the title in the reader's language", async () => {
    const { generateMetadata } = await import("../app/d/[token]/page");
    h.acceptLanguage = "fr-FR,fr;q=0.9,en;q=0.8";
    const fr = await generateMetadata();
    expect(fr.robots).toMatchObject({ index: false, follow: false });
    expect(fr.referrer).toBe("no-referrer");
    expect(fr.title).toBe("Copie partagée");
    h.acceptLanguage = "de-DE";
    expect((await generateMetadata()).title).toBe("Shared copy");
  });
});

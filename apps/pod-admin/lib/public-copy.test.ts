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
 *   - every `x-pod-*` header a client sent is dropped on the public page AND
 *     on the pages the proxy does not gate (a forged public-page mark on
 *     sign-in), derived from the prefix;
 *   - the page's metadata says noindex and no-referrer too, and its title is
 *     in the reader's language.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ acceptLanguage: "" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "accept-language": h.acceptLanguage }),
}));

import { proxy } from "../proxy";
import {
  FRAME_CSP_ENV,
  FRAME_CSP_POLICY,
  frameAncestorsRule,
} from "./frame-csp";
import {
  PUBLIC_COPY_RESPONSE_HEADERS,
  PUBLIC_PAGE_COPY,
  PUBLIC_PAGE_HEADER,
  READER_LOCALE_HEADER,
  isPublicCopyPath,
  publicCopyLocale,
  servedLang,
  speaksReaderLocale,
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
    expect(res.headers.get("content-security-policy")).toBe(
      `${FRAME_CSP_POLICY}; ${frameAncestorsRule(undefined)}`
    );
  });

  it("marks the request for the public providers and drops forged identity", async () => {
    const res = await run("/d/tok-1", {
      "x-pod-admin-id": "forged",
      "x-pod-admin-email": "forged@example.test",
      "x-pod-console-role": "admin",
      // A header the gate may set one day: dropped by its prefix, never by
      // a hand list.
      "x-pod-admin-scope": "everything",
      accept: "text/html",
    });
    expect(res.headers.get(`x-middleware-request-${PUBLIC_PAGE_HEADER}`)).toBe(
      PUBLIC_PAGE_COPY
    );
    const overridden = (
      res.headers.get("x-middleware-override-headers") ?? ""
    ).split(",");
    expect(overridden).toContain(PUBLIC_PAGE_HEADER);
    // The rest of the request is handed on (the scan sees real headers).
    expect(overridden).toContain("accept");
    expect(
      overridden.filter(
        (n) => n.startsWith("x-pod-") && n !== PUBLIC_PAGE_HEADER
      )
    ).toEqual([]);
  });

  it("a page the proxy does not gate (sign-in) never receives a forged public-page mark or identity", async () => {
    const res = await run("/login", {
      [PUBLIC_PAGE_HEADER]: PUBLIC_PAGE_COPY,
      "x-pod-admin-id": "forged",
      accept: "text/html",
    });
    const header = res.headers.get("x-middleware-override-headers");
    // The request is rewritten (a pass-through would hand the forged mark on).
    expect(header).not.toBeNull();
    const overridden = header!.split(",");
    expect(overridden).toContain("accept");
    // The one it carries is the proxy's own (the page's language).
    expect(overridden.filter((n) => n.startsWith("x-pod-"))).toEqual([
      READER_LOCALE_HEADER,
    ]);
  });
});

describe("publicCopyLocale: the reader's language from Accept-Language", () => {
  it("the first supported language, else English", () => {
    expect(publicCopyLocale("fr-FR,fr;q=0.9,en;q=0.8")).toBe("fr");
    expect(publicCopyLocale("de-DE, en;q=0.5")).toBe("en");
    expect(publicCopyLocale("de-DE")).toBe("en");
    expect(publicCopyLocale(null)).toBe("en");
    expect(publicCopyLocale("")).toBe("en");
  });
});

describe("<html lang> is the language the page is served in", () => {
  const FR = { "accept-language": "fr-FR,fr;q=0.9,en;q=0.8" };
  /** What the root layout answers for `path`, through the real proxy. */
  const lang = async (path: string, headers: Record<string, string>) => {
    const res = await run(path, headers);
    const mark = res.headers.get(
      `x-middleware-request-${READER_LOCALE_HEADER}`
    );
    return servedLang(
      new Headers({
        ...headers,
        ...(mark ? { [READER_LOCALE_HEADER]: mark } : {}),
      })
    );
  };

  it("sign-in and an invite: the reader's browser language", async () => {
    expect(await lang("/login", FR)).toBe("fr");
    expect(await lang("/invite/tok-1", FR)).toBe("fr");
    expect(await lang("/login", { "accept-language": "en-GB" })).toBe("en");
    // A language Synap does not ship: the page is English, and says so.
    expect(await lang("/invite/tok-1", { "accept-language": "ja" })).toBe("en");
  });

  it("a page written in English only says English, whatever the browser", async () => {
    expect(await lang("/recovery", FR)).toBe("en");
    expect(await lang("/setup", FR)).toBe("en");
  });

  it("every layout that speaks the reader's language is one the proxy marks", () => {
    const app = join(dirname(fileURLToPath(import.meta.url)), "../app");
    const layouts = (
      readdirSync(app, { recursive: true, encoding: "utf8" }) as string[]
    ).filter(
      (file) =>
        file.endsWith("layout.tsx") &&
        readFileSync(join(app, file), "utf8").includes("<ReaderLocaleScope")
    );
    expect(layouts.length).toBeGreaterThanOrEqual(3);
    for (const file of layouts) {
      const path = `/${dirname(file).replace(/\[[^\]]+\]/g, "x")}`;
      expect(speaksReaderLocale(path), path).toBe(true);
    }
    for (const path of ["/", "/home", "/login-history", "/invite", "/oauth"])
      expect(speaksReaderLocale(path), path).toBe(false);
  });
});

describe("the page's metadata", () => {
  // A cold import of a Next page under a loaded full-suite shard exceeds the 5s default.
  it("never indexed, never followed, never a referrer; the title in the reader's language", async () => {
    const { generateMetadata } = await import("../app/d/[token]/page");
    h.acceptLanguage = "fr-FR,fr;q=0.9,en;q=0.8";
    const fr = await generateMetadata();
    expect(fr.robots).toMatchObject({ index: false, follow: false });
    expect(fr.referrer).toBe("no-referrer");
    expect(fr.title).toBe("Copie partagée");
    h.acceptLanguage = "de-DE";
    expect((await generateMetadata()).title).toBe("Shared copy");
  }, 30_000);
});

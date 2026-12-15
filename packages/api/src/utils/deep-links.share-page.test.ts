/**
 * The page a stranger opens for a published copy (`sharePageUrl`). With no
 * showcase site set, the pod's OWN console serves it (pod admin's
 * `/d/<token>` page), but only where the console is KNOWN to exist and only
 * for a body its page draws (the link is handed out once: a link to a page
 * that says "can't be shown", or to the API's own address, is the one people
 * would send).
 *
 * The discriminating rows: a hosted pod (console by the platform's rule), a
 * self-hosted pod with no POD_ADMIN_URL (the installer's naming rule must NOT
 * be trusted), a configured console, a PUBLIC_URL with a path on a host that
 * names no console (a full URL once compared equal to an origin and handed
 * out the API), a non-text body (no console link; a showcase keeps its own),
 * a set showcase (wins), a malformed showcase (no page, never a fallback).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharePageBase, sharePageUrl } from "./deep-links.js";

const KEYS = [
  "SYNAP_SHARE_PAGE_URL",
  "PUBLIC_URL",
  "POD_ADMIN_URL",
  "POD_ADMIN_DOMAIN",
  "NODE_ENV",
];
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const TEXT = { podAdminDraws: true };
const NOT_TEXT = { podAdminDraws: false };

describe("sharePageUrl: where a published copy is read", () => {
  it("no showcase site: the pod's own console serves /d/<token> (hosted)", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    expect(sharePageBase(TEXT)).toBe("https://admin.alice.pod.synap.live");
    expect(sharePageUrl("tok_A-1", TEXT)).toBe(
      "https://admin.alice.pod.synap.live/d/tok_A-1"
    );
  });

  it("a body the console's page does not draw (a web page, a file, a whiteboard) gets no console link", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    expect(sharePageUrl("t", NOT_TEXT)).toBeUndefined();
    process.env.POD_ADMIN_URL = "https://console.acme.io";
    expect(sharePageUrl("t", NOT_TEXT)).toBeUndefined();
    // A showcase site draws every body: it keeps its link.
    process.env.SYNAP_SHARE_PAGE_URL = "https://share.example.com";
    expect(sharePageUrl("t", NOT_TEXT)).toBe("https://share.example.com/d/t");
  });

  it("self-hosted: only a CONFIGURED console, never one guessed from the pod's name", () => {
    // `pod.acme.io` names `pod-admin.acme.io` by the installer's rule, but an
    // older install or a custom domain may serve no console there.
    process.env.PUBLIC_URL = "https://pod.acme.io";
    expect(sharePageUrl("t", TEXT)).toBeUndefined();
    process.env.POD_ADMIN_URL = "https://console.acme.io";
    process.env.POD_ADMIN_DOMAIN = "console.acme.io";
    expect(sharePageUrl("t", TEXT)).toBe("https://console.acme.io/d/t");
  });

  it("a configured console is used as is, on a hosted pod too", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    process.env.POD_ADMIN_URL = "https://console.alice.example";
    expect(sharePageUrl("t", TEXT)).toBe("https://console.alice.example/d/t");
  });

  it("a PUBLIC_URL with a path, on a host that names no console: no page (never the API's own address)", () => {
    process.env.PUBLIC_URL = "https://acme.io/pod";
    expect(sharePageBase(TEXT)).toBeUndefined();
    process.env.PUBLIC_URL = "https://alice.pod.synap.live/api";
    expect(sharePageBase(TEXT)).toBe("https://admin.alice.pod.synap.live");
  });

  it("a configured console on the pod's own origin is the API, not a console: no page", () => {
    process.env.PUBLIC_URL = "https://pod.acme.io/";
    process.env.POD_ADMIN_URL = "https://pod.acme.io/";
    expect(sharePageBase(TEXT)).toBeUndefined();
  });

  it("a showcase site that is set still wins; a malformed one gives NO page, never a silent fallback", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    process.env.SYNAP_SHARE_PAGE_URL = "https://share.example.com/";
    expect(sharePageUrl("t", TEXT)).toBe("https://share.example.com/d/t");
    // Set but unusable: as before the console fallback existed, no link.
    process.env.SYNAP_SHARE_PAGE_URL = "ftp://share.example.com";
    expect(sharePageUrl("t", TEXT)).toBeUndefined();
    process.env.SYNAP_SHARE_PAGE_URL = "not a url";
    expect(sharePageUrl("t", TEXT)).toBeUndefined();
    // Blank is unset.
    process.env.SYNAP_SHARE_PAGE_URL = "  ";
    expect(sharePageUrl("t", TEXT)).toBe(
      "https://admin.alice.pod.synap.live/d/t"
    );
  });

  it("the token is encoded into the path", () => {
    process.env.PUBLIC_URL = "https://alice.pod.synap.live";
    expect(sharePageUrl("a/b c", TEXT)).toBe(
      "https://admin.alice.pod.synap.live/d/a%2Fb%20c"
    );
  });

  it("no page: no public URL, or a host that names no console (the API itself)", () => {
    expect(sharePageBase(TEXT)).toBeUndefined();
    expect(sharePageUrl("t", TEXT)).toBeUndefined();
    // `pod.synap.live` is a tenant zone: it names no console.
    process.env.PUBLIC_URL = "https://pod.synap.live";
    expect(sharePageUrl("t", TEXT)).toBeUndefined();
  });
});

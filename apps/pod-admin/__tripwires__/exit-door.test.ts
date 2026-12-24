import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNT_PAGES } from "../lib/open-in";
import { stripComments } from "../../../scripts/strip-comments.mjs";

/**
 * The exit-door invariants, enforced by scanning SOURCE.
 *
 * Every one of these was a live defect on 2026-09-05, and every one of them is
 * the kind that typechecks perfectly: a 404 href, a link to a deprecated app, a
 * `synap://` that silently does nothing. Only a source scan catches them.
 *
 * This walks the tree RECURSIVELY on purpose. A tripwire scoped to a
 * hand-written list of files stops covering the codebase the moment someone
 * adds a file, which is precisely when it was needed.
 */

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/**
 * Walk the WHOLE app and exclude, rather than listing roots to include.
 *
 * This was `SCAN_DIRS = ["app", "lib"]` — a hand-listed set, in the file whose
 * own docblock forbids hand-listed sets. The walk was recursive only *within*
 * those two roots, so a new top-level directory (`components/`, `hooks/`,
 * `server/`) would carry a raw `synap://` or a `/studio/` href with all guards
 * green. An exclude-list fails safe: a directory nobody thought about is
 * scanned, not skipped.
 */
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "__tripwires__",
  ".turbo",
  "coverage",
]);

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry)) continue;
      if (/\.test\.tsx?$/.test(entry)) continue;
      if (/\.d\.ts$/.test(entry)) continue;
      out.push(full);
    }
  };
  walk(APP_ROOT);
  return out;
}

/** Strip comments so an explanatory note about a banned pattern isn't a hit. */
function code(text: string): string {
  // The shared scanner: a `/*` inside a STRING LITERAL never opens a comment
  // (the naive regex form erased real violations up to the next `*` + `/`).
  return stripComments(text, "ts");
}

/** The desktop download, as a call site would hand-write it. */
const DOWNLOAD_SPELLING = /Get the desktop app|download\/browser/i;

const FILES = sourceFiles().map((path) => ({
  path: relative(APP_ROOT, path),
  body: code(readFileSync(path, "utf8")),
}));

describe("pod-admin exit door", () => {
  it("scans a non-trivial number of files (guards against a broken walker)", () => {
    // A tripwire that silently scans nothing is worse than no tripwire.
    expect(FILES.length).toBeGreaterThan(40);
  });

  it("never links to the deprecated fluid web app", () => {
    // hub.synap.live is live but 307s to a second login, and never read the
    // ?ws param four CTAs sent it. Retargeted to browser + landing.
    const hits = FILES.filter((f) =>
      /hub\.synap\.live|NEXT_PUBLIC_SYNAP_HUB_URL/.test(f.body)
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("never links to a /studio route this app does not serve", () => {
    // `/studio/settings/vault` and `/studio/settings/integrations` were
    // relative hrefs on pod-admin's own origin: hard 404s.
    // No leading-quote requirement: `${base}/studio/x` is the same defect.
    const hits = FILES.filter((f) => /\/studio(?:\/|["'`])/.test(f.body));
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("never links to /openclaw, which this app does not serve", () => {
    const hits = FILES.filter((f) => /["'`]\/openclaw/.test(f.body));
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("mints synap:// links only inside the one door", () => {
    // Pod admin hands nothing to another app (founder, 9 Dec 2026). The ONE
    // synap:// link left is the phone's pairing link on the invite's Done
    // screen (`pairLink`), minted in the one door. `open-params.ts` was in
    // this set until its `openInAppHref` was deleted — an allowlist entry that
    // exempted a second minter from the rule the guard exists to enforce is a
    // hole shaped like the defect.
    const allowed = new Set(["lib/open-in.ts"]);
    const hits = FILES.filter(
      (f) => /synap:\/\//.test(f.body) && !allowed.has(f.path)
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("has no permanently-disabled control standing in for a missing procedure", () => {
    // Five surfaces rendered `isDisabled` buttons whose tooltip named a tRPC
    // procedure nobody had written. Those are handoffs now.
    // `(?<![A-Za-z])`: a tooltip reads "Pending: apps.x"; a field such as
    // `isPending: mutation.isPending` is not one (use-agent-grants.ts tripped it).
    const hits = FILES.filter((f) =>
      /(?<![A-Za-z])Pending:\s*[a-zA-Z]+\./.test(f.body)
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("never spells the desktop download", () => {
    // Pod admin offers no download of the desktop app, beside a link or after
    // one (founder, 9 Dec 2026): no file writes "Get the desktop app" or
    // links /download/browser.
    const hits = FILES.filter((f) => DOWNLOAD_SPELLING.test(f.body));
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("uses the shared confirm modal, never the OS dialog", () => {
    // `confirm(...)` is the MORE idiomatic spelling than `window.confirm`, so
    // a guard that only knows the qualified form misses the likely regression.
    const hits = FILES.filter((f) =>
      /(?:window\.|globalThis\.)?\bconfirm\s*\(/.test(f.body)
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("never upper-cases a DOMAIN token by hand", () => {
    // `charAt(0).toUpperCase()` is how six incompatible humanizers happened.
    //
    // Matched on the RECEIVER rather than the call, because the call itself is
    // not always wrong: taking an initial from a person's email for an avatar
    // is legitimate and has nothing to do with vocabulary. What is never
    // legitimate is hand-casing a status / type / kind / action / state — the
    // values that also exist in the database, which is exactly the line the
    // vocabulary rule draws.
    //
    // Deliberately NOT an allowlist of exempt files: a file-scoped exemption
    // stops covering that file forever, including the next domain token
    // someone adds to it.
    // `\s*` around EVERY link in the chain. Prettier wraps this expression at
    // the ~80-col width this app uses, producing
    //     row.status\n  .charAt(0)\n  .toUpperCase()
    // which an unspaced pattern misses — the single most likely way the
    // removed defect comes back. `[0]` indexing is the other spelling.
    const hits = FILES.filter((f) =>
      /\b\w*(?:status|type|kind|action|state)\w*\s*(?:\.\s*charAt\s*\(\s*0\s*\)|\[\s*0\s*\])\s*\.\s*toUpperCase\s*\(\s*\)/i.test(
        f.body
      )
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });
});

/**
 * The guards, tested against the ways they were ACTUALLY defeated.
 *
 * A code review defeated the first version of every regex above with strings a
 * normal contributor would write — not adversarial ones. The worst was
 * Prettier's own wrap of `row.status.charAt(0).toUpperCase()` at this app's
 * column width, which the unspaced pattern sailed straight past: the guard
 * passed for the single most likely spelling of the defect it existed to stop.
 *
 * So the guards are now pinned against their own evasions. A future
 * "simplification" of one of these regexes fails here.
 */
/**
 * Every destination `openIn` can emit must EXIST on the landing site.
 *
 * This is the rule the whole plan came from: four CTAs pointed at a receiver
 * nobody had read, and one of them silently dropped the param it carried. A
 * link is only worth emitting if its far end is real — so the far end is
 * checked here rather than trusted.
 *
 * Skipped (not failed) when the landing repo is not checked out beside this
 * one, so the suite still runs in a backend-only clone.
 */
describe("landing destinations exist", () => {
  const LANDING = join(APP_ROOT, "../../../synap-landing/app");
  const present = existsSync(LANDING);

  const routes = [
    ...ACCOUNT_PAGES.map((page) => `account/${page}`),
    // The phone's install hatch (`MOBILE_FALLBACK`), the page Relay itself
    // links (`relay-app/src/lib/pair-hint.ts` `RELAY_DOWNLOAD_URL`).
    "download/relay",
    "guides/quickstart",
  ];

  // In CI the sibling checkout is REQUIRED. Skipping there would make the one
  // guard the whole plan came from — "never emit a link whose receiver you have
  // not read" — report green by not running, which is precisely the failure it
  // exists to prevent. Locally, a backend-only clone may legitimately skip.
  it("can actually see the landing repo (required in CI)", () => {
    if (process.env.CI) expect(present).toBe(true);
    else expect(typeof present).toBe("boolean");
  });

  it.skipIf(!present).each(routes)("synap.live/%s is a real route", (route) => {
    expect(existsSync(join(LANDING, route, "page.tsx"))).toBe(true);
  });
});

describe("the guards catch their own evasions", () => {
  const STUDIO = /\/studio(?:\/|["'`])/;
  const CONFIRM = /(?:window\.|globalThis\.)?\bconfirm\s*\(/;
  const CHAR_AT =
    /\b\w*(?:status|type|kind|action|state)\w*\s*(?:\.\s*charAt\s*\(\s*0\s*\)|\[\s*0\s*\])\s*\.\s*toUpperCase\s*\(\s*\)/i;

  it.each([
    [
      "Prettier's line wrap",
      "const l = row.status\n  .charAt(0)\n  .toUpperCase();",
    ],
    ["index-0 spelling", "const l = row.status[0].toUpperCase();"],
    ["extra whitespace", "row.kind . charAt( 0 ) . toUpperCase ( )"],
  ])("hand-cased domain token — %s", (_label, input) => {
    expect(CHAR_AT.test(input)).toBe(true);
  });

  it.each([
    ["bare confirm", 'if (!confirm("Revoke?")) return;'],
    ["globalThis", 'globalThis.confirm("x")'],
    ["window", 'window.confirm("x")'],
  ])("OS confirm dialog — %s", (_label, input) => {
    expect(CONFIRM.test(input)).toBe(true);
  });

  it.each([
    ["template literal", "const h = `${base}/studio/x`;"],
    ["no trailing slash", 'href="/studio"'],
  ])("dead /studio route — %s", (_label, input) => {
    expect(STUDIO.test(input)).toBe(true);
  });

  it.each([
    [
      "a hand-rolled anchor",
      '<a href="https://www.synap.live/download/browser">Get the desktop app</a>',
    ],
    ["the label alone", "<span>Get the desktop app</span>"],
    ["the URL alone", "const u = `${WEB}/download/browser`;"],
    ["another casing", '"get the Desktop App"'],
  ])("desktop download — %s", (_label, input) => {
    expect(DOWNLOAD_SPELLING.test(code(input))).toBe(true);
  });

  it("can still see the one door's synap:// link", () => {
    // Non-vacuity: the scan reads open-in.ts, where the pairing link IS
    // minted, so the "one minter" rule is looking at real text.
    const door = FILES.find((f) => f.path === "lib/open-in.ts");
    expect(door && /synap:\/\//.test(door.body)).toBe(true);
  });

  it("does not let a string literal containing /* blind the scanner", () => {
    // The naive stripper treats `/*` in a string as a comment opener and
    // erases everything to the next `*` + `/`, swallowing real violations.
    const sneaky =
      'const g = "/*"; const h = "https://hub.synap.live"; const e = "*' +
      '/";';
    expect(code(sneaky)).toContain("hub.synap.live");
  });
});

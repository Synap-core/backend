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
 *
 * A file of its own because CI has no landing checkout: this file is on
 * `scripts/test-ratchet-baseline.txt`, which excuses a whole file, so no other
 * rule may live beside it.
 */
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNT_PAGES } from "../lib/open-in";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

describe("landing destinations exist", () => {
  const LANDING = join(APP_ROOT, "../../../synap-landing/app");
  const present = existsSync(LANDING);

  const routes = [
    // `account/renderer` (the renderer's plans and licence) among them.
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

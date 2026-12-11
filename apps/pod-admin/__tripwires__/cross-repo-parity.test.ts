import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pairLink } from "../lib/open-in";

/**
 * The one cross-repo coupling `open-in.ts` still has: the phone's pairing
 * link on the invite's Done screen (`pairLink`), read by the mobile app.
 *
 * A `synap://` link whose receiver does not recognise it FAILS OPEN: nothing
 * happens and the tap looks like it worked. Pod admin mints no other
 * `synap://` link (founder, 9 Dec 2026: it hands nothing to the desktop app),
 * so the settings-section and object-link mirrors this file once held are
 * gone with the links they pinned.
 *
 * The target cannot be imported. pod-admin lives in the synap-backend pnpm
 * workspace (`apps/*`, `packages/*`, `marketplaces/*` — see
 * `synap-backend/pnpm-workspace.yaml`), so `workspace:*` cannot reach
 * `synap-app`. It is therefore read as SOURCE TEXT — the same constraint, and
 * the same house pattern, as `apps/api/src/open-kinds.lock.tripwire.test.ts`.
 */

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

/** `synap-backend/apps/pod-admin` → the monorepo root that holds all repos. */
const REPOS = join(APP_ROOT, "../../..");

describe("the pairing link matches deep-link-constants", () => {
  const CONSTANTS = join(
    REPOS,
    "synap-app/packages/headless/src/deep-link-constants/index.ts"
  );
  const present = existsSync(CONSTANTS);

  // Required in CI. A cross-repo guard that reports green by not running is
  // exactly the failure mode it exists to prevent. Locally, a backend-only
  // clone may legitimately skip.
  it("can actually see the synap-app checkout (required in CI)", () => {
    if (process.env.CI) expect(present).toBe(true);
    else expect(typeof present).toBe("boolean");
  });

  const src = present ? readFileSync(CONSTANTS, "utf8") : "";

  /** Read a `export const NAME = '<literal>';` out of the package. */
  const literal = (name: string): string =>
    new RegExp(`export const ${name}\\s*=\\s*["']([^"']+)["']`).exec(
      src
    )?.[1] ?? "";

  /**
   * The invite's phone door (`pairLink`) mirrors `buildPairLink`. Its
   * receiver is the mobile app's `parsePairLink` reader; a drift in the
   * version, the host or a param name would leave the done screen minting a
   * link the app refuses as "update the app" or ignores.
   */
  it.skipIf(!present)("pairLink matches buildPairLink", () => {
    expect(literal("PAIR_LINK_VERSION")).toBe("1");
    expect(literal("DeepLinkScheme")).toBe("synap");
    expect(src).toContain("Pair: 'pair',");
    expect(src).toContain("export const PAIR_HOST = DeepLinkPaths.Pair;");
    expect(src).toContain("export function buildPairLink(");
    for (const fragment of [
      "const params = new URLSearchParams({ v: PAIR_LINK_VERSION, pod: url.origin });",
      "if (email) params.set('email', email);",
      "return { ok: true, link: `${DeepLinkScheme}://${PAIR_HOST}?${params.toString()}` };",
      "if (isLoopbackHost(host)) return { ok: false, reason: 'loopback' };",
    ])
      expect(src).toContain(fragment);

    const mirror = (pod: string, email?: string) => {
      const params = new URLSearchParams({ v: "1", pod: new URL(pod).origin });
      if (email) params.set("email", email);
      return `synap://pair?${params.toString()}`;
    };
    // A path and an email with characters that must be encoded.
    expect(pairLink("https://lab.pod.synap.live/x", "a+b@example.com")).toBe(
      mirror("https://lab.pod.synap.live/x", "a+b@example.com")
    );
    expect(pairLink("https://lab.pod.synap.live")).toBe(
      mirror("https://lab.pod.synap.live")
    );
    // Refused where buildPairLink refuses (loopback, public http).
    expect(pairLink("http://localhost:4000")).toBeNull();
    expect(pairLink("http://lab.pod.synap.live")).toBeNull();
    expect(pairLink("not a url")).toBeNull();
  });
});

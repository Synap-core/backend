/**
 * One way forward from a "needs a sign-in at the pod" refusal: every pod admin
 * file that reads `STEP_UP_REQUIRED` or `reauth_required` renders
 * `WayForward` (`app/_lib/presence/way-forward.tsx`), or is in the short
 * allowlist below with its reason.
 *
 * The bug (founder, 28 Dec 2026): signed in with Synap Cloud, "Add an
 * authenticator app" said "Sign in again", and signing in again changed
 * nothing, for ever: the door wants a credential presented AT the pod, which
 * a Synap Cloud sign-in never is. A person with no pod credential needs "Add a
 * passkey", not a sign-in. `WayForward` chooses from what the person holds.
 *
 * Scanned: every non-test source file; a comment line is skipped. Not seen:
 * a refusal code assembled from pieces.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".turbo", "coverage"]);
const READS_REFUSAL = /STEP_UP_REQUIRED|reauth_required/;
const RENDERS = /from\s+"[^"]*presence\/way-forward"/;
const COMMENT_LINE = /^\s*(\*|\/\/|\/\*)/;

/** Doors that accept ANY recent sign-in (Synap Cloud counts): "Sign in again" is true. */
const ANY_RECENT_SIGN_IN = "any recent sign-in works, Synap Cloud included";

const ALLOWED: Record<string, string> = {
  "app/(admin)/backups/settings/page.tsx": ANY_RECENT_SIGN_IN,
  "app/proposal/[id]/SetupHandOver.tsx": ANY_RECENT_SIGN_IN,
  "app/_lib/object/share/public-section-model.ts":
    "only a Synap app is refused, never a browser, however its person signed in: Share says to open Synap in a browser, where the link is shown (`share.public.link.elsewhere`)",
  "app/recovery/presence/presence-recovery-model.ts":
    "pure reader of the refusal; PresenceRecoveryView renders WayForward",
};

function sourceFiles(dir: string = APP_ROOT): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name))
        out.push(...sourceFiles(join(dir, entry.name)));
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

/** Does this file read the refusal in code, without rendering `WayForward`? */
export function leavesPersonStuck(source: string): boolean {
  const reads = source
    .split("\n")
    .some((line) => !COMMENT_LINE.test(line) && READS_REFUSAL.test(line));
  return reads && !RENDERS.test(source);
}

describe("one way forward from a pod sign-in refusal", () => {
  const files = sourceFiles().map((f) => relative(APP_ROOT, f));

  it("scans the whole app, and the allowlist is not stale", () => {
    expect(files.length).toBeGreaterThan(200);
    for (const path of Object.keys(ALLOWED)) {
      expect(files, path).toContain(path);
      const source = readFileSync(join(APP_ROOT, path), "utf8");
      expect(leavesPersonStuck(source), `${path} no longer needs it`).toBe(
        true
      );
    }
  });

  it("fails when a file reads the refusal and does not render WayForward", () => {
    expect(
      leavesPersonStuck(
        'if (data?.reasonCode === "STEP_UP_REQUIRED") show(signInHref(x));'
      )
    ).toBe(true);
    expect(leavesPersonStuck('error === "reauth_required"')).toBe(true);
    expect(
      leavesPersonStuck(
        'import { WayForward } from "../../_lib/presence/way-forward";\n' +
          'error === "reauth_required"'
      )
    ).toBe(false);
    expect(leavesPersonStuck(" * `reauth_required` in a comment")).toBe(false);
  });

  it("every reader renders it or is allowlisted with its reason", () => {
    const stuck = files.filter(
      (f) =>
        !(f in ALLOWED) &&
        leavesPersonStuck(readFileSync(join(APP_ROOT, f), "utf8"))
    );
    expect(stuck).toEqual([]);
  });
});

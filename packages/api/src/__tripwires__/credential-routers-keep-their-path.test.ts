/**
 * TRIPWIRE — a router mounted under a credential key is called from the server
 * at its FULL procedure path.
 *
 * WHY: the audit line of a mutation reads its procedure path
 * (`middleware/audit-log.ts` → `redactPayloadForLog`), and a path segment that
 * names a vault, a secret, a credential or a password is what marks `value` as
 * the credential itself. `secretsVaultRouter.createCaller(ctx).create(...)`
 * runs at the RELATIVE path (`create`): the key it is mounted under is gone.
 * A server-side caller mounts it under the same key first, as the app router
 * does: `router({ secretsVault: secretsVaultRouter }).createCaller(ctx)`.
 *
 * HOW (derived, nothing below lists a router):
 *  1. Every `key: xRouter` entry in non-test source is a mount. A mount is a
 *     credential mount when `redactPayloadForLog` treats `value` under the
 *     path `key.<procedure>` as the credential (the redactor's own rule).
 *  2. No non-test source calls `.createCaller(` directly on a router mounted
 *     under a credential key.
 *
 * NON-VACUITY: the derived set holds the vault router; the scan sees the
 * mounted form at least once (`router({ secretsVault: … }).createCaller`).
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { redactPayloadForLog } from "../utils/redact-secrets.js";

const SRC = resolve(process.cwd(), "src");
const ROOTS = [SRC, resolve(process.cwd(), "../../apps/api/src")];
const SKIP = new Set(["node_modules", "dist", "__tests__", "__tripwires__"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

const FILES = ROOTS.flatMap((root) => walk(root)).map((path) => ({
  path: relative(SRC, path),
  code: stripComments(readFileSync(path, "utf8"), "ts"),
}));

/** Does the audit line treat `value` under this mount key as the credential? */
function marksValue(key: string): boolean {
  const line = redactPayloadForLog({ value: "probe" }, `${key}.create`) as {
    value: unknown;
  };
  return line.value !== "probe";
}

/** Routers mounted under a credential key anywhere, by their binding name. */
function credentialRouters(): Set<string> {
  const names = new Set<string>();
  for (const f of FILES) {
    for (const m of f.code.matchAll(/\b(\w+)\s*:\s*(\w+Router)\b/g)) {
      if (marksValue(m[1]!)) names.add(m[2]!);
    }
  }
  return names;
}

describe("tripwire: a credential router is called at its full path", () => {
  it("the probe tells a credential key from any other", () => {
    expect(marksValue("secretsVault")).toBe(true);
    expect(marksValue("entities")).toBe(false);
  });

  it("no server-side caller drops the key a credential router is mounted under", () => {
    const names = credentialRouters();
    expect([...names]).toContain("secretsVaultRouter");

    const direct: string[] = [];
    let mounted = 0;
    for (const f of FILES) {
      for (const m of f.code.matchAll(/\b(\w+Router)\s*\.createCaller\(/g)) {
        if (names.has(m[1]!)) direct.push(`${f.path} ${m[1]}.createCaller`);
      }
      for (const m of f.code.matchAll(
        /\brouter\(\{\s*(\w+)\s*:\s*(\w+Router)\s*\}\)\s*\.createCaller\(/g
      )) {
        if (names.has(m[2]!)) mounted++;
      }
    }
    expect(mounted, "the scan sees the mounted form").toBeGreaterThanOrEqual(1);
    expect(
      direct,
      "Mount the router under its key before calling it: router({ key: xRouter }).createCaller(ctx).key.procedure(...)"
    ).toEqual([]);
  });
});

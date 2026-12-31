import { describe, it, expect } from "vitest";
import { expectNoneFound, offBy } from "../__tests__/scan-count.js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * TRIPWIRE — what a member role may do has ONE source: the team role its seat
 * holds (`teamRoleAllows`, database `utils/permissions.ts`), whose defaults
 * are the default rows (`defaultRoleAnswer`, `@synap-core/types/grants`). The
 * old permission table (`ROLE_PERMISSIONS`, `hasRolePermission`,
 * `verifyPermission`, once defined twice: database and an api copy) decided
 * beside it, and an edited row could not move it.
 *
 * 1. NO OLD NAME: none of the three names appears in any non-test source of
 *    packages/ (code or comment: a comment naming the old door sends the next
 *    reader to it).
 * 2. NO HAND TABLE: no object keyed by a member role that lists permission
 *    words (`owner: ["read", …]`, `viewer: { … read: true`), the two shapes
 *    the old tables had.
 *
 * The scanned set is every `.ts` under packages/ (no node_modules, dist,
 * `__tests__`, `__tripwires__`, test or declaration file). What it does NOT
 * see: a table spelled another way (a Map, a switch), or one in apps/.
 */

const PACKAGES = join(__dirname, "../../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "__tripwires__") continue;
      walk(p, out);
      continue;
    }
    if (!p.endsWith(".ts") || p.endsWith(".test.ts") || p.endsWith(".d.ts"))
      continue;
    out.push(p);
  }
  return out;
}

const OLD_NAME = /\b(?:ROLE_PERMISSIONS|hasRolePermission|verifyPermission)\b/g;
const HAND_TABLE =
  /\b(?:owner|admin|editor|viewer)\s*:\s*(?:\[\s*"(?:read|write|delete|manage|invite)"|\{\s*\w+\s*:\s*\{\s*(?:create|read)\s*:\s*true)/g;

const files = walk(PACKAGES);
const hits = (re: RegExp) =>
  files.flatMap((f) => {
    const n = (readFileSync(f, "utf8").match(re) ?? []).length;
    return n > 0 ? [`${relative(PACKAGES, f)}: ${n}`] : [];
  });

describe("tripwire: one table of what a member role may do", () => {
  it("NON-VACUITY: the scan sees the source, the one door, and both shapes", () => {
    expect(files.length).toBeGreaterThan(1000);
    const door = readFileSync(
      join(PACKAGES, "database/src/utils/permissions.ts"),
      "utf8"
    );
    expect(door).toContain("export async function teamRoleAllows(");
    expect(
      'await verifyPermission({ db }); hasRolePermission(r, "read"); ROLE_PERMISSIONS[r]'.match(
        OLD_NAME
      )
    ).toHaveLength(3);
    expect(
      `owner: ["read", "write"], viewer: {
      workspaces: { read: true },`.match(HAND_TABLE)
    ).toHaveLength(2);
    // A word that only looks like one is not caught.
    expect(
      "myVerifyPermissions verifyPermissionFor".match(OLD_NAME)
    ).toBeNull();
  });

  it("no source names the old table or its door", () => {
    expectNoneFound(
      hits(OLD_NAME),
      "source(s) naming the old table or its door"
    );
  });

  it("no hand-written table of what a member role may do", () => {
    expectNoneFound(
      hits(HAND_TABLE),
      "hand-written table(s) of what a member role may do"
    );
  });
});

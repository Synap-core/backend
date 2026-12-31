import { describe, it, expect } from "vitest";
import { expectNoneFound, offBy } from "../__tests__/scan-count.js";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join, relative } from "path";

/**
 * TRIPWIRE — a seat's role and its team role are written together, by ONE
 * writer (`seatRoleWrite` / `podSeatRoleWrite`, @synap/database
 * `utils/seat-role-write.ts`; team roles, 0597).
 *
 * WHY. A seat points to a team role (`team_role_id`) whose base is written into
 * the seat's `role`, which ~50 existing checks read. A door that changes the
 * role and leaves the pointer would make the two disagree: a seat that says
 * "viewer" while pointing to a role that sits on Editor. The writer keeps the
 * pointer while the role is unchanged and drops it once the role changes.
 *
 * THE SET IS DERIVED: every non-test `.ts` of packages/api, jobs and database.
 * A violation is
 *   - `.update(<seat table>).set({ … role: … })` or `podRole:` written as an
 *     object literal (the writer returns the object, so `.set(seatRoleWrite(…))`
 *     and `.set({ ...seatRoleWrite(…), … })` pass);
 *   - an upsert of a seat table whose `onConflictDoUpdate` `set` names `role`
 *     or `podRole` as a literal key;
 *   - raw SQL `UPDATE workspace_members|project_members|pod_members SET … role`.
 *
 * NOT SEEN, measured and stated: a `.set()` built in a variable elsewhere and
 * passed in, a table aliased under another name, and a write through a
 * variable table. An INSERT of a new seat is not a violation: it points to no
 * team role.
 */
const SEAT = "(?:schema\\.)?(workspaceMembers|projectMembers|podMembers)";
const UPDATE_SET = new RegExp(
  `\\.update\\(\\s*${SEAT}\\s*\\)\\s*\\.set\\(\\s*(\\{[\\s\\S]*?\\})\\s*\\)`,
  "gs"
);
const UPSERT = new RegExp(
  `\\.insert\\(\\s*${SEAT}\\s*\\)[\\s\\S]{0,800}?onConflictDoUpdate\\(\\s*\\{[\\s\\S]*?set:\\s*(\\{[^}]*\\})`,
  "g"
);
const RAW =
  /UPDATE\s+"?(workspace_members|project_members|pod_members)"?\s+SET\b[^;`]*?\b(role|pod_role)\s*=/gi;
const NAMES_ROLE = /(^|[\s{,])(role|podRole)\s*:/;
const WRITER = /\b(seatRoleWrite|podSeatRoleWrite)\(/g;

function tsFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!["node_modules", "dist", "__tests__"].includes(entry.name))
        tsFiles(path, acc);
    } else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".d.ts") &&
      !/\.test\.ts$/.test(entry.name)
    )
      acc.push(path);
  }
  return acc;
}

/** Comments out, so a sentence about a write is not a write. */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function violations(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(UPDATE_SET))
    if (NAMES_ROLE.test(m[2]!)) out.push(`update(${m[1]}).set(${m[2]})`);
  for (const m of src.matchAll(UPSERT))
    if (NAMES_ROLE.test(m[2]!)) out.push(`upsert(${m[1]}) set ${m[2]}`);
  for (const m of src.matchAll(RAW)) out.push(`raw UPDATE ${m[1]}`);
  return out;
}

// Run from packages/api, as every tripwire here.
const packages = join(process.cwd(), "..");
const files = ["api/src", "jobs/src", "database/src"].flatMap((dir) =>
  tsFiles(join(packages, dir))
);
const text = new Map(
  files.map((f) => [relative(packages, f), code(readFileSync(f, "utf8"))])
);

describe("a seat's role is written with its team role, by one writer", () => {
  it("the scan sees the code and can still see a bare write", () => {
    expect(files.length).toBeGreaterThan(800);
    expect(
      violations(`await tx.update(workspaceMembers).set({ role: "admin" })`)
    ).toHaveLength(1);
    expect(
      violations(`db.update(podMembers)\n  .set({ podRole: "member" })`)
    ).toHaveLength(1);
    expect(
      violations(
        `db.insert(workspaceMembers).values(v).onConflictDoUpdate({ target: [a, b], set: { role: "owner" } })`
      )
    ).toHaveLength(1);
    expect(
      violations(`sql\`UPDATE workspace_members SET role = 'viewer'\``)
    ).toHaveLength(1);
    // What the writer looks like passes.
    expect(
      violations(
        `db.update(workspaceMembers).set(seatRoleWrite(workspaceMembers, "admin"))`
      )
    ).toEqual([]);
    expect(
      violations(
        `db.insert(podMembers).values(v).onConflictDoUpdate({ target: t, set: { ...podSeatRoleWrite(r), removedAt: null } })`
      )
    ).toEqual([]);
    expect(
      violations(`db.update(podMembers).set({ removedAt: new Date() })`)
    ).toEqual([]);
    expect(
      violations(
        `db.update(projectMembers).set({ updatedAt: new Date(), role: r })`
      )
    ).toHaveLength(1);
  });

  it("the doors that change a seat's role all go through the writer", () => {
    const calls = [...text.values()].reduce(
      (n, src) => n + [...src.matchAll(WRITER)].length,
      0
    );
    // pod-role (2), project and space member repositories, the ownership
    // hand-over (2), user provisioning (3), the team role door (5).
    expect(calls).toBeGreaterThanOrEqual(14);
  });

  it("no other write of a seat's role", () => {
    const found = [...text].flatMap(([file, src]) =>
      violations(src).map((v) => `${file}: ${v}`)
    );
    expectNoneFound(found, "other write(s) of a seat's role");
  });
});

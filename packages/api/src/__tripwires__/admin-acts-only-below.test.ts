import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { fileURLToPath } from "url";

/**
 * A pod admin acts on a person's account only when that person does not
 * outrank them (`assertAccountNotAbove`, utils/workspace-role.ts). On a
 * managed pod the operator is an admin and the client is the owner: deleting
 * the owner, resetting their password, revoking their keys or removing their
 * agents would take the pod from them.
 *
 * The DOOR SET is DERIVED: every `podAdminProcedure` under `routers/` whose
 * input names a `userId` must be classified below, so a new admin door on a
 * person's account fails this test until someone decides.
 *
 * WHAT IT CANNOT SEE:
 *   - It reads text: a guarded door must call the check before the named
 *     effect, in file order, not control flow.
 *   - A door that names its target another way (`targetUserId`, `memberId`)
 *     is not found by the scan.
 */

const routersRoot = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "..",
  "routers"
);
const CHECK = "await assertAccountNotAbove(ctx.userId, input.userId)";

/** Each guarded door: the check must come before its first effect. */
const GUARDED: Record<string, { file: string; effect: string }> = {
  "system.deleteUser": {
    file: "system.ts",
    effect: "await disconnectAllUserConnections(input.userId)",
  },
  "system.resetUserPassword": {
    file: "system.ts",
    effect: "await kratosAdmin.updateIdentity(",
  },
  "api-keys.adminRevokeAllForUser": {
    file: "api-keys.ts",
    effect: "await revokeApiKeys(db,",
  },
  "agent-users.removeByUserId": {
    file: "agent-users.ts",
    effect: "await revokeApiKeys(db,",
  },
};

/** Doors that name a userId but act on no account, with the reason. */
const EXEMPT: Record<string, string> = {
  "system.publishEvent":
    "the userId is an event's author, not an account it changes",
  "system.listAuditLogs": "a read filter",
  "application-connections.unlinkAccount":
    "the service applies the same rank itself (unlink-account.ts, podAdminRoleOutranks)",
};

function routerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routerFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

const PROCEDURE = /\n\s+([A-Za-z]+): [A-Za-z]*[pP]rocedure\b/g;

/** Every pod-admin procedure's name and body, keyed `<file stem>.<name>`. */
function podAdminProcedures(): Map<string, string> {
  const out = new Map<string, string>();
  for (const path of routerFiles(routersRoot)) {
    const source = readFileSync(path, "utf-8");
    const stem = relative(routersRoot, path).replace(/\.ts$/, "");
    const starts = [...source.matchAll(PROCEDURE)];
    starts.forEach((m, i) => {
      if (!m[0].endsWith(": podAdminProcedure")) return;
      const end = starts[i + 1]?.index ?? source.length;
      out.set(`${stem}.${m[1]}`, source.slice(m.index!, end));
    });
  }
  return out;
}

/** The procedure's input schema: what comes before its resolver. */
function inputOf(body: string): string {
  const resolver = body.search(/\.(mutation|query|subscription)\(/);
  return resolver === -1 ? body : body.slice(0, resolver);
}

describe("a pod admin acts only on accounts it outranks", () => {
  const procedures = podAdminProcedures();

  it("finds the admin doors (non-vacuity)", () => {
    for (const key of Object.keys(GUARDED))
      expect(procedures.has(key)).toBe(true);
  });

  it("every pod-admin door naming a userId is classified", () => {
    const naming = [...procedures]
      .filter(([, body]) => /\buserId\s*:\s*z\./.test(inputOf(body)))
      .map(([key]) => key)
      .sort();
    const classified = [...Object.keys(GUARDED), ...Object.keys(EXEMPT)].sort();
    expect(naming).toEqual(classified);
  });

  for (const [key, { effect }] of Object.entries(GUARDED)) {
    it(`${key} checks the rank before it acts`, () => {
      const body = procedures.get(key)!;
      const check = body.indexOf(CHECK);
      const act = body.indexOf(effect);
      expect(act, `${key}: effect "${effect}" not found`).toBeGreaterThan(-1);
      expect(check, `${key}: ${CHECK} missing`).toBeGreaterThan(-1);
      expect(check).toBeLessThan(act);
    });
  }

  it("resetting every human's password skips the accounts above the caller", () => {
    const body = procedures.get("system.resetUserPassword")!;
    expect(body).toMatch(
      /accountsAbove\(\s*await podAdminRolesOf\(\),\s*ctx\.userId/
    );
    expect(body).toContain("found.filter((u) => !above.has(u.id))");
  });
});

/**
 * TRIPWIRE `pod-role-one-reader` — "who owns and administers this pod" is
 * read through ONE reader (R3 W2, founder 17 Dec 2026: the role record is
 * `pod_members`, the Pod Admin space is retired).
 *
 * WHY: the role used to be read by about 20 hand-written queries of the
 * `pod-admin` system space, and they disagreed (six ignored an archived
 * space, one read the `settings` JSONB mirror). THE reader is `podRoleOf` /
 * `podAdmins` (@synap/database utils/pod-role.ts): today it answers from the
 * space and compares `pod_members` in shadow (`pod_role_drift`); the
 * cut-over (W3) swaps the store in that one place, so no other file may
 * learn where the role lives.
 *
 * HOW: every non-test source file of `packages/<pkg>/src` and `apps/api/src`,
 * comments stripped (`scripts/strip-comments.mjs`), is scanned for the space's
 * slug: a quoted `"pod-admin"` or `POD_ADMIN_SYSTEM_SLUG`. Each file that
 * names it is listed below with a ceiling and WHY. A new file, or one more use
 * in a listed file, fails; a use routed away must lower its row (ceilings only
 * fall), so the list shrinks to the role module as W3-W5 land. And the
 * wrappers (`getPodAdminRole`, `podAdminRolesOf`, the pod-owner resolvers,
 * materialization) must stay wrappers of THE reader.
 *
 * WHAT IT DOES NOT SEE (stated): a role read that finds the space without its
 * slug (by a stored id, or `isNotNull(systemSlug)` alone); granularity is the
 * file and the count. The quoted slug also has other meanings (an app name, a
 * profile-ownership kind): those files are listed as such.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../..");
const SKIP = new Set(["node_modules", "dist", "__tests__", "__tripwires__"]);

/** The Pod Admin space's slug, as code names it. */
const SLUG = /["'`]pod-admin["'`]|\bPOD_ADMIN_SYSTEM_SLUG\b/g;

const ROLE_MODULE = "packages/database/src/utils/pod-role.ts";

/** Files that may name the slug: ceiling and why. Ceilings only fall. */
const ALLOWED: Record<string, { max: number; why: string }> = {
  // THE role.
  [ROLE_MODULE]: {
    max: 3,
    why: "THE reader (podRoleOf, podAdmins, podRoleDrift) and the dual-write mirror",
  },
  "packages/types/src/console/index.ts": {
    max: 3,
    why: "defines the slug; consoleRoleFromWorkspaces is the clients' copy of the rule (moves to the server's podRole in W4)",
  },
  // Writers of the space's seats (the space is retired in W5).
  "packages/api/src/scripts/create-admin-user.ts": {
    max: 3,
    why: "creates the space and seats the operator (W1 mirrors pod_members)",
  },
  "packages/database/src/services/user-provisioning.ts": {
    max: 6,
    why: "seedAdminUser creates the space and seats the owner (W1 mirrors pod_members); its two claim guards read owners under the bootstrap lock with a human-only rule: they move in W3",
  },
  "packages/database/src/services/pod-ownership-handover.ts": {
    max: 1,
    why: "finds the space to move the owner seat (pod_members moves with setPodRole)",
  },
  "packages/api/src/routers/workspaces/invites.ts": {
    max: 4,
    why: "setPodAdmin finds the space to write the seat; addMember refuses a second owner there; updateMemberRole materializes a promoted admin (W5)",
  },
  "packages/api/src/utils/workspace-role.ts": {
    max: 2,
    why: "assertPodOwnerForPodAdminSpace guards the member doors when the target IS the space (W5)",
  },
  // The space is not a domain space.
  "packages/database/src/services/workspace-resolution-service.ts": {
    max: 1,
    why: "isDomainHomeWorkspace skips the space (W5)",
  },
  // Readers that still read the space themselves (the cut-over moves them).
  "packages/database/src/services/pod-user-access.ts": {
    max: 2,
    why: "projectPodUserAccess projects a membership snapshot into the CP's podRole; readPodUserAccess compares it with pod_members in shadow (W3)",
  },
  "apps/api/src/routers/account-recovery-deps.ts": {
    max: 2,
    why: "cloud-only owners count (W3)",
  },
  "apps/api/src/routers/federation.ts": {
    max: 1,
    why: "hasDifferentHumanPodOwner, a human-only owner fast-fail (W3)",
  },
  "apps/api/src/startup-hooks.ts": {
    max: 1,
    why: "the boot invariant reads the settings JSONB mirror (W3)",
  },
  // Another meaning of the quoted slug: not the space.
  "packages/api/src/routers/integrations-capabilities.ts": {
    max: 1,
    why: "`subscribeVia`: the Pod Admin console app",
  },
  "packages/api/src/routers/profiles.ts": {
    max: 2,
    why: "a profile-ownership requirement kind",
  },
  "packages/api/src/utils/permission-check.ts": {
    max: 1,
    why: "a profile-ownership requirement kind",
  },
  "packages/api/src/utils/profile-pod-wide-fields.ts": {
    max: 2,
    why: "a profile-ownership requirement kind",
  },
  "packages/api/src/routers/proposals/apply-approval.ts": {
    max: 1,
    why: "a governance floor's name",
  },
  "packages/api/src/services/guidelines/guideline-versions.ts": {
    max: 4,
    why: "a guideline audience's name",
  },
  "packages/api/src/routers/webhooks.ts": {
    max: 1,
    why: "a label on an internal call",
  },
  "packages/api/src/services/pod-health/clean-request.ts": {
    max: 1,
    why: "the Pod Admin console app's name",
  },
  "packages/api/src/services/pod-health/console-reading.ts": {
    max: 1,
    why: "the Pod Admin console app's name",
  },
  "packages/types/src/tenancy/index.ts": {
    max: 2,
    why: "a hostname label of the console",
  },
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      walk(p, out);
      continue;
    }
    if (!/\.tsx?$/.test(p) || /\.test\.tsx?$|\.d\.ts$/.test(p)) continue;
    out.push(p);
  }
  return out;
}

const roots = [
  ...readdirSync(join(REPO, "packages"))
    .map((pkg) => join(REPO, "packages", pkg, "src"))
    .filter((p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    }),
  join(REPO, "apps/api/src"),
];
const files = roots.flatMap((r) => walk(r));
const uses: Record<string, number> = {};
for (const f of files) {
  const n = (stripComments(readFileSync(f, "utf8"), "ts").match(SLUG) ?? [])
    .length;
  if (n > 0) uses[relative(REPO, f)] = n;
}

const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

/** The body of `export async function <name>` in `src` (to its first `\n}`). */
function bodyOf(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  if (start < 0) return "";
  const end = src.indexOf("\n}", start);
  return stripComments(src.slice(start, end), "ts");
}

describe("tripwire: the pod role has one reader", () => {
  it("NON-VACUITY: the scan sees the source, the pattern and the role module", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(
      'eq(workspaces.systemSlug, "pod-admin")'.match(SLUG) ?? []
    ).toHaveLength(1);
    expect(
      "eq(workspaces.systemSlug, POD_ADMIN_SYSTEM_SLUG)".match(SLUG) ?? []
    ).toHaveLength(1);
    // A comment naming it is not a use.
    expect(
      stripComments('// the "pod-admin" space\nconst x = 1;', "ts").match(
        SLUG
      ) ?? []
    ).toHaveLength(0);
    expect(uses[ROLE_MODULE]).toBeGreaterThan(0);
  });

  it("no new file names the Pod Admin space, and no listed file names it more", () => {
    const over = Object.entries(uses)
      .filter(([f, n]) => n > (ALLOWED[f]?.max ?? 0))
      .map(([f, n]) => `${f}: ${n} (allowed ${ALLOWED[f]?.max ?? 0})`);
    expect(
      over,
      "Read the pod role through podRoleOf / podAdmins (@synap/database " +
        "utils/pod-role.ts), never the pod-admin space: the cut-over (W3) " +
        "moves the role to pod_members in that one place."
    ).toEqual([]);
  });

  it("the ceilings only fall (a use routed away lowers its row)", () => {
    const stale = Object.entries(ALLOWED)
      .filter(([f, { max }]) => (uses[f] ?? 0) < max)
      .map(([f, { max }]) => `${f}: ${uses[f] ?? 0} < ${max}`);
    expect(stale, "Lower (or remove) these rows in ALLOWED.").toEqual([]);
  });

  it("the wrappers stay wrappers of THE reader", () => {
    const role = read("packages/api/src/utils/workspace-role.ts");
    expect(bodyOf(role, "getPodAdminRole")).toMatch(/\bpodRoleOf\(/);
    expect(bodyOf(role, "podAdminRolesOf")).toMatch(/\bpodAdmins\(/);
    expect(bodyOf(role, "materializePodAdminsIntoWorkspace")).toMatch(
      /\bpodAdmins\(/
    );
    const owner = read("packages/api/src/services/capabilities/pod-owner.ts");
    expect(bodyOf(owner, "resolvePodOwnerUserId")).toMatch(/\bpodAdmins\(/);
    expect(bodyOf(owner, "resolvePodAdminUserIds")).toMatch(/\bpodAdmins\(/);
    const access = read("packages/database/src/services/pod-user-access.ts");
    expect(bodyOf(access, "readPodUserAccess")).toMatch(/\bnotePodRoleDrift\(/);
  });
});

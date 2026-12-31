import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * TRIPWIRE — the screen and the door agree on hidden fields.
 *
 * Hidden fields are switched off by ONE switch (`HIDDEN_FIELDS.enabled`,
 * `@synap-core/types/grants`). Every part that shows, applies or answers a
 * hidden field reads that one switch, so none can be on while another is off:
 *
 *  - the role page draws its section only while it is on (pod admin);
 *  - the write door (`grantRoles.setHiddenFields`) refuses while it is off;
 *  - a template's declared hidden fields are applied only while it is on;
 *  - the readers (`viewerMaskOf`, `fieldsHiddenByAnyRole`) answer "nothing
 *    hidden" while it is off.
 *
 * The behaviour of the door and the readers is pinned where they run
 * (`team-roles.width.pglite.test.ts`, `team-roles.pglite.test.ts`). This
 * guard pins that the screen reads the same switch as the door. Turning
 * hidden fields on again is the one line in `team-roles.ts` of the types
 * package.
 *
 * What it does NOT see: a NEW place that shows or applies a hidden field and
 * never reads the switch; it names the five known places only.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../..");
const PLACES = [
  "packages/api/src/routers/grant-roles.ts",
  "packages/api/src/services/template-team-roles.ts",
  "packages/database/src/utils/team-roles.ts",
  "apps/pod-admin/app/(admin)/permissions/_lib/team-role-page.tsx",
] as const;
const READS_SWITCH = /\bHIDDEN_FIELDS\.enabled\b/;

describe("hidden fields: one switch for the screen and the door", () => {
  it("every place that shows or applies a hidden field reads the switch", () => {
    for (const place of PLACES) {
      const source = readFileSync(resolve(ROOT, place), "utf8");
      expect(READS_SWITCH.test(source), place).toBe(true);
    }
  });

  it("the switch is defined once, and nobody keeps a flag of their own", () => {
    const defined = readFileSync(
      resolve(ROOT, "packages/types/src/grants/team-roles.ts"),
      "utf8"
    );
    expect(defined).toMatch(/export const HIDDEN_FIELDS = \{ enabled: /);
    for (const place of PLACES) {
      const source = readFileSync(resolve(ROOT, place), "utf8");
      expect(source, place).not.toMatch(
        /const\s+\w*HIDDEN\w*\s*=\s*(true|false)/
      );
    }
  });

  it("the reader can still see a literal sample of what it hunts", () => {
    expect(READS_SWITCH.test("if (!HIDDEN_FIELDS.enabled) return;")).toBe(true);
    expect(READS_SWITCH.test("if (!HIDDEN_FIELDS_LATER) return;")).toBe(false);
  });
});

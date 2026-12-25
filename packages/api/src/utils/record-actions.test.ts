/**
 * The one table of what a role may do with a record. The answers below are the
 * ones the gates gave when each wrote its own role list; the table moved them
 * to one place and changed nobody's rights. A change of a default is a change
 * of this list, on purpose.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  RECORD_ACTION_DEFAULTS,
  roleMay,
  rolesThatMay,
  type RecordAction,
  type RolePlace,
} from "./record-actions.js";

const ROLES = ["owner", "admin", "editor", "viewer", "guest", "member"];
const PLACES: RolePlace[] = ["pod", "space", "project"];

/** `isPodAdmin`, `SPACE_MANAGE_ROLES`. */
const MANAGES = "owner admin";
/** `SPACE_WRITE_ROLES`, `PROJECT_WRITE_ROLES`, and `canWriteFacet`'s own three. */
const EDITS = "owner admin editor";

const BEFORE: Record<RecordAction, Partial<Record<RolePlace, string>>> = {
  "record.change": {},
  "record.delete": { pod: MANAGES },
  "record.restore": { pod: MANAGES },
  "record.move": { pod: MANAGES },
  "record.look": { pod: MANAGES },
  "record.undo": { pod: MANAGES },
  "record.status": { project: EDITS },
  "record.write_result": { space: EDITS, project: EDITS },
  "record.opt_out": { space: EDITS, project: EDITS },
  "record.opt_out_lift": {},
  "record.place": { space: EDITS },
  "role.add": { project: EDITS },
  "role.change": { pod: MANAGES, space: EDITS },
  "role.remove": { pod: MANAGES, space: EDITS },
  "request.decide": { space: MANAGES },
  "request.decide_own_change": { space: EDITS },
  "request.decide_own_delete": { space: MANAGES },
};
const ACTIONS = Object.keys(BEFORE) as RecordAction[];

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

describe("what a role may do with a record", () => {
  it("names the same actions as the list below", () => {
    expect(Object.keys(RECORD_ACTION_DEFAULTS).sort()).toEqual(
      [...ACTIONS].sort()
    );
  });

  it.each(
    ACTIONS.flatMap((action) => PLACES.map((place) => [action, place] as const))
  )("%s in the %s: every role gets the answer it had", (action, place) => {
    const before = (BEFORE[action][place] ?? "").split(" ").filter(Boolean);
    for (const role of ROLES)
      expect([role, roleMay(role, action, place)]).toEqual([
        role,
        before.includes(role),
      ]);
    for (const nobody of [null, undefined, ""])
      expect(roleMay(nobody, action, place)).toBe(false);
    expect([...rolesThatMay(action, place)]).toEqual(before);
  });

  it("the gates that ask it name no role themselves", () => {
    for (const file of [
      "utils/record-write-rule.ts",
      "utils/facet-write-gate.ts",
      "services/proposals/record-gate.ts",
      "services/proposals/undo-record-rule.ts",
      "services/lifecycle/status-write-floor.ts",
    ]) {
      const code = read(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
      expect([
        file,
        code.match(
          /"(admin|editor|viewer)"|\b\w*(WRITE|MANAGE)_ROLES\b|\bisSpace(Write|Manage)Role\b|\bisPodAdmin\b/g
        ),
      ]).toEqual([file, null]);
    }
  });

  it("every action in the table is asked by a door", () => {
    const sources = (dir: string): string[] =>
      readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory()
          ? sources(join(dir, e.name))
          : e.name.endsWith(".ts") &&
              !e.name.includes(".test.") &&
              e.name !== "record-actions.ts"
            ? [read(join(dir, e.name))]
            : []
      );
    const all = ["utils", "services", "routers"].flatMap(sources).join("\n");
    for (const action of ACTIONS)
      expect([action, all.includes(`"${action}"`)]).toEqual([action, true]);
  });
});

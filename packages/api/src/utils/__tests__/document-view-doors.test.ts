/**
 * THE DOORS OF A DOCUMENT AND A VIEW that a person knocks at, and the check
 * each asks for their TEAM ROLE (0597, review #3080 M3). A list to read, held
 * to the source: every mutation of the `documents` and `views` routers is named
 * here with what it asks, so a new door names its check or fails. The record
 * doors have the same list (`record-doors.ts`); this one covers the
 * non-entity subjects a role may name (`document.*`, `view.*`).
 *
 * What each check IS is pinned where it runs:
 *  - `assertWorkspaceWrite(..., { asks })`, `loadEditableDocument` and
 *    `assertViewAccess` ask `teamRoleWriteDenial`: that the floors really ask
 *    is read below, and what they refuse is run in
 *    `routers/documents.team-role.pglite.test.ts`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

/** The check a door asks, as the token its source holds. */
type Check =
  /** `assertWorkspaceWrite` with `asks`: the document or view it makes. */
  | "assertWorkspaceWrite+asks"
  /** The document's edit floor, which asks `document.update`. */
  | "loadEditableDocument"
  /** The view's floor, which asks `view.update` / `view.delete`. */
  | "assertViewAccess"
  /** Asked at the door itself. */
  | "assertTeamRoleMayWrite"
  /** The governed gate, which asks the role itself (`evaluatePermission`). */
  | "checkPermissionOrPropose"
  /** The governed soft delete (`document/delete`): it asks the gate above. */
  | "requestDocumentDelete"
  /** Its undo: asks the team role what the delete asks (`document/delete`). */
  | "restoreDocument"
  /** No write on a document or a view of its own: said why. */
  | { none: string };

const DOCUMENT_DOORS: Record<string, readonly Check[]> = {
  create: ["assertWorkspaceWrite+asks"],
  upload: ["assertWorkspaceWrite+asks"],
  makePage: ["assertWorkspaceWrite+asks"],
  update: ["loadEditableDocument"],
  delete: ["requestDocumentDelete"],
  restore: ["restoreDocument"],
  saveVersion: ["loadEditableDocument"],
  restoreVersion: ["loadEditableDocument"],
  startSession: ["loadEditableDocument"],
  endSession: [{ none: "closes the caller's own editing session row" }],
};

const VIEW_DOORS: Record<string, readonly Check[]> = {
  create: ["checkPermissionOrPropose", "assertTeamRoleMayWrite"],
  resolveScopedSurface: [
    { none: "the shared place resolver (`scoped-board.ts`) has its own floor" },
  ],
  save: ["assertViewAccess"],
  update: ["assertViewAccess"],
  updateContent: ["assertViewAccess"],
  delete: ["assertViewAccess", "assertTeamRoleMayWrite"],
  reorderEntity: ["assertViewAccess"],
};

/** Each mutation of a router file, with its source. */
function mutations(source: string): Map<string, string> {
  const heads = [...source.matchAll(/^ {2}(\w+): \w+Procedure\b/gm)];
  const out = new Map<string, string>();
  heads.forEach((m, i) => {
    const body = source.slice(m.index, heads[i + 1]?.index ?? source.length);
    if (body.includes(".mutation(")) out.set(m[1]!, body);
  });
  return out;
}

const asked = (body: string, check: Check): boolean =>
  typeof check !== "string"
    ? true
    : check === "assertWorkspaceWrite+asks"
      ? body.includes("assertWorkspaceWrite(") && /\basks:\s*\{/.test(body)
      : body.includes(`${check}(`);

describe.each([
  ["routers/documents.ts", DOCUMENT_DOORS],
  ["routers/views.ts", VIEW_DOORS],
] as const)("the doors of %s", (file, doors) => {
  const found = mutations(read(file));

  it("are all listed, and no door listed is gone", () => {
    expect([...found.keys()].sort()).toEqual(Object.keys(doors).sort());
  });

  it("each asks the check it is listed with", () => {
    for (const [name, checks] of Object.entries(doors))
      for (const check of checks)
        expect(
          asked(found.get(name) ?? "", check),
          `${file} ${name} should ask ${JSON.stringify(check)}`
        ).toBe(true);
  });
});

describe("the shared floors ask the team role", () => {
  it("loadEditableDocument's floor and assertViewAccess ask teamRoleWriteDenial / assertTeamRoleMayWrite", () => {
    expect(read("utils/document-edit-access.ts")).toMatch(
      /teamRoleWriteDenial\(userId,\s*\{\s*subjectType: "document"/
    );
    expect(read("routers/views.ts")).toMatch(
      /assertTeamRoleMayWrite\(callerUserId,\s*\{\s*subjectType: "view"/
    );
  });

  it("the document delete asks the gate, and its restore asks the role what the delete asks", () => {
    expect(read("services/document-delete/delete-document.ts")).toMatch(
      /checkPermissionOrPropose\(\{[\s\S]*?subjectType: "document",\s*action: "delete"/
    );
    expect(read("services/document-delete/restore-document.ts")).toMatch(
      /assertTeamRoleMayWrite\(input\.userId,\s*\{\s*subjectType: "document",\s*action: "delete"/
    );
  });

  it("assertWorkspaceWrite asks it once, for a door that passes `asks`", () => {
    expect(read("utils/workspace-write-access.ts")).toMatch(
      /if \(row\.asks && userId\)[\s\S]*assertTeamRoleMayWrite\(userId/
    );
  });
});

/**
 * The ONE rule for what an app may hold with no space (`isPodWideReadPermission`). Widened on 2026-11-09 from
 * `entity.<kind>.read` to also `entity.read` and the plain read of a closed list of subjects, so the Chat app's
 * playbooks, runs, views and documents are no longer invisible to a grant limited to spaces. The rule's other half is
 * what stays out: nothing that writes, acts or means "every verb".
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  POD_PLACE_WRITES,
  POD_WIDE_READ_SUBJECTS,
  isPodPlaceWritePermission,
  isPodWideReadPermission,
  isPodWideReadScope,
} from "./pod-wide.js";

describe("isPodWideReadPermission", () => {
  it("accepts a read of one named kind (decision e1b59d38 B, unchanged)", () => {
    for (const p of [
      "entity.decision.read",
      "entity.task.read",
      "entity.a-b_c1.read",
    ])
      expect(isPodWideReadPermission(p), p).toBe(true);
  });

  it("accepts every kind, and the plain read of each listed subject", () => {
    expect(isPodWideReadPermission("entity.read")).toBe(true);
    for (const subject of POD_WIDE_READ_SUBJECTS)
      expect(isPodWideReadPermission(`${subject}.read`), subject).toBe(true);
  });

  it("is a closed list of READS: no listed subject admits a verb, and the list has a floor", () => {
    expect(POD_WIDE_READ_SUBJECTS.length).toBeGreaterThanOrEqual(9);
    for (const subject of POD_WIDE_READ_SUBJECTS) {
      for (const verb of [
        "create",
        "update",
        "delete",
        "run",
        "approve",
        "transition",
        "stream",
        "*",
      ])
        expect(
          isPodWideReadPermission(`${subject}.${verb}`),
          `${subject}.${verb}`
        ).toBe(false);
      expect(isPodWideReadPermission(subject), `${subject} (every verb)`).toBe(
        false
      );
    }
  });

  it("refuses what must stay per space or never be held", () => {
    for (const p of [
      "*",
      "entity.*.read",
      "entity.decision",
      "entity.decision.update",
      "entity.deal.transition",
      "chat.stream",
      "playbook.run",
      "skill.read",
      "key.read",
      "grant.read",
      "ai_provider.read",
      "",
      "read",
      ".read",
      "playbook.read.extra",
      "PLAYBOOK.read",
    ])
      expect(isPodWideReadPermission(p), JSON.stringify(p)).toBe(false);
  });
});

// The rule is ONE regex literal (the SDK's tripwire reads it from the source), and the exported list is what docs and
// callers read: they must be the same set, in both directions. Read from the source so a subject added to one and
// not the other is red; the extraction itself is asserted so this cannot go vacuous.
describe("POD_WIDE_READ_SUBJECTS is the regex's subject alternation", () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "pod-wide.ts"),
    "utf8"
  );
  const fn = src.slice(src.indexOf("export function isPodWideReadPermission"));
  const alternation = /\(\?:([a-z_|]+)\)\\\.read\)\$/.exec(fn)?.[1];

  it("finds the alternation in the source", () => {
    expect(
      alternation,
      "the subject alternation in isPodWideReadPermission"
    ).toBeDefined();
    expect(alternation!.split("|").length).toBeGreaterThanOrEqual(9);
  });

  it("lists exactly the exported subjects", () => {
    expect([...alternation!.split("|")].sort()).toEqual(
      [...POD_WIDE_READ_SUBJECTS].sort()
    );
  });
});

describe("isPodWideReadScope", () => {
  const scope = (permissions: string[], extra = {}) => ({
    permissions,
    ...extra,
  });

  it("is a scope with no space, project or object limit whose every permission is a pod-wide read", () => {
    expect(isPodWideReadScope(scope(["playbook.read", "entity.read"]))).toBe(
      true
    );
  });

  it("is not one when a single permission writes, or when it names a space", () => {
    expect(isPodWideReadScope(scope(["playbook.read", "playbook.run"]))).toBe(
      false
    );
    expect(
      isPodWideReadScope(scope(["playbook.read"], { workspaceIds: ["w"] }))
    ).toBe(false);
    expect(isPodWideReadScope(scope([]))).toBe(false);
  });
});

// The pod place (decision 097415a5): the closed list of writes an app may hold
// at the rows in no space. Each row names what it rules out.
describe("isPodPlaceWritePermission", () => {
  it("accepts each listed write, and an entity write of one named kind", () => {
    for (const p of [
      ...POD_PLACE_WRITES,
      "entity.person.create",
      "entity.company.update",
      "entity.a-b_c1.create",
    ])
      expect(isPodPlaceWritePermission(p), p).toBe(true);
  });

  it("refuses a read, a delete, a gate verb, a wildcard and every make that is not a record", () => {
    for (const p of [
      "*",
      "entity.*.create",
      "entity.*.update",
      "entity.person",
      "entity.person.read",
      "entity.person.delete",
      "entity.delete",
      "entity.person.merge",
      "entity.deal.transition",
      "entity.update_content",
      "view",
      "view.*",
      "view.read",
      "view.delete",
      "document.read",
      "document.delete",
      "document.update_content",
      "relation.update",
      "relation.delete",
      "workspace.create",
      "package.install",
      "playbook.create",
      "playbook.run",
      "skill.create",
      "automation.create",
      "proposal.approve",
      "capability.run",
      "",
      "create",
      "VIEW.create",
      "view.create.extra",
    ])
      expect(isPodPlaceWritePermission(p), JSON.stringify(p)).toBe(false);
  });

  it("no pod-place write is a pod-wide read, nor the reverse", () => {
    for (const p of POD_PLACE_WRITES)
      expect(isPodWideReadPermission(p), p).toBe(false);
    for (const subject of POD_WIDE_READ_SUBJECTS)
      expect(isPodPlaceWritePermission(`${subject}.read`), subject).toBe(false);
  });
});

// Like the pod-wide reads: ONE regex literal (the SDK's tripwire reads it from
// the source) and an exported list, the same set both ways. Asked over every
// subject × verb the list names, plus ones it must not, so a verb or subject
// added to one side only is red.
describe("POD_PLACE_WRITES is what the regex accepts", () => {
  const listed = POD_PLACE_WRITES as readonly string[];
  const subjects = [
    ...new Set([
      ...listed.map((p) => p.split(".")[0]!),
      "workspace",
      "playbook",
      "skill",
      "automation",
      "package",
      "proposal",
    ]),
  ];
  const verbs = [
    ...new Set([
      ...listed.map((p) => p.split(".").at(-1)!),
      "read",
      "delete",
      "run",
      "approve",
      "transition",
      "install",
      "*",
    ]),
  ];

  it("two-segment permissions: accepted exactly when listed", () => {
    for (const subject of subjects)
      for (const verb of verbs) {
        const p = `${subject}.${verb}`;
        expect(isPodPlaceWritePermission(p), p).toBe(listed.includes(p));
      }
  });

  it("an entity write of a named kind: accepted exactly when its every-kind form is listed", () => {
    for (const verb of verbs) {
      const p = `entity.note.${verb}`;
      expect(isPodPlaceWritePermission(p), p).toBe(
        listed.includes(`entity.${verb}`)
      );
    }
  });

  it("the literal sits on one line, under prettier-ignore, for the SDK tripwire", () => {
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "pod-wide.ts"),
      "utf8"
    );
    const fn = src.slice(
      src.indexOf("export function isPodPlaceWritePermission")
    );
    const lines = fn.split("\n");
    const at = lines.findIndex((l) => l.trim().startsWith("return /^"));
    expect(at, "the regex line").toBeGreaterThan(0);
    expect(lines[at - 1]!.trim()).toBe("// prettier-ignore");
    expect(lines[at]!.trim()).toMatch(
      /^return \/\^.*\$\/\.test\(permission\);$/
    );
  });
});

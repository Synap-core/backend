import { describe, expect, it } from "vitest";
import {
  GRANT_SUBJECT_CATALOG,
  GRANT_SUBJECTS_NOT_OFFERED,
  grantPlainAction,
  grantSubjectLabel,
  grantSubjectNoun,
  grantSubjectSpec,
} from "./catalog.js";
import { AGENT_GRANT_CATALOG } from "./agent.js";
import { summarizeGrant } from "./summary.js";
import { normalizeGrantPermissions } from "./draft.js";
import {
  resolveObjectIcon,
  resolveObjectNounPlural,
} from "../vocabulary/index.js";

describe("the event log in the grant catalog (Activity)", () => {
  it("offers event read and create, so a poster key has a checkbox", () => {
    expect(grantSubjectSpec("event")).toEqual({
      subject: "event",
      actions: ["read", "create"],
      noun: "activity",
    });
    expect(AGENT_GRANT_CATALOG.some((s) => s.subject === "event")).toBe(true);
  });

  // The trap the noun exists for: `event` in the vocabulary is the CALENDAR
  // kind. A permission row reading "Events" with a Calendar icon reads as
  // calendar access.
  it("is named Activity through the vocabulary, never the calendar's Events", () => {
    expect(resolveObjectNounPlural("event")).toBe("Events");
    expect(grantSubjectNoun("event")).toBe("activity");
    expect(grantSubjectLabel("event")).toBe("Activity");
    expect(resolveObjectIcon(grantSubjectNoun("event"))).not.toBe(
      resolveObjectIcon("event")
    );
  });

  it("every subject with no noun of its own is named by itself", () => {
    const others = GRANT_SUBJECT_CATALOG.filter((s) => !s.noun);
    expect(others.length).toBeGreaterThan(5);
    for (const s of others) {
      expect(grantSubjectNoun(s.subject)).toBe(s.subject);
      expect(grantSubjectLabel(s.subject)).toBe(
        resolveObjectNounPlural(s.subject)
      );
    }
  });

  it("an event.create grant reads as its own row, not '+1 more'", () => {
    const s = summarizeGrant({ permissions: ["event.create"] });
    expect(s.other).toEqual([]);
    expect(s.rows).toEqual([
      expect.objectContaining({
        subject: "event",
        label: "Activity",
        actions: ["create"],
      }),
    ]);
    expect(s.what).toBe("Create Activity");
  });

  it("was appended after Work, so no other subject's canonical order moved", () => {
    expect(GRANT_SUBJECT_CATALOG.map((s) => s.subject).slice(0, 11)).toEqual([
      "entity",
      "document",
      "view",
      "relation",
      "project",
      "session",
      "proposal",
      "channel",
      "automation",
      "playbook",
      "event",
    ]);
    expect(
      normalizeGrantPermissions(["event.read", "playbook.read", "entity.read"])
    ).toEqual(["entity.*.read", "playbook.read", "event.read"]);
  });
});

// A facet is a ROLE to the person ("Users see Role, not Facet"). Since #411 a
// role write is granted as `facet.create` / `facet.delete`; `facet.attach` /
// `facet.detach` are the door's own spelling of the same act.
describe("a role on a record (facet)", () => {
  it("is named Roles, never Facets", () => {
    expect(grantSubjectNoun("facet")).toBe("role");
    expect(grantSubjectLabel("facet")).toBe("Roles");
  });

  it("attach is create and detach is delete; every other action is itself", () => {
    expect(grantPlainAction("facet", "attach")).toBe("create");
    expect(grantPlainAction("facet", "detach")).toBe("delete");
    expect(grantPlainAction("facet", "create")).toBe("create");
    expect(grantPlainAction("facet", "update")).toBe("update");
    expect(grantPlainAction("entity", "transition")).toBe("transition");
    expect(grantPlainAction("tool", "attach")).toBe("attach");
    expect(grantPlainAction("facet", null)).toBeNull();
  });
});

// Access in pod admin P0 (founder, 29 Nov 2026): the Mac's worker needs
// `agent.read` and `tool.read`, and the key editor had no checkbox for either.
describe("what a person gives a machine or an agent (Agents and tools)", () => {
  const ADDED = [
    "agent",
    "skill",
    "tool",
    "installation",
    "preference",
    "facet",
  ];

  it("offers each subject with the actions its doors check", () => {
    expect(ADDED.map((s) => [s, grantSubjectSpec(s)?.actions ?? null])).toEqual(
      [
        ["agent", ["read", "update"]],
        ["skill", ["read", "create", "update", "delete"]],
        ["tool", ["read", "create", "update", "delete"]],
        ["installation", ["read"]],
        ["preference", ["read", "update"]],
        ["facet", ["read", "create", "update", "delete"]],
      ]
    );
    for (const s of ADDED)
      expect(
        AGENT_GRANT_CATALOG.some((c) => c.subject === s),
        s
      ).toBe(true);
  });

  // Rules out: a raw token or an English-only humanized word on a row. Every
  // label is a noun of the vocabulary catalog, in English and in French.
  it("names each through the vocabulary, in English and in French", () => {
    expect(ADDED.map((s) => grantSubjectLabel(s))).toEqual([
      "Agents",
      "Skills",
      "Tools",
      "Installations",
      "Preferences",
      "Roles",
    ]);
    expect(
      ADDED.map((s) => resolveObjectNounPlural(grantSubjectNoun(s), "fr"))
    ).toEqual([
      "Agents",
      "Compétences",
      "Outils",
      "Installations",
      "Préférences",
      "Rôles",
    ]);
  });

  // The `skill` kind reads "Tools" (founder D2), as the `tool` subject does:
  // two rows both called Tools would not say which is which.
  it("never names two rows with the same word", () => {
    const labels = GRANT_SUBJECT_CATALOG.map((s) =>
      grantSubjectLabel(s.subject)
    );
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("an agent.read + tool.read grant reads as two named rows, never '+2 more'", () => {
    const s = summarizeGrant({ permissions: ["agent.read", "tool.read"] });
    expect(s.other).toEqual([]);
    expect(s.rows.map((r) => [r.subject, r.label, r.actions])).toEqual([
      ["agent", "Agents", ["read"]],
      ["tool", "Tools", ["read"]],
    ]);
  });

  it("sorts after every subject that was there before (canonical order)", () => {
    expect(
      normalizeGrantPermissions([
        "facet.read",
        "tool.read",
        "event.read",
        "agent.read",
        "entity.read",
      ])
    ).toEqual([
      "entity.*.read",
      "event.read",
      "agent.read",
      "tool.read",
      "facet.read",
    ]);
  });
});

// Founder, 3 Dec 2026: "the UI don't show me all those permissions". A Synap
// AI chat turn was refused these reads, and the grant editors had no checkbox
// for `track.read`. The api tripwire `grant-catalog-coverage` pins the whole
// set to the access layer's read subjects; this pins the words.
describe("every family a person's AI reads has a checkbox (3 Dec 2026)", () => {
  const REFUSED = [
    "project",
    "session",
    "track",
    "proposal",
    "document",
    "relation",
    "preference",
  ];

  it("offers read on each family a Synap AI turn was refused", () => {
    for (const subject of REFUSED)
      expect(grantSubjectSpec(subject)?.actions, subject).toContain("read");
  });

  it("names a goal Goals, and offers what its doors check", () => {
    expect(grantSubjectLabel("track")).toBe("Goals");
    expect(grantSubjectSpec("track")?.actions).toEqual([
      "read",
      "create",
      "update",
    ]);
  });

  it("gives every row its own words: no two subjects read the same", () => {
    const labels = GRANT_SUBJECT_CATALOG.map((s) =>
      grantSubjectLabel(s.subject)
    );
    const twins = labels.filter((l, i) => labels.indexOf(l) !== i);
    expect(twins).toEqual([]);
    for (const s of GRANT_SUBJECT_CATALOG) {
      const label = grantSubjectLabel(s.subject);
      expect(label, s.subject).not.toMatch(/[_.]/);
      expect(label, s.subject).toMatch(/^[A-Z]/);
    }
  });

  it("never offers a credential, and names why each unoffered family is not", () => {
    for (const subject of Object.keys(GRANT_SUBJECTS_NOT_OFFERED)) {
      expect(grantSubjectSpec(subject), subject).toBeUndefined();
      expect(GRANT_SUBJECTS_NOT_OFFERED[subject]!.length).toBeGreaterThan(10);
    }
    expect(Object.keys(GRANT_SUBJECTS_NOT_OFFERED)).toEqual(
      expect.arrayContaining(["vault", "api_key"])
    );
  });

  it("offers a new family read only, so nothing writes until a door checks it", () => {
    const writes = GRANT_SUBJECT_CATALOG.slice(
      GRANT_SUBJECT_CATALOG.findIndex((s) => s.subject === "track") + 1
    );
    expect(writes.length).toBeGreaterThan(10);
    // `library.create`: its door checks it (`POST /library/add`, 29 Dec 2026).
    const checkedByADoor: Record<string, string[]> = {
      library: ["read", "create"],
    };
    for (const s of writes)
      expect(s.actions, s.subject).toEqual(
        checkedByADoor[s.subject] ?? ["read"]
      );
  });
});

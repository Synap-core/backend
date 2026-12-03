import { describe, it, expect } from "vitest";
import {
  buildGrantSections,
  GRANT_SUBJECT_DESCRIPTIONS,
  GRANT_SUBJECT_GROUPS,
} from "./sections.js";
import { GRANT_SUBJECT_CATALOG } from "./catalog.js";
import { AGENT_GRANT_CATALOG } from "./agent.js";

const kinds = [
  { slug: "person", name: "People", description: "A human being" },
  { slug: "note", name: "Notes" },
];

describe("buildGrantSections", () => {
  it("every catalog subject lands in exactly one section", () => {
    for (const catalog of [GRANT_SUBJECT_CATALOG, AGENT_GRANT_CATALOG]) {
      const rows = buildGrantSections({ draft: { permissions: [] }, catalog })
        .flatMap((s) => s.rows)
        .filter((r) => (r.kind !== null ? r.kind === "*" : true));
      expect(rows.map((r) => r.subject).sort()).toEqual(
        catalog.map((s) => s.subject).sort()
      );
    }
  });

  it("a subject no group names still gets a row, under Other", () => {
    const sections = buildGrantSections({
      draft: { permissions: [] },
      catalog: [
        ...GRANT_SUBJECT_CATALOG,
        { subject: "widget", actions: ["read"] },
      ],
    });
    const other = sections.find((s) => s.id === "other");
    expect(other?.rows.map((r) => r.subject)).toEqual(["widget"]);
    expect(
      GRANT_SUBJECT_GROUPS.some((g) => g.subjects.includes("widget"))
    ).toBe(false);
  });

  it("Records = every-kind row, the pod's kinds with their own words, then Roles", () => {
    const records = buildGrantSections({
      draft: { permissions: [] },
      kinds,
    })[0];
    expect(records.id).toBe("records");
    expect(records.rows.map((r) => r.key)).toEqual([
      "entity",
      "entity.note",
      "entity.person",
      "facet",
    ]);
    expect(records.rows[3]).toMatchObject({ label: "Roles" });
    expect(records.rows[2]).toMatchObject({
      label: "People",
      description: "A human being",
    });
  });

  it("counts granted rows; an every-kind grant counts each kind", () => {
    const records = buildGrantSections({
      draft: { permissions: ["entity.*.read"] },
      kinds,
    })[0];
    expect(records.grantedRows).toBe(3);
    expect(records.rows[1].granted).toEqual(["read"]);
    const one = buildGrantSections({
      draft: { permissions: ["entity.person.create"] },
      kinds,
    })[0];
    expect(one.grantedRows).toBe(1);
  });

  it("search filters rows and drops empty sections", () => {
    const sections = buildGrantSections({
      draft: { permissions: [] },
      kinds,
      query: "human",
    });
    expect(sections.map((s) => s.id)).toEqual(["records"]);
    expect(sections[0].rows.map((r) => r.key)).toEqual(["entity.person"]);
  });

  // An agent reads everything; counting reads showed N/N on every section.
  it("always-allowed actions show as granted but never count", () => {
    const sections = buildGrantSections({
      draft: { permissions: [] },
      catalog: AGENT_GRANT_CATALOG,
      kinds,
      alwaysAllowed: ["read"],
    });
    expect(sections.length).toBeGreaterThan(3);
    expect(
      sections.every((s) => s.rows.every((r) => r.granted.includes("read")))
    ).toBe(true);
    expect(sections.map((s) => s.grantedRows)).toEqual(sections.map(() => 0));
    const records = buildGrantSections({
      draft: { permissions: ["entity.person.create"] },
      catalog: AGENT_GRANT_CATALOG,
      kinds,
      alwaysAllowed: ["read"],
    })[0];
    expect(records.grantedRows).toBe(1);
  });

  it("search matches the actions a row offers", () => {
    const rows = buildGrantSections({
      draft: { permissions: [] },
      query: "delete",
    }).flatMap((s) => s.rows);
    const offering = GRANT_SUBJECT_CATALOG.filter((s) =>
      s.actions.includes("delete")
    ).map((s) => s.subject);
    expect(offering.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.subject).sort()).toEqual(offering.sort());
  });

  it("the event log is its own Activity section, after Work and before Schema", () => {
    const ids = buildGrantSections({
      draft: { permissions: [] },
      catalog: AGENT_GRANT_CATALOG,
    }).map((s) => s.id);
    expect(ids).toEqual([
      "records",
      "content",
      "work",
      "activity",
      "agents",
      "schema",
    ]);
    const activity = buildGrantSections({
      draft: { permissions: ["event.create"] },
    }).find((s) => s.id === "activity");
    expect(activity).toMatchObject({ label: "Activity", grantedRows: 1 });
    expect(activity?.rows).toEqual([
      expect.objectContaining({
        key: "event",
        label: "Activity",
        description: GRANT_SUBJECT_DESCRIPTIONS.event,
        actions: ["read", "create"],
        granted: ["create"],
      }),
    ]);
    // Never under Records (the calendar kind) and never "Other".
    expect(
      GRANT_SUBJECT_GROUPS.filter((g) => g.subjects.includes("event")).map(
        (g) => g.id
      )
    ).toEqual(["activity"]);
  });

  it("every catalog subject has a description", () => {
    const subjects = new Set(
      [...GRANT_SUBJECT_CATALOG, ...AGENT_GRANT_CATALOG].map((s) => s.subject)
    );
    expect(subjects.size).toBeGreaterThan(10);
    for (const subject of subjects)
      expect(GRANT_SUBJECT_DESCRIPTIONS[subject]?.trim(), subject).toBeTruthy();
  });

  // Access in pod admin P0 (29 Nov 2026): a computer's worker needs to see
  // agents and tools, and the key editor had no row for either ("Other").
  it("Agents and tools is its own section: agents, skills, tools, installations, preferences", () => {
    const agents = buildGrantSections({
      draft: { permissions: ["agent.read", "tool.read"] },
    }).find((s) => s.id === "agents");
    expect(agents).toMatchObject({ label: "Agents and tools", grantedRows: 2 });
    expect(agents?.rows.map((r) => [r.key, r.label, r.actions])).toEqual([
      ["agent", "Agents", ["read", "update"]],
      ["skill", "Skills", ["read", "create", "update", "delete"]],
      ["tool", "Tools", ["read", "create", "update", "delete"]],
      // Every read family (3 Dec 2026): read only until a door checks a write.
      ["command", "Commands", ["read"]],
      ["installation", "Installations", ["read"]],
      ["source", "Sources", ["read"]],
      ["messaging", "Messaging accounts", ["read"]],
      ["role", "Access roles", ["read"]],
      ["preference", "Preferences", ["read", "update"]],
    ]);
    expect(agents?.rows.map((r) => r.granted)).toEqual([
      ["read"],
      [],
      ["read"],
      [],
      [],
      [],
      [],
      [],
      [],
    ]);
    // No catalog subject falls into "Other" any more.
    expect(
      buildGrantSections({ draft: { permissions: [] } }).map((s) => s.id)
    ).not.toContain("other");
  });
});

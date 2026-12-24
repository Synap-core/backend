/**
 * A capture read as what it saves (plan 3.2, founder 29 Nov 2026). The row is
 * the pod's real shape: `entity/import.graph`, `graphSource: "capture"` on
 * the flat payload, `review.graph` as `buildProposalGraph` projects it (live
 * proposal 73537ae8: three decisions, titled "Import" on the review page).
 */
import { describe, expect, it } from "vitest";
import { captureTitle, captureView } from "./capture.js";
import { proposalHeading } from "./title.js";

const entity = (ref: string, profileSlug: string, title: string) => ({
  ref,
  profileSlug,
  title,
  propertyCount: 1,
  hasContent: false,
});

const graph = (entities: unknown[], extra: Record<string, unknown> = {}) => ({
  entities,
  relations: [],
  entityCount: entities.length,
  relationCount: 0,
  facetCount: 0,
  ...extra,
});

const payload = { operations: [], source: "agent", graphSource: "capture" };

const row = (
  entities: unknown[],
  summary: string | null = "Founder decisions from the UI pass (27 Nov)",
  extra: Record<string, unknown> = {}
) => ({
  targetType: "entity",
  targetName: null,
  proposalType: "import.graph",
  data: payload,
  request: { data: payload, summary },
  review: { graph: graph(entities, extra) },
});

const DECISIONS = [
  entity("$op0", "decision", "Ship the page first"),
  entity("$op1", "decision", "Key-matched session updates"),
  entity("$op2", "decision", "Readings live in types"),
];

describe("the capture title says what it saves", () => {
  it("one kind, counted through the vocabulary's plural: 'Save 3 decisions'", () => {
    const h = proposalHeading(row(DECISIONS), payload);
    expect(h.heading).toBe("Save 3 decisions");
    expect(h.title).toBe("Save 3 decisions");
    expect(h.heading).not.toMatch(/Import/);
  });

  it("two kinds are both counted; more are counted as items", () => {
    const two = [...DECISIONS, entity("$op3", "note", "Context")];
    expect(proposalHeading(row(two), payload).heading).toBe(
      "Save 3 decisions and 1 note"
    );
    const three = [...two, entity("$op4", "person", "Ada")];
    expect(proposalHeading(row(three), payload).heading).toBe("Save 5 items");
  });

  it("one record is named, its kind said once in the header's words", () => {
    const h = proposalHeading(row([DECISIONS[0]]), payload);
    expect(h.heading).toBe('Save Decision "Ship the page first"');
    expect(h.title).toBe('Save "Ship the page first"');
  });

  it("the agent's summary wins when it names what is saved", () => {
    const named = "Decisions: Ship the page first, and two more";
    expect(proposalHeading(row(DECISIONS, named), payload).heading).toBe(named);
  });

  it("a record the graph only links to is not saved, so it is not counted", () => {
    const linked = {
      ...entity("$op9", "person", "Ada"),
      existingEntityId: "4f0c2a1e-1d2b-4c3d-8e9f-0a1b2c3d4e5f",
    };
    expect(proposalHeading(row([...DECISIONS, linked]), payload).heading).toBe(
      "Save 3 decisions"
    );
  });
});

describe("what is not a capture keeps its title", () => {
  it("the same type from another producer (a process's app)", () => {
    const app = { operations: [], graphSource: "playbook_app" };
    const h = proposalHeading(
      { ...row(DECISIONS), data: app, request: { data: app, summary: null } },
      app
    );
    expect(h.heading).toBe("Import");
  });

  it("no graph projection (a row arriving by socket): no capture reading", () => {
    expect(captureView({ data: payload }, payload)).toBeNull();
    const { review: _review, ...bare } = row(DECISIONS);
    expect(proposalHeading(bare, payload).heading).toBe("Import");
  });

  it("a graph carrying more than records (a plan, a skill) is not counted as records", () => {
    expect(
      captureView(row(DECISIONS, null, { isPlan: true }), payload)
    ).toBeNull();
    expect(
      captureView(
        row(DECISIONS, null, { skills: [{ ref: "s1", name: "x" }] }),
        payload
      )
    ).toBeNull();
    // An empty part is no part.
    expect(
      captureView(row(DECISIONS, null, { skills: [] }), payload)
    ).not.toBeNull();
  });

  it("a graph that creates nothing (links between existing records only)", () => {
    const linked = {
      ...entity("$op0", "person", "Ada"),
      existingEntityId: "4f0c2a1e-1d2b-4c3d-8e9f-0a1b2c3d4e5f",
    };
    expect(captureView(row([linked]), payload)).toBeNull();
  });
});

describe("captureView groups the records by kind, largest first", () => {
  it("keeps each record's title, in the graph's order", () => {
    const view = captureView(
      row([entity("$a", "note", "N1"), ...DECISIONS]),
      payload
    )!;
    expect(view.groups.map((g) => [g.kind, g.names.length])).toEqual([
      ["decision", 3],
      ["note", 1],
    ]);
    expect(view.groups[0]!.names[0]).toBe("Ship the page first");
  });

  it("its own heading handed back as the summary reads as the reading (the pod serves it)", () => {
    // The pod's display door titles a one-record capture with the heading and
    // serves it as `request.summary`; pod admin hands that back here.
    const one = row([DECISIONS[0]]);
    const served = proposalHeading(one, payload).heading;
    expect(served).toBe('Save Decision "Ship the page first"');
    const again = proposalHeading(
      { ...one, request: { data: payload, summary: served } },
      payload
    );
    expect(again.heading).toBe(served);
    expect(again.title).toBe('Save "Ship the page first"');
  });

  it("a summary too short to name anything never wins by accident", () => {
    const view = captureView(row([entity("$a", "note", "AI")]), payload)!;
    expect(captureTitle(view, "Notes about AI tooling").heading).toBe(
      'Save Note "AI"'
    );
  });
});

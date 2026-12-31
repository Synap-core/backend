/**
 * ONE TITLE PER REQUEST (plan 3.1, wave 2). A capture of 3 decisions read
 * "Import" on its page, `Import "<summary>"` in Review and on the desktop
 * Home, and the agent's summary on the phone. The pod's display door
 * (`proposalDisplaySummary`: every proposal read, the MCP replies'
 * `review.summary`) and the needs-you row (`signalFromCluster`) now say what
 * the ONE title reader says (`proposalHeading`), from the same inputs.
 *
 * Grouping does not move: the fingerprint never reads the title, so two
 * proposals that grouped before still group (and two that did not, do not).
 */
import { describe, expect, it } from "vitest";
import { proposalHeading } from "@synap-core/types/proposals/readings";
import {
  buildRequestFromProposal,
  type Proposal,
} from "@synap-core/types/proposals";
import {
  buildObjectActionTitle,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import * as display from "../display.js";
import {
  collapseProposalsToClusters,
  computeProposalFingerprint,
  type ClusterInputRow,
} from "../../../services/proposals/fingerprint.js";
import { signalFromCluster } from "../../../services/signals/needs-you-union.js";

const { buildProposalGraph, proposalDisplaySummary } = display;

const TARGET = "7a3b0c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d";
const STORED = "Founder decisions from the UI pass (27 Nov)";

const decision = (title: string) => ({
  op: "create_entity" as const,
  profileSlug: "decision",
  title,
});

/** The envelope `submitCaptureGraph` stores (flat, `graphSource: "capture"`). */
const captureData = (summary: string = STORED) => ({
  operations: [
    decision("Ship the page first"),
    decision("Key-matched session updates"),
    decision("Readings live in types"),
  ],
  source: "agent",
  graphSource: "capture",
  summary,
});

const captureRow = (
  id: string,
  data: Record<string, unknown> = captureData()
): ClusterInputRow => ({
  id,
  proposalType: "import.graph",
  targetType: "entity",
  targetId: TARGET,
  data,
  createdAt: new Date("2026-11-30T09:00:00Z"),
  workspaceId: null,
});

/** The three doors' titles for one row, each fed as its caller feeds it. */
function titlesOf(row: ClusterInputRow) {
  const request = buildRequestFromProposal(row as unknown as Proposal);
  // The projection the read door draws (`buildProposalReviewModel`).
  const review = { graph: buildProposalGraph(row.data as never) };
  const reader = proposalHeading(
    {
      targetType: row.targetType,
      proposalType: row.proposalType,
      data: row.data,
      request: { data: request.data, summary: request.summary ?? null },
      review,
    },
    request.data
  ).heading;
  const server = proposalDisplaySummary({
    proposalType: row.proposalType,
    request,
    reading: { targetId: row.targetId, data: row.data, review },
  });
  const [cluster] = collapseProposalsToClusters([{ ...row, review }]);
  return { reader, server, needsYou: signalFromCluster(cluster!).title };
}

describe("a capture has one title on every door", () => {
  it("the display door and the needs-you row say what the reader says: 'Save 3 decisions'", () => {
    const t = titlesOf(captureRow("p1"));
    expect(t.reader).toBe("Save 3 decisions");
    expect(t.server).toBe(t.reader);
    expect(t.needsYou).toBe(t.reader);
    expect(t.server).not.toMatch(/Import/);
  });

  it("an agent's summary is the title on no door, even when it names a record", () => {
    const named = "Harmless note about Ship the page first";
    const t = titlesOf(captureRow("p1", captureData(named)));
    expect([t.reader, t.server, t.needsYou]).toEqual([
      "Save 3 decisions",
      "Save 3 decisions",
      "Save 3 decisions",
    ]);
  });

  it("the needs-you read builds the capture's projection itself (`proposalTitleReview`)", () => {
    const row = captureRow("p1");
    const review = display.proposalTitleReview(row);
    expect(review?.graph.entities).toHaveLength(3);
    const [cluster] = collapseProposalsToClusters([{ ...row, review }]);
    expect(signalFromCluster(cluster!).title).toBe("Save 3 decisions");
    // A graph filed by another producer is not a capture: no projection.
    expect(
      display.proposalTitleReview(
        captureRow("p2", { ...captureData(), graphSource: "playbook_app" })
      )
    ).toBeUndefined();
  });
});

describe("other requests keep their titles", () => {
  const MOVE = {
    property: "changeStatus",
    from: { key: "ready", label: "Ready", category: "active" },
    to: { key: "merged", label: "Merged", category: "done" },
    subjectKind: "dev_flow_lab_change",
    subjectName: "lab/dev-flow-lab#7",
  };
  const moveRequest = {
    summary: 'Transition Entity "lab/dev-flow-lab#7"',
    changeType: "update",
    targetType: "entity",
    data: { entityId: TARGET, property: "changeStatus", to: "merged" },
  } as never;

  it("a status move reads as the reader's move on the display door, its title unchanged", () => {
    const reader = proposalHeading(
      {
        targetType: "entity",
        targetName: "lab/dev-flow-lab#7",
        proposalType: "transition",
        statusMove: MOVE,
      },
      { property: "changeStatus", to: "merged" }
    ).heading;
    expect(reader).toBe('Move "lab/dev-flow-lab#7" to Merged');
    expect(
      proposalDisplaySummary({
        proposalType: "transition",
        request: moveRequest,
        targetName: "lab/dev-flow-lab#7",
        reading: { statusMove: MOVE },
      })
    ).toBe(reader);
  });

  it("with no projection (the object graph's names) a move keeps its stored words", () => {
    expect(
      proposalDisplaySummary({
        proposalType: "transition",
        request: moveRequest,
        targetName: "lab/dev-flow-lab#7",
      })
    ).toBe('Transition Entity "lab/dev-flow-lab#7"');
  });

  it("a plain create keeps the agent's own sentence on the display door", () => {
    const said = "Add the milk run for Saturday";
    const request = {
      summary: said,
      changeType: "create",
      targetType: "entity",
      data: { profileSlug: "task", title: "Buy milk" },
    } as never;
    expect(
      proposalDisplaySummary({
        proposalType: "create",
        request,
        targetName: "Buy milk",
        profileSlug: "task",
        reading: { data: { profileSlug: "task", title: "Buy milk" } },
      })
    ).toBe(said);
  });
});

describe("grouping does not move with the title", () => {
  it("a capture's fingerprint ignores its title projection; a refiled capture still groups", () => {
    const row = captureRow("p1");
    const review = { graph: buildProposalGraph(row.data as never) };
    expect(computeProposalFingerprint({ ...row, review } as never)).toBe(
      computeProposalFingerprint(row)
    );
    expect(computeProposalFingerprint(row)).toBe(
      `import.graph\x00entity\x00id:${TARGET}`
    );
    const clusters = collapseProposalsToClusters([
      { ...row, review },
      { ...captureRow("p2"), review },
    ]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.count).toBe(2);
    expect(signalFromCluster(clusters[0]!).title).toBe("Save 3 decisions");
  });

  it("two creates of one name still group, under their unchanged generic title", () => {
    const create = (id: string): ClusterInputRow => ({
      id,
      proposalType: "create",
      targetType: "entity",
      targetId: `00000000-0000-4000-8000-00000000000${id.slice(-1)}`,
      data: { profileSlug: "company", title: "Acme Corp" },
      createdAt: new Date("2026-11-30T09:00:00Z"),
      workspaceId: null,
    });
    const clusters = collapseProposalsToClusters([create("c1"), create("c2")]);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.count).toBe(2);
    expect(clusters[0]!.labelIsHeading).toBeUndefined();
    expect(signalFromCluster(clusters[0]!).title).toBe(
      buildObjectActionTitle({
        action: "create",
        objectKind: "entity",
        objectName: "Acme Corp",
        mood: "imperative",
      })
    );
  });

  it("two different captures stay two rows, each with its own title", () => {
    const other = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
    const clusters = collapseProposalsToClusters([
      captureRow("p1"),
      { ...captureRow("p2"), targetId: other },
    ]);
    expect(clusters).toHaveLength(2);
  });
});

describe('a cluster row names its target when the payload does not (live: 57 bare "Update", 4 "Run Process")', () => {
  const row = (over: Partial<ClusterInputRow>): ClusterInputRow => ({
    id: "p1",
    proposalType: "update",
    targetType: "entity",
    targetId: TARGET,
    data: { data: { entityId: TARGET, properties: { session: "s1" } } },
    createdAt: new Date("2026-12-17T09:00:00Z"),
    workspaceId: null,
    ...over,
  });
  const titleOf = (r: ClusterInputRow) =>
    signalFromCluster(collapseProposalsToClusters([r])[0]!).title;

  it('an entity update reads `Set session on "<PR title>"`', () => {
    expect(
      titleOf(
        row({
          resolvedTarget: {
            name: "backend#2063 feat(sync)",
            kind: "change",
            propertyLabels: { session: "Session" },
          },
        })
      )
    ).toBe('Set session on "backend#2063 feat(sync)"');
  });

  it("an unlabelled property is not named: the generic update, never a raw key", () => {
    expect(
      titleOf(row({ resolvedTarget: { name: "backend#2063", kind: "change" } }))
    ).toBe('Update Change "backend#2063"');
  });

  it("a rename shows the name it asks for, never the old one", () => {
    const title = titleOf(
      row({
        data: { data: { entityId: TARGET, title: "New name" } },
        resolvedTarget: { name: "Old name", kind: "change" },
      })
    );
    expect(title).toContain("New name");
    expect(title).not.toContain("Old name");
  });

  it("a card grouping several updates of one entity does not name one request's properties", () => {
    const resolvedTarget = {
      name: "backend#2063",
      kind: "change",
      propertyLabels: { session: "Session" },
    };
    const [cluster] = collapseProposalsToClusters([
      row({ id: "p1", resolvedTarget }),
      row({ id: "p2", resolvedTarget }),
    ]);
    expect(cluster!.count).toBe(2);
    expect(signalFromCluster(cluster!).title).toBe(
      'Update Change "backend#2063"'
    );
  });

  it("a space update names the space and what it sets", () => {
    const space = row({
      targetType: "workspace",
      data: {
        data: {
          id: TARGET,
          operation: "set_primary_surface",
          primarySurface: { kind: "document" },
        },
        summary: "Update Space",
      },
      resolvedTarget: { name: "Pensée", kind: null },
    });
    expect(titleOf(space)).toBe('Set primary surface on "Pensée"');
    // Two requests in one card: neither one's field.
    const [cluster] = collapseProposalsToClusters([
      space,
      { ...space, id: "p2" },
    ]);
    expect(cluster!.count).toBe(2);
    expect(signalFromCluster(cluster!).title).toBe('Update Space "Pensée"');
  });

  it("a playbook update names the fields it changes", () => {
    const playbook = (patch: Record<string, unknown>) =>
      titleOf(
        row({
          targetType: "playbook",
          data: { data: { id: TARGET, __editBase: {}, ...patch } },
          resolvedTarget: { name: "Ship a change", kind: null },
        })
      );
    const noun = resolveObjectNoun("playbook");
    expect(playbook({ goalTemplate: "g", stages: [] })).toBe(
      'Set goal template, stages on "Ship a change"'
    );
    // Attaching an automation sets no field, and a rename shows the new name.
    expect(playbook({ name: "Ship a change", addAutomationId: TARGET })).toBe(
      `Update ${noun} "Ship a change"`
    );
    expect(playbook({ name: "New name", goalTemplate: "g" })).toBe(
      `Update ${noun} "New name"`
    );
  });

  it("a scheduled playbook run names the playbook", () => {
    const title = titleOf(
      row({
        proposalType: "run",
        targetType: "playbook",
        data: { data: { playbookId: TARGET, params: {} } },
        resolvedTarget: { name: "Unfold a thought", kind: null },
      })
    );
    expect(title).toContain('"Unfold a thought"');
  });

  it("a rule is a Rule, not a Tool", () => {
    const title = titleOf(
      row({
        targetType: "skill",
        data: { data: { body: "x" } },
        resolvedTarget: { name: "github-ci", kind: "rule" },
      })
    );
    expect(title).toBe('Update Rule "github-ci"');
  });

  it("a composite create's summary does not double the verb", () => {
    const summary = 'Create Knowledge "Worktrees need symlinks" + 2 more';
    const title = titleOf(
      row({
        proposalType: "create",
        data: { summary, name: summary },
      })
    );
    expect(title).not.toMatch(/Create Create/);
  });
});

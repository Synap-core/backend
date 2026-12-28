/**
 * A composite's update of a skill names the skill it rewrites and shows what
 * each field holds now (`graph.updates[].targetName`, `fields[].before`, read
 * by the pod while the proposal is pending). Rows that rule out a wrong rule:
 * an excerpted before is never diffed against a whole after (the cut would
 * read as removed text); a graph from an older pod, with neither, still draws.
 */
import { describe, expect, it } from "vitest";
import {
  CAN_REACH_LABEL,
  type ProposalReviewGraph,
} from "@synap-core/types/proposals";
import {
  compositeItems,
  turnOnRecords,
  updateDoorsOf,
} from "./composite-parts-model";

const SKILL_ID = "7d4f6c0e-6a1b-4a8e-9a53-3f2b1c0d9e11";
const NEW_BODY = "## Creative director\n\nWrite the new way.";

type Update = NonNullable<ProposalReviewGraph["updates"]>[number];

function graphWith(update: Partial<Update>): ProposalReviewGraph {
  return {
    entities: [],
    relations: [],
    entityCount: 0,
    relationCount: 0,
    facetCount: 0,
    updates: [
      {
        ref: "u1",
        op: "update_skill",
        kind: "skill",
        targetId: SKILL_ID,
        fields: [{ key: "body", value: NEW_BODY, truncated: false }],
        ...update,
      },
    ],
  };
}

const payload = {
  operations: [
    {
      op: "update_skill",
      ref: "u1",
      skillId: SKILL_ID,
      patch: { body: NEW_BODY },
    },
  ],
};

function updateRecord(graph: ProposalReviewGraph) {
  const [item] = compositeItems(graph, payload, () => undefined);
  if (item?.shape !== "record") throw new Error("no record drawn");
  return item.record;
}

describe("compositeItems — an update to a skill", () => {
  it("names the skill in its heading and its door", () => {
    const graph = graphWith({ targetName: "creative-director" });
    const record = updateRecord(graph);
    expect(record.title).toContain("creative-director");
    // The door is the card's (on its frame), never a "Target" row.
    expect(record.fields.find((f) => f.key === "target")).toBeUndefined();
    expect(updateDoorsOf(graph).get("u1")).toEqual({
      kind: "skill",
      id: SKILL_ID,
      objectKind: null,
    });
  });

  it("a whole before: the body reads as what changes", () => {
    const record = updateRecord(
      graphWith({
        fields: [
          {
            key: "body",
            value: NEW_BODY,
            truncated: false,
            before: "## Creative director\n\nWrite the old way.",
            beforeTruncated: false,
          },
        ],
      })
    );
    const body = record.fields.find((f) => f.key === "body");
    expect(body?.after?.kind).toBe("changes");
    expect(body?.before).toBeUndefined();
  });

  it("an excerpted before is shown as it was, beside the whole new body", () => {
    const record = updateRecord(
      graphWith({
        fields: [
          {
            key: "body",
            value: NEW_BODY,
            truncated: false,
            before: "Write the old",
            beforeTruncated: true,
          },
        ],
      })
    );
    const body = record.fields.find((f) => f.key === "body");
    expect(body?.op).toBe("change");
    expect(body?.before).toMatchObject({
      kind: "text",
      text: "Write the old…",
    });
    expect(body?.after).toMatchObject({ kind: "code", text: NEW_BODY });
  });

  it("from a pod that read neither: the noun, and the new body whole", () => {
    const graph = graphWith({});
    const record = updateRecord(graph);
    expect(updateDoorsOf(graph).get("u1")?.id).toBe(SKILL_ID);
    const body = record.fields.find((f) => f.key === "body");
    expect(body?.before).toBeUndefined();
    expect(body?.after).toMatchObject({ kind: "code", text: NEW_BODY });
  });
});

describe("compositeItems — what an acting part can reach", () => {
  const automationGraph = (
    reach?: NonNullable<ProposalReviewGraph["automations"]>[number]["reach"]
  ): ProposalReviewGraph => ({
    entities: [],
    relations: [],
    entityCount: 0,
    relationCount: 0,
    facetCount: 0,
    automations: [
      {
        ref: "beh1",
        name: "Scrape new leads",
        triggerType: "cron",
        bornEnabled: false,
        ...(reach ? { reach } : {}),
      },
    ],
  });
  const automationPayload = {
    operations: [
      {
        op: "create_automation",
        ref: "beh1",
        name: "Scrape new leads",
        triggerType: "cron",
        flowDefinition: {
          nodes: [
            { id: "t", type: "trigger", data: {} },
            {
              id: "n1",
              type: "capability",
              data: { verbId: "apify.run_actor" },
            },
          ],
          edges: [],
        },
      },
    ],
  };
  const automationRecord = (graph: ProposalReviewGraph) => {
    const [item] = compositeItems(graph, automationPayload, () => undefined);
    if (item?.shape !== "record") throw new Error("no record drawn");
    return item.record;
  };

  it("an automation says the hosts and connections its steps reach", () => {
    const record = automationRecord(
      automationGraph({
        hosts: ["api.apify.com"],
        connections: ["Apify"],
        unreadSteps: 0,
      })
    );
    const reach = record.fields.find((f) => f.key === "canReach");
    expect(reach?.label).toBe(CAN_REACH_LABEL);
    expect(reach?.after).toMatchObject({
      kind: "text",
      text: "api.apify.com, your existing Apify connection",
    });
  });

  it("a step the pod could not read is 'not known', never 'nothing'", () => {
    const record = automationRecord(
      automationGraph({ hosts: [], connections: [], unreadSteps: 1 })
    );
    const reach = record.fields.find((f) => f.key === "canReach");
    expect(reach?.after).toMatchObject({ text: "Not known for 1 step" });
  });

  it("not measured (an older pod): no reach fact at all", () => {
    const record = automationRecord(automationGraph());
    expect(record.fields.find((f) => f.key === "canReach")).toBeUndefined();
  });

  it("its step reads as words, never the raw verb id", () => {
    const record = automationRecord(automationGraph());
    const runs = record.fields.find((f) => f.key === "runs");
    expect(JSON.stringify(runs?.after)).toContain("Run actor (Apify)");
    expect(JSON.stringify(runs?.after)).not.toContain("apify.run_actor");
  });

  it("an update says what the skill it rewrites can reach", () => {
    const record = updateRecord(
      graphWith({
        reach: { hosts: ["api.old.example"], connections: [], unreadSteps: 0 },
      })
    );
    const reach = record.fields.find((f) => f.key === "canReach");
    expect(reach?.after).toMatchObject({ text: "api.old.example" });
  });
});

describe("turnOnRecords — what a turn-on request switches on", () => {
  it("an instruction reads as its whole instructions, with no reach", () => {
    const [record] = turnOnRecords({
      skills: [
        {
          id: SKILL_ID,
          name: "Creative director",
          kind: "instruction",
          executionMode: "sandbox",
          body: NEW_BODY,
        },
      ],
      unreadSkills: 0,
    });
    expect(record?.fields.map((f) => f.key)).toEqual(["instructions"]);
    expect(record?.fields[0]?.after).toMatchObject({
      kind: "code",
      text: NEW_BODY,
    });
  });

  it("a box script shows its declaration, not a sandbox reach", () => {
    const [record] = turnOnRecords({
      skills: [
        {
          id: SKILL_ID,
          name: "local_backup",
          kind: "code",
          executionMode: "box",
          code: "console.log(1)",
          box: { hosts: ["backup.example.test"] },
        },
      ],
      unreadSkills: 0,
    });
    expect(record?.fields.map((f) => f.key)).toEqual(["code", "declaration"]);
    expect(record?.fields[1]?.after).toMatchObject({ kind: "code" });
    expect(JSON.stringify(record?.fields[1]?.after)).toContain(
      "backup.example.test"
    );
  });
});

/**
 * A plan's playbook shows what starts it once approved: each activator
 * becomes a live rule, so a card with only its name let a person approve a
 * weekday 7:00 run handed to an agent without seeing it. Rows that rule out
 * the old card: a collector names no subject in words (never an empty kind),
 * a clock reads as its schedule, a hand-off says so, the tools are listed.
 */
describe("compositeItems — a plan's playbook", () => {
  const graph: ProposalReviewGraph = {
    entities: [],
    relations: [],
    entityCount: 0,
    relationCount: 0,
    facetCount: 0,
    playbooks: [
      {
        ref: "digest",
        name: "Morning digest",
        goalTemplate: "Collect what changed overnight",
        subjectProfileSlug: "",
        bornStatus: "active",
        noSubject: true,
        activators: [
          {
            on: "schedule",
            mode: "run",
            cron: "0 7 * * 1-5",
            timezone: "Europe/Paris",
            handToAgentId: "agent-1",
          },
        ],
        tools: ["web_search"],
        stageCount: 2,
      },
    ],
  };

  it("draws the starts, the tools, the steps and the missing subject", () => {
    const items = compositeItems(
      graph,
      { operations: [{ op: "create_playbook", ref: "digest" }] },
      () => undefined
    );
    const record = items.find((i) => i.shape === "record");
    if (record?.shape !== "record") throw new Error("no record drawn");
    const byKey = Object.fromEntries(
      record.record.fields.map((f) => [f.key, JSON.stringify(f.after)])
    );
    expect(byKey.subject).toMatch(/collects on its schedule/);
    expect(byKey.startsOn).toMatch(/handed to the AI/);
    expect(byKey.startsOn).toMatch(/7/);
    expect(byKey.tools).toContain("web_search");
    expect(byKey.stages).toMatch(/2 steps/);
  });
});

describe("compositeItems — an update of an existing record (S3 run 6121331d)", () => {
  const NOTE = "e20904b4-7878-400d-b02f-ad26499544f8";
  const OLD = "#Started_project\n\n3 services: clients normaux";
  const NEW = "#Started_project\n\n3 services: clients normaux et pro";
  const ops = {
    operations: [
      {
        op: "update_entity",
        ref: "c0_src78-fill",
        entityId: NOTE,
        patch: {
          properties: {
            tags: ["Started_project"],
            folder: "5. Projects/Started projects/Hashguard",
          },
        },
      },
      {
        op: "update_entity",
        ref: "c0_src78~text",
        entityId: NOTE,
        patch: { properties: { content: NEW } },
      },
    ],
  };
  // The pod's projection of those two ops: ONE card (`refs`), per property.
  const graph = graphWith({
    ref: "c0_src78-fill",
    refs: ["c0_src78-fill", "c0_src78~text"],
    op: "update_entity",
    kind: "entity",
    profileSlug: "note",
    targetId: NOTE,
    targetName: "Hashguard",
    fields: [
      { key: "tags", value: '["Started_project"]', truncated: false },
      {
        key: "folder",
        value: "5. Projects/Started projects/Hashguard",
        truncated: false,
      },
      { key: "content", value: NEW, truncated: false, before: OLD },
    ],
  });

  it("is one card named by the record, in its own words, each field by its label", () => {
    const items = compositeItems(graph, ops, () => undefined);
    expect(items).toHaveLength(1);
    const card = items[0]!;
    if (card.shape !== "record") throw new Error("not a record");
    expect(card.record.kind).toBe("note");
    expect(card.record.title).toContain("Hashguard");
    expect(card.record.title).not.toMatch(/^Update$/);
    const byKey = new Map(card.record.fields.map((f) => [f.key, f]));
    // Its name is the heading's and its door the card's: no "Target" row
    // marked as added (S3 walk, proposal d9eade6c).
    expect(byKey.has("target")).toBe(false);
    expect(updateDoorsOf(graph).get("c0_src78-fill")).toEqual({
      kind: "entity",
      id: NOTE,
      objectKind: "note",
    });
    expect(byKey.get("folder")!.label).toBe("Folder");
    // A list is tags, never a JSON array.
    expect(byKey.get("tags")!.after).toEqual({
      kind: "tags",
      items: ["Started_project"],
    });
    // The text, before → after, read word by word.
    expect(byKey.get("content")!.after).toMatchObject({ kind: "changes" });
    for (const f of card.record.fields) {
      expect(JSON.stringify(f.after)).not.toContain('{\\"');
    }
  });
});

describe("compositeItems — a record field that was empty (proposal d9eade6c)", () => {
  it("says it was empty when the pod read it so; says nothing when it did not read it", () => {
    const graph = graphWith({
      op: "update_entity",
      kind: "entity",
      profileSlug: "note",
      targetName: "Smart live revolution",
      fields: [
        {
          key: "content",
          value: "## Idées",
          truncated: false,
          beforeEmpty: true,
        },
        { key: "folder", value: "5. Projects", truncated: false },
      ],
    });
    const record = updateRecord(graph);
    const byKey = new Map(record.fields.map((f) => [f.key, f]));
    expect(byKey.get("content")).toMatchObject({ op: "change", before: null });
    expect(byKey.get("folder")!.before).toBeUndefined();
  });
});

describe("compositeItems — a vault import's reused project", () => {
  it("is said as the project the pod holds, never as one to create", () => {
    const [reused, made] = compositeItems(
      {
        ...graphWith({}),
        updates: [],
        projects: [
          {
            ref: "vproject0",
            name: "Hashguard",
            existingProjectId: "40c8eae1-9612-4ea1-906a-e9dcdd32f099",
          },
          { ref: "vproject1", name: "WineSafe" },
        ],
      },
      {},
      () => undefined
    );
    expect(reused).toMatchObject({ record: { op: "update" } });
    expect(made).toMatchObject({ record: { op: "create" } });
  });
});

describe("compositeItems — a plan's document", () => {
  it("says where it goes and who can read it, before its text", () => {
    const storedIn = "Clients: everyone in that space can read it";
    const [item] = compositeItems(
      {
        entities: [],
        relations: [],
        entityCount: 0,
        relationCount: 0,
        facetCount: 0,
        documents: [{ ref: "memo", title: "Memo", storedIn }],
      },
      {
        operations: [
          {
            op: "create_document",
            ref: "memo",
            title: "Memo",
            content: "Text",
          },
        ],
      },
      () => undefined
    );
    if (item?.shape !== "record") throw new Error("no record drawn");
    expect(item.record.fields.map((f) => f.key)).toEqual([
      "storedIn",
      "content",
    ]);
    expect(item.record.fields[0]!.after).toMatchObject({ text: storedIn });
  });
});

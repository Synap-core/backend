import { describe, it, expect } from "vitest";
import {
  matchWorkspaceFromPath,
  resolveItemHome,
  deepStructureImportItems,
  splitForStructure,
  STRUCTURE_TEXT_MAX,
  type StructureCapableClient,
} from "../import-deep.js";
import type { ImportItem } from "../import-items.js";

const WS_A = "11111111-1111-1111-1111-111111111111";
const WS_B = "22222222-2222-2222-2222-222222222222";
const WS_LONG = "33333333-3333-3333-3333-333333333333";

const available = [
  { id: WS_A, name: "Alpha Home" },
  { id: WS_B, name: "Beta" },
  { id: WS_LONG, name: "Beta Extended" },
];

describe("matchWorkspaceFromPath", () => {
  it("matches a path segment case-insensitively", () => {
    expect(
      matchWorkspaceFromPath(
        { path: ["notes", "alpha home", "x"], title: "x" },
        available
      )
    ).toBe(WS_A);
  });

  it("prefers longer workspace names when both could match segments", () => {
    // "Beta Extended" is longer than "Beta" — wins when both present as segments.
    expect(
      matchWorkspaceFromPath(
        { path: ["Beta", "Beta Extended"], title: "n" },
        available
      )
    ).toBe(WS_LONG);
  });

  it("matches title path-like segments", () => {
    expect(
      matchWorkspaceFromPath(
        { path: [], title: "Alpha Home / Meeting notes" },
        available
      )
    ).toBe(WS_A);
  });

  it("returns undefined when no segment matches", () => {
    expect(
      matchWorkspaceFromPath({ path: ["misc"], title: "orphan" }, available)
    ).toBeUndefined();
  });
});

describe("resolveItemHome", () => {
  it("uses structure targetWorkspaceId when in availableWorkspaces", () => {
    expect(
      resolveItemHome(
        { path: ["Alpha Home"], title: "t" },
        { targetWorkspaceId: WS_B },
        available
      )
    ).toEqual({ targetWorkspaceId: WS_B });
  });

  it("ignores unknown structure workspace id and falls back to path", () => {
    expect(
      resolveItemHome(
        { path: ["Alpha Home"], title: "t" },
        { targetWorkspaceId: "00000000-0000-0000-0000-000000000000" },
        available
      )
    ).toEqual({ targetWorkspaceId: WS_A });
  });

  it("stamps projectId only when structure supplies it", () => {
    const projectId = "44444444-4444-4444-4444-444444444444";
    expect(
      resolveItemHome(
        { path: [], title: "t" },
        { targetProjectId: projectId },
        available
      )
    ).toEqual({ projectId });
  });

  it("omits home when no signals", () => {
    expect(resolveItemHome({ path: [], title: "t" }, {}, available)).toEqual(
      {}
    );
  });
});

function item(partial: Partial<ImportItem> & { title: string }): ImportItem {
  return {
    path: [],
    metadata: {},
    body: "body text",
    links: [],
    labels: [],
    ...partial,
  };
}

describe("deepStructureImportItems multi-home stamping", () => {
  it("stamps create_entity + provenance with structure home; first wins on dup", async () => {
    const client: StructureCapableClient = {
      async structure({ text }) {
        if (text.includes("NOTE_A")) {
          return {
            entities: [
              {
                tempId: "t1",
                profileSlug: "task",
                title: "Shared Task",
                confidence: 0.9,
              },
            ],
            relations: [],
            targetWorkspaceId: WS_A,
            targetProjectId: "55555555-5555-5555-5555-555555555555",
          };
        }
        // Second note extracts the same entity but routes to WS_B — first wins.
        return {
          entities: [
            {
              tempId: "t1",
              profileSlug: "task",
              title: "Shared Task",
              confidence: 0.9,
            },
          ],
          relations: [],
          targetWorkspaceId: WS_B,
        };
      },
    };

    const result = await deepStructureImportItems(
      [
        item({ title: "Note A", body: "NOTE_A content", path: [] }),
        item({ title: "Note B", body: "NOTE_B content", path: ["Beta"] }),
      ],
      client,
      {
        validSlugs: new Set(["task", "note"]),
        availableWorkspaces: available,
        availableProjects: [
          { id: "55555555-5555-5555-5555-555555555555", name: "P" },
        ],
      },
      { logger: { warn: () => {} } }
    );

    const creates = result.operations.filter((o) => o.op === "create_entity");
    const shared = creates.find((o) => o.title === "Shared Task");
    expect(shared?.targetWorkspaceId).toBe(WS_A);
    expect(shared?.projectId).toBe("55555555-5555-5555-5555-555555555555");

    const srcA = creates.find((o) => o.ref === "src0");
    expect(srcA?.targetWorkspaceId).toBe(WS_A);
    expect(srcA?.projectId).toBe("55555555-5555-5555-5555-555555555555");

    // Provenance for note B still gets B's home (path heuristic / structure).
    const srcB = creates.find((o) => o.ref === "src1");
    expect(srcB?.targetWorkspaceId).toBe(WS_B);

    expect(result.stats.duplicatesMerged).toBe(1);
    expect(result.stats.homesByWorkspace[WS_A]).toBeGreaterThanOrEqual(2); // src0 + shared
    expect(result.stats.homesByWorkspace[WS_B]).toBe(1); // src1 only
  });

  it("path-heuristic homes when structure omits workspace", async () => {
    const client: StructureCapableClient = {
      async structure() {
        return {
          entities: [
            {
              tempId: "t1",
              profileSlug: "note",
              title: "From Path",
              // A record of its own (a title alone is not made: extracted-records.ts).
              description: "Its own words, not a copy of the note.",
              properties: { topic: "own" },
              confidence: 1,
            },
          ],
          relations: [],
        };
      },
    };

    const result = await deepStructureImportItems(
      [item({ title: "x", body: "hello", path: ["Alpha Home", "inbox"] })],
      client,
      {
        validSlugs: new Set(["note"]),
        availableWorkspaces: available,
        includeProvenance: false,
      },
      { logger: { warn: () => {} } }
    );

    const ent = result.operations.find(
      (o) => o.op === "create_entity" && o.title === "From Path"
    );
    expect(ent && ent.op === "create_entity" && ent.targetWorkspaceId).toBe(
      WS_A
    );
    expect(result.stats.homesByWorkspace[WS_A]).toBe(1);
    expect(result.stats.homesByWorkspace.podWide).toBeUndefined();
  });

  it("keeps pod-wide when no signals", async () => {
    const client: StructureCapableClient = {
      async structure() {
        return {
          entities: [
            {
              tempId: "t1",
              profileSlug: "note",
              title: "Lonely",
              // A record of its own (a title alone is not made: extracted-records.ts).
              description: "Its own words, not a copy of the note.",
              properties: { topic: "own" },
              confidence: 1,
            },
          ],
          relations: [],
        };
      },
    };

    const result = await deepStructureImportItems(
      [item({ title: "x", body: "hello", path: [] })],
      client,
      {
        validSlugs: new Set(["note"]),
        availableWorkspaces: available,
        includeProvenance: false,
      },
      { logger: { warn: () => {} } }
    );

    const ent = result.operations.find((o) => o.op === "create_entity");
    expect(ent?.op).toBe("create_entity");
    if (ent?.op === "create_entity") {
      expect(ent.targetWorkspaceId).toBeUndefined();
    }
    expect(result.stats.homesByWorkspace).toEqual({ podWide: 1 });
  });
});

describe("deepStructureImportItems: a named run space, a failed note, same-title notes", () => {
  const routesToB: StructureCapableClient = {
    async structure() {
      return {
        entities: [
          {
            tempId: "t1",
            profileSlug: "note",
            title: "Extracted",
            // A record of its own (a title alone is not made: extracted-records.ts).
            description: "Its own words, not a copy of the note.",
            properties: { topic: "own" },
            confidence: 1,
          },
        ],
        relations: [],
        targetWorkspaceId: WS_B,
      };
    },
  };

  it("a run that names its space reads neither the model's space nor the folder's", async () => {
    const result = await deepStructureImportItems(
      [
        item({ title: "x", body: "one", path: ["Alpha Home"] }),
        item({ title: "y", body: "two", path: [], homeWorkspaceId: WS_LONG }),
      ],
      routesToB,
      {
        validSlugs: new Set(["note"]),
        availableWorkspaces: available,
        runWorkspaceId: WS_A,
      },
      { logger: { warn: () => {} } }
    );
    const creates = result.operations.filter((o) => o.op === "create_entity");
    // Item x: no home of its own, so the run's space applies (no pin).
    const src0 = creates.find((o) => o.ref === "src0");
    expect(src0?.op === "create_entity" && src0.targetWorkspaceId).toBeFalsy();
    // Item y names its own home (--home-map): that still wins.
    const src1 = creates.find((o) => o.ref === "src1");
    expect(src1?.op === "create_entity" && src1.targetWorkspaceId).toBe(
      WS_LONG
    );
    expect(result.stats.homesByWorkspace[WS_B]).toBeUndefined();
  });

  it("a note the model could not structure is still imported as itself, and named", async () => {
    const client: StructureCapableClient = {
      async structure({ text }) {
        if (text.includes("LONG")) return null; // timeout, twice
        return {
          entities: [
            {
              tempId: "t1",
              profileSlug: "note",
              title: "Atom",
              description: "Its own words, not a copy of the note.",
              properties: { topic: "own" },
              confidence: 1,
            },
          ],
          relations: [],
        };
      },
    };
    const result = await deepStructureImportItems(
      [
        item({ title: "Short", body: "short body" }),
        item({
          title: "Long",
          body: "LONG body kept whole",
          path: ["Eco"],
          tags: ["Cours"],
          sourceFile: "Eco/Long.md",
        }),
        item({ title: "Empty", body: "  " }),
      ],
      client,
      { validSlugs: new Set(["note"]) },
      { logger: { warn: () => {} } }
    );
    const long = result.operations.find(
      (o) => o.op === "create_entity" && o.ref === "src1"
    );
    expect(long?.op).toBe("create_entity");
    if (long?.op === "create_entity") {
      expect(long.title).toBe("Long");
      expect(long.content).toBe("LONG body kept whole");
      expect(long.properties).toEqual({ folder: "Eco", tags: ["Cours"] });
    }
    expect(result.stats.itemsFailed).toBe(0);
    expect(result.stats.itemsProcessed).toBe(2);
    expect(result.stats.notStructured).toEqual(["Eco/Long.md"]);
    expect(result.stats.sourceDocCount).toBe(2);
  });

  it("keeps a note's frontmatter as properties and names the empty files it skipped", async () => {
    const client: StructureCapableClient = {
      async structure() {
        return { entities: [], relations: [] };
      },
    };
    const result = await deepStructureImportItems(
      [
        item({
          title: "Quel mode",
          body: "Points a juger",
          path: ["4. Questionnements"],
          metadata: { Closed: false, tags: ["Reflexions"] },
          tags: ["Reflexions"],
        }),
        item({ title: "Schemas", body: "", sourceFile: "Ethica/Schemas.md" }),
      ],
      client,
      { validSlugs: new Set(["note"]) },
      { logger: { warn: () => {} } }
    );
    const note = result.operations.find(
      (o) => o.op === "create_entity" && o.ref === "src0"
    );
    expect(note?.op === "create_entity" && note.properties).toEqual({
      Closed: false,
      folder: "4. Questionnements",
      tags: ["Reflexions"],
    });
    expect(result.stats.emptySkipped).toEqual(["Ethica/Schemas.md"]);
    expect(result.stats.itemsFailed).toBe(0);
  });

  it("a note's links start at that note, not at another note with the same title", async () => {
    const client: StructureCapableClient = {
      async structure() {
        return { entities: [], relations: [] };
      },
    };
    const result = await deepStructureImportItems(
      [
        item({
          title: "IA",
          body: "first IA links to Target",
          path: ["Writings"],
          links: [{ targetName: "Target" }],
        }),
        item({ title: "IA", body: "second IA", path: ["Info"] }),
        item({ title: "Target", body: "the target" }),
      ],
      client,
      { validSlugs: new Set(["note"]) },
      { logger: { warn: () => {} } }
    );
    const refs = result.operations.filter(
      (o) => o.op === "create_relation" && o.type === "references"
    );
    expect(refs).toEqual([
      {
        op: "create_relation",
        type: "references",
        sourceRef: "src0",
        targetRef: "src2",
      },
    ]);
  });
});

describe("a note longer than the structure door reads", () => {
  it("is cut between sections, never over the limit, nothing lost", () => {
    const section = (h: string) => `## ${h}\n` + "word ".repeat(700);
    const body = [section("A"), section("B"), section("C")].join("\n");
    const parts = splitForStructure(body, 4000);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(4000);
    expect(parts[1]!.startsWith("## B")).toBe(true);
    const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
    expect(parts.reduce((n, p) => n + words(p), 0)).toBe(words(body));
    // One unbroken paragraph is cut at a space.
    const long = "x ".repeat(5000);
    for (const p of splitForStructure(long, 3000))
      expect(p.length).toBeLessThanOrEqual(3000);
    expect(splitForStructure("short", 3000)).toEqual(["short"]);
  });

  it("is read part by part and its parts' records join the note's graph", async () => {
    const seen: number[] = [];
    let n = 0;
    const client: StructureCapableClient = {
      async structure({ text }) {
        seen.push(text.length);
        const k = n++;
        return {
          entities: [
            {
              tempId: "t1",
              profileSlug: "task",
              title: `Task ${k}`,
              confidence: 1,
            },
            {
              tempId: "t2",
              profileSlug: "note",
              title: `Idea ${k}`,
              // A record of its own (a title alone is not made: extracted-records.ts).
              description: "Its own words, not a copy of the note.",
              properties: { topic: "own" },
              confidence: 1,
            },
          ],
          relations: [
            {
              sourceTempId: "t1",
              targetTempId: "t2",
              relationType: "relates_to",
            },
          ],
        };
      },
    };
    const body = [
      "## One",
      "a ".repeat(3000),
      "## Two",
      "b ".repeat(3000),
    ].join("\n");
    const result = await deepStructureImportItems(
      [item({ title: "Long", body, sourceFile: "Long.md" })],
      client,
      { validSlugs: new Set(["note", "task"]) },
      { logger: { warn: () => {} } }
    );
    expect(seen.length).toBe(2);
    for (const len of seen) expect(len).toBeLessThanOrEqual(STRUCTURE_TEXT_MAX);
    const titles = result.operations.flatMap((o) =>
      o.op === "create_entity" ? [o.title] : []
    );
    expect(titles).toEqual(
      expect.arrayContaining(["Long", "Task 0", "Idea 0", "Task 1", "Idea 1"])
    );
    const note = result.operations.find(
      (o) => o.op === "create_entity" && o.ref === "src0"
    );
    expect(note?.op === "create_entity" && note.content).toBe(body);
    // Each part's own link stayed apart in the merge (counted, not filed).
    expect(result.stats.aiLinksDropped).toBe(2);
    expect(result.stats.notStructured).toEqual([]);
  });
});

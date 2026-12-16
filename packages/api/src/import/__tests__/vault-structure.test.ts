/**
 * `planVaultStructure` (decision 99b638b1): a vault's project folders become
 * proposed projects (ticked when the folder note confirms them), and its
 * views are saved filters with a stable key. Pure: the fixture is a vault of
 * markdown notes laid out as the import reads them.
 */
import { describe, it, expect } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { vaultViewKey } from "@synap-core/types/imports";
import { buildCorpusMap, planFolderHandling } from "../corpus-map.js";
import {
  planVaultStructure,
  type VaultStructureInput,
} from "../vault-structure.js";

const WS = "11111111-1111-1111-1111-111111111111";

type Note = {
  path: string[];
  title: string;
  metadata?: Record<string, unknown>;
  kind?: string;
  date?: string;
};

/** A vault: Projects/ holds WineSafe (folder note with frontmatter) and Empire (no folder note). */
const VAULT: Note[] = [
  {
    path: ["5. Projects", "WineSafe"],
    title: "WineSafe",
    metadata: { type: "project", goal: "Ship v1" },
  },
  { path: ["5. Projects", "WineSafe"], title: "Pitch" },
  { path: ["5. Projects", "WineSafe"], title: "Pricing" },
  { path: ["5. Projects", "WineSafe", "Research"], title: "Competitors" },
  { path: ["5. Projects", "Empire"], title: "Plot" },
  { path: ["5. Projects", "Empire"], title: "Characters" },
  { path: ["5. Projects", "Empire"], title: "World" },
  { path: ["5. Projects", "Tiny"], title: "Only one" },
  { path: ["Z_Ressources"], title: "Books" },
  { path: ["Z_Ressources"], title: "Papers" },
  { path: ["Z_Ressources", "Sub"], title: "Talks" },
  { path: ["Daily"], title: "2024-03-01", date: "2024-03-01" },
  { path: ["Daily"], title: "2024-03-02", date: "2024-03-02" },
  { path: ["Daily"], title: "2024-03-03", date: "2024-03-03" },
];

function build(
  notes: Note[],
  extra: Partial<VaultStructureInput> = {},
  people = 0
): VaultStructureInput {
  const items = notes.map((n) => ({
    path: n.path,
    title: n.title,
    metadata: n.metadata ?? {},
    sourceFile: [...n.path, `${n.title}.md`].join("/"),
  }));
  const operations: CompositeProposalOperation[] = notes.map((n, i) => ({
    op: "create_entity",
    ref: `src${i}`,
    profileSlug: n.kind ?? "note",
    title: n.title,
    properties: {
      folder: n.path.join("/"),
      ...(n.date ? { date: n.date } : {}),
    },
  }));
  // Records drawn out of the first WineSafe note (people), referenced by it.
  for (let k = 0; k < people; k++) {
    operations.push({
      op: "create_entity",
      ref: `e${k}`,
      profileSlug: "person",
      title: `Person ${k}`,
    });
    operations.push({
      op: "create_relation",
      type: "references",
      sourceRef: "src1",
      targetRef: `e${k}`,
    });
  }
  const corpusMap = buildCorpusMap(
    items.map((it) => ({ pathSegments: it.path, title: it.title }))
  );
  const folders = planFolderHandling(items, corpusMap, (i) => `src${i}`);
  return {
    items,
    refOfItem: (i) => `src${i}`,
    operations,
    corpusMap,
    folderHandling: folders.corpusMap.folderHandling,
    workspaceId: WS,
    existingProjects: [],
    heldViewKeys: new Set(),
    kindPlural: (slug) => `${slug[0]!.toUpperCase()}${slug.slice(1)}s`,
    ...extra,
  };
}

describe("planVaultStructure: projects", () => {
  it("proposes each project folder with 3+ notes; confirmed ones start ticked", () => {
    const plan = planVaultStructure(build(VAULT));
    const byName = new Map(plan.structure.projects.map((p) => [p.name, p]));
    expect([...byName.keys()].sort()).toEqual(["Empire", "WineSafe"]);
    // WineSafe: its folder note says `type: project` → ticked, no disposition.
    const wine = byName.get("WineSafe")!;
    expect(wine).toMatchObject({
      signal: "frontmatter",
      tickedByDefault: true,
      notes: 4,
      folder: "5. Projects/WineSafe",
      existingProjectId: null,
    });
    expect(plan.dispositions[wine.ref]).toBeUndefined();
    // Empire: only its place → filed unticked (not a reviewer's denial).
    const empire = byName.get("Empire")!;
    expect(empire).toMatchObject({ signal: "folder", tickedByDefault: false });
    expect(plan.dispositions[empire.ref]).toEqual({
      status: "reject",
      reasonCode: "not_confirmed",
    });
    // The "Projects" container is never one, nor a 1-note folder.
    expect(byName.has("5. Projects")).toBe(false);
    expect(byName.has("Tiny")).toBe(false);
  });

  it("is resilient, takes the folder note as subject and the goal as description", () => {
    const plan = planVaultStructure(build(VAULT));
    const op = plan.operations.find(
      (o) => o.op === "create_project" && o.name === "WineSafe"
    );
    expect(op).toMatchObject({
      op: "create_project",
      resilient: true,
      subjectRef: "src0",
      description: "Ship v1",
    });
  });

  it("files every note under the folder and the records drawn from them into it", () => {
    const plan = planVaultStructure(build(VAULT, {}, 2));
    const wine = plan.structure.projects.find((p) => p.name === "WineSafe")!;
    const filed = plan.operations.flatMap((o) =>
      o.op === "create_entity" && o.projectRef === wine.ref ? [o.ref] : []
    );
    expect(filed.sort()).toEqual(["e0", "e1", "src0", "src1", "src2", "src3"]);
    // A note outside any project is filed into none.
    const books = plan.operations.find(
      (o) => o.op === "create_entity" && o.title === "Books"
    );
    expect(books && "projectRef" in books ? books.projectRef : undefined).toBe(
      undefined
    );
  });

  it("never re-files an op that already names a project (the model's pick)", () => {
    const input = build(VAULT);
    input.operations = input.operations.map((o) =>
      o.op === "create_entity" && o.ref === "src1"
        ? { ...o, projectId: "pod-project" }
        : o
    );
    const plan = planVaultStructure(input);
    const op = plan.operations.find(
      (o) => o.op === "create_entity" && o.ref === "src1"
    );
    expect(op).toMatchObject({ projectId: "pod-project" });
    expect(op && "projectRef" in op ? op.projectRef : undefined).toBe(
      undefined
    );
  });

  it("reuses a pod project of the same name, spelled as the pod spells it, and keeps its subject", () => {
    const plan = planVaultStructure(
      build(VAULT, {
        existingProjects: [{ id: "p-1", name: "winesafe" }],
      })
    );
    const wine = plan.structure.projects.find(
      (p) => p.existingProjectId === "p-1"
    )!;
    expect(wine.name).toBe("winesafe");
    const op = plan.operations.find(
      (o) => o.op === "create_project" && o.ref === wine.ref
    );
    expect(op).toMatchObject({ name: "winesafe" });
    expect(op && "subjectRef" in op ? op.subjectRef : undefined).toBe(
      undefined
    );
  });

  it("a key that may not make a project proposes none and says why", () => {
    const plan = planVaultStructure(
      build(VAULT, { withheld: { projects: "no project.create" } })
    );
    expect(plan.structure.projects).toEqual([]);
    expect(plan.operations.some((o) => o.op === "create_project")).toBe(false);
    expect(plan.structure.withheld?.projects).toBe("no project.create");
  });
});

describe("planVaultStructure: nested project folders", () => {
  // Under "5. Projects": an essay whose chapters are folders of their own,
  // and an idea folder holding a sub-folder with its own folder note.
  const NESTED: Note[] = [
    ...["Intro", "Plan", "Sources"].map((title) => ({
      path: ["5. Projects", "Essay"],
      title,
    })),
    ...["One", "Two", "Three"].map((title) => ({
      path: ["5. Projects", "Essay", "Drafts"],
      title,
    })),
    { path: ["5. Projects", "Ideas"], title: "Inbox" },
    { path: ["5. Projects", "Ideas", "Rocket"], title: "Rocket" },
    ...["Engine", "Fuel"].map((title) => ({
      path: ["5. Projects", "Ideas", "Rocket"],
      title,
    })),
  ];

  it("a chapter folder is part of its project; a confirmed sub-folder is its own", () => {
    const plan = planVaultStructure(build(NESTED));
    const byName = new Map(plan.structure.projects.map((p) => [p.name, p]));
    expect([...byName.keys()].sort()).toEqual(["Essay", "Rocket"]);
    expect(byName.get("Essay")).toMatchObject({
      notes: 6,
      signal: "folder",
    });
    expect(byName.get("Rocket")).toMatchObject({
      notes: 3,
      signal: "folder-note",
      tickedByDefault: true,
    });
  });
});

describe("planVaultStructure: views are saved filters with a stable key", () => {
  it("never lists ids; every view carries its stable key", () => {
    const plan = planVaultStructure(build(VAULT, {}, 5));
    const views = plan.operations.filter((o) => o.op === "create_view");
    expect(views.length).toBeGreaterThan(0);
    for (const v of views) {
      if (v.op !== "create_view") continue;
      expect(v.entityRefs).toBeUndefined();
      expect(v.stableKey).toMatch(/^import-view:/);
    }
  });

  it("one list per kind with 5+ new records, in the import's space", () => {
    const plan = planVaultStructure(build(VAULT, {}, 5));
    const kinds = plan.structure.views.filter((v) => v.basis === "kind");
    expect(kinds.map((v) => [v.kind, v.records])).toEqual([
      ["note", VAULT.length],
      ["person", 5],
    ]);
    const op = plan.operations.find(
      (o) => o.op === "create_view" && o.ref === kinds[1]!.ref
    );
    expect(op).toMatchObject({
      name: "Persons",
      workspaceId: WS,
      scopeProfileSlugs: ["person"],
      stableKey: vaultViewKey("kind", "person"),
    });
  });

  it("one list per project, pinned to it; an unticked project's list starts unticked", () => {
    const plan = planVaultStructure(build(VAULT));
    for (const p of plan.structure.projects) {
      expect(p.viewRef).not.toBeNull();
      const view = plan.structure.views.find((v) => v.ref === p.viewRef)!;
      expect(view).toMatchObject({
        basis: "project",
        projectRef: p.ref,
        tickedByDefault: p.tickedByDefault,
      });
      const op = plan.operations.find(
        (o) => o.op === "create_view" && o.ref === p.viewRef
      );
      expect(op).toMatchObject({ projectRef: p.ref });
      // It follows its project: no disposition of its own.
      expect(plan.dispositions[view.ref]).toBeUndefined();
    }
  });

  it("a calendar of the dated notes", () => {
    const plan = planVaultStructure(build(VAULT));
    const cal = plan.operations.find(
      (o) => o.op === "create_view" && o.viewType === "calendar"
    );
    expect(cal).toMatchObject({
      scopeProfileSlugs: ["note"],
      filters: [{ field: "properties.date", operator: "is_not_empty" }],
      config: { dateField: "date" },
      stableKey: vaultViewKey("calendar", "note"),
    });
  });

  it("a list per outermost resource folder, by folder prefix", () => {
    const plan = planVaultStructure(build(VAULT));
    const folder = plan.structure.views.filter((v) => v.basis === "folder");
    expect(folder.map((v) => [v.folder, v.records])).toEqual([
      ["Z_Ressources", 3],
    ]);
    const op = plan.operations.find(
      (o) => o.op === "create_view" && o.ref === folder[0]!.ref
    );
    expect(op).toMatchObject({
      filters: [
        {
          field: "properties.folder",
          operator: "starts_with",
          value: "Z_Ressources",
        },
      ],
    });
  });

  it("a key the space already holds is not proposed again (a re-import)", () => {
    const held = new Set([
      vaultViewKey("kind", "note"),
      vaultViewKey("calendar", "note"),
      vaultViewKey("folder", "Z_Ressources"),
      vaultViewKey("project", "WineSafe"),
    ]);
    const plan = planVaultStructure(build(VAULT, { heldViewKeys: held }));
    const keys = plan.operations.flatMap((o) =>
      o.op === "create_view" ? [o.stableKey] : []
    );
    for (const k of held) expect(keys).not.toContain(k);
    expect(keys).toContain(vaultViewKey("project", "Empire"));
  });

  it("an import with no space makes only project lists, and says why", () => {
    const plan = planVaultStructure(build(VAULT, { workspaceId: null }));
    expect(plan.structure.views.every((v) => v.basis === "project")).toBe(true);
    expect(plan.structure.withheld?.views).toMatch(/no space/);
  });
});

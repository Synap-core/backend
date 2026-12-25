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
import {
  planImportIdentities,
  type PodIdentityCandidate,
} from "../import-identities.js";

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
  // Records drawn out of the first WineSafe note (people), derived from it.
  for (let k = 0; k < people; k++) {
    operations.push({
      op: "create_entity",
      ref: `e${k}`,
      profileSlug: "person",
      title: `Person ${k}`,
    });
    operations.push({
      op: "create_relation",
      type: "derived_from",
      sourceRef: `e${k}`,
      targetRef: "src1",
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
    expect(op).toMatchObject({ name: "winesafe", existingProjectId: "p-1" });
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
  // Under "5. Projects": a novel whose parts are folders of their own,
  // and an idea folder holding a sub-folder with its own folder note.
  const NESTED: Note[] = [
    ...["Intro", "Plan", "Sources"].map((title) => ({
      path: ["5. Projects", "Novel"],
      title,
    })),
    ...["One", "Two", "Three"].map((title) => ({
      path: ["5. Projects", "Novel", "Drafts"],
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
    expect([...byName.keys()].sort()).toEqual(["Novel", "Rocket"]);
    expect(byName.get("Novel")).toMatchObject({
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

/** The notes of `titles` are linked by name to records the pod already holds. */
function linking(input: VaultStructureInput, titles: string[]) {
  input.operations = input.operations.map((o, i) =>
    o.op === "create_entity" && o.title && titles.includes(o.title)
      ? { ...o, existingEntityId: `pod-${i}` }
      : o
  );
  return input;
}

describe("planVaultStructure: the founder's vault (S3, proposal de0ca41c)", () => {
  // The real tree, cut down: "5. Projects" (numbered buckets, a writings
  // collection, started projects) and "3. 2nd Brain" (topic folders).
  const n = (path: string, ...titles: string[]): Note[] =>
    titles.map((title) => ({ path: path.split("/"), title }));
  const IDEAS = "5. Projects/1 - Ideas";
  const WRIT = "5. Projects/- Writings";
  const RN = `${WRIT}/La République Numérique`;
  const BRAIN = "3. 2nd Brain";
  const S3: Note[] = [
    ...n(IDEAS, "Notes data storage"),
    ...n(`${IDEAS}/In dev`, "Dev A", "Dev B", "Dev C"),
    ...n(`${IDEAS}/General Optimisation`, "Optim"),
    ...n(
      `${IDEAS}/Small projects/Smart contract dev`,
      "Smart contract dev",
      "Solidity",
      "Audits",
      "Gas"
    ),
    ...n(
      `${IDEAS}/Smart live revolution`,
      "Smart live revolution",
      "Smart city",
      "Co-living smart home",
      "Real estate owning",
      "Home to smart home",
      "Smart home creation",
      "Projet service (smart) home"
    ),
    ...n(
      "5. Projects/2 - Process",
      "Project creation steps",
      "Build a product",
      "Create a team",
      "The 3 product rule"
    ),
    ...n(
      "5. Projects/Started projects/Hashguard",
      "Hashguard",
      "Hashguard Cahier des charges",
      "Hashguard white"
    ),
    ...n(
      "5. Projects/Started projects/WineSafe",
      "Pitch",
      "Pricing",
      "Market",
      "Roadmap"
    ),
    ...n(`${WRIT}/Optimisation d'un monde`, "Intro", "Plan"),
    ...n(`${WRIT}/Optimisation d'un monde/All`, "A1", "A2", "A3", "A4", "A5"),
    ...n(RN, "RN 1", "RN 2", "RN 3", "RN 4"),
    ...n(`${RN}/Analyse`, "Analyse 1", "Analyse 2"),
    ...n(`${RN}/Analyse/1- Clivages`, "Clivage 1", "Clivage 2", "Clivage 3"),
    ...n(`${RN}/Analyse/Trois dimensions`, "Dim 1", "Dim 2", "Dim 3"),
    ...n(BRAIN, "Inbox", "Ideas"),
    ...n(`${BRAIN}/All`, "B1", "B2", "B3", "B4"),
    ...n(`${BRAIN}/Cheat sheet`, "Maths cheat sheet"),
    ...n(`${BRAIN}/Cheat sheet/Productivity`, "P1", "P2", "P3", "P4"),
    ...n(`${BRAIN}/Cheat sheet/Tech`, "Tech cheat sheet"),
    ...n(
      `${BRAIN}/Cheat sheet/Tech/IA prompt`,
      "IA prompt",
      "Prompt 1",
      "Prompt 2",
      "Prompt 3",
      "Prompt 4"
    ),
    ...n(`${BRAIN}/Physic`, "Physic", "Waves", "Optics", "Mechanics"),
  ];
  // As on the pod: three folder notes match records it already held by name.
  const plan = () =>
    planVaultStructure(
      linking(build(S3), ["Hashguard", "Smart live revolution", "IA prompt"])
    );

  it("proposes the vault's projects, a folder note the pod holds included", () => {
    const byName = new Map(plan().structure.projects.map((p) => [p.name, p]));
    expect([...byName.keys()].sort()).toEqual([
      "Hashguard",
      "La République Numérique",
      "Optimisation d'un monde",
      "Smart contract dev",
      "Smart live revolution",
      "WineSafe",
    ]);
    // Confirmed by their folder notes, though the pod held them already.
    expect(byName.get("Hashguard")).toMatchObject({
      signal: "folder-note",
      tickedByDefault: true,
      notes: 3,
    });
    expect(byName.get("Smart live revolution")).toMatchObject({
      signal: "folder-note",
      tickedByDefault: true,
      notes: 7,
    });
    expect(byName.get("Smart contract dev")).toMatchObject({
      signal: "folder-note",
      tickedByDefault: true,
    });
    // Chapters fold into their project, numbered or not.
    expect(byName.get("La République Numérique")).toMatchObject({ notes: 12 });
    expect(byName.get("Optimisation d'un monde")).toMatchObject({ notes: 7 });
  });

  it("a project's subject is the record the pod already holds for its folder note", () => {
    const p = plan();
    const hashguard = p.structure.projects.find((x) => x.name === "Hashguard")!;
    const op = p.operations.find(
      (o) => o.op === "create_project" && o.ref === hashguard.ref
    );
    const note = p.operations.find(
      (o) => o.op === "create_entity" && o.title === "Hashguard"
    );
    expect(note).toMatchObject({ existingEntityId: expect.any(String) });
    expect(op).toMatchObject({
      subjectRef: note && "ref" in note ? note.ref : "",
    });
    // The record the pod holds is not filed again; the new notes are.
    expect(note && "projectRef" in note ? note.projectRef : undefined).toBe(
      undefined
    );
    const filed = p.operations.filter(
      (o) => o.op === "create_entity" && o.projectRef === hashguard.ref
    );
    expect(filed).toHaveLength(2);
  });

  it("never proposes a numbered bucket or a knowledge base's topic folder", () => {
    const names = plan().structure.projects.map((p) => p.name);
    for (const container of [
      "1 - Ideas",
      "2 - Process",
      "All",
      "Productivity",
      "Tech",
      "IA prompt",
      "Small projects",
    ])
      expect(names).not.toContain(container);
  });
});

describe("planVaultStructure: containers", () => {
  it("an unconfirmed folder whose sub-folders are mostly projects is a container", () => {
    const plan = planVaultStructure(
      build([
        { path: ["Projects", "Clients"], title: "Clients overview" },
        { path: ["Projects", "Clients"], title: "Rates" },
        { path: ["Projects", "Clients"], title: "Contracts" },
        ...["Acme", "Kickoff", "Brief"].map((title) => ({
          path: ["Projects", "Clients", "Acme"],
          title,
        })),
        ...["Globex", "Kickoff", "Brief"].map((title) => ({
          path: ["Projects", "Clients", "Globex"],
          title,
        })),
      ])
    );
    expect(plan.structure.projects.map((p) => p.name).sort()).toEqual([
      "Acme",
      "Globex",
    ]);
  });

  it("a container whose folder note says `type: project` is still proposed", () => {
    const plan = planVaultStructure(
      build([
        {
          path: ["Projects", "1 - Launch"],
          title: "1 - Launch",
          metadata: { type: "project" },
        },
        { path: ["Projects", "1 - Launch"], title: "Plan" },
        { path: ["Projects", "1 - Launch"], title: "Budget" },
      ])
    );
    expect(plan.structure.projects.map((p) => p.name)).toEqual(["1 - Launch"]);
  });
});

describe("planVaultStructure: an import's lists show its own records (finding 2757a0e9)", () => {
  const SOURCE = "dir:713bcadadf9e26fb";
  const fromSource = {
    field: "properties.importSource",
    operator: "equals",
    value: SOURCE,
  };

  it("stamps its source on every record it creates, never on one the pod holds", () => {
    const plan = planVaultStructure(
      linking(build(VAULT, { sourceKey: SOURCE }, 2), ["Pitch"])
    );
    for (const o of plan.operations) {
      if (o.op !== "create_entity") continue;
      expect(o.properties?.importSource).toBe(
        o.existingEntityId ? undefined : SOURCE
      );
    }
  });

  it("lists a note matched to a pod record in the import's Notes view", () => {
    const input = build(VAULT, { sourceKey: SOURCE });
    const files = input.items as unknown as Array<{ sourceFile: string }>;
    const identities = (
      properties: Record<string, unknown>,
      sourceByRef = new Map(files.map((f, i) => [`src${i}`, f.sourceFile]))
    ) =>
      planImportIdentities({
        operations: [...input.operations],
        podCandidates: new Map([
          [
            "note|pitch",
            [{ id: "pod-pitch", type: "note", title: "Pitch", properties }],
          ],
        ]),
        signalHits: new Map(),
        sourceByRef,
        sourceKey: SOURCE,
      });
    const filled = (ops: CompositeProposalOperation[]) =>
      ops.flatMap((o) =>
        o.op === "update_entity" && o.entityId === "pod-pitch"
          ? [o.patch.properties ?? {}]
          : []
      )[0] ?? {};

    const plan = planVaultStructure({
      ...input,
      operations: identities({}).operations,
    });
    const list = plan.operations.find(
      (o) => o.op === "create_view" && o.name === "Notes"
    );
    expect(list).toMatchObject({ filters: [fromSource] });
    // What the pod record holds once its fill is approved.
    expect(filled(plan.operations).importSource).toBe(fromSource.value);

    // Another source's record keeps it: its lists still show it.
    expect(
      filled(identities({ importSource: "dir:other" }).operations)
    ).not.toHaveProperty("importSource");
    // A row read from no file of its own is not the vault's note.
    expect(filled(identities({}, new Map()).operations)).not.toHaveProperty(
      "importSource"
    );
  });

  it("counts the pod records it stamps in the kind list, ticked by default", () => {
    // Two vault files the pod already holds: Pitch and Pricing.
    const input = build(VAULT, { sourceKey: SOURCE });
    const files = input.items as unknown as Array<{ sourceFile: string }>;
    const held = (title: string): [string, PodIdentityCandidate[]] => [
      `note|${title.toLowerCase()}`,
      [{ id: `pod-${title}`, type: "note", title, properties: {} }],
    ];
    const identities = planImportIdentities({
      operations: [...input.operations],
      podCandidates: new Map([held("Pitch"), held("Pricing")]),
      signalHits: new Map(),
      sourceByRef: new Map(files.map((f, i) => [`src${i}`, f.sourceFile])),
      sourceKey: SOURCE,
    });
    const plan = planVaultStructure({
      ...input,
      operations: identities.operations,
    });
    const notes = plan.structure.views.find(
      (v) => v.basis === "kind" && v.kind === "note"
    )!;
    // 12 new notes and the 2 the run stamps.
    expect(notes).toMatchObject({
      records: VAULT.length,
      tickedByDefault: true,
    });
    expect(plan.dispositions[notes.ref]).toBeUndefined();
  });

  it("scopes the kind, calendar and folder lists to its source, keyed by it", () => {
    const plan = planVaultStructure(build(VAULT, { sourceKey: SOURCE }, 5));
    const ops = plan.operations.flatMap((o) =>
      o.op === "create_view" ? [o] : []
    );
    const kind = ops.find(
      (o) => o.scopeProfileSlugs?.[0] === "person" && o.viewType === "list"
    );
    expect(kind).toMatchObject({
      filters: [fromSource],
      stableKey: vaultViewKey("kind", `person@${SOURCE}`),
    });
    const cal = ops.find((o) => o.viewType === "calendar");
    expect(cal?.filters).toContainEqual(fromSource);
    expect(cal?.stableKey).toBe(vaultViewKey("calendar", `note@${SOURCE}`));
    const folder = plan.structure.views.find((v) => v.basis === "folder")!;
    const folderOp = ops.find((o) => o.ref === folder.ref);
    expect(folderOp?.filters).toContainEqual(fromSource);
    expect(folderOp?.stableKey).toBe(
      vaultViewKey("folder", `Z_Ressources@${SOURCE}`)
    );
  });
});

describe("planVaultStructure: a file titled like a project joins it", () => {
  const OUTSIDE: Note = { path: ["Other"], title: "  WINESAFE " };
  const projectRef = (plan: ReturnType<typeof planVaultStructure>) =>
    plan.structure.projects.find((p) => p.name === "WineSafe")!.ref;

  it("joins by title, wherever it sits (case, accents and spacing folded)", () => {
    const plan = planVaultStructure(build([...VAULT, OUTSIDE]));
    const outsideRef = `src${VAULT.length}`;
    const op = plan.operations.find(
      (o) => o.op === "create_entity" && o.ref === outsideRef
    );
    expect(op).toMatchObject({ projectRef: projectRef(plan) });
    const wine = plan.structure.projects.find((p) => p.name === "WineSafe")!;
    expect(wine.notes).toBe(5);
  });

  it("matches nothing fuzzier than that", () => {
    const plan = planVaultStructure(
      build([...VAULT, { path: ["Other"], title: "Wine Safe" }])
    );
    const op = plan.operations.find(
      (o) => o.op === "create_entity" && o.ref === `src${VAULT.length}`
    );
    expect(op).not.toHaveProperty("projectRef");
  });

  it("keeps both records and links the same-title file to the hub note", () => {
    const plan = planVaultStructure(build([...VAULT, OUTSIDE]));
    const outsideRef = `src${VAULT.length}`;
    const creates = plan.operations.filter(
      (o) => o.op === "create_entity" && /winesafe/i.test(o.title ?? "")
    );
    expect(creates).toHaveLength(2);
    expect(plan.operations).toContainEqual({
      op: "create_relation",
      type: "references",
      sourceRef: outsideRef,
      targetRef: "src0",
    });
  });

  it("links nothing when the hub note has another title", () => {
    const plan = planVaultStructure(
      build([...VAULT, { path: ["Other"], title: "Empire" }])
    );
    const outsideRef = `src${VAULT.length}`;
    const empire = plan.structure.projects.find((p) => p.name === "Empire")!;
    expect(
      plan.operations.find(
        (o) => o.op === "create_entity" && o.ref === outsideRef
      )
    ).toMatchObject({ projectRef: empire.ref });
    expect(
      plan.operations.some(
        (o) => o.op === "create_relation" && o.sourceRef === outsideRef
      )
    ).toBe(false);
  });
});

describe("planVaultStructure: which views start ticked", () => {
  it("project and kind lists start ticked; folder and calendar lists unticked", () => {
    const plan = planVaultStructure(build(VAULT, {}, 5));
    const ticked = (basis: string) =>
      plan.structure.views
        .filter((v) => v.basis === basis)
        .map((v) => v.tickedByDefault);
    expect(ticked("project").sort()).toEqual([false, true]); // Empire is unconfirmed
    expect(ticked("kind")).toEqual([true, true]);
    expect(ticked("folder")).toEqual([false]);
    expect(ticked("calendar")).toEqual([false]);
    for (const v of plan.structure.views.filter((x) => x.basis === "kind"))
      expect(plan.dispositions[v.ref]).toBeUndefined();
    for (const v of plan.structure.views.filter(
      (x) => x.basis === "folder" || x.basis === "calendar"
    ))
      expect(plan.dispositions[v.ref]).toMatchObject({
        status: "reject",
        reasonCode: "not_confirmed",
      });
  });
});

describe("planVaultStructure: a view the space already holds is not twinned", () => {
  const hand = (
    over: Partial<NonNullable<VaultStructureInput["existingViews"]>[number]>
  ) => ({
    id: "v1",
    name: "Mine",
    viewType: "table",
    scopeProfileSlugs: ["note"],
    filters: [],
    ...over,
  });
  const folderView = (plan: ReturnType<typeof planVaultStructure>) =>
    plan.structure.views.find((v) => v.basis === "folder")!;

  it("a hand-made view with the same name apart from its number is a twin", () => {
    const plan = planVaultStructure(
      build(VAULT, { existingViews: [hand({ name: "1. Z_Ressources" })] })
    );
    const v = folderView(plan);
    expect(v.tickedByDefault).toBe(false);
    expect(plan.dispositions[v.ref]).toMatchObject({
      reasonCode: "not_confirmed",
      reason: expect.stringContaining("1. Z_Ressources"),
    });
  });

  it("a hand-made view on the same folder, under any name, is a twin", () => {
    const plan = planVaultStructure(
      build(VAULT, {
        existingViews: [
          hand({
            filters: [
              {
                field: "properties.folder",
                operator: "starts_with",
                value: "Archive/Z_Ressources",
              },
            ],
          }),
        ],
      })
    );
    expect(plan.dispositions[folderView(plan).ref]?.reason).toContain("Mine");
  });

  it("a kind list is a twin of an unfiltered view of the same kind, and starts unticked", () => {
    const plan = planVaultStructure(
      build(VAULT, { existingViews: [hand({ name: "All notes" })] })
    );
    const kind = plan.structure.views.find((v) => v.basis === "kind")!;
    expect(kind.tickedByDefault).toBe(false);
    expect(plan.dispositions[kind.ref]?.reason).toContain("All notes");
  });

  it("a view of other kinds or other filters is not a twin", () => {
    const plan = planVaultStructure(
      build(
        VAULT,
        {
          existingViews: [
            hand({ name: "Z_Ressources", scopeProfileSlugs: ["task"] }),
            hand({
              name: "Open",
              filters: [
                { field: "properties.status", operator: "equals", value: "x" },
              ],
            }),
          ],
        },
        5
      )
    );
    const kinds = plan.structure.views.filter((v) => v.basis === "kind");
    // Ticked like every kind list with no twin.
    expect(kinds).toHaveLength(2);
    for (const v of kinds) expect(plan.dispositions[v.ref]).toBeUndefined();
    expect(plan.dispositions[folderView(plan).ref]?.reason).toBeUndefined();
  });
});

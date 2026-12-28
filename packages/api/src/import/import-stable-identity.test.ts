/**
 * A re-run of a source root, planned from what the root imported before
 * (`planReimport`, pure): unchanged → nothing filed; changed → an update of
 * what the FILE changed since the import (a field the person changed in the
 * pod too is a conflict, never overwritten); moved → the link follows;
 * deleted in the pod → listed, never re-created; gone → reported, never
 * deleted; new → a keyed create.
 */
import { describe, it, expect } from "vitest";
import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import {
  BODY_PENDING,
  FIELD_CONFLICT,
  IMPORT_SOURCE_DOCUMENT_PROPERTY,
  changedEntityIds,
  classifyImportFiles,
  describeReimport,
  importBodyHash,
  importContentHash,
  importFieldHashesOf,
  importSourceProvider,
  importSourceProviderBelongsTo,
  importValueHash,
  indexImportSourceLinks,
  isImportSourceProvider,
  planReimport,
  settleReimportRelations,
  settleAgainstPod,
  mentionExisting,
  matchedNoteIds,
  stampImportSourceDocuments,
  type ImportSourceLinkRow,
  type KeyedImportFile,
} from "./import-stable-identity.js";
import { variantTitleKey } from "./import-deep.js";

const PROVIDER = importSourceProvider("user-1", "vault-a");

type EntityOp = Extract<CompositeProposalOperation, { op: "create_entity" }>;
const note = (
  ref: string,
  title: string,
  properties: Record<string, unknown>,
  content?: string
): EntityOp => ({
  op: "create_entity",
  ref,
  profileSlug: "note",
  title,
  properties,
  ...(content ? { content } : {}),
});

const link = (
  path: string,
  entityId: string,
  contentHash: string | null,
  over: Partial<ImportSourceLinkRow> = {}
): ImportSourceLinkRow => ({
  path,
  entityId,
  kind: "note",
  title: entityId,
  contentHash,
  sourcePath: path,
  hasBodyDocument: false,
  deleted: false,
  ...over,
});

describe("the stable key", () => {
  it("is per user and per source root, and never the op-keyed `import`", () => {
    expect(PROVIDER).toBe("import:user-1:vault-a");
    expect(isImportSourceProvider(PROVIDER)).toBe(true);
    expect(isImportSourceProvider("import")).toBe(false);
    expect(isImportSourceProvider("google")).toBe(false);
    expect(importSourceProviderBelongsTo(PROVIDER, "user-1")).toBe(true);
    expect(importSourceProviderBelongsTo(PROVIDER, "user-2")).toBe(false);
  });

  it("reads CRLF line endings and a BOM as the same text", () => {
    expect(importContentHash("\uFEFFa\r\nb\r\n")).toBe(
      importContentHash("a\nb\n")
    );
    expect(importContentHash("a")).not.toBe(importContentHash("b"));
  });
});

describe("indexImportSourceLinks", () => {
  it("prefers a live entity, ignores a link a move left behind", () => {
    const known = indexImportSourceLinks([
      link("a.md", "e-dead", "h", { deleted: true }),
      link("a.md", "e-live", "h"),
      // e-moved now lives at b.md: its old a2.md link is stale.
      link("a2.md", "e-moved", "h", { sourcePath: "b.md" }),
      link("b.md", "e-moved", "h", { sourcePath: "b.md" }),
    ]);
    expect(known.get("a.md")?.entityId).toBe("e-live");
    expect(known.has("a2.md")).toBe(false);
    expect(known.get("b.md")?.entityId).toBe("e-moved");
  });
});

describe("planReimport", () => {
  // What run 1 wrote for edited.md: title, content "old body", stage "draft".
  const edited1 = note("x", "Edited", { content: "old body", stage: "draft" });
  const operations: CompositeProposalOperation[] = [
    note("t1", "Same", { content: "same body" }),
    note("t2", "Edited", { content: "new body", stage: "final" }),
    note("t3", "Fresh", { content: "fresh body" }),
    note("t4", "Long", {}, "# Long\n\n## Body\n\nchanged"),
    note("t5", "Moved", { content: "moved body" }),
    note("t6", "Deleted", { content: "deleted body" }),
    {
      op: "create_relation",
      type: "references",
      sourceRef: "t1",
      targetRef: "t3",
    },
    {
      op: "create_relation",
      type: "references",
      sourceRef: "t1",
      targetRef: "t2",
    },
    {
      op: "create_relation",
      type: "references",
      sourceRef: "t2",
      targetRef: "t1",
    },
    {
      op: "create_relation",
      type: "references",
      sourceRef: "t3",
      targetRef: "t6",
    },
  ];
  const files: KeyedImportFile[] = [
    { path: "same.md", contentHash: "h-same", ref: "t1" },
    { path: "edited.md", contentHash: "h-edited-2", ref: "t2" },
    { path: "fresh.md", contentHash: "h-fresh", ref: "t3" },
    { path: "long.md", contentHash: "h-long-2", ref: "t4" },
    { path: "archive/moved.md", contentHash: "h-moved", ref: "t5" },
    { path: "deleted.md", contentHash: "h-deleted", ref: "t6" },
  ];
  const known = indexImportSourceLinks([
    link("same.md", "e-same", "h-same"),
    link("edited.md", "e-edited", "h-edited-1"),
    link("long.md", "e-long", "h-long-1", { hasBodyDocument: true }),
    link("moved.md", "e-moved", "h-moved"),
    link("deleted.md", "e-deleted", "h-deleted", { deleted: true }),
    link("gone.md", "e-gone", "h-gone"),
  ]);
  const plan = planReimport({
    operations,
    provider: PROVIDER,
    files,
    known,
    currentByEntityId: new Map([
      [
        "e-edited",
        {
          title: "Edited",
          properties: {
            content: "old body",
            // The person moved the stage on in the pod since the import.
            stage: "review",
            importFieldHashes: importFieldHashesOf(edited1),
          },
        },
      ],
      [
        "e-long",
        {
          title: "Long",
          properties: {
            importFieldHashes: importFieldHashesOf(
              note("x", "Long", {}, "# Long\n\n## Body\n\nold")
            ),
          },
        },
      ],
      [
        "e-moved",
        {
          title: "Moved",
          properties: {
            content: "moved body",
            importFieldHashes: importFieldHashesOf(
              note("x", "Moved", { content: "moved body" })
            ),
          },
        },
      ],
    ]),
  });
  const opOf = (ref: string) =>
    plan.operations.find((op) => "ref" in op && op.ref === ref);

  it("files nothing for an unchanged file", () => {
    expect(plan.unchangedPaths).toEqual(new Set(["same.md"]));
    expect(opOf("t1")).toBeUndefined();
    expect(plan.resolvedRefs.get("t1")).toBe("e-same");
  });

  it("updates what the FILE changed, never what the person changed in the pod", () => {
    expect(opOf("t2")).toMatchObject({
      op: "update_entity",
      entityId: "e-edited",
      patch: { properties: { content: "new body", sourcePath: "edited.md" } },
    });
    const patch = (opOf("t2") as { patch: { properties: object } }).patch
      .properties;
    // `stage`: the file changed it AND the person did: kept, listed.
    expect(patch).not.toHaveProperty("stage");
    // Not every change is applied, so the text is not yet "imported".
    expect(patch).not.toHaveProperty("contentHash");
    const row = plan.summary.rows.changed.find((r) => r.path === "edited.md");
    expect(row).toMatchObject({ applied: true, reason: FIELD_CONFLICT });
    expect(row?.fields).toEqual([
      {
        field: "content",
        before: "old body",
        after: "new body",
        status: "update",
      },
      { field: "stage", before: "review", after: "final", status: "conflict" },
    ]);
  });

  it("a legacy note's first keyed run records its baseline; the next run reads the file's own edits", () => {
    // Run N (keyed, first): the note made before stable keys was linked by
    // name and got `sourcePath` + `importFieldHashes`, no `contentHash`
    // (`planImportIdentities`, baselineForLinked). The pod's stage differs.
    const legacyFile = note("t9", "Legacy", {
      content: "file body",
      stage: "draft",
    });
    const baseline = importFieldHashesOf(legacyFile);
    const knownLegacy = indexImportSourceLinks([
      link("legacy.md", "e-legacy", null),
    ]);
    const current = (content: string) =>
      new Map([
        [
          "e-legacy",
          {
            title: "Legacy",
            properties: {
              content,
              stage: "review",
              sourcePath: "legacy.md",
              importFieldHashes: baseline,
            },
          },
        ],
      ]);
    // Run N+1, file unchanged: nothing filed, no conflict.
    const same = planReimport({
      operations: [legacyFile],
      provider: PROVIDER,
      files: [{ path: "legacy.md", contentHash: "h-legacy", ref: "t9" }],
      known: knownLegacy,
      currentByEntityId: current("file body"),
    });
    expect(same.operations).toEqual([]);
    expect(same.summary).toMatchObject({ changed: 0, conflicts: 0 });
    // Run N+2, the file's body edited: updated, the pod's stage kept.
    const edited = planReimport({
      operations: [
        note("t9", "Legacy", { content: "edited body", stage: "draft" }),
      ],
      provider: PROVIDER,
      files: [{ path: "legacy.md", contentHash: "h-legacy-2", ref: "t9" }],
      known: knownLegacy,
      currentByEntityId: current("file body"),
    });
    expect(edited.operations[0]).toMatchObject({
      op: "update_entity",
      entityId: "e-legacy",
      patch: {
        properties: { content: "edited body", contentHash: "h-legacy-2" },
      },
    });
    expect(edited.summary.conflicts).toBe(0);
  });

  it("leaves a pod edit alone when the file did not change that field", () => {
    const quiet = planReimport({
      operations: [
        note("t2", "Edited", { content: "new body", stage: "draft" }),
      ],
      provider: PROVIDER,
      files: [{ path: "edited.md", contentHash: "h-edited-2", ref: "t2" }],
      known,
      currentByEntityId: new Map([
        [
          "e-edited",
          {
            title: "Edited",
            properties: {
              content: "old body",
              stage: "review",
              importFieldHashes: importFieldHashesOf(edited1),
            },
          },
        ],
      ]),
    });
    const update = quiet.operations[0] as {
      patch: { properties: Record<string, unknown> };
    };
    expect(update.patch.properties.content).toBe("new body");
    expect(update.patch.properties).not.toHaveProperty("stage");
    // Every change the file made is applied: the text is imported.
    expect(update.patch.properties.contentHash).toBe("h-edited-2");
    expect(
      (update.patch.properties.importFieldHashes as Record<string, string>)
        .content
    ).toBe(importValueHash("new body"));
    expect(quiet.summary.conflicts).toBe(0);
  });

  it("keys a new file: the external link, its path, its hash, its baseline", () => {
    expect(opOf("t3")).toMatchObject({
      op: "create_entity",
      properties: {
        content: "fresh body",
        sourcePath: "fresh.md",
        contentHash: "h-fresh",
        importFieldHashes: {
          title: importValueHash("Fresh"),
          content: importValueHash("fresh body"),
        },
      },
      externalLinks: [{ provider: PROVIDER, externalId: "fresh.md" }],
    });
  });

  it("names a changed document body, does not rewrite it", () => {
    expect(opOf("t4")).toBeUndefined();
    expect(
      plan.summary.rows.changed.find((r) => r.path === "long.md")
    ).toMatchObject({ applied: false, reason: BODY_PENDING });
  });

  it("follows a moved file: the link moves, nothing is created", () => {
    expect(opOf("t5")).toMatchObject({
      op: "update_entity",
      entityId: "e-moved",
      patch: { properties: { sourcePath: "archive/moved.md" } },
    });
    expect(opOf("t5~moved")).toMatchObject({
      op: "create_entity",
      existingEntityId: "e-moved",
      externalLinks: [{ provider: PROVIDER, externalId: "archive/moved.md" }],
    });
    expect(plan.summary.rows.moved).toEqual([
      {
        path: "archive/moved.md",
        from: "moved.md",
        entityId: "e-moved",
        title: "e-moved",
      },
    ]);
    // Not reported missing at its old path.
    expect(plan.summary.rows.missing.map((r) => r.path)).toEqual(["gone.md"]);
  });

  it("does not re-create a file whose entity was deleted in the pod", () => {
    expect(opOf("t6")).toBeUndefined();
    expect(plan.summary.rows.deletedInPod).toEqual([
      { path: "deleted.md", entityId: "e-deleted", title: "e-deleted" },
    ]);
  });

  it("reports a file imported before and absent now, never deletes it", () => {
    expect(
      plan.operations.some((op) => "entityId" in op && op.entityId === "e-gone")
    ).toBe(false);
  });

  it("settles every edge against the re-run, whatever stage made it", () => {
    const relations = settleReimportRelations(plan.operations, plan).filter(
      (op) => op.op === "create_relation"
    );
    expect(relations).toEqual([
      // t1 → t3: t3 is new, the link could not resolve before.
      {
        op: "create_relation",
        type: "references",
        sourceRef: "e-same",
        targetRef: "t3",
      },
      // t1 → t2 (made before) is gone; t2 changed, its links are kept;
      // t3 → t6 is gone: t6's entity was deleted in the pod.
      {
        op: "create_relation",
        type: "references",
        sourceRef: "t2",
        targetRef: "e-same",
      },
    ]);
  });

  it("drops a folder note's parent_of between two notes made before, keeps one to a new note", () => {
    const folderEdges = settleReimportRelations(
      [
        ...plan.operations,
        // t2 (a changed folder note) parents t1 (unchanged) and t3 (new).
        {
          op: "create_relation",
          type: "parent_of",
          sourceRef: "t2",
          targetRef: "t1",
        },
        {
          op: "create_relation",
          type: "parent_of",
          sourceRef: "t2",
          targetRef: "t3",
        },
      ],
      plan
    ).filter((op) => op.op === "create_relation" && op.type === "parent_of");
    expect(folderEdges).toEqual([
      {
        op: "create_relation",
        type: "parent_of",
        sourceRef: "t2",
        targetRef: "t3",
      },
    ]);
  });

  it("counts every bucket", () => {
    expect(plan.summary).toMatchObject({
      provider: PROVIDER,
      files: 6,
      new: 1,
      unchanged: 1,
      changed: 2,
      updated: 1,
      conflicts: 1,
      moved: 1,
      deletedInPod: 1,
      missing: 1,
    });
    expect(plan.filesSomething).toBe(true);
    expect(describeReimport(plan.summary)).toBe(
      "updating 1 changed file, 1 field changed in the pod too (kept), 1 changed file not applied, 1 moved, 1 unchanged, 1 deleted in the pod (not re-created), 1 no longer in the folder (kept)"
    );
  });

  it("reads only the entities whose fields it compares", () => {
    expect(changedEntityIds(files, known).sort()).toEqual([
      "e-edited",
      "e-long",
      "e-moved",
    ]);
  });

  it("classifies a keyed file with no op (the AI path reads only new files)", () => {
    const deep = planReimport({
      operations: [],
      provider: PROVIDER,
      files: files.map(({ ref: _ref, ...f }) => f),
      known,
      currentByEntityId: new Map(),
      changedWithoutOpReason: "not re-read",
    });
    expect(deep.summary).toMatchObject({
      unchanged: 1,
      changed: 2,
      updated: 0,
      moved: 1,
      deletedInPod: 1,
      missing: 1,
    });
    expect(deep.summary.rows.changed[0]).toMatchObject({
      applied: false,
      reason: "not re-read",
    });
    // The move still follows the file.
    expect(
      deep.operations.some(
        (op) => op.op === "create_entity" && op.existingEntityId === "e-moved"
      )
    ).toBe(true);
  });

  it("an unambiguous pairing only: two new files with the moved hash are two new files", () => {
    const cls = classifyImportFiles(
      [
        { path: "x/moved.md", contentHash: "h-moved" },
        { path: "y/moved.md", contentHash: "h-moved" },
      ],
      known
    );
    expect(cls.status.get("x/moved.md")).toBe("new");
    expect(cls.status.get("y/moved.md")).toBe("new");
  });
});

describe("a changed body that lives in a document", () => {
  const LONG_V1 = "# Plan\n\n## One\n\nfirst draft";
  const LONG_V2 = "# Plan\n\n## One\n\nsecond draft";
  const run1 = note("x", "Plan", {}, LONG_V1);
  const known = indexImportSourceLinks([
    link("plan.md", "e-plan", "h1", { hasBodyDocument: true }),
  ]);
  const plan = (stored: string) =>
    planReimport({
      operations: [note("t1", "Plan", {}, LONG_V2)],
      provider: PROVIDER,
      files: [{ path: "plan.md", contentHash: "h2", ref: "t1" }],
      known,
      currentByEntityId: new Map([
        [
          "e-plan",
          {
            title: "Plan",
            properties: { importFieldHashes: importFieldHashesOf(run1) },
            body: { documentId: "doc-plan", revision: 7, content: stored },
          },
        ],
      ]),
    });

  it("is rewritten as a new version of that document, pinned to the revision read", () => {
    // The door stripped the title heading when it stored the body.
    const p = plan("## One\n\nfirst draft");
    expect(p.operations[0]).toMatchObject({
      op: "update_entity",
      entityId: "e-plan",
      patch: {
        body: { content: LONG_V2, baseRevision: 7 },
        properties: { contentHash: "h2" },
      },
    });
    expect(p.summary.rows.changed[0]?.fields).toEqual([
      {
        field: "body",
        before: "## One\n\nfirst draft",
        after: LONG_V2,
        status: "update",
      },
    ]);
  });

  it("is a conflict, never overwritten, when the person edited it in the pod", () => {
    const p = plan("## One\n\nmy own words");
    expect(p.operations).toEqual([]);
    expect(p.summary.rows.changed[0]).toMatchObject({
      applied: false,
      reason: FIELD_CONFLICT,
    });
    expect(p.summary.conflicts).toBe(1);
  });

  it("an immediate re-import of the file it just wrote reads unchanged, not a conflict", () => {
    const update = plan("## One\n\nfirst draft").operations[0] as {
      patch: {
        body: { content: string };
        properties: Record<string, unknown>;
      };
    };
    // What the pod holds after the write: the text written, the baseline and
    // the hash the update stamped.
    const again = planReimport({
      operations: [note("t1", "Plan", {}, LONG_V2)],
      provider: PROVIDER,
      files: [{ path: "plan.md", contentHash: "h2", ref: "t1" }],
      known: indexImportSourceLinks([
        link("plan.md", "e-plan", "h2", { hasBodyDocument: true }),
      ]),
      currentByEntityId: new Map(),
    });
    expect(again.summary).toMatchObject({ unchanged: 1, changed: 0 });
    // And when the hash had not been stamped, the field-level read agrees.
    const byFields = planReimport({
      operations: [note("t1", "Plan", {}, LONG_V2)],
      provider: PROVIDER,
      files: [{ path: "plan.md", contentHash: "h3", ref: "t1" }],
      known,
      currentByEntityId: new Map([
        [
          "e-plan",
          {
            title: "Plan",
            properties: {
              importFieldHashes: update.patch.properties.importFieldHashes,
            },
            body: {
              documentId: "doc-plan",
              revision: 8,
              content: update.patch.body.content,
            },
          },
        ],
      ]),
    });
    expect(byFields.operations).toEqual([]);
    expect(byFields.summary).toMatchObject({ unchanged: 1, conflicts: 0 });
  });

  it("compares the body as stored: a title heading and line endings do not count", () => {
    expect(importBodyHash("# Plan\r\n\r\nbody\r\n", "Plan")).toBe(
      importBodyHash("body", "Plan")
    );
    expect(importBodyHash("# Other\n\nbody", "Plan")).not.toBe(
      importBodyHash("body", "Plan")
    );
  });
});

describe("stampImportSourceDocuments", () => {
  it("points created and updated entities at their staged source, not linked ones", () => {
    const ops: CompositeProposalOperation[] = [
      note("t1", "A", { content: "a" }),
      {
        op: "create_entity",
        ref: "t2",
        profileSlug: "note",
        title: "B",
        existingEntityId: "e-b",
      },
      {
        op: "update_entity",
        ref: "t3",
        entityId: "e-c",
        patch: { properties: { content: "c" } },
      },
    ];
    const stamped = stampImportSourceDocuments(
      ops,
      new Map([
        ["t1", "a.md"],
        ["t2", "b.md"],
        ["t3", "c.md"],
      ]),
      { "a.md": "doc-a", "b.md": "doc-b", "c.md": "doc-c" }
    );
    expect(stamped[0]).toMatchObject({
      properties: { content: "a", [IMPORT_SOURCE_DOCUMENT_PROPERTY]: "doc-a" },
    });
    expect(stamped[1]).toEqual(ops[1]);
    expect(stamped[2]).toMatchObject({
      patch: {
        properties: {
          content: "c",
          [IMPORT_SOURCE_DOCUMENT_PROPERTY]: "doc-c",
        },
      },
    });
  });
});

describe("paths in two Unicode forms (a macOS file name is often NFD)", () => {
  it("a file an earlier run stored in NFD is the same file read in NFC: unchanged, not new", () => {
    const nfc = "3. 2nd Brain/Économie/FAC - Science éco.md";
    const nfd = nfc.normalize("NFD");
    expect(nfd).not.toBe(nfc);
    const known = indexImportSourceLinks([link(nfd, "e-fac", "h1")]);
    expect(known.has(nfc)).toBe(true);
    // The stored row keeps the path as it was stored.
    expect(known.get(nfc)!.path).toBe(nfd);
    const cls = classifyImportFiles([{ path: nfc, contentHash: "h1" }], known);
    expect(cls.status.get(nfc)).toBe("unchanged");
    expect(cls.missing).toEqual([]);
  });

  it("an entity whose sourcePath is the NFD form of its link is not a stale move", () => {
    const nfc = "Physique/Électron.md";
    const known = indexImportSourceLinks([
      link(nfc, "e-el", "h2", { sourcePath: nfc.normalize("NFD") }),
    ]);
    expect(known.get(nfc)?.entityId).toBe("e-el");
  });
});

describe("settling a run against what the pod holds around its notes", () => {
  const NOTE = "note-a";
  const HUB = "note-hub";
  const OLDER = "older-record";
  const linked = (ref: string, id: string): EntityOp => ({
    op: "create_entity",
    ref,
    profileSlug: "note",
    title: ref,
    existingEntityId: id,
  });
  const edge = (type: string, sourceRef: string, targetRef: string) => ({
    op: "create_relation" as const,
    type,
    sourceRef,
    targetRef,
  });
  const operations: CompositeProposalOperation[] = [
    linked("src0", NOTE),
    linked("src1", HUB),
    {
      op: "create_entity",
      ref: "e0",
      profileSlug: "knowledge",
      title: "Gravity has no quantum equation",
    },
    edge("derived_from", "e0", "src0"),
    edge("references", "src0", "src1"),
    edge("parent_of", "src1", "src0"),
    edge("relates_to", "src0", "src1"),
  ];
  const held = [
    { type: "references", sourceEntityId: NOTE, targetEntityId: OLDER },
    { type: "references", sourceEntityId: NOTE, targetEntityId: HUB },
    { type: "parent_of", sourceEntityId: HUB, targetEntityId: NOTE },
  ];
  const drawnBefore = new Map([
    [
      NOTE,
      [
        {
          id: OLDER,
          kind: "question",
          title: "Why gravity has no quantum equation",
          properties: {},
        },
      ],
    ],
  ]);

  it("links the record drawn before and files no edge the pod has", () => {
    const out = settleAgainstPod(
      operations,
      { drawnBefore, edges: held },
      variantTitleKey
    );
    expect([...out.linkedRefs]).toEqual(["e0"]);
    expect(out.existingEdgesSkipped).toBe(2);
    expect(out.operations).toEqual([
      operations[0],
      operations[1],
      {
        op: "create_entity",
        ref: "e0",
        profileSlug: "question",
        title: "Why gravity has no quantum equation",
        existingEntityId: OLDER,
      },
      // Another type between the same two ends is another link.
      operations[6],
    ]);
  });

  it("a first import is left as it is and reads nothing", () => {
    const first = operations.map((op) =>
      op.op === "create_entity" ? { ...op, existingEntityId: undefined } : op
    );
    expect(
      settleAgainstPod(
        first,
        { drawnBefore: new Map(), edges: [] },
        variantTitleKey
      ).operations
    ).toEqual(first);
    expect(matchedNoteIds(first, new Set(["src0", "src1"]))).toEqual([]);
    expect(matchedNoteIds(operations, new Set(["src0", "src1"]))).toEqual([
      NOTE,
      HUB,
    ]);
  });
});

describe("an older copy of the note is not the record an idea repeats", () => {
  const NOTE = "00000000-0000-4000-8000-00000000000a";
  const COPY = "00000000-0000-4000-8000-00000000000b";
  const note = [
    "### Other fermions:",
    "Nature made 2 other set of Fermions, acting like the other 4:",
    "- Electron < Muon < Tau",
    "- Down quark < Strange < Bottom",
    "But the other 2 generations of particles are unstable, and rapidly transform to the first generation. And we don't know why 2nd and 3rd generation exists.",
    "## Bosons: force => 4",
    ">Each force as is own boson",
    "- Photons, responsible of electromagnetism",
    "- Gluon, responsible of the strong force",
  ].join("\n");
  // An earlier import's rewording of the whole note.
  const rewording = [
    "Other fermions: two other generations act like the first four: Electron < Muon < Tau; Down < Strange < Bottom quark. The other 2 generations of particles are unstable and rapidly transform to the first generation. Why the 2nd and 3rd generations exist is unknown, we don't know.",
    "Bosons: force => 4. Each force has its own boson: Photons (responsible of electromagnetism); Gluon (responsible of the strong force). Nature made 2 other set of Fermions.",
  ].join("\n");
  const copy = (kind: string, content: string) => ({
    id: COPY,
    kind,
    title: "Standard Model particles: fermions and bosons overview",
    properties: {},
    body: { content },
  });
  const run = (
    profileSlug: string,
    title = "Heavier generations decay into the first one"
  ): CompositeProposalOperation[] => [
    {
      op: "create_entity",
      ref: "src0",
      profileSlug: "note",
      title: "The standard model",
      content: note,
      existingEntityId: NOTE,
    },
    {
      op: "create_entity",
      ref: "e0",
      profileSlug,
      title,
      content:
        "But the other 2 generations of particles are unstable, and rapidly transform to the first generation.",
    },
    {
      op: "create_entity",
      ref: "p0",
      profileSlug: "person",
      title: "Paul Dirac",
    },
    {
      op: "create_relation",
      type: "derived_from",
      sourceRef: "e0",
      targetRef: "src0",
    },
    {
      op: "create_relation",
      type: "references",
      sourceRef: "e0",
      targetRef: "p0",
    },
  ];
  const settle = (
    profileSlug: string,
    older: ReturnType<typeof copy>,
    title?: string
  ) =>
    settleAgainstPod(
      run(profileSlug, title),
      { drawnBefore: new Map([[NOTE, [older]]]), edges: [] },
      variantTitleKey
    );

  // Round 31: the copy holds every passage of the note, so a passage found
  // in it says nothing; an idea of one section is made, not folded.
  it("an idea matching the copy only by its passage is made", () => {
    const ops = run("knowledge");
    const out = settle("knowledge", copy("note", rewording));
    expect(out.folded.size).toBe(0);
    expect(out.linkedRefs.size).toBe(0);
    expect(out.operations).toEqual(ops);
  });

  it("an idea titled as the note folds into it, its links with it", () => {
    const ops = run("knowledge", "The Standard Model");
    const out = settle(
      "knowledge",
      copy("note", rewording),
      "The Standard Model"
    );
    expect([...out.folded]).toEqual([["e0", "The Standard Model"]]);
    expect(out.linkedRefs.size).toBe(0);
    expect(out.operations).toEqual([
      ops[0],
      ops[2],
      {
        op: "create_relation",
        type: "references",
        sourceRef: "src0",
        targetRef: "p0",
      },
    ]);
  });

  it("a note the run holds no row for is named by its pod id", () => {
    const out = settleAgainstPod(
      run("knowledge")
        .slice(1)
        .map((op) =>
          op.op === "create_relation" && op.targetRef === "src0"
            ? { ...op, targetRef: NOTE }
            : op
        ),
      {
        drawnBefore: new Map([[NOTE, [copy("note", rewording)]]]),
        edges: [],
      },
      variantTitleKey
    );
    // No note text in the run, so nothing tells a copy: linked as before.
    expect([...out.linkedRefs]).toEqual(["e0"]);
    expect(out.folded.size).toBe(0);
  });

  it("an older record about one part of the note is still linked", () => {
    const part =
      "The 2nd and 3rd generations of particles are unstable and rapidly transform to the first generation.";
    const out = settle("knowledge", copy("knowledge", part));
    expect([...out.linkedRefs]).toEqual(["e0"]);
    expect(out.folded.size).toBe(0);
  });

  it("an act keeps its link to the older record", () => {
    const out = settle("task", copy("note", rewording));
    expect([...out.linkedRefs]).toEqual(["e0"]);
    expect(out.folded.size).toBe(0);
  });
});

describe("mentionExisting", () => {
  const RECORD = "bf2676ea-f05e-4349-80db-c0ba344e323d";
  const NOTE_ID = "c0a02a1b-8bc6-499f-9cd4-abe7154d775f";
  const link = (sourceRef: string, targetRef: string) => ({
    op: "create_relation" as const,
    type: "derived_from",
    sourceRef,
    targetRef,
  });
  const ops = [
    { op: "create_entity" as const, ref: "src10", profileSlug: "note" },
    {
      op: "create_entity" as const,
      ref: "e10",
      profileSlug: "company",
      existingEntityId: RECORD,
    },
    { op: "create_entity" as const, ref: "e11", profileSlug: "company" },
    link("e10", "src10"),
    link("e11", "src10"),
  ];

  it("turns only the older record's link into the note mentioning it", () => {
    expect(mentionExisting(ops).slice(3)).toEqual([
      {
        op: "create_relation",
        type: "mentions",
        sourceRef: "src10",
        targetRef: "e10",
      },
      link("e11", "src10"),
    ]);
  });

  it("does not file a mention the pod already holds", () => {
    const held = ops.map((o) =>
      o.op === "create_entity" && o.ref === "src10"
        ? { ...o, existingEntityId: NOTE_ID }
        : o
    );
    expect(
      mentionExisting(held, [
        {
          type: "mentions",
          sourceEntityId: NOTE_ID,
          targetEntityId: RECORD,
        },
      ]).slice(3)
    ).toEqual([link("e11", "src10")]);
  });
});

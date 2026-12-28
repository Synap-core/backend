/**
 * `planImportIdentities` — the four shapes measured on the live pod
 * (2026-10-23), invented names. Rows chosen to rule out wrong rules:
 *  - same LinkedIn URL → linked by SIGNAL, filled only where empty;
 *  - pod person with a name only → linked, flagged "matched by name";
 *  - pod person with an email only, row with a LinkedIn URL → no conflicting
 *    value of the row's type → linked by name (rules out "any strong signal
 *    on the candidate makes it a different person");
 *  - pod person with a DIFFERENT LinkedIn URL → created, `separate`;
 *  - one name twice in the file with two URLs → both created, the second
 *    `separate` (rules out "fold every same-name row");
 *  - a row with no strong signal is never `separate`.
 */
import { describe, it, expect } from "vitest";
import type {
  CompositeProposalOperation,
  CompositeUpdateEntityOp,
} from "@synap-core/types/proposals";
import {
  NAME_MATCH_TEXT_UNTICKED,
  planImportIdentities,
  planNameMatchedTextUpdates,
  summarizeIdentities,
  type PodIdentityCandidate,
} from "./import-identities.js";
import {
  BODY_PENDING,
  type ImportedEntityNow,
} from "./import-stable-identity.js";

const li = (slug: string) => `https://www.linkedin.com/in/${slug}`;
const person = (
  ref: string,
  title: string,
  properties: Record<string, unknown>
): CompositeProposalOperation => ({
  op: "create_entity",
  profileSlug: "person",
  ref,
  title,
  properties,
  facets: [{ profileSlug: "contact" }],
});
const pod = (
  id: string,
  title: string,
  properties: Record<string, unknown>
): PodIdentityCandidate => ({ id, type: "person", title, properties });

const P_SAME = "11111111-1111-4111-8111-111111111111";
const P_NAME = "22222222-2222-4222-8222-222222222222";
const P_EMAIL = "33333333-3333-4333-8333-333333333333";
const P_OTHER = "44444444-4444-4444-8444-444444444444";

const OPS: CompositeProposalOperation[] = [
  person("t1", "Ada Quill", { linkedinUrl: li("ada-quill"), role: "CTO" }),
  person("t2", "Bram Oko", { linkedinUrl: li("bram-oko"), role: "Founder" }),
  person("t3", "Cyra Dell", { linkedinUrl: li("cyra-dell") }),
  person("t4", "Dov Ash", { linkedinUrl: li("dov-ash-2") }),
  person("t5", "Eli Twin", { linkedinUrl: li("eli-twin-1") }),
  person("t6", "Eli Twin", { linkedinUrl: li("eli-twin-2") }),
  person("t7", "Fay Name", { role: "Analyst" }),
  { op: "create_relation", type: "works_at", sourceRef: "t1", targetRef: "c1" },
];
const POD = new Map<string, PodIdentityCandidate[]>([
  [
    "person|ada quill",
    [pod(P_SAME, "Ada Quill", { linkedinUrl: li("ada-quill") })],
  ],
  ["person|bram oko", [pod(P_NAME, "Bram Oko", { phone: "" })]],
  [
    "person|cyra dell",
    [pod(P_EMAIL, "Cyra Dell", { email: "cyra@example.org" })],
  ],
  [
    "person|dov ash",
    [pod(P_OTHER, "Dov Ash", { linkedinUrl: li("dov-ash-1") })],
  ],
]);

const run = () =>
  planImportIdentities({
    operations: OPS,
    podCandidates: POD,
    signalHits: new Map(),
  });

const entityOp = (ops: CompositeProposalOperation[], ref: string) =>
  ops.find((o) => o.op === "create_entity" && o.ref === ref) as Extract<
    CompositeProposalOperation,
    { op: "create_entity" }
  >;

describe("planImportIdentities", () => {
  it("links a same-URL person by signal and fills only what it lacks", () => {
    const plan = run();
    expect(entityOp(plan.operations, "t1").existingEntityId).toBe(P_SAME);
    expect(plan.linkedBySignal.map((d) => d.ref)).toContain("t1");
    const fill = plan.operations.find(
      (o) => o.op === "update_entity" && o.entityId === P_SAME
    ) as Extract<CompositeProposalOperation, { op: "update_entity" }>;
    expect(fill.patch.properties).toEqual({ role: "CTO" });
  });

  it("links a name-only person and an email-only person by NAME, flagged", () => {
    const plan = run();
    expect(entityOp(plan.operations, "t2").existingEntityId).toBe(P_NAME);
    expect(entityOp(plan.operations, "t3").existingEntityId).toBe(P_EMAIL);
    expect(plan.matchedByName.map((d) => d.ref).sort()).toEqual(["t2", "t3"]);
    const fill = plan.operations.find(
      (o) => o.op === "update_entity" && o.entityId === P_EMAIL
    ) as Extract<CompositeProposalOperation, { op: "update_entity" }>;
    expect(fill.patch.properties).toEqual({ linkedinUrl: li("cyra-dell") });
  });

  it("a different LinkedIn URL, or a second same-name row with its own URL, is a separate person", () => {
    const plan = run();
    expect(entityOp(plan.operations, "t4").existingEntityId).toBeUndefined();
    expect(entityOp(plan.operations, "t5").existingEntityId).toBeUndefined();
    expect(entityOp(plan.operations, "t6").existingEntityId).toBeUndefined();
    expect(plan.identityResolutionByRef).toEqual({
      t4: { verb: "separate" },
      t6: { verb: "separate" },
    });
  });

  it("a row with no strong signal is never separate", () => {
    const plan = planImportIdentities({
      operations: [
        person("t1", "Gil Same", { linkedinUrl: li("gil-1") }),
        person("t2", "Gil Same", { role: "x" }),
      ],
      podCandidates: new Map(),
      signalHits: new Map(),
    });
    expect(plan.identityResolutionByRef).toEqual({});
    // Folded into the first row: one subject, one op.
    expect(
      plan.operations.filter((o) => o.op === "create_entity")
    ).toHaveLength(1);
  });

  it("two same-title notes from different files stay two notes, both bodies kept", () => {
    // Two `index.md` in two folders of one vault: no strong signal, so the
    // name alone folded the second into the first and its body was lost.
    const note = (
      ref: string,
      folder: string,
      content: string
    ): CompositeProposalOperation => ({
      op: "create_entity",
      profileSlug: "note",
      ref,
      title: "index",
      properties: { folder, content },
    });
    const plan = planImportIdentities({
      operations: [
        note("t1", "alpha", "Alpha body"),
        note("t2", "beta", "Beta body"),
      ],
      podCandidates: new Map(),
      signalHits: new Map(),
      sourceByRef: new Map([
        ["t1", "alpha/index.md"],
        ["t2", "beta/index.md"],
      ]),
    });
    const creates = plan.operations.filter(
      (o) => o.op === "create_entity"
    ) as Array<Extract<CompositeProposalOperation, { op: "create_entity" }>>;
    expect(creates.map((o) => o.properties?.content)).toEqual([
      "Alpha body",
      "Beta body",
    ]);
    expect(plan.matchedByName).toEqual([]);
    // The second passes the create door's weak same-name gate at approval.
    expect(plan.identityResolutionByRef).toEqual({ t2: { verb: "separate" } });
    expect(plan.separate[0]!.reason).toBe(
      "same name as 1 other from a different file"
    );
  });

  it("same-name rows from different files with the same strong signal still fold", () => {
    const plan = planImportIdentities({
      operations: [
        person("t1", "Hal Same", { linkedinUrl: li("hal") }),
        person("t2", "Hal Same", { linkedinUrl: li("hal"), role: "CEO" }),
      ],
      podCandidates: new Map(),
      signalHits: new Map(),
      sourceByRef: new Map([
        ["t1", "people/Hal Same.md"],
        ["t2", "clients/Hal Same.md"],
      ]),
    });
    expect(
      plan.operations.filter((o) => o.op === "create_entity")
    ).toHaveLength(1);
    expect(plan.linkedBySignal.map((d) => d.ref)).toEqual(["t2"]);
    expect(plan.identityResolutionByRef).toEqual({});
  });

  it("rows with no file of their own (a CSV's rows) still fold on the normalised name", () => {
    // Titles differing only by case and spacing: the name key folds them. A
    // rule that read the TITLE as the row's source would split them into two
    // entities and bypass the same-name gate.
    const plan = planImportIdentities({
      operations: [
        person("t1", "Acme  Inc", { role: "x" }),
        person("t2", "ACME Inc", { note: "y" }),
        person("t3", "Ivo Same", { role: "x" }),
        person("t4", "Ivo Same", { note: "y" }),
      ],
      podCandidates: new Map(),
      signalHits: new Map(),
      // Only file-read rows have an entry; table rows have none.
      sourceByRef: new Map(),
    });
    expect(
      plan.operations.filter((o) => o.op === "create_entity")
    ).toHaveLength(2);
    expect(plan.matchedByName.map((d) => d.ref)).toEqual(["t2", "t4"]);
    expect(plan.identityResolutionByRef).toEqual({});
  });

  it("a pod note an earlier keyed import read from ANOTHER file is not a name match", () => {
    // Re-import of a vault: a new `beta/index.md` must not land on the
    // `alpha/index.md` note the first run made (that note would then carry
    // two files' keys). One from the SAME file still links.
    const NOTE_ALPHA = "55555555-5555-4555-8555-555555555555";
    const NOTE_HAND = "66666666-6666-4666-8666-666666666666";
    const newNote = (ref: string): CompositeProposalOperation => ({
      op: "create_entity",
      profileSlug: "note",
      ref,
      title: "index",
      properties: { content: "body" },
    });
    const candidate = (
      id: string,
      properties: Record<string, unknown>
    ): PodIdentityCandidate => ({
      id,
      type: "note",
      title: "index",
      properties,
    });

    const otherFile = planImportIdentities({
      operations: [newNote("t1")],
      podCandidates: new Map([
        [
          "note|index",
          [candidate(NOTE_ALPHA, { sourcePath: "alpha/index.md" })],
        ],
      ]),
      signalHits: new Map(),
      sourceByRef: new Map([["t1", "beta/index.md"]]),
    });
    expect(otherFile.matchedByName).toEqual([]);
    expect(otherFile.identityResolutionByRef).toEqual({
      t1: { verb: "separate" },
    });

    const sameFile = planImportIdentities({
      operations: [newNote("t1")],
      podCandidates: new Map([
        [
          "note|index",
          [candidate(NOTE_ALPHA, { sourcePath: "beta/index.md" })],
        ],
      ]),
      signalHits: new Map(),
      sourceByRef: new Map([["t1", "beta/index.md"]]),
    });
    expect(sameFile.matchedByName.map((d) => d.target)).toEqual([NOTE_ALPHA]);

    // A pod note with no `sourcePath` (made by hand) is unchanged: by name.
    const byHand = planImportIdentities({
      operations: [newNote("t1")],
      podCandidates: new Map([["note|index", [candidate(NOTE_HAND, {})]]]),
      signalHits: new Map(),
      sourceByRef: new Map([["t1", "beta/index.md"]]),
    });
    expect(byHand.matchedByName.map((d) => d.target)).toEqual([NOTE_HAND]);
  });

  it("a name link never fills contentHash or the source document; it records the baseline a legacy note lacks", () => {
    // Filled from the file, a `contentHash` would claim the pod holds the
    // file's text: every later run would read it as unchanged.
    const POD_NOTE = "77777777-7777-4777-8777-777777777777";
    const plan = planImportIdentities({
      operations: [
        {
          op: "create_entity",
          profileSlug: "note",
          ref: "t1",
          title: "Plan",
          properties: {
            stage: "draft",
            sourcePath: "plan.md",
            contentHash: "h",
            importFieldHashes: { title: "x" },
            importSourceDocumentId: "doc",
          },
        },
      ],
      podCandidates: new Map([
        [
          "note|plan",
          [{ id: POD_NOTE, type: "note", title: "Plan", properties: {} }],
        ],
      ]),
      signalHits: new Map(),
      sourceByRef: new Map([["t1", "plan.md"]]),
    });
    const fill = plan.operations.find((o) => o.op === "update_entity") as
      Extract<CompositeProposalOperation, { op: "update_entity" }> | undefined;
    // Its baseline is recorded (the pod note had none), never `contentHash`
    // or the staged source document.
    expect(fill?.patch.properties).toEqual({
      stage: "draft",
      sourcePath: "plan.md",
      importFieldHashes: { title: "x" },
    });
  });

  it("a keyed row linking a note with a baseline records none; an unkeyed row records none", () => {
    const POD_NOTE = "88888888-8888-4888-8888-888888888888";
    const keyed = {
      op: "create_entity" as const,
      profileSlug: "note",
      ref: "t1",
      title: "Plan",
      properties: {
        sourcePath: "plan.md",
        contentHash: "h",
        importFieldHashes: { title: "x" },
      },
    };
    const linked = (properties: Record<string, unknown>, op = keyed) =>
      planImportIdentities({
        operations: [op],
        podCandidates: new Map([
          [
            "note|plan",
            [{ id: POD_NOTE, type: "note", title: "Plan", properties }],
          ],
        ]),
        signalHits: new Map(),
        sourceByRef: new Map([["t1", "plan.md"]]),
      }).operations.filter((o) => o.op === "update_entity");
    expect(
      linked({ sourcePath: "plan.md", importFieldHashes: { title: "y" } })
    ).toEqual([]);
    expect(linked({}, { ...keyed, properties: {} as never })).toEqual([]);
  });

  it("the FILE wins the fold: a [[X]] record drawn out earlier folds into file X, never the other way", () => {
    // S3 (15 Dec 2026): a note mentioning [[Atlas]] made an empty "Atlas"
    // record before the file Atlas.md was read; the file folded into it and
    // its 1,200 characters were lost.
    const plan = planImportIdentities({
      operations: [
        {
          op: "create_entity",
          profileSlug: "note",
          ref: "src0",
          title: "Hub",
          content: "See [[Atlas]].",
        },
        {
          op: "create_entity",
          profileSlug: "note",
          ref: "e0",
          title: "Atlas",
          properties: { status: "draft" },
        },
        { op: "create_entity", profileSlug: "note", ref: "e1", title: "atlas" },
        {
          op: "create_entity",
          profileSlug: "note",
          ref: "src1",
          title: "Atlas",
          content: "The real body of Atlas.",
        },
        {
          op: "create_relation",
          type: "references",
          sourceRef: "src0",
          targetRef: "e0",
        },
        {
          op: "create_relation",
          type: "references",
          sourceRef: "src0",
          targetRef: "e1",
        },
      ],
      podCandidates: new Map(),
      signalHits: new Map(),
      sourceByRef: new Map([
        ["src0", "Hub.md"],
        ["src1", "Atlas.md"],
      ]),
    });
    const notes = plan.operations.filter((o) => o.op === "create_entity");
    expect(notes.map((o) => o.ref)).toEqual(["src0", "src1"]);
    const atlas = notes.find((o) => o.ref === "src1")!;
    // The file's body stays, and it gains what the record knew and it lacked.
    expect(atlas.op === "create_entity" && atlas.content).toBe(
      "The real body of Atlas."
    );
    expect(atlas.op === "create_entity" && atlas.properties).toEqual({
      status: "draft",
    });
    // Every link to the folded records lands on the file's note (through a chain).
    const rels = plan.operations.filter((o) => o.op === "create_relation");
    expect(rels.map((r) => r.op === "create_relation" && r.targetRef)).toEqual([
      "src1",
      "src1",
    ]);
    // The folded rows are named as folded into the file's row.
    expect(plan.matchedByName.map((d) => [d.ref, d.target]).sort()).toEqual([
      ["e0", "src1"],
      ["e1", "src1"],
    ]);
  });

  it("a pod note stored with an NFD path is the same file as the run's NFC path", () => {
    const POD_NOTE = "99999999-9999-4999-8999-999999999999";
    const path = "Économie/FAC - Science éco.md";
    const plan = planImportIdentities({
      operations: [
        {
          op: "create_entity",
          profileSlug: "note",
          ref: "t1",
          title: "FAC - Science éco",
        },
      ],
      podCandidates: new Map([
        [
          "note|fac - science éco",
          [
            {
              id: POD_NOTE,
              type: "note",
              title: "FAC - Science éco".normalize("NFD"),
              properties: { sourcePath: path.normalize("NFD") },
            },
          ],
        ],
      ]),
      signalHits: new Map(),
      sourceByRef: new Map([["t1", path]]),
    });
    // Same file: linked, not "a different file" (rule 4) and not separate.
    expect(plan.separate).toEqual([]);
    expect(plan.matchedByName.map((d) => d.target)).toEqual([POD_NOTE]);
  });
});

describe("a file moved to another source links to its record by content", () => {
  const TWIN = "88888888-8888-4888-8888-888888888888";
  const TWIN_2 = "99999999-9999-4999-8999-999999999999";
  const note = (
    ref: string,
    content: string | undefined
  ): CompositeProposalOperation => ({
    op: "create_entity",
    profileSlug: "note",
    ref,
    title: "Plan",
    ...(content === undefined ? {} : { content }),
  });
  const record = (
    id: string,
    properties: Record<string, unknown>
  ): PodIdentityCandidate => ({ id, type: "note", title: "Plan", properties });
  const OLD = { sourcePath: "old/Plan.md", contentHash: "h1" };
  const plan = (args: {
    records?: PodIdentityCandidate[];
    content?: string;
    files?: Array<[string, string]>;
  }) =>
    planImportIdentities({
      operations: [note("t1", args.content ?? "The plan.")],
      podCandidates: new Map([
        ["note|plan", args.records ?? [record(TWIN, OLD)]],
      ]),
      signalHits: new Map(),
      sourceByRef: new Map([["t1", "new/Plan.md"]]),
      fileHashByPath: new Map(args.files ?? [["new/Plan.md", "h1"]]),
    });
  const linkOf = (p: ReturnType<typeof plan>) =>
    entityOp(p.operations, "t1").existingEntityId;

  it("a moved file is said as moved, never as matched by name only", () => {
    const p = plan({ records: [record(TWIN, OLD)] });
    expect(p.moved.map((m) => m.entityId)).toEqual([TWIN]);
    expect(summarizeIdentities(p).matchedByName).toBe(0);
    expect(summarizeIdentities(p).rows.matchedByName).toEqual([]);
  });

  it("links it, writes its new path and says where it moved from", () => {
    // A hand-made note of the same name, older: the file's own record wins.
    const p = plan({ records: [record(TWIN_2, {}), record(TWIN, OLD)] });
    expect(linkOf(p)).toBe(TWIN);
    expect(p.matchedByName[0]?.reason).toBe("moved from old/Plan.md");
    expect(p.separate).toEqual([]);
    expect(p.operations.filter((o) => o.op === "update_entity")).toEqual([
      expect.objectContaining({
        entityId: TWIN,
        patch: {
          properties: expect.objectContaining({ sourcePath: "new/Plan.md" }),
        },
      }),
    ]);
  });

  it.each([
    ["another text", { files: [["new/Plan.md", "h2"]] }],
    ["an empty note", { content: "  " }],
    [
      "two records holding that text",
      {
        records: [
          record(TWIN, OLD),
          record(TWIN_2, { ...OLD, sourcePath: "older/Plan.md" }),
        ],
      },
    ],
    [
      "two files holding that text",
      {
        files: [
          ["new/Plan.md", "h1"],
          ["new/Copy.md", "h1"],
        ],
      },
    ],
    [
      "a copy: the record's file is still in the run",
      {
        files: [
          ["new/Plan.md", "h1"],
          ["old/Plan.md", "h2"],
        ],
      },
    ],
  ] as Array<[string, Parameters<typeof plan>[0]]>)(
    "keeps a note of its own for %s",
    (_why, args) => {
      const p = plan(args);
      expect(linkOf(p)).toBeUndefined();
      expect(p.identityResolutionByRef).toEqual({ t1: { verb: "separate" } });
    }
  );
});

describe("a pod record is paired by name with at most one file (finding 16497771)", () => {
  // Live verification, 18 Dec 2026: two `Hashguard.md` files (a project's
  // folder note and another folder's note) both matched one older pod note
  // by name; its one update mixed the two files and the folder note's body
  // was lost.
  const OLD_NOTE = "88888888-8888-4888-8888-888888888888";
  const hashguard = (
    ref: string,
    tags: string[],
    content: string
  ): CompositeProposalOperation => ({
    op: "create_entity",
    profileSlug: "note",
    ref,
    title: "Hashguard",
    properties: { tags, content },
  });
  const OTHER = hashguard("t1", ["other"], "The other folder's note.");
  const FOLDER_NOTE = hashguard(
    "t2",
    ["project"],
    "The project's folder note."
  );
  const SOURCES = new Map([
    ["t1", "Other/Hashguard.md"],
    ["t2", "Projects/Hashguard/Hashguard.md"],
  ]);
  const plan = (podProperties: Record<string, unknown>) =>
    planImportIdentities({
      operations: [OTHER, FOLDER_NOTE],
      podCandidates: new Map([
        [
          "note|hashguard",
          [
            {
              id: OLD_NOTE,
              type: "note",
              title: "Hashguard",
              properties: podProperties,
            },
          ],
        ],
      ]),
      signalHits: new Map(),
      sourceByRef: SOURCES,
    });
  const creates = (p: ReturnType<typeof plan>) =>
    p.operations.filter((o) => o.op === "create_entity") as Array<
      Extract<CompositeProposalOperation, { op: "create_entity" }>
    >;
  const updatesOf = (p: ReturnType<typeof plan>) =>
    p.operations.filter(
      (o) => o.op === "update_entity" && o.entityId === OLD_NOTE
    ) as CompositeUpdateEntityOp[];

  it("the file whose folder fits the record's is its one match; the other is a new record", () => {
    const p = plan({ folder: "5. Projects/Hashguard" });
    expect(p.matchedByName.map((d) => [d.ref, d.target])).toEqual([
      ["t2", OLD_NOTE],
    ]);
    expect(p.identityResolutionByRef).toEqual({ t1: { verb: "separate" } });
    const [other, folderNote] = creates(p);
    expect(other).toMatchObject({ ref: "t1" });
    expect(other!.existingEntityId).toBeUndefined();
    expect(other!.properties?.content).toBe("The other folder's note.");
    expect(folderNote).toMatchObject({ ref: "t2", existingEntityId: OLD_NOTE });
    // Whatever updates the record is built from the one paired file only.
    expect(updatesOf(p).map((u) => u.ref)).toEqual(["t2-fill"]);
    expect(updatesOf(p)[0]!.patch).toEqual({
      properties: { tags: ["project"] },
    });
  });

  it("with no folder to tell them apart, neither file is paired: both are new records", () => {
    const p = plan({});
    expect(p.matchedByName).toEqual([]);
    expect(p.identityResolutionByRef).toEqual({
      t1: { verb: "separate" },
      t2: { verb: "separate" },
    });
    expect(creates(p).map((o) => o.properties?.content)).toEqual([
      "The other folder's note.",
      "The project's folder note.",
    ]);
    expect(updatesOf(p)).toEqual([]);
  });

  it("two files that fit equally well: neither is paired", () => {
    const p = planImportIdentities({
      operations: [OTHER, FOLDER_NOTE],
      podCandidates: new Map([
        [
          "note|hashguard",
          [
            {
              id: OLD_NOTE,
              type: "note",
              title: "Hashguard",
              properties: { folder: "Hashguard" },
            },
          ],
        ],
      ]),
      signalHits: new Map(),
      sourceByRef: new Map([
        ["t1", "a/Hashguard/Hashguard.md"],
        ["t2", "b/Hashguard/Hashguard.md"],
      ]),
    });
    expect(p.matchedByName).toEqual([]);
    expect(Object.keys(p.identityResolutionByRef).sort()).toEqual(["t1", "t2"]);
  });

  it("one file matching the record still links by name, folder or not", () => {
    const p = planImportIdentities({
      operations: [OTHER],
      podCandidates: new Map([
        [
          "note|hashguard",
          [{ id: OLD_NOTE, type: "note", title: "Hashguard", properties: {} }],
        ],
      ]),
      signalHits: new Map(),
      sourceByRef: new Map([["t1", "Other/Hashguard.md"]]),
    });
    expect(p.matchedByName.map((d) => d.target)).toEqual([OLD_NOTE]);
  });
});

describe("planNameMatchedTextUpdates (finding 58fee15d)", () => {
  const OLD = "22222222-2222-4222-8222-222222222222";
  const record: PodIdentityCandidate = {
    id: OLD,
    type: "note",
    title: "Hashguard",
    properties: {},
  };
  const file = {
    ref: "src0",
    path: "5. Projects/Started projects/Hashguard/Hashguard.md",
    title: "Hashguard",
    body: "Hashguard, the newer text of the file.",
  };
  const plan = (now: Partial<ImportedEntityNow> | undefined) =>
    planNameMatchedTextUpdates({
      files: [file],
      linkedTo: new Map([["src0", record]]),
      current: now
        ? new Map([[OLD, { title: "Hashguard", properties: {}, ...now }]])
        : new Map(),
    });

  it("other text in a body document: a new version of it, filed UNTICKED", () => {
    const p = plan({
      body: { documentId: "d1", revision: 4, content: "The Nov text." },
    });
    expect(p.operations).toEqual([
      {
        op: "update_entity",
        ref: "src0~text",
        entityId: OLD,
        patch: { body: { content: file.body, baseRevision: 4 } },
      },
    ]);
    expect(p.dispositions).toEqual({
      "src0~text": { status: "reject", reasonCode: "not_confirmed" },
    });
    expect([...p.proposed]).toEqual(["src0"]);
    expect(p.same.size).toBe(0);
    // Listed as the re-import lists a changed file: the record's text and
    // the file's.
    expect(p.rows).toEqual([
      expect.objectContaining({
        path: file.path,
        entityId: OLD,
        updateRef: "src0~text",
        applied: true,
        tickedByDefault: false,
        reason: NAME_MATCH_TEXT_UNTICKED,
        fields: [
          {
            field: "body",
            before: "The Nov text.",
            after: file.body,
            status: "update",
          },
        ],
      }),
    ]);
  });

  it("other text inline: the record's `content`, filed unticked", () => {
    const p = plan({ properties: { content: "Short Nov text" } });
    expect(p.operations[0]?.patch).toEqual({
      properties: { content: file.body },
    });
    expect(p.dispositions["src0~text"]?.status).toBe("reject");
  });

  it("a record with no text: the update starts TICKED", () => {
    const empty = plan({});
    expect(empty.operations).toHaveLength(1);
    expect(empty.dispositions).toEqual({});
    expect(empty.rows[0]?.tickedByDefault).toBe(true);
    const blankDoc = plan({
      body: { documentId: "d1", revision: 2, content: "  \n" },
    });
    expect(blankDoc.operations[0]?.patch.body?.baseRevision).toBe(2);
    expect(blankDoc.dispositions).toEqual({});
  });

  it("the same text: nothing proposed, counted as held", () => {
    const p = plan({
      body: {
        documentId: "d1",
        revision: 4,
        content: `# Hashguard\n\n${file.body}`,
      },
    });
    expect(p.operations).toEqual([]);
    expect([...p.same]).toEqual(["src0"]);
  });

  it("a body document that could not be read, or a record not read: nothing proposed", () => {
    const unread = plan({ bodyUnread: true });
    expect(unread.operations).toEqual([]);
    expect(unread.proposed.size).toBe(0);
    expect(unread.rows[0]).toMatchObject({
      applied: false,
      reason: BODY_PENDING,
    });
    const notRead = plan(undefined);
    expect(notRead.operations).toEqual([]);
    expect(notRead.proposed.size).toBe(0);
  });
});

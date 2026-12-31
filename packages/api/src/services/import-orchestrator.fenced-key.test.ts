/**
 * A key limited to spaces imports only what its grant allows (finding
 * c54ff30e, plan a640c5bb A1): `ImportOrchestrator.analyze` checks each
 * operation of the import graph with the gate's rung 0 in the import's space
 * BEFORE it stages the intake or files the `capture.graph` proposal that the
 * person's approval applies as them (`fenceImportGraphOperations`).
 *
 * Driven from CSV text through the real parser, refine step, identity plan
 * and proposal builder, as `import-orchestrator.filed-proposal.test.ts`: two
 * people (a `contact` role each), one new company, one employer the pod
 * already holds (linked, pod-wide), two `works_at` links.
 *
 * Rows that rule out a wrong rule:
 *  - the CRM app's own grant (site-crm site.config.ts) files the import:
 *    rules out a check that refuses roles or links to existing records;
 *  - the same grant without ONE permission is refused, and the refusal names
 *    it, for each kind of operation (a new company, a role, a link to the
 *    existing company, a relation): rules out a check of one op kind only;
 *  - a grant pinned to another space is refused: rules out ignoring the space;
 *  - no grant (a signed-in session) and an unbounded `*` file as before.
 *
 * Stubbed: the CSV planner (IS), the pod lookups, the run session, the
 * duplicate lookup, the intake staging and the proposal door; the database
 * answers only the two reads the check makes about the existing employer.
 * Invented names only.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { KeyGrant } from "@synap/database";
import type { CsvTablePlan } from "../import/import-adapters.js";
import type { ImportItem } from "../import/import-items.js";

const h = vi.hoisted(() => ({
  tablePlan: vi.fn(),
  linkTargets: vi.fn(),
  propose: vi.fn(),
  intake: vi.fn(),
  deep: vi.fn(),
  // The run session: a phase-1 lookup (`mint: false`) finds none, so the run
  // mints one after the fence, in `ctx.workspaceId`.
  session: vi.fn(
    async (
      _ctx: unknown,
      _input: unknown,
      _plan: unknown,
      opts?: { mint?: boolean }
    ) => ({
      sessionId:
        opts?.mint === false ? null : "33333333-3333-4333-8333-333333333333",
      sessionSource: "minted",
      requestedSessionIgnored: false,
    })
  ),
  /** The person's memberships, as the space-list read returns them. */
  members: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Sales",
      description: null,
    },
    {
      id: "66666666-6666-4666-8666-666666666666",
      name: "Finance",
      description: null,
    },
  ],
  /** Kinds whose records live in one space (the rest are pod-scope). */
  workspaceKinds: new Set(["task"]),
}));

/**
 * The existing employer, pod-wide (no space), of kind `company`: the check's
 * own read (`workspaceId`) and the grant rung's stored-kind read (`slug`).
 */
function selectRows(columns: Record<string, unknown>): unknown[] {
  // The stored-kind read also carries the row's space (where an update is
  // checked when its door names none, decision 097415a5): kind first.
  if ("slug" in columns)
    return [{ slug: "company", type: "company", workspaceId: null }];
  if ("workspaceId" in columns) return [{ workspaceId: null }];
  return [];
}
const chain = (rows: unknown[]) => {
  const c: Record<string, unknown> = {};
  for (const step of ["from", "leftJoin", "innerJoin", "where", "orderBy"])
    c[step] = () => c;
  c.limit = async () => rows;
  return c;
};

// The vault import's pod reads (projects, held view keys): none here.
vi.mock("./import/vault-structure-context.js", () => ({
  readProjectsForModel: async () => [],
  readVaultStructureContext: async () => ({
    existingProjects: [],
    heldViewKeys: new Set<string>(),
    withheld: { projects: null, views: null },
  }),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      select: (columns: Record<string, unknown>) => chain(selectRows(columns)),
    },
    assembleStructureContext: vi.fn(async () => ({
      instructions: "",
      guidelines: [],
      guidelineStatus: "ok",
    })),
    // The kind-scope read behind every pin, and the ontology guess for a graph
    // with no home (it never places anything here).
    ProfileResolutionService: class {
      async getEntityScope(slug: string) {
        return h.workspaceKinds.has(slug) ? "workspace" : "pod";
      }
    },
    resolveGraphWorkspaceFromSlugs: vi.fn(async () => ({ workspaceId: null })),
  };
});
vi.mock("./import/structuring.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookupImportIdentityCandidates: vi.fn(async () => ({
    podCandidates: new Map(),
    signalHits: new Map(),
  })),
  resolveProfileHints: vi.fn(async () => ({
    availableProfiles: [],
    validSlugs: new Set(["person", "contact", "company", "note", "task"]),
    // The REAL space-list rule over the person's memberships: the key's
    // grant filters it (`reachableImportWorkspaces`).
    availableWorkspaces: await (
      await import("./import/item-homes.js")
    ).reachableImportWorkspaces(
      {
        select: () => ({
          from: () => ({ innerJoin: () => ({ where: async () => h.members }) }),
        }),
      } as never,
      "user-1"
    ),
    profileCatalog: [
      {
        slug: "person",
        profileKind: "kind",
        applicableKinds: [],
        propertySlugs: ["title", "email", "linkedinUrl"],
      },
      {
        slug: "contact",
        profileKind: "role",
        applicableKinds: ["person"],
        propertySlugs: ["title", "email", "role"],
      },
      {
        slug: "company",
        profileKind: "kind",
        applicableKinds: [],
        propertySlugs: ["title", "website"],
      },
    ],
  })),
  buildCsvTablePlan: h.tablePlan,
  linkExistingImportTargets: h.linkTargets,
  findPriorImportGraphProposal: vi.fn(async () => null),
}));
vi.mock("./import/session.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveImportSession: h.session,
}));
vi.mock("./intake/record-import-intake.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordImportIntake: h.intake,
}));
vi.mock("../utils/event-backed-proposal.js", () => ({
  createEventBackedProposal: h.propose,
}));
vi.mock("../import/import-deep.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deepStructureImportItems: h.deep,
  makeGraphResolver: () => async () => null,
}));
vi.mock("../import/import-ai.js", () => ({
  aiEnrichImportItems: vi.fn(async () => ({ aiTyped: 0 })),
}));
vi.mock("../utils/intelligence-routing.js", () => ({
  resolveIntelligenceService: vi.fn(async () => ({ client: {} })),
}));

const { runWithGrant } = await import("@synap/database");
const { ImportOrchestrator } = await import("./import-orchestrator.js");
const { fenceImportGraphOperations } =
  await import("./capture-agent/fenced-capture-graph.js");

const WS = "11111111-1111-4111-8111-111111111111";
const OTHER_WS = "66666666-6666-4666-8666-666666666666";
const EXISTING_COMPANY = "22222222-2222-4222-8222-222222222222";

const LEADS = {
  path: "leads.csv",
  content: [
    "First Name,Last Name,URL,Email Address,Company,Position",
    "Ada,Quillfeather,https://www.linkedin.com/in/ada-q,,Brindlewood Labs,CTO",
    "Bram,Okonkwo,https://www.linkedin.com/in/bram-o,bram@example.org,Saltmarsh & Co,Founder",
  ].join("\n"),
};

const PLAN: CsvTablePlan = {
  profileSlug: "contact",
  titleColumn: "First Name",
  columns: [
    "First Name",
    "Last Name",
    "URL",
    "Email Address",
    "Company",
    "Position",
  ].map((header) => ({
    header,
    slug: header.toLowerCase().replace(/\s+/g, "-"),
    valueType: "string" as const,
    scope: "primary" as const,
  })),
};

/** The write half of the CRM app's grant (site-crm site.config.ts podApp.requests). */
const CRM_WRITES = [
  "entity.person.create",
  "entity.person.update",
  "entity.company.create",
  "entity.company.update",
  "facet.create",
  "facet.update",
  "entity.deal.create",
  "entity.deal.update",
  "relation.create",
];
const grantOf = (
  permissions: readonly string[],
  workspaceIds: readonly string[] | null = [WS]
): KeyGrant => ({
  scopes: [{ permissions, workspaceIds, projectIds: null, entityIds: null }],
  clientId: null,
});
const without = (p: string) => CRM_WRITES.filter((x) => x !== p);

beforeEach(() => {
  h.tablePlan.mockReset().mockResolvedValue(PLAN);
  h.linkTargets
    .mockReset()
    .mockImplementation(async (_ctx, targets: ImportItem[]) => {
      for (const t of targets) {
        if (t.title === "Brindlewood Labs")
          t.existingEntityId = EXISTING_COMPANY;
      }
      return 1;
    });
  h.propose.mockReset().mockResolvedValue({
    proposal: { id: "55555555-5555-4555-8555-555555555555" },
  });
  h.intake.mockReset().mockResolvedValue({ sourceDocumentIds: [] });
  h.session.mockClear();
  h.deep.mockReset().mockResolvedValue({
    operations: [],
    stats: { entityCount: 0 },
    structureMeta: null,
    recordSourceFileByRef: new Map(),
  });
});

const analyze = (grant: KeyGrant | null) =>
  runWithGrant(grant, () =>
    new ImportOrchestrator({
      workspaceId: WS,
      userId: "user-1",
      trpcCtx: {},
    }).analyze({ source: "csv", items: [LEADS] })
  );

describe("an import from a key limited to spaces", () => {
  it("the CRM app's grant imports people, companies, their roles and the employer link", async () => {
    const result = await analyze(grantOf(CRM_WRITES));
    expect(h.propose).toHaveBeenCalledTimes(1);
    expect(result.proposalId).toBe("55555555-5555-4555-8555-555555555555");
    // Non-vacuity: the graph carries every op kind the check rules on.
    const ops = result.operations as Array<{
      op: string;
      existingEntityId?: string;
      facets?: unknown[];
    }>;
    expect(ops.some((o) => o.op === "create_relation")).toBe(true);
    expect(ops.some((o) => o.existingEntityId === EXISTING_COMPANY)).toBe(true);
    expect(ops.some((o) => (o.facets?.length ?? 0) > 0)).toBe(true);
  });

  it.each([
    ["a new company", "entity.company.create"],
    ["a new person", "entity.person.create"],
    ["a role", "facet.create"],
    ["the link to the employer the pod holds", "entity.company.update"],
    ["a works_at link", "relation.create"],
  ])(
    "without the right for %s it is refused, naming %s, and nothing is filed",
    async (_what, permission) => {
      await expect(analyze(grantOf(without(permission)))).rejects.toMatchObject(
        {
          code: "FORBIDDEN",
          message: expect.stringContaining(`"${permission}"`),
        }
      );
      expect(h.propose).not.toHaveBeenCalled();
      expect(h.intake).not.toHaveBeenCalled();
    }
  );

  it("a grant pinned to another space is refused", async () => {
    await expect(
      analyze(grantOf(CRM_WRITES, [OTHER_WS]))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.propose).not.toHaveBeenCalled();
  });

  it("CONTROL: a signed-in session (no grant) and an unbounded `*` file as before", async () => {
    await analyze(null);
    await analyze(grantOf(["*"], null));
    expect(h.propose).toHaveBeenCalledTimes(2);
  });
});

// ─── Wave 1: an import that names no workspace (decision 1ca54306) ──────────
//
// Each record's space is decided at filing: its item's own `workspaceId`, a
// folder naming a space, or the run's. A key limited to spaces never files a
// record whose space is decided later (approval runs as the person), so every
// case below is an attacker's try that must be refused BEFORE anything is
// filed, with its control filing as the person would.

const STRANGER_WS = "77777777-7777-4777-8777-777777777777";
/** A note-taking key granted the Sales space only. */
const NOTES = ["entity.note.create", "entity.task.create", "relation.create"];

type Item = { path: string; content: string; workspaceId?: string };
const note = (path: string, workspaceId?: string): Item => ({
  path,
  content: `Body of ${path}.`,
  ...(workspaceId ? { workspaceId } : {}),
});
const task = (path: string, workspaceId?: string): Item => ({
  path,
  content: "---\ntype: task\n---\nShip it.",
  ...(workspaceId ? { workspaceId } : {}),
});
type Op = {
  op: string;
  ref?: string;
  profileSlug?: string;
  targetWorkspaceId?: string;
  properties?: Record<string, unknown>;
};
const importNotes = (
  grant: KeyGrant | null,
  items: Item[],
  opts: { workspaceId?: string; aiStructure?: boolean } = {}
) =>
  runWithGrant(grant, () =>
    new ImportOrchestrator({
      workspaceId: opts.workspaceId ?? null,
      userId: "user-1",
      trpcCtx: {},
    }).analyze({
      source: "markdown",
      items,
      ...(opts.aiStructure ? { aiStructure: true } : {}),
    })
  );
const refusal = async (p: Promise<unknown>): Promise<string> => {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toMatchObject({ code: "FORBIDDEN" });
  return (err as { message: string }).message;
};
const nothingFiled = () => {
  expect(h.propose).not.toHaveBeenCalled();
  expect(h.intake).not.toHaveBeenCalled();
};

describe("an import with no workspace from a key limited to spaces", () => {
  it("an item with no home is refused by its path, and nothing is filed", async () => {
    const message = await refusal(
      importNotes(grantOf(NOTES), [note("Inbox/idea.md"), note("loose.md")])
    );
    expect(message).toContain("need a home");
    expect(message).toContain("Inbox/idea.md");
    expect(message).toContain("loose.md");
    nothingFiled();
  });

  it("names only the items with no home", async () => {
    const message = await refusal(
      importNotes(grantOf(NOTES), [note("a.md", WS), note("b.md")])
    );
    expect(message).toContain("b.md");
    expect(message).not.toContain("a.md");
    nothingFiled();
  });

  it("an item naming a space outside the grant is refused before it is read", async () => {
    const message = await refusal(
      importNotes(grantOf(NOTES), [note("a.md", OTHER_WS)], {
        aiStructure: true,
      })
    );
    expect(message).toContain(`a.md (${OTHER_WS})`);
    expect(h.deep).not.toHaveBeenCalled();
    nothingFiled();
  });

  it("an item naming a space the person is not a member of is refused, for any caller", async () => {
    for (const grant of [grantOf(NOTES), null]) {
      const message = await refusal(
        importNotes(grant, [note("a.md", STRANGER_WS)], { workspaceId: WS })
      );
      expect(message).toContain(STRANGER_WS);
    }
    nothingFiled();
  });

  it("a folder naming a space outside the grant is no home", async () => {
    const message = await refusal(
      importNotes(grantOf(NOTES), [note("Finance/plan.md")])
    );
    expect(message).toContain("need");
    expect(message).toContain("Finance/plan.md");
    nothingFiled();
  });

  it("CONTROL: the person's own import places that folder in its space", async () => {
    const result = await importNotes(null, [note("Finance/plan.md")]);
    expect(h.propose).toHaveBeenCalledTimes(1);
    expect(result.workspaceId).toBe(OTHER_WS);
  });

  it("a folder naming a space of the grant places its items there", async () => {
    const result = await importNotes(grantOf(NOTES), [note("Sales/a.md")]);
    expect(h.propose).toHaveBeenCalledTimes(1);
    expect(result.workspaceId).toBe(WS);
  });

  it("the AI structurer is offered only the spaces the key may write", async () => {
    await importNotes(grantOf(NOTES), [note("Sales/a.md")], {
      aiStructure: true,
    });
    await importNotes(null, [note("Sales/a.md")], { aiStructure: true });
    const offered = (
      h.deep.mock.calls as unknown as Array<
        [unknown, unknown, { availableWorkspaces?: Array<{ id: string }> }]
      >
    ).map(([, , opts]) => (opts.availableWorkspaces ?? []).map((w) => w.id));
    expect(offered).toEqual([[WS], [WS, OTHER_WS]]);
  });

  it("a pod-scope record is checked in its item's home, and left unpinned", async () => {
    const message = await refusal(
      importNotes(grantOf(["entity.task.create"]), [note("a.md", WS)])
    );
    expect(message).toContain('"entity.note.create"');
    nothingFiled();

    const result = await importNotes(grantOf(NOTES), [note("a.md", WS)]);
    const ops = result.operations as Op[];
    const created = ops.filter((o) => o.op === "create_entity");
    expect(created.map((o) => o.profileSlug)).toEqual(["note"]);
    expect(created[0]!.targetWorkspaceId).toBeUndefined();
    expect(result.workspaceId).toBe(WS);
  });

  it("a workspace-scoped record is pinned to its item's home", async () => {
    const result = await importNotes(null, [
      task("one.md", WS),
      task("two.md", OTHER_WS),
    ]);
    const pins = (result.operations as Op[])
      .filter((o) => o.op === "create_entity")
      .map((o) => [o.profileSlug, o.targetWorkspaceId]);
    expect(pins).toEqual([
      ["task", WS],
      ["task", OTHER_WS],
    ]);
  });

  it("CONTROL: the person's own import with no home files as before", async () => {
    await importNotes(null, [note("Inbox/idea.md"), note("loose.md")]);
    await importNotes(grantOf(["*"], null), [note("Inbox/idea.md")]);
    expect(h.propose).toHaveBeenCalledTimes(2);
  });
});

describe("a key's import across two of its spaces, with no run workspace", () => {
  // The review's exploit: a.md homed Sales, b.md homed Finance, both pod-scope
  // notes left unpinned, so no single run space comes out of placement. The
  // run must still land INSIDE the grant: its session, its staged sources
  // and its proposal never carry a null (or a foreign) space.
  const BOTH = grantOf(NOTES, [WS, OTHER_WS]);

  it("files the run in its majority space and stages each source in its own home", async () => {
    await importNotes(BOTH, [
      note("a.md", WS),
      note("b.md", OTHER_WS),
      note("c.md", WS),
    ]);
    const minted = (
      h.session.mock.calls as unknown as Array<
        [{ workspaceId: string | null }, unknown, unknown, { mint?: boolean }?]
      >
    ).filter(([, , , opts]) => opts?.mint !== false);
    expect(minted.map(([ctx]) => ctx.workspaceId)).toEqual([WS]);
    const [staged] = h.intake.mock.calls[0] as unknown as [
      {
        workspaceId: string | null;
        items: Array<{ path: string; workspaceId?: string }>;
      },
    ];
    expect(staged.workspaceId).toBe(WS);
    expect(staged.items.map((i) => [i.path, i.workspaceId])).toEqual([
      ["a.md", WS],
      ["b.md", OTHER_WS],
      ["c.md", WS],
    ]);
    const [filed] = h.propose.mock.calls[0] as unknown as [
      { workspaceId: string | null },
    ];
    expect(filed.workspaceId).toBe(WS);
  });

  it("CONTROL: the person's own two-space import keeps no run space, as before", async () => {
    await importNotes(null, [note("a.md", WS), note("b.md", OTHER_WS)]);
    const [filed] = h.propose.mock.calls[0] as unknown as [
      { workspaceId: string | null },
    ];
    expect(filed.workspaceId).toBeNull();
  });
});

describe("an import into a named space from a key limited to spaces", () => {
  it("pins its workspace-scoped records to that space, so approval cannot re-place them", async () => {
    const fenced = await importNotes(grantOf(NOTES), [task("t.md")], {
      workspaceId: WS,
    });
    const pinOf = (r: { operations: unknown }) =>
      (r.operations as Op[]).find((o) => o.profileSlug === "task")
        ?.targetWorkspaceId;
    expect(pinOf(fenced)).toBe(WS);
    // CONTROL: the person's own import keeps today's placement.
    const person = await importNotes(null, [task("t.md")], {
      workspaceId: WS,
    });
    expect(pinOf(person)).toBeUndefined();
  });

  it("never re-routes an item by its folder's name", async () => {
    const message = await refusal(
      importNotes(grantOf(NOTES), [note("Sales/plan.md")], {
        workspaceId: OTHER_WS,
      })
    );
    // Checked in the named space (outside the grant), never homed by its
    // folder in Sales (inside it).
    expect(message).toContain(OTHER_WS);
    nothingFiled();
  });
});

describe("the record-level fence", () => {
  const twoSpaces: Parameters<typeof fenceImportGraphOperations>[0] = [
    {
      op: "create_entity",
      ref: "a",
      profileSlug: "note",
      targetWorkspaceId: WS,
    },
    {
      op: "create_entity",
      ref: "b",
      profileSlug: "note",
      targetWorkspaceId: OTHER_WS,
    },
    {
      op: "create_relation",
      type: "references",
      sourceRef: "a",
      targetRef: "b",
    },
  ];
  const grantIn = (other: readonly string[]): KeyGrant => ({
    scopes: [
      {
        permissions: ["entity.note.create", "relation.create"],
        workspaceIds: [WS],
        projectIds: null,
        entityIds: null,
      },
      {
        permissions: other,
        workspaceIds: [OTHER_WS],
        projectIds: null,
        entityIds: null,
      },
    ],
    clientId: null,
  });
  const fence = (grant: KeyGrant) =>
    fenceImportGraphOperations(
      twoSpaces,
      { workspaceId: null, projectId: null },
      grant
    );

  it("a link between two spaces needs relation.create at each end", async () => {
    await expect(fence(grantIn(["entity.note.create"]))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("relation.create"),
    });
    await expect(
      fence(grantIn(["entity.note.create", "relation.create"]))
    ).resolves.toBeUndefined();
  });

  it("a folder's list needs view.create where it lives, over the import's own records", async () => {
    const withList: Parameters<typeof fenceImportGraphOperations>[0] = [
      {
        op: "create_entity",
        ref: "a",
        profileSlug: "note",
        targetWorkspaceId: WS,
      },
      {
        op: "create_entity",
        ref: "b",
        profileSlug: "note",
        targetWorkspaceId: WS,
      },
      {
        op: "create_view",
        ref: "folder-view-0",
        name: "5. Projects",
        viewType: "list",
        workspaceId: WS,
        entityRefs: ["a", "b"],
      },
    ];
    const one = (permissions: string[]): KeyGrant => ({
      scopes: [
        { permissions, workspaceIds: [WS], projectIds: null, entityIds: null },
      ],
      clientId: null,
    });
    const fenceList = (grant: KeyGrant, ops = withList) =>
      fenceImportGraphOperations(
        ops,
        { workspaceId: WS, projectId: null },
        grant
      );
    await expect(fenceList(one(["entity.note.create"]))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("view.create"),
    });
    await expect(
      fenceList(one(["entity.note.create", "view.create"]))
    ).resolves.toBeUndefined();
    // A list naming a record this import does not make is refused.
    await expect(
      fenceList(one(["entity.note.create", "view.create"]), [
        withList[0]!,
        { ...(withList[2] as object), entityRefs: ["a", "elsewhere"] } as never,
      ])
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a vault folder proposed as a project needs project.create; a plan's project stays refused", async () => {
    const withProject = (
      resilient: boolean
    ): Parameters<typeof fenceImportGraphOperations>[0] => [
      {
        op: "create_entity",
        ref: "a",
        profileSlug: "note",
        targetWorkspaceId: WS,
        projectRef: "vproject0",
      },
      {
        op: "create_project",
        ref: "vproject0",
        name: "TrailMate",
        ...(resilient ? { resilient: true as const } : {}),
      },
    ];
    // A project is pod-level: a scope over the whole pod may make one.
    const one = (permissions: string[]): KeyGrant => ({
      scopes: [
        { permissions, workspaceIds: null, projectIds: null, entityIds: null },
      ],
      clientId: null,
    });
    const fenceIt = (grant: KeyGrant, resilient = true) =>
      fenceImportGraphOperations(
        withProject(resilient),
        { workspaceId: WS, projectId: null },
        grant
      );
    await expect(fenceIt(one(["entity.note.create"]))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("project.create"),
    });
    await expect(
      fenceIt(one(["entity.note.create", "project.create"]))
    ).resolves.toBeUndefined();
    // Not an import's project (no `resilient`): still refused.
    await expect(
      fenceIt(one(["entity.note.create", "project.create"]), false)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("an op with no space and no item home is refused, named by its label", async () => {
    await expect(
      fenceImportGraphOperations(
        [{ op: "create_entity", ref: "x", profileSlug: "note", title: "X" }],
        {
          workspaceId: null,
          projectId: null,
          labelByRef: new Map([["x", "Inbox/x.md"]]),
        },
        grantOf(NOTES)
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("1 item needs a home: Inbox/x.md"),
      // The items travel as a list too (Hub REST adds it to the 403 body).
      needsAHome: ["Inbox/x.md"],
      needsAHomeCount: 1,
    });
  });
});

/**
 * Where an import's items may land (wave 1, decision 1ca54306): the spaces a
 * key may write, the space list an import reads (the AI's candidates, path
 * matching, an item's own `workspaceId`), and the corpus door's check before
 * the job is queued. Every refusal is an attacker's try with a key limited to
 * one space; each has its control.
 *
 * DB-free: the membership read is a stub returning the person's two spaces.
 * Invented names only.
 */
import { describe, it, expect } from "vitest";
import { runWithGrant, type KeyGrant } from "@synap/database";
import type { ImportItem } from "../../../import/import-items.js";
import {
  itemHomesByRef,
  keyWritableSpaceIds,
  placeImportItems,
  reachableImportWorkspaces,
  refuseCorpusPlacementAtEnqueue,
  withStagingHomes,
} from "../item-homes.js";

const SALES = "11111111-1111-4111-8111-111111111111";
const FINANCE = "66666666-6666-4666-8666-666666666666";
const STRANGER = "77777777-7777-4777-8777-777777777777";

const scope = (
  permissions: readonly string[],
  workspaceIds: readonly string[] | null
) => ({ permissions, workspaceIds, projectIds: null, entityIds: null });
const grant = (...scopes: ReturnType<typeof scope>[]): KeyGrant => ({
  scopes,
  clientId: null,
});
/** A note-taking key granted Sales only. */
const SALES_NOTES = grant(scope(["entity.note.create"], [SALES]));

/** The person's memberships, as the space-list read returns them. */
const members = [
  { id: SALES, name: "Sales", description: "Pipeline" },
  { id: FINANCE, name: "Finance", description: null },
];
let reads = 0;
const membershipsDb = {
  select: () => {
    reads++;
    return {
      from: () => ({ innerJoin: () => ({ where: async () => members }) }),
    };
  },
} as never;

describe("keyWritableSpaceIds", () => {
  it("is not narrowed for a person or a full-access key", () => {
    expect(keyWritableSpaceIds(undefined)).toBeNull();
    expect(keyWritableSpaceIds(grant(scope(["*"], null)))).toBeNull();
  });

  it("names only the spaces where the key creates records", () => {
    const g = grant(
      scope(["entity.note.create"], [SALES]),
      // Reads Finance, creates nothing there: not a home.
      scope(["entity.note.read"], [FINANCE]),
      // A pod-wide read adds no space.
      scope(["entity.read"], null)
    );
    expect([...keyWritableSpaceIds(g)!]).toEqual([SALES]);
  });

  it("is not narrowed by space for a key that creates with no pin at all", () => {
    expect(
      keyWritableSpaceIds(grant(scope(["entity.note.create"], null)))
    ).toBeNull();
  });

  it("fails closed for a key pinned to projects only: no space", () => {
    const projectOnly: KeyGrant = {
      scopes: [
        {
          permissions: ["entity.note.create"],
          workspaceIds: null,
          projectIds: ["44444444-4444-4444-8444-444444444444"],
          entityIds: null,
        },
      ],
      clientId: null,
    };
    expect([...keyWritableSpaceIds(projectOnly)!]).toEqual([]);
  });
});

describe("reachableImportWorkspaces (the AI's candidates, path matching, item homes)", () => {
  it("is the person's memberships the key may write, with no cap", async () => {
    const keyed = await runWithGrant(SALES_NOTES, () =>
      reachableImportWorkspaces(membershipsDb, "user-1")
    );
    expect(keyed).toEqual([
      { id: SALES, name: "Sales", description: "Pipeline" },
    ]);
    const person = await reachableImportWorkspaces(membershipsDb, "user-1");
    expect(person.map((w) => w.id)).toEqual([SALES, FINANCE]);
  });
});

describe("refuseCorpusPlacementAtEnqueue", () => {
  const check = (
    g: KeyGrant | null,
    items: Array<{ path: string; workspaceId?: string }>,
    opts: { workspaceId?: string; aiStructure?: boolean } = {}
  ) =>
    runWithGrant(g, () =>
      refuseCorpusPlacementAtEnqueue(membershipsDb, {
        userId: "user-1",
        workspaceId: opts.workspaceId ?? null,
        aiStructure: opts.aiStructure,
        items,
      })
    );

  it("refuses a key's run with no workspace whose items have no home, naming each", async () => {
    await expect(
      check(SALES_NOTES, [{ path: "Inbox/idea.md" }, { path: "Sales/a.md" }])
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("1 item needs a home: Inbox/idea.md."),
      needsAHome: ["Inbox/idea.md"],
    });
  });

  it("a folder naming a space outside the grant is no home", async () => {
    await expect(
      check(SALES_NOTES, [{ path: "Finance/plan.md" }])
    ).rejects.toMatchObject({
      message: expect.stringContaining("Finance/plan.md"),
    });
  });

  it("refuses an item naming a space outside the grant, or one the person is not in", async () => {
    for (const [g, ws] of [
      [SALES_NOTES, FINANCE],
      [null, STRANGER],
    ] as const) {
      await expect(
        check(g, [{ path: "a.md", workspaceId: ws }], { workspaceId: SALES })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining(`a.md (${ws})`),
      });
    }
  });

  it("CONTROL: homes by item or folder, a named workspace, or the person pass", async () => {
    expect(
      await check(SALES_NOTES, [
        { path: "Sales/a.md" },
        { path: "b.md", workspaceId: SALES },
      ])
    ).toBe(SALES);
    expect(
      await check(SALES_NOTES, [{ path: "Inbox/idea.md" }], {
        workspaceId: SALES,
      })
    ).toBe(SALES);
    expect(await check(null, [{ path: "Inbox/idea.md" }])).toBeNull();
  });

  it("a key's run never gets a session with no space: the items' majority home, else refused", async () => {
    const both = grant(scope(["entity.note.create"], [SALES, FINANCE]));
    expect(
      await check(both, [
        { path: "a.md", workspaceId: FINANCE },
        { path: "Sales/b.md" },
        { path: "Sales/c.md" },
      ])
    ).toBe(SALES);
    // An AI run may leave items to the AI, but its run still needs a space.
    expect(
      await check(both, [{ path: "Finance/x.md" }, { path: "y.md" }], {
        aiStructure: true,
      })
    ).toBe(FINANCE);
    await expect(
      check(SALES_NOTES, [{ path: "Inbox/idea.md" }], { aiStructure: true })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("name a workspace"),
    });
  });

  it("refuses a named workspace outside the key's grant before the job is queued", async () => {
    reads = 0;
    await expect(
      check(SALES_NOTES, [{ path: "a.md" }], { workspaceId: FINANCE })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining(FINANCE),
    });
    // DB-free: the grant names its spaces. CONTROL: its own space passes.
    expect(reads).toBe(0);
    expect(
      await check(SALES_NOTES, [{ path: "a.md" }], { workspaceId: SALES })
    ).toBe(SALES);
  });

  it("reads nothing when there is nothing to check", async () => {
    reads = 0;
    await check(SALES_NOTES, [{ path: "a.md" }], { workspaceId: SALES });
    await check(null, [{ path: "a.md" }]);
    expect(reads).toBe(0);
  });
});

describe("itemHomesByRef", () => {
  const item = (
    path: string[],
    title: string,
    homeWorkspaceId?: string
  ): ImportItem => ({
    title,
    path,
    metadata: {},
    body: "",
    links: [],
    labels: [],
    sourceFile: [...path, `${title}.md`].join("/"),
    ...(homeWorkspaceId ? { homeWorkspaceId } : {}),
  });
  const reachable = members.map(({ id, name }) => ({ id, name }));

  it("an item's named space wins, then its folder; labels are file paths", () => {
    const { homeByRef, labelByRef } = itemHomesByRef({
      items: [
        item(["Sales"], "a", FINANCE),
        item(["Finance"], "b"),
        item(["Inbox"], "c"),
      ],
      refs: ["t1", "t2", "t3"],
      reachable,
    });
    expect([...homeByRef]).toEqual([
      ["t1", FINANCE],
      ["t2", FINANCE],
    ]);
    expect(labelByRef.get("t3")).toBe("Inbox/c.md");
  });

  it("a CSV's rows land where the door placed their file, never refused after it passed", async () => {
    // The door sees the input path only.
    const runSpace = await runWithGrant(SALES_NOTES, () =>
      refuseCorpusPlacementAtEnqueue(membershipsDb, {
        userId: "user-1",
        workspaceId: null,
        items: [{ path: "Sales/contacts.csv" }],
      })
    );
    expect(runSpace).toBe(SALES);
    // The worker sees the adapted rows: no path of their own, their file.
    const row = (title: string): ImportItem => ({
      title,
      path: [],
      metadata: {},
      body: "",
      links: [],
      labels: [],
      sourceFile: "Sales/contacts.csv",
    });
    const { homeByRef } = itemHomesByRef({
      items: [row("Ada"), row("Grace")],
      refs: ["r1", "r2"],
      reachable,
    });
    expect([...homeByRef]).toEqual([
      ["r1", SALES],
      ["r2", SALES],
    ]);
  });

  it("a run that names a workspace never homes an item by its folder", () => {
    const { homeByRef } = itemHomesByRef({
      items: [item(["Sales"], "a"), item([], "b", FINANCE)],
      refs: ["t1", "t2"],
      reachable: null,
    });
    expect([...homeByRef]).toEqual([["t2", FINANCE]]);
  });
});

describe("withStagingHomes", () => {
  it("stages each item in its named space, else its folder's, else the run's", () => {
    expect(
      withStagingHomes(
        [
          { path: "a.md", content: "a", workspaceId: FINANCE },
          { path: "Sales/b.md", content: "b" },
          { path: "c.md", content: "c" },
        ],
        { homeByPath: new Map([["Sales/b.md", SALES]]) }
      )
    ).toEqual([
      { path: "a.md", content: "a", workspaceId: FINANCE },
      { path: "Sales/b.md", content: "b", workspaceId: SALES },
      { path: "c.md", content: "c" },
    ]);
  });
});

describe("placeImportItems: a record drawn out of a note is named by its file", () => {
  it("labels the records drawn out of a note (derived_from it) with the note's file", async () => {
    const note: ImportItem = {
      title: "Daily",
      path: ["1. Daily"],
      metadata: {},
      body: "lists",
      links: [],
      labels: [],
      sourceFile: "1. Daily/2023-05-31.md",
    };
    const { labelByRef } = await placeImportItems({
      operations: [
        {
          op: "create_entity",
          ref: "src0",
          profileSlug: "note",
          title: "2023-05-31",
        },
        {
          op: "create_entity",
          ref: "e0",
          profileSlug: "note",
          title: "Book reading list",
        },
        {
          op: "create_relation",
          type: "derived_from",
          sourceRef: "e0",
          targetRef: "src0",
        },
      ],
      items: [note],
      refs: ["src0"],
      runWorkspaceId: null,
      reachable: [],
      getEntityScope: async () => "pod",
    });
    expect(labelByRef.get("e0")).toBe("1. Daily/2023-05-31.md");
    expect(labelByRef.get("src0")).toBe("1. Daily/2023-05-31.md");
  });
});

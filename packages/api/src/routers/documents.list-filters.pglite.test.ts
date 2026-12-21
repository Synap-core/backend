/**
 * `documents.list` with filters (Pod admin › Data › Documents): words in the
 * title, one space, a type, offset pages and a count of every match. Real
 * router on PGlite.
 *
 * What each case guards:
 *   - the default call (no filter) answers as it did before the filters:
 *     the same rows, `total` = the page's row count, no `pagination.total`
 *     (Home's page picker and the chat's mentions read it that way);
 *   - a filter only NARROWS the caller's floor: a viewer of a space never
 *     lists another member's pod-wide document, a stranger lists nothing of
 *     a space they are not in, even when they name it;
 *   - a typed `%` or `_` is matched as itself, never as a wildcard;
 *   - offset pages of rows changed at the same moment never repeat a row.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, {
    schema: {
      documents: actual.documents as never,
      workspaceMembers: actual.workspaceMembers as never,
      workspaces: actual.workspaces as never,
    },
  });
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { documentsRouter } from "./documents.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = "user-docs-owner";
const VIEWER = "user-docs-viewer";
const STRANGER = "user-docs-stranger";
// A plain member (no pod admin role exists on this door): an editor of
// space B with one pod-wide document of their own.
const MEMBER = "user-docs-member";
const MEMBER_OWN = "Member's own draft";
const WS_A = randomUUID();
const WS_B = randomUUID();

type Doc = {
  key: string;
  title: string;
  type: "markdown" | "html" | "pdf";
  ws: string | null;
  owner: string;
  /** Minutes before now: the order is newest change first. */
  ago: number;
};

// Ten documents; "Same moment" ones share one `updated_at` to test the tie.
const DOCS: Doc[] = [
  {
    key: "brief",
    title: "Launch brief",
    type: "markdown",
    ws: WS_A,
    owner: OWNER,
    ago: 1,
  },
  {
    key: "deck",
    title: "Launch deck",
    type: "html",
    ws: WS_A,
    owner: OWNER,
    ago: 2,
  },
  {
    key: "pct",
    title: "Margin 50% plan",
    type: "markdown",
    ws: WS_A,
    owner: OWNER,
    ago: 3,
  },
  {
    key: "pctDecoy",
    title: "Margin 500 plan",
    type: "markdown",
    ws: WS_A,
    owner: OWNER,
    ago: 4,
  },
  {
    key: "under",
    title: "a_b notes",
    type: "markdown",
    ws: WS_B,
    owner: OWNER,
    ago: 5,
  },
  {
    key: "underDecoy",
    title: "axb notes",
    type: "markdown",
    ws: WS_B,
    owner: OWNER,
    ago: 6,
  },
  {
    key: "same1",
    title: "Same moment 1",
    type: "pdf",
    ws: WS_B,
    owner: OWNER,
    ago: 7,
  },
  {
    key: "same2",
    title: "Same moment 2",
    type: "pdf",
    ws: WS_B,
    owner: OWNER,
    ago: 7,
  },
  {
    key: "same3",
    title: "Same moment 3",
    type: "pdf",
    ws: WS_B,
    owner: OWNER,
    ago: 7,
  },
  {
    key: "personal",
    title: "Owner's own diary",
    type: "markdown",
    ws: null,
    owner: OWNER,
    ago: 8,
  },
];
// What the viewer reads: space A (they are its viewer), not B, not the
// owner's pod-wide diary.
const VIEWER_READS = DOCS.filter((d) => d.ws === WS_A).map((d) => d.title);

beforeAll(async () => {
  // Every schema table, derived from the Drizzle schema (the shared helper).
  await h.client!.exec(pgliteAllTablesDdl());

  for (const u of [OWNER, VIEWER, STRANGER, MEMBER]) {
    await q(`insert into users (id, user_type) values ($1, 'human')`, [u]);
  }
  for (const ws of [WS_A, WS_B]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [ws, ws === WS_A ? "Space A" : "Space B", OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'viewer')`,
    [randomUUID(), WS_A, VIEWER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
    [randomUUID(), WS_B, MEMBER]
  );
  await q(
    `insert into documents (id, title, type, workspace_id, user_id, storage_key, current_version, created_at, updated_at)
     values ($1, $2, 'markdown', null, $3, 'key-member-own', 1, now(), now() - interval '9 minutes')`,
    [randomUUID(), MEMBER_OWN, MEMBER]
  );
  for (const d of DOCS) {
    await q(
      `insert into documents (id, title, type, workspace_id, user_id, storage_key, current_version, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, 1, now(), now() - ($7 || ' minutes')::interval)`,
      [
        randomUUID(),
        d.title,
        d.type,
        d.ws,
        d.owner,
        `key-${d.key}`,
        String(d.ago),
      ]
    );
  }
});

const caller = (userId: string) =>
  documentsRouter.createCaller({ authenticated: true, userId } as never);
type Listed = Awaited<ReturnType<ReturnType<typeof caller>["list"]>>;
/** The next page's cursor, as the page builds it: the last row drawn. */
const cursorOf = (res: Listed): string => {
  const last = res.documents[res.documents.length - 1]!;
  return `${new Date(last.updatedAt).toISOString()}|${last.id}`;
};
const titles = (res: Listed) =>
  res.documents.map((d: { title: string }) => d.title);

describe("documents.list: the default call answers as before", () => {
  it("lists every document of the floor, newest change first, with the old shape", async () => {
    const res = await caller(OWNER).list({});
    const listed = titles(res);
    // Six distinct moments, then the three rows of one moment (in any
    // order), then the oldest.
    expect(listed.slice(0, 6)).toEqual(DOCS.slice(0, 6).map((d) => d.title));
    expect(listed.slice(6, 9).sort()).toEqual([
      "Same moment 1",
      "Same moment 2",
      "Same moment 3",
    ]);
    expect(listed[9]).toBe("Owner's own diary");
    expect(listed).toHaveLength(DOCS.length);
    expect(Object.keys(res).sort()).toEqual([
      "documents",
      "pagination",
      "total",
    ]);
    expect(res.total).toBe(DOCS.length);
    expect(res.pagination).toEqual({ hasMore: false, limit: 50, offset: 0 });
    expect("total" in res.pagination).toBe(false);
  });

  it("keeps the type filter Home's picker sends", async () => {
    const res = await caller(OWNER).list({
      type: "html",
      limit: 50,
      offset: 0,
    });
    expect(titles(res)).toEqual(["Launch deck"]);
    expect(res.total).toBe(1);
  });
});

describe("documents.list: types (Documents and Pages are two presets of one list)", () => {
  const NOT_HTML = ["markdown", "text", "code", "pdf", "docx"] as const;

  it("lists everything but html when given every other type", async () => {
    const res = await caller(OWNER).list({ types: [...NOT_HTML] });
    expect(titles(res)).not.toContain("Launch deck");
    expect(titles(res)).toHaveLength(DOCS.length - 1);
  });

  it("lists only the given types, and none of the others", async () => {
    const res = await caller(OWNER).list({ types: ["pdf", "html"] });
    expect(titles(res).sort()).toEqual(
      DOCS.filter((d) => d.type === "pdf" || d.type === "html")
        .map((d) => d.title)
        .sort()
    );
  });

  it("only narrows the floor: a viewer lists none of another space's files", async () => {
    const res = await caller(VIEWER).list({ types: [...NOT_HTML] });
    expect(titles(res).sort()).toEqual(
      DOCS.filter((d) => d.ws === WS_A && d.type !== "html")
        .map((d) => d.title)
        .sort()
    );
  });

  it("counts the same set it lists", async () => {
    const res = await caller(OWNER).list({
      types: [...NOT_HTML],
      withTotal: true,
      limit: 2,
    });
    expect(res.pagination.total).toBe(DOCS.length - 1);
  });
});

describe("documents.list: filters", () => {
  it("finds words in the title, case ignored", async () => {
    const res = await caller(OWNER).list({ search: "launch" });
    expect(titles(res)).toEqual(["Launch brief", "Launch deck"]);
  });

  it("matches a typed % or _ as itself, never as a wildcard", async () => {
    expect(titles(await caller(OWNER).list({ search: "50%" }))).toEqual([
      "Margin 50% plan",
    ]);
    expect(titles(await caller(OWNER).list({ search: "a_b" }))).toEqual([
      "a_b notes",
    ]);
  });

  it("narrows to one space", async () => {
    const res = await caller(OWNER).list({ workspaceId: WS_B });
    expect(titles(res).sort()).toEqual(
      DOCS.filter((d) => d.ws === WS_B)
        .map((d) => d.title)
        .sort()
    );
  });

  it("combines space, type and search", async () => {
    const res = await caller(OWNER).list({
      workspaceId: WS_A,
      type: "markdown",
      search: "margin",
    });
    expect(titles(res)).toEqual(["Margin 50% plan", "Margin 500 plan"]);
  });

  it("counts every match only when asked", async () => {
    const res = await caller(OWNER).list({
      search: "notes",
      withTotal: true,
      limit: 1,
    });
    expect(titles(res)).toEqual(["a_b notes"]);
    expect(res.pagination).toEqual({
      hasMore: true,
      limit: 1,
      offset: 0,
      total: 2,
    });
    // `total` stays the page's row count, as before.
    expect(res.total).toBe(1);
  });

  it("pages through rows changed at the same moment without repeating one", async () => {
    // Three rows share one `updated_at`: the keyset's `id` tells them apart.
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 3; i++) {
      const res = await caller(OWNER).list({
        search: "same moment",
        limit: 1,
        withTotal: true,
        ...(cursor ? { cursor } : {}),
      });
      if (i === 0) expect(res.pagination.total).toBe(3);
      seen.push(...titles(res));
      cursor = cursorOf(res);
    }
    expect(seen.sort()).toEqual([
      "Same moment 1",
      "Same moment 2",
      "Same moment 3",
    ]);
  });
});

describe("documents.list: an infinite list pages by keyset cursor", () => {
  it("counts on the first page only, and reaches every row once by cursor", async () => {
    const first = await caller(OWNER).list({ limit: 4, withTotal: true });
    expect(first.pagination).toEqual({
      hasMore: true,
      limit: 4,
      offset: 0,
      total: DOCS.length,
    });
    const seen = titles(first);
    let cursor = cursorOf(first);
    let more = first.pagination.hasMore;
    while (more) {
      const next = await caller(OWNER).list({
        limit: 4,
        withTotal: true,
        cursor,
      });
      // A later page never counts again.
      expect("total" in next.pagination).toBe(false);
      seen.push(...titles(next));
      cursor = cursorOf(next);
      more = next.pagination.hasMore;
    }
    expect([...seen].sort()).toEqual(DOCS.map((d) => d.title).sort());
  });

  it("refuses a cursor that is not a row of the list", async () => {
    for (const cursor of [
      "4",
      "2026-13-45T00:00:00.000Z|" + WS_A,
      "2026-12-17T10:00:00.000Z|not-a-uuid-not-a-uuid-not-a-uuid-xx",
    ]) {
      await expect(
        caller(OWNER).list({ limit: 4, cursor }),
        cursor
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
  });
});

describe("documents.list: the floor stays the caller's own", () => {
  it("a plain member lists their space's documents and their own, never another's own or a space they are not in", async () => {
    const res = await caller(MEMBER).list({ withTotal: true });
    const expected = [
      ...DOCS.filter((d) => d.ws === WS_B).map((d) => d.title),
      MEMBER_OWN,
    ];
    expect(titles(res).sort()).toEqual(expected.sort());
    expect(res.pagination.total).toBe(expected.length);
    // Naming the other space, or searching the owner's diary, finds none.
    const other = await caller(MEMBER).list({ workspaceId: WS_A });
    expect(titles(other)).toEqual([]);
    const diary = await caller(MEMBER).list({ search: "diary" });
    expect(titles(diary)).toEqual([]);
    // And the owner never lists the member's own draft.
    const owner = await caller(OWNER).list({ search: "draft" });
    expect(titles(owner)).toEqual([]);
  });

  it("a viewer lists the documents of their space only, never another member's own", async () => {
    const res = await caller(VIEWER).list({ withTotal: true });
    expect(titles(res).sort()).toEqual([...VIEWER_READS].sort());
    expect(res.pagination.total).toBe(VIEWER_READS.length);
  });

  it("a viewer naming a space they are not in lists nothing", async () => {
    const res = await caller(VIEWER).list({
      workspaceId: WS_B,
      withTotal: true,
    });
    expect(titles(res)).toEqual([]);
    expect(res.pagination.total).toBe(0);
  });

  it("a stranger lists nothing, even searching or naming the space", async () => {
    for (const input of [
      {},
      { search: "launch" },
      { workspaceId: WS_A },
      { withTotal: true },
    ]) {
      const res = await caller(STRANGER).list({
        withTotal: true,
        ...input,
      });
      expect(titles(res), JSON.stringify(input)).toEqual([]);
      expect(res.pagination.total, JSON.stringify(input)).toBe(0);
    }
  });
});

// Runs last: it edits a row, which reorders the list.
describe("documents.list: a document edited between two pages", () => {
  it("is never listed twice, and pushes no unchanged row out of the list", async () => {
    const first = await caller(OWNER).list({ limit: 4 });
    const shown = titles(first);
    // A row further down is edited now: it moves to the top of the list.
    const edited = "Same moment 3";
    expect(shown).not.toContain(edited);
    await q(`update documents set updated_at = now() where title = $1`, [
      edited,
    ]);
    const seen = [...shown];
    let cursor = cursorOf(first);
    let more = first.pagination.hasMore;
    while (more) {
      const next = await caller(OWNER).list({ limit: 4, cursor });
      seen.push(...titles(next));
      cursor = cursorOf(next);
      more = next.pagination.hasMore;
    }
    // Every unchanged row once; nothing twice (an offset page would repeat
    // the first page's last row). The edited one waits for the next first
    // page, where it now leads.
    expect(seen.filter((t, i) => seen.indexOf(t) !== i)).toEqual([]);
    const unchanged = DOCS.map((d) => d.title).filter((t) => t !== edited);
    for (const t of unchanged) expect(seen, t).toContain(t);
    const fresh = await caller(OWNER).list({ limit: 4 });
    expect(titles(fresh)[0]).toBe(edited);
  });
});

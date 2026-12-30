/**
 * A template's pages for its kinds arrive with its update
 * (`template-kind-pages.ts`), on PGlite through the real binding door
 * (`setProfileRenderer`): the rule, and its ledger.
 *
 * Not seen: the full applyTemplate flow (its order is read in `index.ts`), a
 * host's drawing, an agent's proposal.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const noop = new Proxy(
    {},
    { get: (_t, k) => (k === "then" ? undefined : async () => undefined) }
  );
  return { ...actual, db, getDb: async () => db, eventRepository: noop };
});
vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
  previewPermissionDecision: vi.fn(async () => ({ decision: "allow" })),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: vi.fn(),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
  getSyncGenerationState: vi.fn(async () => ({
    role: "primary",
    splitBrainDetected: false,
    generation: 0,
  })),
  invalidateSyncGenerationCache: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  applyTemplateKindPages,
  planTemplateKindPages,
  templateKindPageLines,
} from "./template-kind-pages.js";
import { shippedCellKeys } from "./template-home.js";
import { setProfileRenderer } from "../profiles/set-profile-renderer.js";

const USER = randomUUID();
const SLUG = "acme";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const KIND = "playlist";
const CELL_A = "cell:acme:playlist-a";
const CELL_B = "cell:acme:playlist-b";
const THEIRS = "cell:other:theirs";

const defOf = (...pages: Array<{ kind: string; cell: string }>) =>
  ({ layoutConfig: { kindPages: pages } }) as never;
const pageA = defOf({ kind: KIND, cell: CELL_A });
const pageB = defOf({ kind: KIND, cell: CELL_B });
const noPages = defOf();
const shipped = shippedCellKeys(SLUG, {
  cells: [{ key: "playlist-a" }, { key: "playlist-b" }],
});

async function newSpace(
  settings: object = {},
  packageSlug: string | null = null
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings, package_slug) values ($1,$2,$3,$4::jsonb,$5)`,
    [id, `ws-${id}`, USER, JSON.stringify(settings), packageSlug]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'owner')`,
    [id, USER]
  );
  for (const key of [CELL_A, CELL_B, THEIRS])
    await q(
      `insert into widget_definitions (id, type_key, workspace_id, name) values ($1,$2,$3,'Page')`,
      [randomUUID(), key, id]
    );
  return id;
}
/** The page the space binds for the kind now (cell key), or undefined. */
async function pageOf(ws: string): Promise<string | undefined> {
  return (
    await q<{ k: string }>(
      `select ref->>'cellKey' as k from renderer_bindings
        where scope_kind='workspace' and workspace_id=$1 and subject_kind=$2
          and subject_id is null and content_kind='entity-detail'
          and surface='app' and revoked_at is null`,
      [ws, KIND]
    )
  ).rows[0]?.k;
}
async function given(ws: string): Promise<string | undefined> {
  const r = (
    await q<{ s: Record<string, { given?: Record<string, string> }> }>(
      `select settings->'templateGiven' as s from workspaces where id=$1`,
      [ws]
    )
  ).rows[0]?.s;
  return r?.[SLUG]?.given?.[`kindpage:${KIND}`];
}
const choose = (ws: string, cellKey: string) =>
  setProfileRenderer({
    userId: USER,
    workspaceId: ws,
    profileSlug: KIND,
    slot: "detail",
    ref: { kind: "cell", cellKey, props: {} },
    scope: "workspace",
  });
const apply = (ws: string, definition: never) =>
  applyTemplateKindPages({
    workspaceId: ws,
    userId: USER,
    packageSlug: SLUG,
    definition,
    shipped,
  });
const actOf = (plans: Array<{ act: string }>) => plans.map((p) => p.act);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@x.test','A','human')`,
    [USER]
  );
});

describe("the template's pages for its kinds on an update", () => {
  it("no page and never given: set, and recorded", async () => {
    const ws = await newSpace();
    expect(actOf(await apply(ws, pageA))).toEqual(["set"]);
    expect(await pageOf(ws)).toBe(CELL_A);
    expect(await given(ws)).toBe(`cell:${CELL_A}`);
  });

  it("the page the template gave before: replaced by the new one", async () => {
    const ws = await newSpace();
    await apply(ws, pageA);
    expect(actOf(await apply(ws, pageB))).toEqual(["replace"]);
    expect(await pageOf(ws)).toBe(CELL_B);
    expect(await given(ws)).toBe(`cell:${CELL_B}`);
  });

  it("the person's own choice: kept, and the new one only offered", async () => {
    const ws = await newSpace();
    await apply(ws, pageA);
    await choose(ws, THEIRS);
    expect(actOf(await apply(ws, pageB))).toEqual(["offer"]);
    expect(await pageOf(ws)).toBe(THEIRS);
    expect(await given(ws)).toBe(`cell:${CELL_A}`);
  });

  it("a page they chose on a space with no record: never overwritten", async () => {
    const ws = await newSpace();
    await choose(ws, THEIRS);
    expect(actOf(await apply(ws, pageA))).toEqual(["offer"]);
    expect(await pageOf(ws)).toBe(THEIRS);
  });

  it("a later version that drops the declaration: takes back what it gave", async () => {
    const ws = await newSpace();
    await apply(ws, pageA);
    expect(actOf(await apply(ws, noPages))).toEqual(["take-back"]);
    expect(await pageOf(ws)).toBeUndefined();
    expect(await given(ws)).toBeUndefined();
  });

  it("a dropped declaration leaves the person's own page alone", async () => {
    const ws = await newSpace();
    await apply(ws, pageA);
    await choose(ws, THEIRS);
    expect(actOf(await apply(ws, noPages))).toEqual(["forget"]);
    expect(await pageOf(ws)).toBe(THEIRS);
    expect(await given(ws)).toBeUndefined();
  });

  it("a page a person bound for themselves is never read or touched", async () => {
    const ws = await newSpace();
    await setProfileRenderer({
      userId: USER,
      workspaceId: ws,
      profileSlug: KIND,
      slot: "detail",
      ref: { kind: "cell", cellKey: THEIRS, props: {} },
      scope: "user",
    });
    expect(actOf(await apply(ws, pageA))).toEqual(["set"]);
    const mine = await q<{ k: string }>(
      `select ref->>'cellKey' as k from renderer_bindings where scope_kind='user' and revoked_at is null and subject_kind=$1`,
      [KIND]
    );
    expect(mine.rows.map((r) => r.k)).toEqual([THEIRS]);
  });

  it("a cell the template ships whose install failed: no page", async () => {
    const ws = await newSpace();
    await q(
      `delete from widget_definitions where workspace_id=$1 and type_key=$2`,
      [ws, CELL_A]
    );
    expect(await apply(ws, pageA)).toEqual([]);
    expect(await pageOf(ws)).toBeUndefined();
  });

  it("an extension composed onto another template's space never sets a page", async () => {
    const ws = await newSpace({}, "base");
    expect(await apply(ws, pageA)).toEqual([]);
    expect(await pageOf(ws)).toBeUndefined();
  });

  it("the preview says it in plain words, and writes nothing", async () => {
    const ws = await newSpace();
    const plans = await planTemplateKindPages({
      workspaceId: ws,
      packageSlug: SLUG,
      definition: pageA,
      shipped,
    });
    expect(templateKindPageLines(plans)).toEqual([
      'A Playlist opens on "Playlist A"',
    ]);
    expect(await pageOf(ws)).toBeUndefined();
  });
});

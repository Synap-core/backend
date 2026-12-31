/**
 * The person's own page templates (`preferences.pageTemplates`,
 * `savePageTemplate`, `removePageTemplate`) on PGlite through the REAL door:
 * a save MERGES into `uiPreferences`, the same name in a type replaces, a
 * recipe the shared list does not hold is refused, and a person reads and
 * edits theirs only.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { preferencesRouter } from "./preferences.js";

const U = randomUUID();
const OTHER = randomUUID();

const as = (userId: string) =>
  preferencesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
    db: h.db,
  } as never);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [U, OTHER]) {
    await h.client!.query(
      `insert into users (id, email, user_type) values ($1,$2,'human')`,
      [id, `${id}@x.io`]
    );
  }
  await as(U).updateViewMode({ context: "entities", mode: "table" });
}, 120_000);

const names = async (userId = U) =>
  (await as(userId).pageTemplates()).templates.map(
    (t) => `${t.recipe.type}:${t.name}`
  );

describe("the person's page templates", () => {
  it("saves a recipe under a name and keeps the rest of uiPreferences", async () => {
    expect(await names()).toEqual([]);
    const { templates } = await as(U).savePageTemplate({
      name: " Weekly ",
      type: "page",
      template: "update",
      settings: { width: "wide" },
    });
    expect(templates).toMatchObject([
      {
        name: "Weekly",
        recipe: {
          type: "page",
          template: "update",
          settings: { width: "wide", theme: "paper" },
        },
      },
    ]);
    const { rows } = await h.client!.query<{ ui: Record<string, unknown> }>(
      `select ui_preferences as ui from user_preferences where user_id = $1`,
      [U]
    );
    expect(rows[0]?.ui.viewModes).toEqual({ entities: "table" });
  });

  it("the same name replaces within its type only", async () => {
    await as(U).savePageTemplate({
      name: "Weekly",
      type: "page",
      template: "report",
    });
    await as(U).savePageTemplate({
      name: "Weekly",
      type: "slides",
      template: "pitch",
    });
    expect((await names()).sort()).toEqual(["page:Weekly", "slides:Weekly"]);
  });

  it("refuses a recipe the shared list does not hold", async () => {
    await expect(
      as(U).savePageTemplate({ name: "X", type: "page", template: "pitch" })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("another person has their own, and cannot remove these", async () => {
    // Their first save makes their preferences row.
    await as(OTHER).savePageTemplate({
      name: "Mine",
      type: "slides",
      template: "recap",
    });
    expect(await names(OTHER)).toEqual(["slides:Mine"]);
    const [first] = (await as(U).pageTemplates()).templates;
    await as(OTHER).removePageTemplate({ id: first!.id });
    expect(await names()).toHaveLength(2);
    await as(U).removePageTemplate({ id: first!.id });
    expect(await names()).toHaveLength(1);
  });

  it("keeps the rows it cannot read when another is saved or removed", async () => {
    const later = { id: "x", name: "Later", recipe: { type: "poster" } };
    await h.client!.query(
      `update user_preferences set ui_preferences = jsonb_set(ui_preferences, '{pageTemplates}', ui_preferences->'pageTemplates' || $2::jsonb) where user_id = $1`,
      [U, JSON.stringify([later])]
    );
    const stored = async () =>
      (
        await h.client!.query<{ t: { name: string }[] }>(
          `select ui_preferences->'pageTemplates' as t from user_preferences where user_id = $1`,
          [U]
        )
      ).rows[0]!.t;
    const { templates } = await as(U).savePageTemplate({
      name: "Now",
      type: "page",
      template: "blank",
    });
    // Not offered, and still there.
    expect(templates.map((t) => t.name)).not.toContain("Later");
    expect(await stored()).toContainEqual(later);
    const now = templates.find((t) => t.name === "Now")!;
    await as(U).removePageTemplate({ id: now.id });
    expect(await stored()).toContainEqual(later);
  });

  it("a PDF template of before is offered as a page, its paper never lost", async () => {
    const old = {
      id: randomUUID(),
      name: "Old PDF",
      recipe: { type: "pdf", template: "memo", settings: { paper: "letter" } },
    };
    await h.client!.query(
      `update user_preferences set ui_preferences = jsonb_set(ui_preferences, '{pageTemplates}', ui_preferences->'pageTemplates' || $2::jsonb) where user_id = $1`,
      [U, JSON.stringify([old])]
    );
    const { templates } = await as(U).savePageTemplate({
      name: "Beside it",
      type: "page",
      template: "blank",
    });
    expect(templates.find((t) => t.id === old.id)?.recipe).toMatchObject({
      type: "page",
      template: "memo",
    });
    const { rows } = await h.client!.query<{ t: unknown[] }>(
      `select ui_preferences->'pageTemplates' as t from user_preferences where user_id = $1`,
      [U]
    );
    expect(rows[0]!.t).toContainEqual(old);
  });

  it("keeps 24, then refuses one more; the same name still replaces", async () => {
    const third = randomUUID();
    await h.client!.query(
      `insert into users (id, email, user_type) values ($1,$2,'human')`,
      [third, `${third}@x.io`]
    );
    const save = (name: string) =>
      as(third).savePageTemplate({ name, type: "page", template: "blank" });
    for (let i = 0; i < 24; i++) await save(`T${i}`);
    await expect(save("T24")).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect((await save("T0")).templates).toHaveLength(24);
  });
});

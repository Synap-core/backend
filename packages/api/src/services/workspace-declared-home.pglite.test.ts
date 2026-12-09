/**
 * `declaredHomeOf` (the picker's suggested start page): read from the INSTALLED
 * template's definition in the pod's catalog copy, never from the
 * `settings.layout.primarySurface` mirror, on PGlite.
 *
 * Pinned: a declared view NAME resolves to the space's own view id; the mirror
 * (overwritten by every `setPrimarySurface`) is ignored; a catalog that moved
 * to a newer version than the installed stamp answers null (its definition is
 * not the installed one); a missing definition body, no stamp, an app start
 * page and an ambiguous name are all null.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.CONTROL_PLANE_URL = "https://cp.test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { declaredHomeOf } from "./workspace-declared-home.js";

const USER = randomUUID();
const W = randomUUID();
const W_TWIN = randomUUID(); // a space with two views of the same name
const PIPELINE = randomUUID();
const ACCOUNTS = randomUUID(); // a view found by the slug in its config
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const stamped = (
  slug: string | null,
  version: string | null,
  mirror?: unknown
) => ({
  template: slug ? { slug, version, state: "active" } : undefined,
  layout: mirror === undefined ? undefined : { primarySurface: mirror },
});

async function template(
  slug: string,
  version: string,
  definition: Record<string, unknown> | null
) {
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, definition) values ('https://cp.test','template',$1,$1,$2,$3::jsonb)`,
    [slug, version, definition ? JSON.stringify(definition) : null]
  );
}
const layout = (primarySurface: unknown) => ({
  layoutConfig: { primarySurface },
});

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1,'a@x.test','A','human')`,
    [USER]
  );
  for (const id of [W, W_TWIN])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [id, `ws-${id}`, USER]
    );
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category) values ($1,$2,$3,'Pipeline','bento','structured'), ($4,$2,$3,'Other','bento','structured'), ($5,$6,$3,'Dup','bento','structured'), ($7,$6,$3,'Dup','bento','structured')`,
    [PIPELINE, W, USER, randomUUID(), randomUUID(), W_TWIN, randomUUID()]
  );
  await q(
    `insert into views (id, workspace_id, user_id, name, type, category, config) values ($1,$2,$3,'Customers','bento','structured','{"slug":"accounts"}'::jsonb)`,
    [ACCOUNTS, W, USER]
  );
  await template(
    "crm-slug",
    "h-fff",
    layout({ kind: "view", viewSlug: "accounts" })
  );
  await template(
    "crm",
    "h-aaa",
    layout({ kind: "view", viewName: "Pipeline" })
  );
  await template(
    "crm-cell",
    "h-bbb",
    layout({ kind: "cell", cellKey: "cell:acme:cockpit" })
  );
  await template(
    "crm-app",
    "h-ccc",
    layout({ kind: "app", appId: "crm", rendererType: "native" })
  );
  await template("crm-dup", "h-ddd", layout({ kind: "view", viewName: "Dup" }));
  await template("crm-nobody", "h-eee", null);
});

const of = (id: string, settings: unknown) =>
  declaredHomeOf({ id, settings, packageSlug: null });

describe("declaredHomeOf", () => {
  it("a declared view NAME resolves to the space's view id", async () => {
    expect(await of(W, stamped("crm", "h-aaa"))).toEqual({
      kind: "view",
      viewId: PIPELINE,
    });
  });

  it("ignores the primarySurface mirror, whatever it holds now", async () => {
    expect(
      await of(
        W,
        stamped("crm", "h-aaa", { kind: "cell", cellKey: "cell:x:y" })
      )
    ).toEqual({ kind: "view", viewId: PIPELINE });
    expect(
      await of(W, stamped(null, null, { kind: "view", viewId: PIPELINE }))
    ).toBeNull();
  });

  it("a declared cell is its key", async () => {
    expect(await of(W, stamped("crm-cell", "h-bbb"))).toEqual({
      kind: "cell",
      cellKey: "cell:acme:cockpit",
    });
  });

  it("the catalog moved past the installed stamp: null, never the newer definition", async () => {
    expect(await of(W, stamped("crm", "h-old"))).toBeNull();
  });

  it("an app start page, an ambiguous name, a missing body, an unknown slug: null", async () => {
    expect(await of(W, stamped("crm-app", "h-ccc"))).toBeNull();
    expect(await of(W_TWIN, stamped("crm-dup", "h-ddd"))).toBeNull();
    expect(await of(W, stamped("crm-nobody", "h-eee"))).toBeNull();
    expect(await of(W, stamped("nope", "h-aaa"))).toBeNull();
    expect(await of(W, {})).toBeNull();
  });

  it("a view is found by the slug in its config (only the slug is read)", async () => {
    expect(await of(W, stamped("crm-slug", "h-fff"))).toEqual({
      kind: "view",
      viewId: ACCOUNTS,
    });
  });

  it("a database error is not 'no suggestion': it throws", async () => {
    // The views read fails (the table is out of the way for this test only).
    await q(`alter table views rename to views_away`);
    try {
      await expect(of(W, stamped("crm", "h-aaa"))).rejects.toThrow();
    } finally {
      await q(`alter table views_away rename to views`);
    }
    // The catalog read fails: not a retired or unknown template either.
    await q(`alter table cp_catalog_cache rename to cp_catalog_cache_away`);
    try {
      await expect(of(W, stamped("crm", "h-aaa"))).rejects.toThrow();
    } finally {
      await q(`alter table cp_catalog_cache_away rename to cp_catalog_cache`);
    }
  });
});

/**
 * How a kind's status (lifecycle) property reaches a declared record's landing
 * check, on a REAL Postgres (PGlite) with the real profile resolution:
 *
 * The one declaration of a kind's lifecycle is the `profile_properties` link
 * with `is_lifecycle` (at most one per profile, the NEAREST in the hierarchy
 * wins: a kind inherits its parent's). `recordKindLookup.properties` reads it
 * through `getEffectiveProperties`, so:
 *   - the property that link names is refused for a source to fill, whether
 *     the kind declares it itself or inherits it;
 *   - a property merely NAMED "status" with no such link is ordinary data (no
 *     other marker of a status exists in this repo), so it is not refused.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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
  return { ...actual, db, getDb: async () => db };
});

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { recordKindLookup, resolveLanding } from "./declared-record-kinds.js";
import type { DeclaredRecordMapping } from "./sync-mapping.js";

const OWNER = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

async function profile(slug: string, parent: string | null): Promise<string> {
  const [row] = await q<{ id: string }>(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, workspace_id, is_active, ui_hints, applicable_kinds, parent_profile_id)
     values (gen_random_uuid(), $1, $1, 'kind', 'system', 'pod', null, true, '{}'::jsonb, null, $2) returning id`,
    [slug, parent]
  );
  return row!.id;
}

async function property(
  profileId: string,
  slug: string,
  type: string,
  lifecycle = false
) {
  const [def] = await q<{ id: string }>(
    `insert into property_defs (id, slug, value_type) values (gen_random_uuid(), $1, $2) returning id`,
    [`${slug}`, type]
  );
  await q(
    `insert into profile_properties (profile_id, property_def_id, required, display_order, is_lifecycle)
     values ($1, $2, false, 0, $3)`,
    [profileId, def!.id, lifecycle]
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'owner@x.test')`, [OWNER]);
  const parent = await profile("work-item", null);
  await property(parent, "stage", "string", true);
  const child = await profile("ticket", parent);
  await property(child, "note", "string");
  const own = await profile("case-file", null);
  await property(own, "phase", "string", true);
  await property(own, "status", "string");
}, 120_000);

const mapping = (kind: string, props: Record<string, string>) =>
  ({
    version: 1,
    shape: "record",
    form: "declared",
    read: { verb: "acme_list", collection: "items", pageMax: 50, params: {} },
    record: { kind, id: "id", title: "name", properties: props },
  }) as unknown as DeclaredRecordMapping;

const ctx = {
  provider: "acme",
  kind: "record.x",
  owner: OWNER,
  workspaceId: null,
  connectionSync: undefined,
};

describe("the lifecycle property of a declared record's kind", () => {
  it("the effective properties carry the lifecycle flag on the linked property only, inherited from the parent kind", async () => {
    const props = await recordKindLookup.properties("ticket", null, OWNER);
    expect(props).not.toBeNull();
    expect(props!.find((p) => p.slug === "stage")?.isLifecycle).toBe(true);
    expect(props!.find((p) => p.slug === "note")?.isLifecycle).toBe(false);
  });

  it("a mapping that fills an inherited lifecycle property is refused", async () => {
    await expect(
      resolveLanding(ctx, mapping("ticket", { stage: "state", note: "about" }))
    ).rejects.toMatchObject({ failure: { errorClass: "validation" } });
  });

  it("a mapping that fills the kind's own lifecycle property is refused", async () => {
    await expect(
      resolveLanding(ctx, mapping("case-file", { phase: "p" }))
    ).rejects.toThrow(/status of the kind/);
  });

  it("a property merely named status, with no lifecycle link, is ordinary data", async () => {
    const landing = await resolveLanding(
      ctx,
      mapping("case-file", { status: "s" })
    );
    expect(landing.valueTypes.get("status")).toBe("string");
  });

  it("a mapping that fills only ordinary properties lands", async () => {
    const landing = await resolveLanding(ctx, mapping("ticket", { note: "n" }));
    expect(landing).toMatchObject({ workspaceId: null });
  });
});

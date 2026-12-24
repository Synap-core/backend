/**
 * An extension's starting records on a pod older than their mark: one a person
 * renamed or deleted never comes back, at a start or in an accepted update.
 *
 * Real: the re-sync, the record, the compose door, the seeds (PGlite).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.CONTROL_PLANE_URL = "https://cp.example.test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async clientPgModule() {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return {
        db: state.db,
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
        },
        getDb: async () => state.db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());

import {
  answerTemplateItems,
  reconcileWorkspaceFromDefinition,
  type WorkspaceDefinitionInput,
} from "@synap/database";

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { composeOntoBaseWorkspace } from "../compose-overlay.js";

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;
const OWNER = randomUUID();
const KIND = randomUUID();
const SLUG = "questions";

const definitionOf = (...titles: string[]) =>
  ({
    workspaceName: "Questions",
    suggestedEntities: titles.map((title) => ({
      profileSlug: "note",
      title,
    })),
  }) as unknown as WorkspaceDefinitionInput;
const NOW = definitionOf("Kept", "Renamed", "Deleted", "Erased");
const NEXT = definitionOf("Kept", "Renamed", "Deleted", "Erased", "Brand new");

beforeAll(async () => {
  await h.clientPgModule();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active)
     values ($1,'note','Note','kind','system','pod',true)`,
    [KIND]
  );
}, 120_000);

/** A space of the former software, after the person's edits. */
async function oldSpace(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings)
     values ($1,$2,$3,'foundation',$4::jsonb)`,
    [
      id,
      `Space ${id}`,
      OWNER,
      JSON.stringify({
        template: {
          slug: "foundation",
          version: "1",
          state: "active",
          packs: [{ slug: SLUG, version: null, installedAt: "" }],
        },
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), id, OWNER]
  );
  // "Erased" has no row left at all.
  for (const [title, deleted] of [
    ["Kept", false],
    ["My own words", false],
    ["Deleted", true],
  ] as const)
    await q(
      `insert into entities (id, user_id, workspace_id, profile_id, type, title, properties, system_data, created_by_kind, deleted_at)
       values ($1,$2,$3,$4,'note',$5,'{}'::jsonb,'{"onboardingScaffold":true}'::jsonb,'system',$6)`,
      [randomUUID(), OWNER, id, KIND, title, deleted ? new Date() : null]
    );
  return id;
}
const start = (
  workspaceId: string,
  definition: WorkspaceDefinitionInput,
  proven: boolean
) =>
  reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: OWNER,
    definition,
    mergeCapabilities: true,
    installedByPackage: SLUG,
    ...(proven
      ? {
          installed: {
            definition,
            automations: { here: [], missing: [] },
            current: true,
          },
        }
      : {}),
  });
const page = async (
  workspaceId: string,
  definition: WorkspaceDefinitionInput
) =>
  (
    await reconcileWorkspaceFromDefinition({
      workspaceId,
      userId: OWNER,
      definition,
      installedByPackage: SLUG,
      accepted: "update",
      dryRun: true,
    })
  ).items;
const update = (workspaceId: string, definition: WorkspaceDefinitionInput) =>
  composeOntoBaseWorkspace({
    composeTargetWorkspaceId: workspaceId,
    userId: OWNER,
    definition,
    overlay: { slug: SLUG, version: "2" },
  });
const titles = async (workspaceId: string) =>
  (
    await q<{ title: string }>(
      `select title from entities where workspace_id=$1 and deleted_at is null order by title`,
      [workspaceId]
    )
  ).map((r) => r.title);

describe("an extension's starting records, renamed or deleted before the first start", () => {
  it("the event log says they were here: none comes back, nothing is asked, a new one arrives", async () => {
    const ws = await oldSpace();
    for (const title of ["Renamed", "Erased"])
      await q(
        `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
         values (gen_random_uuid(), now(), 'entity.create.completed', $1, 'entity', $2::jsonb, $3)`,
        [
          randomUUID(),
          JSON.stringify({
            type: "note",
            title,
            workspaceId: ws,
            createdByKind: "system",
            systemData: { onboardingScaffold: true },
          }),
          OWNER,
        ]
      );
    await start(ws, NOW, true);
    expect(await titles(ws)).toEqual(["Kept", "My own words"]);

    const shown = await page(ws, NEXT);
    expect(shown.left).toEqual({});
    expect(Object.keys(shown.added)).toEqual(["seed:note:Brand new"]);

    await update(ws, NEXT);
    expect(await titles(ws)).toEqual(["Brand new", "Kept", "My own words"]);
    await update(ws, NEXT);
    expect(await titles(ws)).toEqual(["Brand new", "Kept", "My own words"]);
  });

  it.each([
    ["its version is known, but nothing says they were made", true],
    ["no version is known", false],
  ])(
    "%s: they are asked about, and only a yes brings one",
    async (_, known) => {
      const ws = await oldSpace();
      await start(ws, NOW, known);

      const { left } = await page(ws, NOW);
      // Not known to stay in the space: a pod admin's, in a private one.
      const reaches = { shared: true, says: expect.any(String) };
      // The deleted row is still there to tell: it stays deleted, unasked.
      expect(left).toEqual({
        "seed:note:Renamed": {
          why: "unsure",
          label: 'Starting record "Renamed"',
          ...reaches,
        },
        "seed:note:Erased": {
          why: "unsure",
          label: 'Starting record "Erased"',
          ...reaches,
        },
      });

      await answerTemplateItems(h.db, {
        workspaceId: ws,
        packageSlug: SLUG,
        left,
        ticked: (key) => key === "seed:note:Erased",
      });
      await update(ws, NOW);
      expect(await titles(ws)).toEqual(["Erased", "Kept", "My own words"]);
      // Answered once.
      expect((await page(ws, NOW)).left).toEqual({});
    }
  );

  it("one renamed after the first start is known by its mark, and keeps its own title", async () => {
    const ws = await oldSpace();
    await start(ws, NOW, true);
    await q(
      `update entities set title='Kept, in my words' where workspace_id=$1 and title='Kept'`,
      [ws]
    );
    const { held } = await page(ws, NOW);
    expect(Object.keys(held)).toContain("seed:note:Kept");
    await update(ws, NOW);
    expect(await titles(ws)).toEqual(["Kept, in my words", "My own words"]);
  });

  it("a first install creates them all, and one renamed since stays alone", async () => {
    const ws = await oldSpace();
    await q(`delete from entities where workspace_id=$1`, [ws]);
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,packs}', '[]'::jsonb) where id=$1`,
      [ws]
    );
    await update(ws, NOW);
    expect(await titles(ws)).toEqual(["Deleted", "Erased", "Kept", "Renamed"]);
    await q(
      `update entities set title='Mine' where workspace_id=$1 and title='Renamed'`,
      [ws]
    );
    await update(ws, NOW);
    expect(await titles(ws)).toEqual(["Deleted", "Erased", "Kept", "Mine"]);
  });

  it("one that could not be created is tried again, never taken for removed", async () => {
    const ws = await oldSpace();
    await start(ws, NOW, true);
    const late = {
      suggestedEntities: [{ profileSlug: "late", title: "Late one" }],
    } as unknown as WorkspaceDefinitionInput;
    const first = await update(ws, late);
    expect(first.seeds?.errors).toHaveLength(1);
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active)
       values ($1,'late','Late','kind','system','pod',true)`,
      [randomUUID()]
    );
    await update(ws, late);
    expect(await titles(ws)).toContain("Late one");
  });
});

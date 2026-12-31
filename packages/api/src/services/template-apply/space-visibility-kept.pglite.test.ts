/**
 * WHO CAN SEE A SPACE IS CHOSEN AT ITS CREATION, THEN BY ITS PEOPLE: a
 * template that is applied to an existing space never writes it.
 *
 * Driven through the real `applyLayerOne` (what an accepted update and an
 * install run), the real `createWorkspaceFromDefinition` and the real
 * `reconcileWorkspaceFromDefinition` on PGlite; the assertions read the stored
 * row. The start pass is pinned beside its own suite
 * (`reconcile-workspaces-to-templates.overlay-identity.pglite.test.ts`).
 * Stubbed: the catalog read (the caller's own body is applied), the job queue.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
        },
        getDb: async () => db,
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
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: await h.init(),
  getDb: async () => h.init(),
  // PGlite is one connection: the lock door has nothing to pin.
  withAdvisoryLock: async (_a: string, _b: string, fn: () => unknown) => fn(),
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));

import { writeTemplateState } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { applyLayerOne } from "./layer-one.js";

const OWNER = randomUUID();
const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const apply = (slug: string, version: string, subtype: string) =>
  applyLayerOne({
    definition: {
      workspaceName: `Space ${slug}`,
      workspaceSubtype: subtype,
      workspaceVisibility: "pod_visible",
      profiles: [],
    } as never,
    userId: OWNER,
    proposalId: slug,
    packageSlug: slug,
    packageVersion: version,
    workspaceName: `Space ${slug}`,
    createdBy: "provisioning",
  });

const settingsOf = async (id: string) =>
  (
    await q<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [id]
    )
  )[0]!.settings;

/** The person's own choice, or none stored (`null`). */
const setVisibility = (id: string, visibility: string | null) =>
  visibility
    ? q(
        `update workspaces set settings = settings || jsonb_build_object('workspaceVisibility', $2::text) where id = $1`,
        [id, visibility]
      )
    : q(
        `update workspaces set settings = settings - 'workspaceVisibility' where id = $1`,
        [id]
      );

/** A space built from the template at `v-1`, its apply finished. */
async function built(slug: string): Promise<string> {
  const { workspaceId, created } = await apply(slug, "v-1", "first");
  expect(created).toBe(true);
  await writeTemplateState(
    h.db as never,
    workspaceId,
    { state: "active", version: "v-1" },
    { userId: OWNER }
  );
  return workspaceId;
}

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
}, 120_000);

describe("who can see a space, when its template is applied", () => {
  it("a new space gets the template's", async () => {
    const id = await built("fresh");
    expect((await settingsOf(id)).workspaceVisibility).toBe("pod_visible");
  });

  it.each([
    ["private", "private"],
    ["members only", "members"],
    ["none stored", null],
  ])("an accepted update leaves it as it is: %s", async (label, stored) => {
    const id = await built(`update-${label.replace(/ /g, "-")}`);
    await setVisibility(id, stored);
    const again = await apply(
      `update-${label.replace(/ /g, "-")}`,
      "v-2",
      "second"
    );
    expect(again).toMatchObject({ workspaceId: id, outcome: "reconciled" });
    const settings = await settingsOf(id);
    // The update did land on this space…
    expect(settings.workspaceSubtype).toBe("second");
    // …and this is not its to change.
    expect(settings.workspaceVisibility ?? null).toBe(stored);
  });

  it("a build that is resumed leaves it as it is", async () => {
    const id = await built("resumed");
    await setVisibility(id, "private");
    await writeTemplateState(
      h.db as never,
      id,
      { state: "building", completedSteps: ["workspace"] },
      { userId: OWNER }
    );
    const again = await apply("resumed", "v-1", "second");
    expect(again.action.kind).toBe("resume-layer1");
    expect(again.workspaceId).toBe(id);
    expect(await settingsOf(id)).toMatchObject({
      workspaceSubtype: "second",
      workspaceVisibility: "private",
    });
  });
});

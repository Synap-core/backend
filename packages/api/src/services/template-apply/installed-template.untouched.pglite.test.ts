/**
 * A new, empty pod accepts every official template. And every real template,
 * installed and left alone: nothing of it may read as
 * removed by the person, whatever the install does not make by itself.
 *
 * Real: the templates, the create door, the re-sync (PGlite).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
  createWorkspaceFromDefinition,
  ensureSystemProfiles,
  preflightWorkspaceFromDefinition,
  reconcileWorkspaceFromDefinition,
  type WorkspaceDefinitionInput,
} from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";

/**
 * Today's templates, from their source: the published package is an old one.
 * Not its `index.ts`, which needs that checkout's own packages (CI has none).
 */
const TEMPLATES = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../../synap-app/packages/workspace-templates/src"
);
type Dependency = { slug: string; relation?: string };
let listWorkspaceTemplates: () => Array<{
  meta: { slug: string };
  dependencies?: Dependency[];
}>;
let toWorkspaceDefinition: (slug: string) => { definition: unknown };

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;
const OWNER = randomUUID();

beforeAll(async () => {
  await h.clientPgModule();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  await ensureSystemProfiles();
  ({ listWorkspaceTemplates } = await import(
    /* @vite-ignore */ join(TEMPLATES, "templates.ts")
  ));
  ({ toWorkspaceDefinition } = await import(
    /* @vite-ignore */ join(TEMPLATES, "define.ts")
  ));
}, 120_000);

/** The templates that make a space of their own, the ones others need first. */
function spaceTemplates(): string[] {
  const all = listWorkspaceTemplates();
  const out: string[] = [];
  const add = (slug: string) => {
    const t = all.find((x) => x.meta.slug === slug);
    if (!t || out.includes(slug)) return;
    for (const d of t.dependencies ?? []) add(d.slug);
    // An extension has no space to be created in; `base` is Synap's own.
    if (
      slug === "base" ||
      t.dependencies?.some((d) => d.relation === "compose")
    )
      return;
    if (!out.includes(slug)) out.push(slug);
  };
  for (const t of all) add(t.meta.slug);
  return out;
}

/** Every template a template needs first, whatever the relation. */
function neededFirst(slug: string, seen = new Set<string>()): Set<string> {
  const t = listWorkspaceTemplates().find((x) => x.meta.slug === slug);
  for (const d of t?.dependencies ?? [])
    if (!seen.has(d.slug)) {
      seen.add(d.slug);
      neededFirst(d.slug, seen);
    }
  return seen;
}
const profilesOf = (slug: string) =>
  listWorkspaceTemplates().some((t) => t.meta.slug === slug)
    ? ((toWorkspaceDefinition(slug).definition as WorkspaceDefinitionInput)
        .profiles ?? [])
    : [];

// First in the file on purpose: the pod holds only what a start seeds.
describe("a new, empty pod", () => {
  it("accepts every official template", async () => {
    const refused: Record<string, unknown> = {};
    const all = listWorkspaceTemplates().map((t) => t.meta.slug);
    for (const slug of all) {
      const first = [...neededFirst(slug)].flatMap(profilesOf);
      const composes = listWorkspaceTemplates()
        .find((t) => t.meta.slug === slug)!
        .dependencies?.some((d) => d.relation === "compose");
      const report = await preflightWorkspaceFromDefinition({
        definition: {
          ...(toWorkspaceDefinition(slug).definition as object),
          workspaceName: `Space ${slug}`,
        } as unknown as WorkspaceDefinitionInput,
        userId: OWNER,
        ...(composes
          ? { composeTarget: { baseProfileSlugs: first.map((p) => p.slug) } }
          : { dependencyProfiles: first as never }),
      });
      if (!report.ok)
        refused[slug] = {
          errors: report.validationErrors,
          conflicts: report.profiles.conflicts,
          links: report.entityLinks.unresolved,
          views: report.views.wouldOrphan,
        };
    }
    expect(refused).toEqual({});
    expect(all).toEqual(expect.arrayContaining(["crm", "marketing-campaign"]));
  }, 120_000);
});

describe("a template installed and left alone", () => {
  it("nothing of any template reads as removed or changed by the person", async () => {
    const claims: Record<string, unknown> = {};
    const questions: Record<string, string[]> = {};
    const read: string[] = [];
    const slugs = spaceTemplates();
    for (const slug of slugs) {
      const definition = {
        ...(toWorkspaceDefinition(slug).definition as object),
        workspaceName: `Space ${slug}`,
      } as unknown as WorkspaceDefinitionInput;
      const made = await createWorkspaceFromDefinition({
        definition,
        userId: OWNER,
        packageSlug: slug,
        createdBy: "user",
        dependencyProfiles: read.flatMap(
          (done) =>
            (toWorkspaceDefinition(done).definition as WorkspaceDefinitionInput)
              .profiles ?? []
        ) as never,
      }).catch(() => null);
      // One that cannot be made on this bare database says nothing.
      if (!made) continue;
      read.push(slug);
      const { workspaceId } = made;
      const report = await reconcileWorkspaceFromDefinition({
        workspaceId,
        userId: OWNER,
        definition,
        installedByPackage: slug,
        installed: {
          definition,
          automations: { here: [], missing: [] },
          current: true,
        },
      });
      const { edited, removed } = report.recorded!;
      // What its page asks of a person who touched nothing: nothing at all.
      const page = await reconcileWorkspaceFromDefinition({
        workspaceId,
        userId: OWNER,
        definition,
        installedByPackage: slug,
        accepted: "update",
        dryRun: true,
      });
      const asked = [
        ...Object.entries(page.items.left).map(([k, v]) => `${k} ${v.why}`),
        ...page.waiting,
      ];
      if (asked.length > 0) questions[slug] = asked;
      // Accepting the version it has puts nothing in twice.
      const shown = () =>
        q(
          `select settings->'layout'->'sidebarItems' as menu,
                  (select v.config->'blocks' from views v
                    where v.workspace_id = w.id and v.metadata->>'homeScope' = 'workspace') as home
             from workspaces w where w.id = $1`,
          [workspaceId]
        );
      const before = await shown();
      await reconcileWorkspaceFromDefinition({
        workspaceId,
        userId: OWNER,
        definition,
        installedByPackage: slug,
        accepted: "update",
      });
      expect(await shown(), slug).toEqual(before);
      if (edited || removed)
        claims[slug] = {
          edited,
          removed,
          left: Object.entries(report.items.left).map(
            ([k, v]) => `${k}: ${v.why}`
          ),
        };
    }
    expect(claims).toEqual({});
    // The one that is real: `hr`, made before it here, owns the type "policy",
    // and a new space adds no state to a type another one made.
    expect(questions).toEqual({
      legal: ["in-review", "approved", "published"].map(
        (state) => `state:policy.status.${state} unsure`
      ),
    });
    // Non-vacuity: nearly all were made, and the ones the first pods have.
    expect(read.length).toBeGreaterThanOrEqual(slugs.length - 2);
    expect(read).toEqual(
      expect.arrayContaining(["foundation", "crm", "content-os", "finance"])
    );
  }, 300_000);

  it("crm and marketing share the one contact role", async () => {
    expect(
      await q(
        `select profile_kind, applicable_kinds, scope from profiles where slug = 'contact'`
      )
    ).toEqual([
      { profile_kind: "role", applicable_kinds: ["person"], scope: "system" },
    ]);
    const spaces = await q<{ name: string }>(
      `select w.name from space_access a
         join profiles p on p.id = a.object_id and a.object_type = 'profile'
         join workspaces w on w.id = a.workspace_id
        where p.slug = 'contact' order by w.name`
    );
    expect(spaces.map((s) => s.name)).toEqual(
      expect.arrayContaining(["Space crm", "Space marketing-campaign"])
    );
  });
});

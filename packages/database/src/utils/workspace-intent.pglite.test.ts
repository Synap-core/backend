/**
 * A template's `intent` (what the space produces) lands in
 * `settings.intent` through the REAL create and reconcile utils on PGlite —
 * the two writers every install door reaches (tRPC createFromDefinition /
 * reconcileFromDefinition, Hub /packages/apply, installFromCatalog, the boot
 * reconcile). The doors' zod keeping the field is pinned separately
 * (api `__tripwires__/template-intent-install-doors.test.ts`).
 *
 * Pinned:
 *  (1) create projects `{label, produces: [slug], source: 'template'}`,
 *      and the `primary` output when it is one of `produces` (1b);
 *  (2) a reconcile onto a space installed before the template declared an
 *      intent writes it (every live pod, once the catalog gains it), and a
 *      changed intent converges;
 *  (3) a definition that is NOT the space's identity (an overlay — intent
 *      stripped, no subtype — or the base-defaults pass) never clears it;
 *  (4) an ABSENT intent never clears one — the space's own definition
 *      served by a control plane that stripped the field (pre-b3243b4d)
 *      keeps it; only an IDENTITY CHANGE (another template now owns the
 *      space and declares none) retires it (null → the read infers again);
 *  (5) a malformed intent writes nothing half-shaped;
 *  (6) an update that changes it says what changes for the person, before
 *      their yes, with the type names they gave.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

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
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { createWorkspaceFromDefinition } from "./create-workspace-from-definition.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import {
  intentChangeLines,
  projectTemplateIntent,
  type StoredSpaceIntent,
} from "./workspace-intent.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};

function defaultFor(c: ColumnLike, type: string): string {
  if (!c.hasDefault) return "";
  const d = c.default;
  if (type.endsWith("[]")) return " default '{}'";
  if (typeof d === "number" || typeof d === "boolean") return ` default ${d}`;
  if (typeof d === "string") return ` default '${d.replace(/'/g, "''")}'`;
  if (d && typeof d === "object" && !("queryChunks" in d)) {
    return ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
  }
  if (type === "uuid") return " default gen_random_uuid()";
  if (type.startsWith("timestamp")) return " default now()";
  return "";
}

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${defaultFor(c, type)}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const USER = "00000000-0000-4000-8000-0000000000ab";

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(ddlFor(value));
      } catch {
        // A table PGlite cannot express is not one this path writes.
      }
    }
  }
  await q(`insert into users (id, email) values ($1, 'u@x.test')`, [USER]);
}, 120_000);

async function settingsOf(id: string): Promise<Record<string, unknown>> {
  const [row] = await q<{ settings: Record<string, unknown> }>(
    `select settings from workspaces where id = $1`,
    [id]
  );
  return row!.settings;
}

const INTENT = {
  label: "Product",
  produces: [{ profile: "devplane_feature" }, { profile: "devplane_story" }],
};

describe("settings.intent — projected by the create and reconcile writers", () => {
  it("(1) create projects the template intent", async () => {
    const r = await createWorkspaceFromDefinition({
      definition: { workspaceName: "Dev", intent: INTENT },
      userId: USER,
      createdBy: "provisioning",
    });
    expect((await settingsOf(r.workspaceId)).intent).toEqual({
      label: "Product",
      produces: ["devplane_feature", "devplane_story"],
      source: "template",
    });
  });

  it("(1b) the primary output lands with it, trimmed (One model, decision 3)", async () => {
    const r = await createWorkspaceFromDefinition({
      definition: {
        workspaceName: "Pipeline",
        intent: {
          label: "Sales",
          produces: [{ profile: "lead" }, { profile: "deal" }],
          primary: " deal ",
        },
      },
      userId: USER,
      createdBy: "provisioning",
    });
    expect((await settingsOf(r.workspaceId)).intent).toEqual({
      label: "Sales",
      produces: ["lead", "deal"],
      primary: "deal",
      source: "template",
    });
  });

  it("(2) a reconcile writes it onto an existing space, and converges a change", async () => {
    const { workspaceId } = await createWorkspaceFromDefinition({
      definition: { workspaceName: "Sales" },
      userId: USER,
      createdBy: "provisioning",
    });
    expect((await settingsOf(workspaceId)).intent).toBeUndefined();
    const reconcile = (intent: unknown) =>
      reconcileWorkspaceFromDefinition({
        accepted: "install",
        workspaceId,
        userId: USER,
        definition: { workspaceSubtype: "crm", intent } as never,
      });
    const report = await reconcile({
      label: "Sales",
      produces: [{ profile: "lead" }, { profile: "deal" }],
    });
    expect(report.settings.merged).toContain("intent");
    expect((await settingsOf(workspaceId)).intent).toEqual({
      label: "Sales",
      produces: ["lead", "deal"],
      source: "template",
    });
    await reconcile({ label: "Sales", produces: [{ profile: "deal" }] });
    expect((await settingsOf(workspaceId)).intent).toMatchObject({
      produces: ["deal"],
    });
  });

  it("(3) a definition that is not the space's identity never clears it", async () => {
    const { workspaceId } = await createWorkspaceFromDefinition({
      definition: { workspaceName: "Kept", intent: INTENT },
      userId: USER,
      createdBy: "provisioning",
    });
    await reconcileWorkspaceFromDefinition({
      accepted: "install",
      workspaceId,
      userId: USER,
      definition: { commands: [], relationDefs: [] } as never,
    });
    expect((await settingsOf(workspaceId)).intent).toMatchObject({
      label: "Product",
    });
  });

  it("(4a) the space's own definition WITHOUT the field keeps it (a CP that stripped it)", async () => {
    const { workspaceId } = await createWorkspaceFromDefinition({
      definition: { workspaceName: "Served", intent: INTENT },
      userId: USER,
      createdBy: "provisioning",
    });
    await q(
      `update workspaces set settings = settings || '{"packageSlug":"builder-workspace"}'::jsonb where id = $1`,
      [workspaceId]
    );
    await reconcileWorkspaceFromDefinition({
      accepted: "install",
      workspaceId,
      userId: USER,
      packageSlug: "builder-workspace",
      definition: { workspaceSubtype: "builder" } as never,
    });
    expect((await settingsOf(workspaceId)).intent).toMatchObject({
      label: "Product",
      source: "template",
    });
  });

  it("(4b) an identity change to a template with no intent retires the old one", async () => {
    const { workspaceId } = await createWorkspaceFromDefinition({
      definition: { workspaceName: "Retired", intent: INTENT },
      userId: USER,
      createdBy: "provisioning",
    });
    await q(
      `update workspaces set settings = settings || '{"packageSlug":"old-template"}'::jsonb where id = $1`,
      [workspaceId]
    );
    await reconcileWorkspaceFromDefinition({
      accepted: "install",
      workspaceId,
      userId: USER,
      packageSlug: "new-template",
      definition: { workspaceSubtype: "builder" } as never,
    });
    expect((await settingsOf(workspaceId)).intent).toBeNull();
  });

  it("(5) a malformed intent writes nothing", async () => {
    const r = await createWorkspaceFromDefinition({
      definition: { workspaceName: "Bad", intent: { label: " " } as never },
      userId: USER,
      createdBy: "provisioning",
    });
    expect((await settingsOf(r.workspaceId)).intent).toBeUndefined();
    expect(
      projectTemplateIntent({
        label: "Research",
        produces: [{ profile: "finding" }, { nope: 1 }, { profile: "finding" }],
      })
    ).toEqual({ label: "Research", produces: ["finding"], source: "template" });
    // A `produces` that is not a list drops alone; the label still lands.
    expect(
      projectTemplateIntent({ label: "Notes", produces: "finding" })
    ).toEqual({ label: "Notes", produces: [], source: "template" });
    expect(projectTemplateIntent("Research")).toBeNull();
    // A primary that is not one of `produces` drops alone.
    expect(
      projectTemplateIntent({
        label: "Sales",
        produces: [{ profile: "deal" }],
        primary: "invoice",
      })
    ).toEqual({ label: "Sales", produces: ["deal"], source: "template" });
    expect(projectTemplateIntent({ label: "Library" })).toEqual({
      label: "Library",
      produces: [],
      source: "template",
    });
  });

  it("(6) a helper kind lands with it; the primary is never one", async () => {
    const r = await createWorkspaceFromDefinition({
      definition: {
        workspaceName: "Builder",
        intent: {
          label: "Product",
          primary: "devplane_feature",
          produces: [
            { profile: "devplane_feature", as: "helper" },
            { profile: "devplane_story", as: "helper" },
            { profile: "ui-design", as: "output" },
          ],
        },
      },
      userId: USER,
      createdBy: "provisioning",
    });
    // Through the install door's zod: a key it did not declare would be
    // stripped before the projection ever saw it.
    expect((await settingsOf(r.workspaceId)).intent).toEqual({
      label: "Product",
      produces: ["devplane_feature", "devplane_story", "ui-design"],
      primary: "devplane_feature",
      helpers: ["devplane_story"],
      source: "template",
    });
    // An unknown `as` drops its entry, like any malformed one.
    expect(
      projectTemplateIntent({
        label: "Product",
        produces: [
          { profile: "devplane_feature" },
          { profile: "note", as: "sidekick" },
        ],
      })
    ).toEqual({
      label: "Product",
      produces: ["devplane_feature"],
      source: "template",
    });
  });

  it("(6) an update says the new main item in words, by the person's own type names", async () => {
    // `six_note` has no path and `six_hat` is a role: a project's summary never
    // counted them. `six_issue` has one, and the space did not list it.
    const type = (slug: string, displayName: string, path: boolean) => ({
      slug,
      displayName,
      entityScope: "workspace",
      ...(slug === "six_hat" ? { profileKind: "role" } : {}),
      properties: path
        ? [
            {
              slug: `${slug}_state`,
              label: "State",
              valueType: "string",
              enumValues: ["open", "done"],
            },
          ]
        : [],
      ...(path
        ? {
            lifecycle: {
              property: `${slug}_state`,
              options: [
                { key: "open", category: "open" },
                { key: "done", category: "done" },
              ],
            },
          }
        : {}),
    });
    const definition = (
      primary: string,
      produces: string[],
      helpers: string[] = []
    ) => ({
      workspaceName: "Shop floor",
      profiles: [
        type("six_app", "App", true),
        type("six_feature", "Feature", true),
        type("six_note", "Note", false),
        type("six_issue", "Issue", true),
        type("six_hat", "Hat", true),
      ],
      intent: {
        label: "Product",
        primary,
        produces: [
          ...produces.map((profile) => ({ profile })),
          ...helpers.map((profile) => ({ profile, as: "helper" })),
        ],
      },
    });
    const { workspaceId } = await createWorkspaceFromDefinition({
      definition: definition("six_feature", [
        "six_feature",
        "six_note",
        "six_hat",
      ]) as never,
      userId: USER,
      createdBy: "provisioning",
    });
    await q(
      `update profiles set display_name = 'Outil' where slug = 'six_app'`
    );
    const before = (await settingsOf(workspaceId)).intent;
    const pass = (opts: { accepted?: "update"; dryRun?: boolean }) =>
      reconcileWorkspaceFromDefinition({
        workspaceId,
        userId: USER,
        definition: definition(
          "six_app",
          ["six_app"],
          ["six_feature", "six_note", "six_issue", "six_hat"]
        ) as never,
        installedByPackage: "six",
        ...opts,
      });
    const lines = [
      "This space becomes mainly about: Outil, not Feature. Your boards and records stay as they are",
      "In a project's summary, Feature no longer counts as this space's result",
      "In a project's summary, Issue no longer counts as this space's result",
    ];
    const ofIntent = (all: string[]) =>
      all.filter((l) => /mainly about|project's summary/.test(l));
    // A pod start: said as waiting, nothing written.
    expect(ofIntent((await pass({})).waiting)).toEqual(lines);
    // The page, before the yes.
    const shown = await pass({ accepted: "update", dryRun: true });
    expect(ofIntent(shown.alsoChanged)).toEqual(lines);
    expect(shown.alsoChanged.join("\n")).not.toContain("Space setting");
    expect((await settingsOf(workspaceId)).intent).toEqual(before);
    // The yes writes it, and it is said once.
    await pass({ accepted: "update" });
    expect((await settingsOf(workspaceId)).intent).toMatchObject({
      primary: "six_app",
      helpers: ["six_feature", "six_note", "six_issue", "six_hat"],
    });
    const again = await pass({ accepted: "update", dryRun: true });
    expect(again.alsoChanged.join("\n")).not.toContain("mainly about");
  });

  it("(6b) every change of it gets a line", () => {
    const said = (o: Partial<StoredSpaceIntent>): StoredSpaceIntent => ({
      label: "Work",
      produces: ["deal", "lead"],
      primary: null,
      helpers: [],
      ...o,
    });
    const lines = (
      a: StoredSpaceIntent | null,
      b: StoredSpaceIntent | null
    ): string[] =>
      intentChangeLines(
        a,
        b,
        (s) => s[0]!.toUpperCase() + s.slice(1),
        (s) => s !== "note"
      );
    const kept = "Your boards and records stay as they are";

    expect(lines(said({ primary: "deal" }), said({ primary: "lead" }))).toEqual(
      [`This space becomes mainly about: Lead, not Deal. ${kept}`]
    );
    for (const none of [null, said({})])
      expect(lines(none, said({ primary: "lead" }))).toEqual([
        `This space becomes mainly about: Lead. ${kept}`,
      ]);
    for (const none of [null, said({})])
      expect(lines(said({ primary: "deal" }), none)).toEqual([
        `This space is no longer mainly about: Deal. ${kept}`,
      ]);
    expect(lines(said({}), said({ label: "Sales" }))).toEqual([
      "This space's work takes a new name: Sales",
    ]);
    expect(lines(said({}), said({ produces: ["lead"] }))).toEqual([
      "What this space produces: Lead",
    ]);
    // Newly a helper: said when a summary counted it, listed before or not.
    const noLonger = (name: string) =>
      `In a project's summary, ${name} no longer counts as this space's result`;
    for (const none of [null, said({}), said({ produces: [] })])
      expect(lines(none, said({ helpers: ["deal", "note"] }))).toEqual([
        noLonger("Deal"),
      ]);
    // A main item and a new name in one update: both are said.
    expect(
      lines(
        said({ primary: "deal" }),
        said({ primary: "lead", label: "Sales" })
      )
    ).toEqual([
      `This space becomes mainly about: Lead, not Deal. ${kept}`,
      "This space's work takes a new name: Sales",
    ]);
    // A helper that is an output again: the outputs, without the helpers.
    expect(
      lines(said({ helpers: ["deal", "lead"] }), said({ helpers: ["lead"] }))
    ).toEqual(["What this space produces: Deal"]);
    expect(lines(said({}), null)).toEqual([
      "What this space produces: not said any more",
    ]);
  });
});

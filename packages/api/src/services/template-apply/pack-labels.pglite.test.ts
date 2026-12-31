/**
 * A template's `labels:` (language packs, names only): on a pod whose content
 * language a template labels, its space, kinds, views and playbooks show the
 * label; the menu item's own label and the Home block's title too. What wins,
 * per key: the person's name, then the most specific layer's label, then a
 * labels-only extension's, then the template's own word. Through the real
 * doors on PGlite: the base by `applyLayerOne` then `giveFirstInstallNames`
 * (what `applyTemplate` runs once layer 2 made the playbooks; the playbook row
 * layer 2 would make is written here as it writes it), an overlay by
 * `composeOntoBaseWorkspace`, an update's renames by `readTemplateItems` +
 * `applyItemChoices`. Stubbed: the catalog read, the dependency lookup, the
 * data-change ledger, the job queue and the event delivery.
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
  pendingTemplateDataChanges: async () => [],
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));
vi.mock("../package-dependency-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePackageDependencies: async () => ({
    installed: [],
    composeRequested: false,
    composeTargetWorkspaceId: undefined,
  }),
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));

import { upsertPack, writeTemplateState } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { composeOntoBaseWorkspace } from "../compose-overlay.js";
import { packagePlaybookDefinitionSchema } from "../../schemas/playbook-definition.js";
import {
  projectPlaybookDefinition,
  stampPlaybookMarketSource,
} from "../playbooks/playbook-market-source.js";
import { findTemplatePlaybookRow } from "../playbooks/template-playbook-names.js";
import { applyLayerOne } from "./layer-one.js";
import {
  applyItemChoices,
  giveFirstInstallNames,
  itemChoices,
  readTemplateItems,
} from "./template-items.js";

const OWNER = randomUUID();
const q = async <T = Record<string, any>>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index if not exists space_access_pk on space_access (object_type, object_id, workspace_id)`
  );
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
}, 120_000);

/** The pod's content language; `null`: never chosen (English). */
async function podLanguage(language: string | null) {
  await q(`delete from pod_settings`);
  if (language)
    await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
      JSON.stringify({ contentLanguage: language }),
    ]);
}

/**
 * One base per test (a template is installed once per pod): its own slug,
 * names and kind, so no test shares a row with another.
 */
function scenario(n: number, opts: { labelKind?: boolean } = {}) {
  const base = `trade-${n}`;
  const kind = `job${n}`;
  const en = {
    space: `Client work ${n}`,
    kind: `Job ${n}`,
    view: `Engagements ${n}`,
    menu: `My engagements ${n}`,
    home: `Open engagements ${n}`,
    playbook: `Deliver engagement ${n}`,
  };
  const fr = {
    space: `Chantiers ${n}`,
    kind: `Chantier ${n}`,
    view: `Chantiers en cours ${n}`,
    menu: `Mes chantiers ${n}`,
    home: `Chantiers ouverts ${n}`,
    playbook: `Mener un chantier ${n}`,
  };
  // A template's playbook as the catalog sends it (`goalTemplate` is required
  // by `packagePlaybookDefinitionSchema`, which every update reads it through).
  const playbook = { key: "deliver", name: en.playbook, goalTemplate: "g" };
  const body = (more: object = {}) => ({
    workspaceName: en.space,
    profiles: [{ slug: kind, displayName: en.kind }],
    views: [{ name: en.view, type: "table", scopeProfileSlug: kind }],
    bentoViewBlocks: [
      {
        viewName: en.view,
        pos: { x: 0, y: 0, w: 4, h: 4 },
        overrides: { title: en.home },
      },
    ],
    layoutConfig: {
      sidebarItems: [{ kind: "view", viewName: en.view, label: en.menu }],
    },
    labels: {
      fr: {
        "workspace.name": fr.space,
        ...(opts.labelKind === false
          ? {}
          : {
              [`profiles.${kind}`]: {
                one: fr.kind,
                other: `${fr.kind}s`,
                gender: "m",
              },
            }),
        [`views.${en.view}`]: fr.view,
        [`menu.${en.view}`]: fr.menu,
        [`home.views.${en.view}`]: fr.home,
        "playbooks.deliver": fr.playbook,
      },
    },
    ...more,
  });
  let workspaceId = "";
  let playbookId = "";
  return {
    base,
    kind,
    en,
    fr,
    body,
    playbook,
    get workspaceId() {
      return workspaceId;
    },
    /** Layer 1, then what layer 2 and `applyTemplate` do after it. */
    async installBase(version = "v-1", definition: object = body()) {
      const done = await applyLayerOne({
        definition: definition as never,
        userId: OWNER,
        proposalId: base,
        packageSlug: base,
        packageVersion: version,
        workspaceName: en.space,
        createdBy: "provisioning",
      });
      workspaceId = done.workspaceId;
      await writeTemplateState(
        h.db as never,
        workspaceId,
        { state: "active", version },
        { userId: OWNER }
      );
      if (done.outcome === "created") {
        // The row layer 2 makes, as it makes it: its source link stamped from
        // the parsed template element (`stampPlaybookMarketSource`).
        playbookId = randomUUID();
        const parsed = packagePlaybookDefinitionSchema.parse(playbook);
        await q(
          `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor, metadata)
           values ($1, $2, $3, $4, 'g', 'active', 'is-agent', $5::jsonb)`,
          [
            playbookId,
            workspaceId,
            OWNER,
            en.playbook,
            JSON.stringify(
              stampPlaybookMarketSource(
                {},
                projectPlaybookDefinition(parsed) as Record<string, unknown>,
                {
                  packageSlug: base,
                  packageVersion: version,
                  installedAt: new Date().toISOString(),
                  name: en.playbook,
                  key: "deliver",
                }
              )
            ),
          ]
        );
        await giveFirstInstallNames({
          workspaceId,
          packageSlug: base,
          userId: OWNER,
          template: { ...(definition as object), playbooks: [playbook] },
        });
      }
      return done;
    },
    async compose(slug: string, version: string, definition: object) {
      const report = await composeOntoBaseWorkspace({
        composeTargetWorkspaceId: workspaceId,
        userId: OWNER,
        definition: definition as never,
        overlay: { slug, version },
      });
      // The finisher's part: the version landed.
      await upsertPack(h.db, workspaceId, { slug, version });
      return report;
    },
    /** What an update of `slug` to `definition` offers on this space. */
    async offered(slug: string, definition: object, playbooks: unknown[] = []) {
      const items = await readTemplateItems({
        workspaceId,
        packageSlug: slug,
        definition: definition as never,
        playbooks,
        capabilities: undefined,
        automations: undefined,
        rules: undefined,
      });
      return {
        items,
        names: items.names.filter((c) => c.outcome === "offered"),
      };
    },
    async takeSuggested(
      slug: string,
      definition: object,
      playbooks: unknown[]
    ) {
      const { items } = await this.offered(slug, definition, playbooks);
      await applyItemChoices({
        userId: OWNER,
        ids: itemChoices(items)
          .filter((c) => c.suggested)
          .map((c) => c.id),
        spaces: [{ workspaceId, packageSlug: slug, items }],
      });
    },
    async live() {
      const [space] = await q<{ name: string; settings: any }>(
        `select name, settings from workspaces where id = $1`,
        [workspaceId]
      );
      const [type] = await q<{
        display_name: string;
        ui_hints: any;
        synonyms: string[] | null;
      }>(
        `select display_name, ui_hints, synonyms from profiles where slug = $1 and owner_id = $2`,
        [kind, workspaceId]
      );
      // The template finds its view by the word its stamp keeps.
      const boards = await q<{ id: string; name: string; metadata: any }>(
        `select id, name, metadata from views where workspace_id = $1 and metadata->>'nameFromTemplate' = $2`,
        [workspaceId, en.view]
      );
      const [pb] = await q<{ name: string; metadata: any }>(
        `select name, metadata from playbooks where id = $1`,
        [playbookId]
      );
      const view = boards[0];
      const menu = (space?.settings?.layout?.sidebarItems ?? []).find(
        (i: any) => i.kind === "view" && i.viewId === view?.id
      );
      const [home] = await q<{ config: any }>(
        `select config from views where id = $1`,
        [space?.settings?.homeDashboardViewId]
      );
      const block = (home?.config?.blocks ?? []).find(
        (b: any) => b.kind === "view" && b.viewId === view?.id
      );
      return {
        space: space?.name,
        kind: type?.display_name,
        kindStamp: type?.ui_hints?.nameFromCatalog,
        synonyms: type?.synonyms ?? [],
        boards: boards.length,
        view: view?.name,
        viewLabelStamp: view?.metadata?.labelFromTemplate,
        playbook: pb?.name,
        playbookStamp: pb?.metadata?.marketSource?.baseline?.name,
        playbookLabelStamp: pb?.metadata?.marketSource?.label,
        menu: menu?.label,
        homeTitle: block?.overrides?.title,
      };
    },
    /** A person renames the items on the space. */
    async personRenames(names: {
      view?: string;
      kind?: string;
      playbook?: string;
      menu?: string;
    }) {
      if (names.view)
        await q(
          `update views set name = $3 where workspace_id = $1 and metadata->>'nameFromTemplate' = $2`,
          [workspaceId, en.view, names.view]
        );
      if (names.kind)
        await q(
          `update profiles set display_name = $3 where slug = $1 and owner_id = $2`,
          [kind, workspaceId, names.kind]
        );
      if (names.playbook)
        await q(`update playbooks set name = $2 where id = $1`, [
          playbookId,
          names.playbook,
        ]);
      if (names.menu) {
        const [space] = await q<{ settings: any }>(
          `select settings from workspaces where id = $1`,
          [workspaceId]
        );
        const settings = space!.settings;
        settings.layout.sidebarItems = settings.layout.sidebarItems.map(
          (i: any) => (i.kind === "view" ? { ...i, label: names.menu } : i)
        );
        await q(`update workspaces set settings = $2::jsonb where id = $1`, [
          workspaceId,
          JSON.stringify(settings),
        ]);
      }
    },
    get playbookId() {
      return playbookId;
    },
  };
}

describe("a labelled template on a French pod", () => {
  it("names the space, kind, view and playbook in French (control 1)", async () => {
    // Mutation: `labelOf` ignored in readTemplateNames (to = the template's
    // word) → every name stays English. Or `giveFirstInstallNames` not run
    // after layer 2 → the same.
    await podLanguage("fr");
    const s = scenario(1);
    await s.installBase();

    expect(await s.live()).toMatchObject({
      space: s.fr.space,
      kind: s.fr.kind,
      view: s.fr.view,
      playbook: s.fr.playbook,
    });
  });

  it("keeps the template's word in a view's and a playbook's stamp, the label beside it (E2)", async () => {
    // Mutation: writeStamp writes the label as the stamp (`templateName`
    // dropped) → `nameFromTemplate` holds "Chantiers en cours", the view is
    // no longer found by the template's word (boards: 0).
    await podLanguage("fr");
    const s = scenario(2);
    await s.installBase();

    expect(await s.live()).toMatchObject({
      boards: 1,
      viewLabelStamp: s.fr.view,
      playbookStamp: s.en.playbook,
      playbookLabelStamp: s.fr.playbook,
      // A space's and a kind's stamp holds the label, as an override's does.
      kindStamp: s.fr.kind,
    });
  });

  it("a base update still reaches the view that shows the label (control 2)", async () => {
    // Mutation: the label written as the view's stamp → reconcile's
    // `pickTemplateItemRow` misses the row and makes "Engagements" again
    // (boards: 2), and the playbook lookup finds nothing.
    await podLanguage("fr");
    const s = scenario(3);
    await s.installBase();
    const update = s.body({
      views: [
        {
          name: s.en.view,
          type: "table",
          scopeProfileSlug: s.kind,
          sortBy: "createdAt",
        },
      ],
    });

    const done = await s.installBase("v-2", update);

    expect(done.reconciled?.views.skipped).toContain(s.en.view);
    expect(done.reconciled?.views.added ?? []).not.toContain(s.en.view);
    expect(await s.live()).toMatchObject({ boards: 1, view: s.fr.view });
    // Nothing to offer back and forth: every item already shows its label.
    expect((await s.offered(s.base, update, [s.playbook])).names).toEqual([]);
    expect(
      (
        await findTemplatePlaybookRow({
          workspaceId: s.workspaceId,
          packageSlug: s.base,
          element: s.playbook,
        })
      )?.id
    ).toBe(s.playbookId);
  });

  it("the template's word joins the kind's synonyms (control 6, E10)", async () => {
    // Mutation: drop `addProfileSynonyms` from applyTemplateNames' kind
    // branch → search no longer finds the kind by "Job".
    await podLanguage("fr");
    const s = scenario(4);
    await s.installBase();

    expect((await s.live()).synonyms).toContain(s.en.kind);
  });

  it("the menu item's own label and the Home block's title take theirs (control 8, E22)", async () => {
    // Mutation: drop `follows` (or `layoutWithMenuLabel` / `titleHomeBlock`)
    // from applyTemplateNames → the menu says "My engagements" and the
    // block "Open engagements".
    await podLanguage("fr");
    const s = scenario(5);
    await s.installBase();

    expect(await s.live()).toMatchObject({
      menu: s.fr.menu,
      homeTitle: s.fr.home,
    });
  });
});

describe("what wins, per key", () => {
  it("a person's rename survives the base's update and an overlay's new version (control 3)", async () => {
    // Mutation: decideTemplateName compares the live name with the label
    // stamp even when the person changed it (or drops the stamp check) →
    // the update offers "Chantiers en cours" back over "Mes vues".
    await podLanguage("fr");
    const s = scenario(6);
    await s.installBase();
    const overlay = (version: string) => ({
      workspaceName: s.en.space,
      profiles: [{ slug: `extra6${version}`, displayName: `Extra ${version}` }],
      labels: { fr: { [`views.${s.en.view}`]: `Missions ${version}` } },
    });
    await s.compose("pack-6", "p-1", overlay("p1"));
    // The pack's word is the most specific: it names the base's view.
    expect((await s.live()).view).toBe("Missions p1");

    await s.personRenames({
      view: "Mes vues",
      kind: "Gig",
      playbook: "Mon process",
    });

    expect((await s.offered(s.base, s.body(), [s.playbook])).names).toEqual([]);
    await s.installBase("v-2");
    await s.compose("pack-6", "p-2", overlay("p2"));

    expect(await s.live()).toMatchObject({
      view: "Mes vues",
      kind: "Gig",
      playbook: "Mon process",
    });
  });

  it("a labels-only overlay fills only a key no layer labels, never over a pack's word (control 4)", async () => {
    // Mutation: resolveLabel weighs a labels-only layer like any other → the
    // view shows "Interventions" (the newest layer) over the pack's word.
    // Or `labelsHere` empty for an extension → the kind stays "Job".
    await podLanguage("fr");
    const s = scenario(7, { labelKind: false });
    await s.installBase();
    expect((await s.live()).kind).toBe(s.en.kind);
    await s.compose("pack-7", "p-1", {
      workspaceName: s.en.space,
      profiles: [{ slug: "extra7", displayName: "Extra 7" }],
      labels: { fr: { [`views.${s.en.view}`]: "Missions 7" } },
    });

    await s.compose("labels-7", "l-1", {
      workspaceName: s.en.space,
      labels: {
        fr: {
          [`views.${s.en.view}`]: "Interventions 7",
          [`profiles.${s.kind}`]: "Tâche 7",
        },
      },
    });

    expect(await s.live()).toMatchObject({
      view: "Missions 7",
      kind: "Tâche 7",
    });
    // The base's own update offers neither back.
    expect((await s.offered(s.base, s.body(), [s.playbook])).names).toEqual([]);
  });
});

describe("the pod's language", () => {
  it("switched back to English offers the template's words, writes none untaken (control 5)", async () => {
    // Mutation: `otherWords` leaves out the labels → "Chantiers en cours" is
    // no former name, the change is "unasked" and English never comes back.
    await podLanguage("fr");
    const s = scenario(8);
    await s.installBase();
    await podLanguage("en");

    const { names } = await s.offered(s.base, s.body(), [s.playbook]);
    expect(
      names.map((c) => [c.what, c.from, c.to, c.suggested]).sort()
    ).toEqual(
      [
        ["kind", s.fr.kind, s.en.kind, true],
        ["playbook", s.fr.playbook, s.en.playbook, true],
        ["space", s.fr.space, s.en.space, true],
        ["view", s.fr.view, s.en.view, true],
      ].sort()
    );
    // Offered is not written.
    expect(await s.live()).toMatchObject({
      space: s.fr.space,
      view: s.fr.view,
    });

    await s.takeSuggested(s.base, s.body(), [s.playbook]);

    expect(await s.live()).toMatchObject({
      space: s.en.space,
      kind: s.en.kind,
      view: s.en.view,
      playbook: s.en.playbook,
      menu: s.en.menu,
      homeTitle: s.en.home,
      boards: 1,
      viewLabelStamp: undefined,
      playbookLabelStamp: undefined,
    });
  });

  it("a menu label the person wrote stays through a language switch (control 8)", async () => {
    // Mutation: layoutWithMenuLabel without the `showsOneOf` check → "Ours"
    // becomes "My engagements".
    await podLanguage("fr");
    const s = scenario(9);
    await s.installBase();
    await s.personRenames({ menu: "Ours" });
    await podLanguage("en");

    await s.takeSuggested(s.base, s.body(), [s.playbook]);

    expect(await s.live()).toMatchObject({
      view: s.en.view,
      menu: "Ours",
      homeTitle: s.en.home,
    });
  });

  it("a pod that never chose a language shows the template's words (control 9)", async () => {
    // Mutation: labels applied whatever the language (the first language a
    // template labels) → the names come out French.
    await podLanguage(null);
    const s = scenario(10);
    await s.installBase();

    expect(await s.live()).toMatchObject({
      space: s.en.space,
      kind: s.en.kind,
      view: s.en.view,
      playbook: s.en.playbook,
      menu: s.en.menu,
      homeTitle: s.en.home,
    });
    expect(await q(`select 1 from pod_settings`)).toEqual([]);
  });
});

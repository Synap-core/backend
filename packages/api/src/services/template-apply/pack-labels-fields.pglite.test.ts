/**
 * A template's `labels:` (language packs, part 2): on a pod whose content
 * language a template labels, its fields, its states and its playbooks'
 * criteria are born in that language; one still holding what the template
 * last gave follows an update and a switch of language, a person's own stays.
 * A goal already started keeps its own text. Through the real doors on PGlite:
 * layer 1 by `applyLayerOne` (birth, then an update's re-sync), layer 2 by
 * `applyPackagePostWorkspace` (the playbook's create and its three-way merge),
 * then on a birth `giveFirstInstallNames` (as `applyTemplate` does: it
 * records the template's labels on the space); a pod start's pass by
 * `reconcileWorkspacePlaybooksToTemplate`.
 * Stubbed: the catalog read, the dependency lookup, the data-change ledger,
 * the job queue, the event delivery, the permission gate (a person's own
 * apply) and the activator pass.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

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
vi.mock("../../middleware/read-only-guard.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../middleware/audit-log.js", async () => {
  const { t } = await import("../../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("../playbooks/playbook-activators.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  convergePlaybookActivatorsSafely: async () => undefined,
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

import { readTemplateState, writeTemplateState } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { applyPackagePostWorkspace } from "../package-apply-post-workspace.js";
import { reconcileWorkspacePlaybooksToTemplate } from "../playbooks/reconcile-installed-playbooks.js";
import { applyLayerOne } from "./layer-one.js";
import { giveFirstInstallNames } from "./template-items.js";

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

const EN = {
  site: "Site address",
  notes: "Notes",
  contact: "Contact person",
  hold: "On hold",
  done: "Done",
  quote: "The quote is sent",
  paid: "The invoice is paid",
};
const FR = {
  site: "Adresse du chantier",
  notes: "Remarques",
  contact: "Personne à contacter",
  hold: "En pause",
  done: "Terminé",
  quote: "Le devis est envoyé",
  paid: "La facture est payée",
};

/** One base per test (a template is installed once per pod). */
function scenario(n: number, opts: { wait?: boolean } = {}) {
  const base = `site-work-${n}`;
  const kind = `site${n}`;
  const space = `Site work ${n}`;
  const field = (f: string) => `profiles.${kind}.properties.${f}`;
  const labels = {
    fr: {
      [field("site")]: FR.site,
      [field("notes")]: FR.notes,
      [field("contact")]: FR.contact,
      [`${field("stage")}.options.hold`]: FR.hold,
      [`${field("stage")}.options.done`]: FR.done,
      "playbooks.deliver.criteria.quote-sent": FR.quote,
      "playbooks.invoice.criteria.paid": FR.paid,
      // A state with no word of its own, labelled only in French.
      ...(opts.wait
        ? { [`${field("stage")}.options.wait`]: "En attente" }
        : {}),
    },
  };
  const definition: { labels?: unknown; [k: string]: unknown } = {
    workspaceName: space,
    profiles: [
      {
        slug: kind,
        displayName: `Site ${n}`,
        properties: [
          { slug: "site", label: EN.site, valueType: "string" },
          { slug: "notes", label: EN.notes, valueType: "string" },
          { slug: "contact", label: EN.contact, valueType: "string" },
          { slug: "stage", label: "Stage", valueType: "string" },
        ],
        lifecycle: {
          property: "stage",
          initialStatus: "open",
          options: [
            { key: "open", label: "Open", category: "open" },
            { key: "hold", label: EN.hold, category: "active" },
            { key: "done", label: EN.done, category: "done" },
            ...(opts.wait ? [{ key: "wait", category: "paused" }] : []),
          ],
        },
      },
    ],
    labels,
  };
  const playbooks = [
    {
      key: "deliver",
      name: `Deliver ${n}`,
      goalTemplate: "Deliver the site",
      criteria: [
        { key: "quote-sent", statement: EN.quote, check: { kind: "human" } },
      ],
    },
    {
      key: "invoice",
      name: `Invoice ${n}`,
      goalTemplate: "Get paid",
      criteria: [{ key: "paid", statement: EN.paid, check: { kind: "human" } }],
    },
  ];
  let workspaceId = "";
  const fieldRow = async (slug: string) => {
    const [row] = await q<{ id: string; ui_hints: any; constraints: any }>(
      `select pd.id, pd.ui_hints, pd.constraints from property_defs pd
         join profiles p on p.id = pd.profile_id
        where p.slug = $1 and p.owner_id = $2 and pd.slug = $3`,
      [kind, workspaceId, slug]
    );
    return row!;
  };
  const playbookRow = async (key: string) => {
    const [row] = await q<{ id: string; criteria: any; metadata: any }>(
      `select id, criteria, metadata from playbooks
        where workspace_id = $1 and metadata #>> '{marketSource,key}' = $2`,
      [workspaceId, key]
    );
    return row!;
  };
  return {
    base,
    get workspaceId() {
      return workspaceId;
    },
    /** Layer 1 (birth or an update's re-sync), then layer 2. */
    async apply(version: string) {
      const done = await applyLayerOne({
        definition: definition as never,
        userId: OWNER,
        proposalId: base,
        packageSlug: base,
        packageVersion: version,
        workspaceName: space,
        createdBy: "provisioning",
      });
      workspaceId = done.workspaceId;
      await writeTemplateState(
        h.db as never,
        workspaceId,
        { state: "active", version },
        { userId: OWNER }
      );
      const post = await applyPackagePostWorkspace({
        workspaceId,
        userId: OWNER,
        body: {
          _meta: { slug: base, version },
          labels: definition.labels,
          playbooks,
        } as never,
      });
      expect(
        (post.playbooks as Array<{ status?: string }>).map((p) => p.status),
        JSON.stringify(post.playbooks)
      ).not.toContain("error");
      if (done.outcome === "created")
        await giveFirstInstallNames({
          workspaceId,
          packageSlug: base,
          userId: OWNER,
          template: { ...definition, playbooks } as never,
        });
      return done;
    },
    /** The next version ships no labels at all. */
    dropLabels() {
      delete definition.labels;
    },
    /** The labels the space recorded for its own template. */
    async recordedLabels() {
      const [row] = await q<{ settings: unknown }>(
        `select settings from workspaces where id = $1`,
        [workspaceId]
      );
      return readTemplateState(row!.settings as never)?.labels;
    },
    /** The state field's stored option list, as JSON. */
    async optionsJson() {
      return JSON.stringify((await fieldRow("stage")).constraints?.enumOptions);
    },
    /** A pod start's pass over the template's playbooks, as declared. */
    async startUp() {
      return reconcileWorkspacePlaybooksToTemplate({
        workspaceId,
        userId: OWNER,
        templatePlaybooks: playbooks,
        packageSlug: base,
        packageVersion: "v-1",
        installedAt: new Date().toISOString(),
      });
    },
    /** What each field shows (`displayName`, else `label`). */
    async labels() {
      const out: Record<string, string> = {};
      for (const f of ["site", "notes", "contact"]) {
        const hints = (await fieldRow(f)).ui_hints ?? {};
        out[f] = hints.displayName || hints.label;
      }
      return out;
    },
    async options() {
      const { constraints } = await fieldRow("stage");
      return Object.fromEntries(
        (constraints?.enumOptions ?? []).map((o: any) => [o.key, o.label])
      ) as Record<string, string>;
    },
    async criterion(key: "deliver" | "invoice") {
      const row = await playbookRow(key);
      return {
        id: row.id,
        statement: row.criteria?.[0]?.statement as string,
        baseline: row.metadata?.marketSource?.baseline?.criteria?.[0]
          ?.statement as string | undefined,
        criteria: row.criteria,
      };
    },
    /** A person's own label: in the label itself, or as `displayName`. */
    async personLabels(set: {
      label?: [string, string];
      shown?: [string, string];
    }) {
      if (set.label) {
        const row = await fieldRow(set.label[0]);
        await q(`update property_defs set ui_hints = $2::jsonb where id = $1`, [
          row.id,
          JSON.stringify({ ...row.ui_hints, label: set.label[1] }),
        ]);
      }
      if (set.shown) {
        const row = await fieldRow(set.shown[0]);
        await q(`update property_defs set ui_hints = $2::jsonb where id = $1`, [
          row.id,
          JSON.stringify({ ...row.ui_hints, displayName: set.shown[1] }),
        ]);
      }
    },
    async personOptionLabel(option: string, label: string) {
      const row = await fieldRow("stage");
      const enumOptions = row.constraints.enumOptions.map((o: any) =>
        o.key === option ? { ...o, label } : o
      );
      await q(
        `update property_defs set constraints = $2::jsonb where id = $1`,
        [row.id, JSON.stringify({ ...row.constraints, enumOptions })]
      );
    },
    async ownerEditsCriterion(key: "deliver" | "invoice", statement: string) {
      const row = await playbookRow(key);
      await q(`update playbooks set criteria = $2::jsonb where id = $1`, [
        row.id,
        JSON.stringify([{ ...row.criteria[0], statement }]),
      ]);
    },
  };
}

describe("a labelled base on a French pod (control 1, rest)", () => {
  it("installs a field label, a state label and a criterion statement in French", async () => {
    // Mutations: drop `definitionInLanguage` from createWorkspaceFromDefinition
    // → the fields and the state are born "Site address" / "On hold"; drop
    // `playbookInLanguage` from the layer-2 playbook loop → the criterion is
    // "The quote is sent" and its baseline too.
    await podLanguage("fr");
    const s = scenario(1);
    await s.apply("v-1");

    expect(await s.labels()).toEqual({
      site: FR.site,
      notes: FR.notes,
      contact: FR.contact,
    });
    expect(await s.options()).toMatchObject({
      open: "Open",
      hold: FR.hold,
      done: FR.done,
    });
    // E4: the baseline holds the labelled text, so the merge reads it as the
    // template's.
    expect(await s.criterion("deliver")).toMatchObject({
      statement: FR.quote,
      baseline: FR.quote,
    });
  });
});

describe("what a person changed stays theirs", () => {
  it("a person's field and state labels survive an update and a switch back to English; untouched ones follow", async () => {
    // Mutations: `decideFieldLabel` without the `given` check → the v-2 update
    // turns the person's "Site address" back into "Adresse du chantier";
    // `fieldWords` left out of its words → the change is "unasked" and
    // "Personne à contacter" stays French in English; `definitionInLanguage`
    // off in the reconcile (on at birth) → the record holds "Done" while the
    // state shows "Terminé", which then reads as the person's and stays.
    await podLanguage("fr");
    const s = scenario(2);
    await s.apply("v-1");
    await s.personLabels({
      // One of the template's own words, chosen by the person.
      label: ["site", EN.site],
      shown: ["notes", "Mes remarques"],
    });
    await s.personOptionLabel("hold", "Bloqué");

    await s.apply("v-2");
    expect(await s.labels()).toEqual({
      site: EN.site,
      notes: "Mes remarques",
      contact: FR.contact,
    });
    expect(await s.options()).toMatchObject({ hold: "Bloqué", done: FR.done });

    await podLanguage("en");
    await s.apply("v-3");

    expect(await s.labels()).toEqual({
      site: EN.site,
      notes: "Mes remarques",
      contact: EN.contact,
    });
    expect(await s.options()).toMatchObject({ hold: "Bloqué", done: EN.done });
  });

  it("an owner's edit of a criterion statement stays theirs; an untouched one follows the switch", async () => {
    // Mutation: the created row labelled but its baseline stamped from the
    // template's own words (`stampPlaybookMarketSource` given the unlabelled
    // projection) → the untouched French "La facture est payée" reads as the
    // owner's edit and stays French. And the merge's owner rule itself: an
    // owner edit written over → "The quote is sent".
    await podLanguage("fr");
    const s = scenario(3);
    await s.apply("v-1");
    await s.ownerEditsCriterion("deliver", "Devis envoyé au client");

    await podLanguage("en");
    await s.apply("v-2");

    expect((await s.criterion("deliver")).statement).toBe(
      "Devis envoyé au client"
    );
    expect(await s.criterion("invoice")).toMatchObject({
      statement: EN.paid,
      baseline: EN.paid,
    });
  });
});

describe("a pod start", () => {
  it("finds a French space's criteria as the template gives them: nothing held", async () => {
    // Mutation: drop `playbookInLanguage` from `planInstalledPlaybook` → the
    // start-up pass weighs the English statements against the French
    // baseline and reports the playbooks "held" on every start.
    await podLanguage("fr");
    const s = scenario(5);
    await s.apply("v-1");

    const report = await s.startUp();

    expect(report.failed).toEqual([]);
    expect(report.results.map((r) => r.kind)).toEqual([
      "up-to-date",
      "up-to-date",
    ]);
  });
});

describe("a goal already started (control 7, E5)", () => {
  it("keeps its text when the pod switches language", async () => {
    // Mutation: a relabel pass that also rewrites the goals started from the
    // playbook (`project_tracks.criteria` by `definition_snapshot.playbookId`)
    // → the goal reads "The invoice is paid".
    await podLanguage("fr");
    const s = scenario(4);
    await s.apply("v-1");
    const invoice = await s.criterion("invoice");
    // What starting a goal from it does (`goalContentFromTemplate`): the
    // goal holds its own copy of the checks.
    const projectId = randomUUID();
    await q(
      `insert into projects (id, user_id, name, workspace_id) values ($1, $2, 'P', $3)`,
      [projectId, OWNER, s.workspaceId]
    );
    const trackId = randomUUID();
    await q(
      `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, criteria)
       values ($1, $2, $3, 'Get paid', $4::jsonb, $5::jsonb)`,
      [
        trackId,
        projectId,
        OWNER,
        JSON.stringify({ playbookId: invoice.id }),
        JSON.stringify(invoice.criteria),
      ]
    );

    await podLanguage("en");
    await s.apply("v-2");

    expect((await s.criterion("invoice")).statement).toBe(EN.paid);
    const [goal] = await q<{ criteria: any }>(
      `select criteria from project_tracks where id = $1`,
      [trackId]
    );
    expect(goal!.criteria[0].statement).toBe(FR.paid);
  });
});

describe("an English pod and a template that ships labels", () => {
  it("a state with no word of its own is left as it is: no label appears on an English pod", async () => {
    // Mutation: `wordHere` humanizes whenever any layer labels the key (the
    // record check removed) → "wait" gains the label "Wait" on this English
    // pod, a change its people never asked for.
    await podLanguage(null);
    const s = scenario(6, { wait: true });
    await s.apply("v-1");
    const before = await s.optionsJson();
    expect((await s.options()).wait).toBeUndefined();
    await s.apply("v-2");
    expect(await s.optionsJson()).toBe(before);
  });

  it("the same state, given its French label, goes back to its key's word on a switch to English", async () => {
    // Mutation: `wordHere` never humanizes (returns null with no own word) →
    // "En attente" stays on the English pod for good.
    await podLanguage("fr");
    const s = scenario(7, { wait: true });
    await s.apply("v-1");
    expect((await s.options()).wait).toBe("En attente");
    await podLanguage("en");
    await s.apply("v-2");
    expect((await s.options()).wait).toBe("Wait");
  });

  it("a version that ships no labels clears the ones the space recorded", async () => {
    // Mutation: `recordTemplateLabels` returns early on no labels → the
    // space keeps the older version's words, which an extension still reads.
    await podLanguage("fr");
    const s = scenario(8);
    await s.apply("v-1");
    expect(await s.recordedLabels()).toMatchObject({ fr: expect.any(Object) });
    s.dropLabels();
    await s.apply("v-2");
    expect(await s.recordedLabels()).toBeUndefined();
  });
});

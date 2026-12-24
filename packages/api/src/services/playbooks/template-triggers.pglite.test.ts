/**
 * What starts a template's playbook, and its rules, when a person changed the
 * automation behind them: a yes to the update keeps theirs and offers the
 * template's with an unticked box. The rows are real (PGlite).
 *
 * NOT covered: the write of the rule itself (`applyPlaybookActivators` has its
 * own suite), and layer 1 (its dry run is a stand-in that leaves nothing).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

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
      return { db, sql: undefined, getDb: async () => db };
    },
  };
  return state;
});
// The app's delete doors check the person's rights on the package's own
// connection.
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    reconcileWorkspaceFromDefinition: async () => ({
      items: { held: {}, added: {}, left: {}, views: [] },
    }),
  };
});

import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import {
  removeAutomations,
  removeRules,
} from "../../__tests__/remove-as-a-person.js";
import { hashFlowDefinition } from "../rules/index.js";
import { compileRuleSentence } from "../rules/compile.js";
import { templateRuleHash } from "../rules/template-rules.js";
import {
  applyItemChoices,
  itemChoices,
  readTemplateItems,
} from "../template-apply/template-items.js";
import {
  activatorRuleDecl,
  activatorSeedTemplate,
} from "./playbook-activators.js";
import {
  projectPlaybookDefinition,
  stampPlaybookMarketSource,
} from "./playbook-market-source.js";
import { planInstalledPlaybook } from "./template-triggers.js";

const WS = randomUUID();
const U = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const FLOW = { nodes: [{ id: "n" }], edges: [] };
const at = (cron: string, over: object = {}) => ({
  name: "Daily check",
  goalTemplate: "Check the day",
  activators: [{ on: "schedule", cron, mode: "propose", ...over }],
});
const V1 = at("0 9 * * *");
const V2 = { ...at("0 10 * * *"), description: "New words" };

/** The playbook as V1 installed it, its rule and the automation behind. */
async function installed() {
  const [id, rule, auto] = [randomUUID(), randomUUID(), randomUUID()];
  const projected = projectPlaybookDefinition(V1) as Record<string, unknown>;
  const decl = activatorRuleDecl({
    activator: V1.activators[0] as never,
    playbookId: id,
    playbookName: V1.name,
    profileSlug: null,
    statusProperty: null,
    subject: { profileKind: "kind", lifecycleProperty: null },
  }) as { key: string; intent: string; sentence: unknown };
  const compiled = compileRuleSentence(decl.sentence as never);
  if (!compiled.ok) throw new Error(compiled.failure.reason);
  await q(
    `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor, subject_profile, metadata, version)
     values ($1,$2,$3,$4,$5,'active','is-agent',$6::jsonb,$7::jsonb,1)`,
    [
      id,
      WS,
      U,
      V1.name,
      V1.goalTemplate,
      JSON.stringify(projected.subjectProfile),
      JSON.stringify({
        ...stampPlaybookMarketSource({}, projected, {
          packageSlug: "ops",
          packageVersion: "h-1",
          installedAt: "2026-12-01T00:00:00.000Z",
          name: V1.name,
        }),
        activatorRules: {
          template: activatorSeedTemplate(id),
          rules: { [decl.key]: { ruleId: rule } },
        },
      }),
    ]
  );
  await insertRule(rule, auto, {
    ...decl,
    template: activatorSeedTemplate(id),
  });
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status) values ($1,$2,$3,'a',$4,$5::jsonb,$6::jsonb,'active')`,
    [
      auto,
      WS,
      U,
      compiled.trigger.triggerType,
      JSON.stringify(compiled.trigger.triggerConfig),
      JSON.stringify(FLOW),
    ]
  );
  return { id, rule, auto };
}
async function insertRule(
  rule: string,
  auto: string,
  r: { key: string; intent: string; sentence: unknown; template: string }
) {
  await q(
    `insert into skills (id, user_id, workspace_id, name, category, metadata) values ($1,$2,$3,'r','rule',$4::jsonb)`,
    [
      rule,
      U,
      WS,
      JSON.stringify({
        rule: {
          v: 1,
          intent: r.intent,
          sentence: r.sentence,
          scope: { kind: "workspace", workspaceId: WS },
          seed: { template: r.template, key: r.key, hash: templateRuleHash(r) },
          behaviours: [
            { automationId: auto, flowHash: hashFlowDefinition(FLOW) },
          ],
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      }),
    ]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, state) values (gen_random_uuid(),'skill',$1,'automation',$2,'activates','active')`,
    [rule, auto]
  );
}
const plan = async (id: string, templateElement: unknown = V2) => {
  const { db, eq, playbooks } = await import("@synap/database");
  const [row] = await db.select().from(playbooks).where(eq(playbooks.id, id));
  return planInstalledPlaybook({
    row: row as unknown as Record<string, unknown>,
    templateElement,
    packageSlug: "ops",
    packageVersion: "h-2",
  });
};
const items = (body: { playbooks?: unknown[]; rules?: unknown[] }) =>
  readTemplateItems({
    workspaceId: WS,
    packageSlug: "ops",
    definition: {},
    playbooks: body.playbooks,
    capabilities: undefined,
    automations: undefined,
    rules: body.rules,
  });
const answer = async (
  body: { playbooks?: unknown[]; rules?: unknown[] },
  tick: boolean
) => {
  const read = await items(body);
  await applyItemChoices({
    userId: U,
    ids: tick ? itemChoices(read).map((c) => c.id) : [],
    spaces: [{ workspaceId: WS, packageSlug: "ops", items: read }],
  });
};

beforeAll(async () => {
  const schema = await import("@synap/database/schema");
  const seen = new Set<string>();
  for (const v of Object.values(schema)) {
    if (!is(v, PgTable)) continue;
    const { name } = getTableConfig(v);
    if (seen.has(name)) continue;
    seen.add(name);
    await h.client!.exec(pgliteTableDdl(v));
  }
}, 120_000);
beforeEach(async () => {
  await h.client!.exec(
    `delete from links; delete from automations; delete from skills; delete from playbooks; delete from workspace_members; delete from workspaces;`
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Ops',$2,'{}'::jsonb)`,
    [WS, U]
  );
  // The app deletes a rule for a person of the space.
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
    [WS, U]
  );
});

const LABEL = `What starts playbook "Daily check" becomes the template's`;
const PAUSED = `The template now starts playbook "Daily check" every day at 10:00 UTC. Yours is paused, and stays paused`;

describe("an update of what starts a playbook", () => {
  it("nobody touched it: it takes the template's, with no box", async () => {
    const { id } = await installed();
    const p = await plan(id);
    expect(p.applied.sort()).toEqual(["description", "subjectProfile"]);
    expect(p.asks).toBeUndefined();
    expect(itemChoices(await items({ playbooks: [V2] }))).toEqual([]);
  });

  it.each<[string, (rule: string) => Promise<unknown>, string]>([
    [
      "changed its hour",
      () =>
        q(
          `update automations set trigger_config = trigger_config || '{"expression":"0 18 * * *"}'::jsonb`
        ),
      LABEL,
    ],
    ["deleted its automation", () => removeAutomations(U, "delete"), LABEL],
    ["archived its automation", () => removeAutomations(U, "archive"), PAUSED],
    ["paused its automation", () => removeAutomations(U, "pause"), PAUSED],
    ["deleted its rule", (rule) => removeRules(U, [rule]), LABEL],
    [
      "paused its rule",
      () =>
        q(
          `update skills set metadata = jsonb_set(metadata, '{rule,draft}', 'true')`
        ),
      PAUSED,
    ],
  ])(
    "a person %s: theirs is kept, the rest arrives",
    async (_what, edit, label) => {
      const { id, rule } = await installed();
      await edit(rule);
      const p = await plan(id);
      expect(p.applied).toEqual(["description"]);
      expect(p.patch).not.toHaveProperty("subjectProfile");
      expect(p.ownerOwned).toEqual(["subjectProfile"]);

      const boxes = itemChoices(await items({ playbooks: [V2] }));
      expect(boxes).toEqual([
        expect.objectContaining({
          label,
          suggested: false,
          note: expect.stringMatching(
            label === PAUSED ? /does not start/ : /^You changed it/
          ),
        }),
      ]);
      await answer({ playbooks: [V2] }, false);
      expect((await plan(id)).applied).toEqual(["description"]);
      await answer({ playbooks: [V2] }, true);
      expect(await plan(id)).toMatchObject({
        applied: ["description", "subjectProfile"],
        takesTriggers: true,
      });
      // That yes was to these words: the next change is asked again.
      expect((await plan(id, at("0 11 * * *"))).asks).toBeDefined();
    }
  );

  it("a zone the pod's save kept is no edit: the new hour comes, in that zone", async () => {
    const { id } = await installed();
    await q(
      `update playbooks set subject_profile = jsonb_set(subject_profile, '{activators,0,timezone}', '"UTC"')`
    );
    const p = await plan(id);
    expect(p.applied.sort()).toEqual(["description", "subjectProfile"]);
    expect(p.ownerOwned).toEqual([]);
    expect(p.asks).toBeUndefined();
    expect(p.patch.subjectProfile).toMatchObject({
      activators: [{ cron: "0 10 * * *", timezone: "UTC" }],
    });
    // Paused by a person: asked, like any other.
    await q(
      `update skills set metadata = jsonb_set(metadata, '{rule,draft}', 'true')`
    );
    expect((await plan(id)).asks).toMatchObject({ label: PAUSED });
  });

  it("nor is a status field it kept", async () => {
    const { id } = await installed();
    const lead = (cron: string) => ({
      ...at(cron, { status: "outreach" }),
      subjectProfile: { profileSlug: "lead" },
    });
    const { subjectProfile } = projectPlaybookDefinition(
      lead("0 9 * * *")
    ) as Record<string, unknown>;
    await q(
      `update playbooks set subject_profile = $1::jsonb || '{"statusProperty":"leadStage"}'::jsonb,
         metadata = jsonb_set(metadata, '{marketSource,baseline,subjectProfile}', $1::jsonb)`,
      [JSON.stringify(subjectProfile)]
    );
    const p = await plan(id, lead("0 10 * * *"));
    expect(p.applied).toEqual(["subjectProfile"]);
    expect(p.patch.subjectProfile).toMatchObject({
      statusProperty: "leadStage",
    });
  });

  it("a person changed the hour in the playbook: asked, and only when the template's changed", async () => {
    const { id } = await installed();
    await q(
      `update playbooks set subject_profile = jsonb_set(subject_profile, '{activators,0,cron}', '"0 18 * * *"')`
    );
    const words = { ...V1, description: "New words" };
    expect((await plan(id, words)).asks).toBeUndefined();
    const p = await plan(id);
    expect(p.applied).toEqual(["description"]);
    expect(p.asks).toMatchObject({ label: LABEL });
    await answer({ playbooks: [V2] }, true);
    const yes = await plan(id);
    expect(yes.takesTriggers).toBe(true);
    expect(yes.patch.subjectProfile).toMatchObject({
      activators: [{ cron: "0 10 * * *" }],
    });
  });

  it("one the template declares born paused is not a person's pause", async () => {
    const { id } = await installed();
    await q(
      `update skills set metadata = jsonb_set(metadata, '{rule,draft}', 'true')`
    );
    await q(
      `update playbooks set subject_profile = jsonb_set(subject_profile, '{activators,0,startsPaused}', 'true'),
         metadata = jsonb_set(metadata, '{marketSource,baseline,subjectProfile,activators,0,startsPaused}', 'true')`
    );
    expect((await plan(id)).asks).toBeUndefined();
  });
});

describe("a rule whose automation a person changed", () => {
  it("is offered with a box, and a yes is kept on the record", async () => {
    const { rule, auto } = await installed();
    await q(`delete from skills`);
    const decl = { key: "k", intent: "Old words", sentence: { trigger: {} } };
    await insertRule(rule, auto, { ...decl, template: "ops" });
    await removeAutomations(U, "archive");
    const rules = [{ ...decl, intent: "New words" }];
    expect(itemChoices(await items({ rules }))).toEqual([
      expect.objectContaining({
        label: 'Rule "Old words" becomes "New words"',
        suggested: false,
      }),
    ]);
    await answer({ rules }, true);
    expect(itemChoices(await items({ rules }))).toEqual([]);
  });
});

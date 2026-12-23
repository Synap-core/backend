/**
 * A template's rules at a pod start (`applyTemplateRules`, `atStart`): it
 * writes nothing, and what the template added or changed waits. The accepted
 * update does both, and a rule its owner paused stays paused. The rows are real
 * (PGlite); the two governed doors are spied.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    WorkspaceRepository: class {
      async replaceSpaceBrief() {
        return true;
      }
    },
  };
});
const doors = vi.hoisted(() => ({
  create: vi.fn(async (_i: Record<string, unknown>) => ({
    status: "created",
    ruleId: "44444444-0000-4000-8000-000000000001",
  })),
  update: vi.fn(async (_i: Record<string, unknown>) => ({
    status: "updated",
  })),
}));
vi.mock("./create.js", () => ({ createRuleGoverned: doors.create }));
vi.mock("./update.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  updateRuleGoverned: doors.update,
}));

import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { removeAutomations } from "../../__tests__/remove-as-a-person.js";
import {
  applyTemplateRules,
  ruleRunsAsCompiled,
  templateRuleHash,
} from "./template-rules.js";
import { hashFlowDefinition, readRuleMetadata } from "./index.js";
import { compileRuleSentence } from "./compile.js";
import { activatorRuleDecl } from "../playbooks/playbook-activators.js";

const WS = "11111111-1111-4111-8111-111111111111";
const U = "22222222-2222-4222-8222-222222222222";
const RULE = "33333333-3333-4333-8333-333333333333";
const AUTO = "55555555-5555-4555-8555-555555555555";
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const FLOW = { nodes: [{ id: "n" }], edges: [] };
// A real WHEN / THEN: every day at 9, run a playbook. An activator names its
// zone; a template's own rule may not, and then the pod adds the owner's.
const ZONED = (
  activatorRuleDecl({
    activator: { on: "schedule", cron: "0 9 * * *", mode: "propose" },
    playbookId: "66666666-6666-4666-8666-666666666666",
    playbookName: "Daily check",
    profileSlug: "task",
    statusProperty: null,
    subject: { profileKind: "kind", lifecycleProperty: null },
  }) as { sentence: unknown }
).sentence as { trigger: Record<string, unknown> };
const { cronTimezone: _zone, ...NO_ZONE } = ZONED.trigger;
const SENTENCE = { ...ZONED, trigger: NO_ZONE };
const COMPILED = compileRuleSentence(SENTENCE as never);
if (!COMPILED.ok) throw new Error(COMPILED.failure.reason);
const TRIGGER = COMPILED.trigger;
const V1 = { key: "k", intent: "Old words", sentence: SENTENCE };
const V2 = { key: "k", intent: "New words", sentence: SENTENCE };

async function installed(over: Record<string, unknown> = {}) {
  await q(
    `insert into skills (id, user_id, workspace_id, name, category, metadata) values ($1,$2,$3,'r','rule',$4::jsonb)`,
    [
      RULE,
      U,
      WS,
      JSON.stringify({
        rule: {
          v: 1,
          intent: V1.intent,
          sentence: V1.sentence,
          scope: { kind: "workspace", workspaceId: WS },
          seed: { template: "crm", key: "k", hash: templateRuleHash(V1) },
          behaviours: [
            { automationId: AUTO, flowHash: hashFlowDefinition(FLOW) },
          ],
          createdAt: "2026-12-01T00:00:00.000Z",
          ...over,
        },
      }),
    ]
  );
  await q(
    `insert into automations (id, workspace_id, created_by, name, trigger_type, trigger_config, flow_definition, status) values ($1,$2,$3,'r',$4,$5::jsonb,$6::jsonb,'active')`,
    [
      AUTO,
      WS,
      U,
      TRIGGER.triggerType,
      JSON.stringify(TRIGGER.triggerConfig),
      JSON.stringify(FLOW),
    ]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type) values (gen_random_uuid(),'skill',$1,'automation',$2,'activates')`,
    [RULE, AUTO]
  );
}
const pass = async (atStart: boolean) =>
  (
    await applyTemplateRules({
      workspaceId: WS,
      userId: U,
      templateSlug: "crm",
      rules: [V2],
      ...(atStart ? { atStart } : {}),
    })
  )[0]!.status;

beforeAll(async () => {
  const schema = await import("@synap/database/schema");
  const seen = new Set<string>();
  for (const v of Object.values(schema)) {
    if (!is(v, PgTable)) continue;
    const name = getTableConfig(v).name;
    if (seen.has(name)) continue;
    seen.add(name);
    await h.client!.exec(pgliteTableDdl(v));
  }
}, 120_000);
beforeEach(async () => {
  await h.client!.exec(
    `delete from links; delete from automations; delete from skills; delete from workspaces;`
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'CRM',$2,'{}'::jsonb)`,
    [WS, U]
  );
  doors.create.mockClear();
  doors.update.mockClear();
});

describe("a template's rules at a pod start", () => {
  it("a rule the template added waits; the accepted update creates it", async () => {
    expect(await pass(true)).toBe("held");
    expect(doors.create).not.toHaveBeenCalled();
    expect(await pass(false)).toBe("created");
  });

  it.each([
    [
      "changed its hour",
      () =>
        q(
          `update automations set trigger_config = trigger_config || '{"expression":"0 18 * * *"}'::jsonb`
        ),
    ],
    ["deleted its automation", () => removeAutomations(U, "delete")],
    ["archived its automation", () => removeAutomations(U, "archive")],
    ["paused its automation", () => removeAutomations(U, "pause")],
  ])(
    "one whose person %s: a yes keeps theirs until they take these words",
    async (_what, edit) => {
      await installed();
      await edit();
      // Theirs for good: it does not hold the update back either.
      expect(await pass(true)).toBe("kept");
      expect(await pass(false)).toBe("kept");
      expect(doors.update).not.toHaveBeenCalled();
      await q(
        `update workspaces set settings = settings || jsonb_build_object('templateGiven', jsonb_build_object('crm', jsonb_build_object('given', jsonb_build_object('rule:k', $1::text), 'unsure', '[]'::jsonb)))`,
        [templateRuleHash(V2)]
      );
      expect(await pass(false)).toBe("updated");
    }
  );

  it("an untouched rule the template reworded waits; the accepted update rewrites it", async () => {
    await installed();
    const [before] = (await q(`select settings from workspaces`)).rows;
    expect(await pass(true)).toBe("held");
    expect(doors.update).not.toHaveBeenCalled();
    expect((await q(`select settings from workspaces`)).rows).toEqual([before]);
    expect(await pass(false)).toBe("updated");
  });

  it("one its owner paused takes the new words on a yes, and stays paused", async () => {
    await installed({ draft: true });
    expect(await pass(true)).toBe("held");
    expect(await pass(false)).toBe("updated");
    expect(doors.update.mock.calls[0]![0]).toMatchObject({
      intent: V2.intent,
      draft: true,
    });
  });
});

/** What the activators' own pass still asks at a start (`playbook-activators.ts`). */
describe("does a rule's automation run as it was compiled?", () => {
  const asCompiled = async () => {
    const { rows } = (await q(`select metadata from skills where id = $1`, [
      RULE,
    ])) as unknown as { rows: Array<{ metadata: Record<string, unknown> }> };
    return ruleRunsAsCompiled(RULE, readRuleMetadata(rows[0]!.metadata)!);
  };

  it("yes as installed, with the zone the pod added and a daily cap", async () => {
    await installed();
    expect(await asCompiled()).toBe(true);
    await q(
      `update automations set trigger_config = trigger_config || '{"timezone":"Asia/Kolkata","maxRunsPerDay":3}'::jsonb`
    );
    expect(await asCompiled()).toBe(true);
  });

  it.each([
    ["deleted", () => removeAutomations(U, "delete")],
    ["archived", () => removeAutomations(U, "archive")],
    ["paused", () => removeAutomations(U, "pause")],
    [
      "a changed flow",
      () =>
        q(
          `update automations set flow_definition = '{"nodes":[],"edges":[]}'::jsonb`
        ),
    ],
    [
      "a changed schedule",
      () =>
        q(
          `update automations set trigger_config = trigger_config || '{"expression":"0 18 * * *"}'::jsonb`
        ),
    ],
  ])("no once a person changed it: %s", async (_what, change) => {
    await installed();
    await change();
    expect(await asCompiled()).toBe(false);
  });

  it("no when they changed a zone the rule itself names", async () => {
    await installed({ sentence: ZONED });
    await q(
      `update automations set trigger_config = trigger_config || '{"timezone":"Asia/Kolkata"}'::jsonb`
    );
    expect(await asCompiled()).toBe(false);
  });
});

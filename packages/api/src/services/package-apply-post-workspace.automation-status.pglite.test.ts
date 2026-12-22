/**
 * A template re-apply (update or re-install) never changes the status of an
 * automation the space already has: a person's pause, a `draft` or `error`
 * waiting for them, an `archived` row. It did (`status: a.status`, which the
 * wire schema defaults to "active"), so a template update switched a paused
 * automation back on. The template's status is only where a NEW row is born.
 * The space update's preview says the same thing.
 *
 * Real: `applyPackagePostWorkspace`, the automations router's `create` /
 * `update` doors, `findTemplateAutomationRow`, `previewSpaceTemplateUpdate`
 * (catalog resolution stubbed to the filed body), the whole schema on PGlite.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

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
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("./capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));

import { allSchemaTables, pgliteSchemaDdl } from "../__tests__/pglite-ddl.js";
import { applyPackagePostWorkspace } from "./package-apply-post-workspace.js";
import { previewSpaceTemplateUpdate } from "./package-updates/space-update-preview.js";

const PERSON = randomUUID();
const WS = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeEach(async () => {
  await h.client!.exec(`drop schema public cascade; create schema public;`);
  await h.client!.exec(pgliteSchemaDdl(allSchemaTables()));
  await h.client!.exec(
    `create unique index "idx_playbook_automations_unique" on "playbook_automations" ("playbook_id", "automation_id");`
  );
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    PERSON,
    `${PERSON}@x.test`,
  ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'w',$2,'{}'::jsonb)`,
    [WS, PERSON]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, PERSON]
  );
});

/** A template's automation; `status` as the wire schema hands it over. */
function automation(
  version: 1 | 2,
  status?: "draft" | "active" | "paused"
): Record<string, unknown> {
  return {
    key: "pack.digest",
    name: version === 1 ? "Digest" : "Weekly digest",
    triggerType: "event" as const,
    triggerConfig: {
      eventPattern:
        version === 1
          ? "entities.create.completed"
          : "entities.update.completed",
    },
    flowDefinition: {
      nodes: [
        {
          id: `log-${version}`,
          type: "delay",
          position: { x: 0, y: 0 },
          data: { duration: `${version}m` },
        },
      ],
      edges: [],
    },
    ...(status ? { status } : {}),
  };
}

const apply = (definition: Record<string, unknown>) =>
  applyPackagePostWorkspace({
    workspaceId: WS,
    userId: PERSON,
    body: { automations: [definition] } as never,
  });

async function row() {
  const { rows } = await q<{
    id: string;
    name: string;
    status: string;
    trigger_config: { eventPattern: string };
    flow_definition: { nodes: Array<{ id: string }> };
  }>(
    `select id, name, status, trigger_config, flow_definition from automations`
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

describe("a template re-apply keeps an existing automation's status", () => {
  it.each(["paused", "draft", "error", "archived"])(
    "a %s row stays %s whether the template omits status or says active",
    async (held) => {
      for (const declared of [undefined, "active" as const]) {
        await q(`delete from automations`);
        await apply(automation(1));
        await q(`update automations set status = $1`, [held]);

        const bag = await apply(automation(2, declared));

        expect(bag.automations).toMatchObject([{ status: "updated" }]);
        const after = await row();
        expect(after.status).toBe(held);
        expect(after.name).toBe("Weekly digest");
        expect(after.trigger_config.eventPattern).toBe(
          "entities.update.completed"
        );
        expect(after.flow_definition.nodes.map((n) => n.id)).toEqual(["log-2"]);
      }
    }
  );

  it("an active row is not paused by a template that now ships paused", async () => {
    await apply(automation(1));
    await apply(automation(2, "paused"));
    expect((await row()).status).toBe("active");
  });

  it("a new automation is born with the template's status", async () => {
    await apply(automation(1, "draft"));
    expect((await row()).status).toBe("draft");
  });

  it("the space update preview announces no status change", async () => {
    await apply(automation(1));
    await q(`update automations set status = 'paused'`);

    const preview = await previewSpaceTemplateUpdate({
      userId: PERSON,
      workspaceId: WS,
      slug: "acme/pack",
      installedVersion: "1.0.0",
      targetVersion: "2.0.0",
      body: { automations: [automation(2, "active")] },
    });

    expect(preview).toMatchObject({
      automationsReplaced: [
        {
          name: "Digest",
          status: "paused",
          differs: ["trigger settings", "flow"],
        },
      ],
    });
    expect(JSON.stringify(preview)).not.toContain("templateStatus");
  });
});

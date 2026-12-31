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

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init() {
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
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

// The database package reads its own `client-pg` (the permission check, the
// reconcile the preview runs), which a mock of the package's `db` export does
// not reach.
vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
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
import {
  AUTOMATION_DOORS,
  removeAutomations,
} from "../__tests__/remove-as-a-person.js";
import { applyPackagePostWorkspace } from "./package-apply-post-workspace.js";
import {
  applyItemChoices,
  itemsWaiting,
  readTemplateItems,
  schedulesLeftOn,
} from "./template-apply/template-items.js";
import {
  AS_INSTALLED_KEY,
  automationFingerprint,
} from "./automations/server-metadata.js";
import { previewSpaceTemplateUpdate } from "./package-updates/space-update-preview.js";
import { spaceUpdatePreviewRows } from "./package-updates/space-update-preview-rows.js";
import {
  failedItemLines,
  leftOutLines,
  postWorkspaceLayersConverged,
} from "./capabilities/install-layers.js";
import { RUNS_THEIRS } from "./automations/template-automation-row.js";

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
        version === 1 ? "entity.create.completed" : "entity.update.completed",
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

/** Applies and checks the outcome: a failed write shows its own message. */
async function apply(
  definition: Record<string, unknown>,
  outcome: "created" | "updated"
) {
  const bag = await applyPackagePostWorkspace({
    workspaceId: WS,
    userId: PERSON,
    body: { automations: [definition] } as never,
  });
  expect(bag.automations, JSON.stringify(bag.automations)).toMatchObject([
    { status: outcome },
  ]);
}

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
    "a %s row keeps its status whether the template omits it or says active",
    async (held) => {
      for (const declared of [undefined, "active" as const]) {
        await q(`delete from automations`);
        await apply(automation(1), "created");
        await q(`update automations set status = $1`, [held]);

        await apply(automation(2, declared), "updated");

        const after = await row();
        expect(after.status).toBe(held);
        expect(after.name).toBe("Weekly digest");
        expect(after.trigger_config.eventPattern).toBe(
          "entity.update.completed"
        );
        expect(after.flow_definition.nodes.map((n) => n.id)).toEqual(["log-2"]);
      }
    }
  );

  it("an active row is not paused by a template that now ships paused", async () => {
    await apply(automation(1), "created");
    await q(`update automations set status = 'active'`);
    await apply(automation(2, "paused"), "updated");
    expect((await row()).status).toBe("active");
  });

  it("a new automation is born with the template's status", async () => {
    await apply(automation(1, "draft"), "created");
    expect((await row()).status).toBe("draft");
  });

  it("the row carries the fingerprint of what the package wrote: a person's edit no longer matches it, a pause still does", async () => {
    const install = (definition: Record<string, unknown>) =>
      applyPackagePostWorkspace({
        workspaceId: WS,
        userId: PERSON,
        body: {
          automations: [definition],
          _meta: { slug: "acme/pack" },
        } as never,
      });
    const untouched = async () => {
      const { rows } = await q<{
        name: string;
        description: string | null;
        trigger_type: string;
        trigger_config: unknown;
        flow_definition: unknown;
        metadata: Record<string, unknown>;
      }>(`select * from automations`);
      const r = rows[0]!;
      expect(r.metadata[AS_INSTALLED_KEY]).toBeTruthy();
      return (
        r.metadata[AS_INSTALLED_KEY] ===
        automationFingerprint({
          name: r.name,
          description: r.description,
          triggerType: r.trigger_type,
          triggerConfig: r.trigger_config,
          flowDefinition: r.flow_definition,
        })
      );
    };
    await install(automation(1));
    expect(await untouched()).toBe(true);
    await q(`update automations set status = 'paused'`);
    expect(await untouched()).toBe(true);
    await q(
      `update automations set trigger_config = '{"eventPattern":"mine"}'::jsonb`
    );
    expect(await untouched()).toBe(false);
  });

  describe("an update keeps what a person did to an automation", () => {
    const install = (version: 1 | 2) =>
      applyPackagePostWorkspace({
        workspaceId: WS,
        userId: PERSON,
        body: {
          automations: [automation(version)],
          _meta: { slug: "acme/pack" },
        } as never,
      });
    const names = async () =>
      (
        await q<{ name: string }>(
          `select name from automations where status <> 'archived'`
        )
      ).rows.map((r) => r.name);
    const EDIT = `update automations set trigger_config = '{"eventPattern":"mine"}'::jsonb`;
    const choices = (automations = [automation(2)]) =>
      readTemplateItems({
        workspaceId: WS,
        packageSlug: "acme/pack",
        definition: {},
        playbooks: [],
        capabilities: undefined,
        automations: automations as never,
        rules: undefined,
      });
    const answer = async (tick: boolean) => {
      const items = await choices();
      const ids = tick ? items.left.map((l) => l.id) : [];
      await applyItemChoices({
        userId: PERSON,
        ids,
        spaces: [{ workspaceId: WS, packageSlug: "acme/pack", items }],
      });
      return items.left.map((l) => l.why);
    };

    it("untouched: the update reaches it", async () => {
      await install(1);
      await install(2);
      expect(await names()).toEqual(["Weekly digest"]);
    });

    it("edited: kept, and replaced only when ticked", async () => {
      await install(1);
      await q(EDIT);
      await install(2);
      expect((await row()).trigger_config.eventPattern).toBe("mine");
      expect(await answer(false)).toEqual(["edited"]);
      await install(2);
      expect((await row()).trigger_config.eventPattern).toBe("mine");
      await answer(true);
      await install(2);
      expect((await row()).name).toBe("Weekly digest");
      expect((await row()).trigger_config.eventPattern).toBe(
        "entity.update.completed"
      );
    });

    it("written before the pod kept what it wrote: kept, and asked about", async () => {
      await install(1);
      await q(`update automations set metadata = metadata - 'asInstalled'`);
      await install(2);
      expect(await names()).toEqual(["Digest"]);
      expect(await answer(false)).toEqual(["maybe-edited"]);
    });

    it.each(AUTOMATION_DOORS)(
      "taken away (%s): it stays away, with no question",
      async (door) => {
        await install(1);
        await removeAutomations(PERSON, door);
        await install(2);
        expect(await names()).toEqual([]);
        expect((await choices()).left).toEqual([]);
        await answer(true);
        await install(2);
        expect(await names()).toEqual([]);
      }
    );

    it("archived on a space older than the record: the row says it, so no question", async () => {
      await install(1);
      await removeAutomations(PERSON, "archive");
      await q(
        `update workspaces set settings = '{"templateGiven":{"acme/pack":{"given":{},"unsure":[]}}}'::jsonb`
      );
      expect((await choices()).left).toEqual([]);
      await install(2);
      expect(await names()).toEqual([]);
    });

    it("a person's own of the same name is left alone, with no box", async () => {
      await q(
        `insert into automations (id, workspace_id, name, trigger_type, trigger_config, flow_definition, status, metadata, created_by)
         values ($1,$2,'Weekly digest','event','{"eventPattern":"mine"}','{"nodes":[],"edges":[]}','active','{}',$3)`,
        [randomUUID(), WS, PERSON]
      );
      await install(2);
      const mine = await row();
      expect(mine.trigger_config.eventPattern).toBe("mine");
      expect((await choices()).left).toEqual([]);
      const { rows } = await q<{ metadata: unknown }>(
        `select metadata from automations`
      );
      expect(rows[0]!.metadata).toEqual({});
    });

    it.each([
      // Written, and stopped before the pod recorded what it wrote.
      [
        "after it was written",
        async () => {
          const [before] = (
            await q<{ mark: string }>(
              `select metadata->>'asInstalled' as mark from automations`
            )
          ).rows;
          await install(2);
          await q(
            `update automations set metadata = jsonb_set(metadata, '{asInstalled}', to_jsonb($1::text))`,
            [before!.mark]
          );
        },
      ],
      // Ticked, and stopped before the template's own apply ran.
      [
        "after its box was ticked",
        async () => {
          await q(
            `update automations set trigger_config = '{"eventPattern":"first edit"}'::jsonb`
          );
          expect(await answer(true)).toEqual(["edited"]);
        },
      ],
    ])(
      "an update stopped %s: what the person changes before the second yes stays",
      async (_when, stop) => {
        await install(1);
        await stop();
        await q(EDIT);
        await install(2);
        expect((await row()).trigger_config.eventPattern).toBe("mine");
        expect((await choices()).left.map((l) => l.why)).toEqual(["edited"]);
      }
    );

    it.each(AUTOMATION_DOORS)(
      "an apply that stops half way: one taken away (%s) before the second yes stays away",
      async (door) => {
        // The pod stops once the automations are written, before it records
        // that all of them are.
        await h.client!.exec(
          `create function trial_stop() returns trigger language plpgsql as $$ begin raise exception 'the pod stopped here'; end $$;
           create trigger trial_stop before update on workspaces for each row
             when ((new.settings #> '{templateGiven,acme/pack,given}') ? 'automations:') execute function trial_stop()`
        );
        await expect(install(1)).rejects.toThrow();
        expect(await names()).toEqual(["Digest"]);
        await removeAutomations(PERSON, door);
        await h.client!.exec(`drop trigger trial_stop on workspaces`);
        await install(1);
        expect(await names()).toEqual([]);
      }
    );

    it("one missing on a space older than the record is asked about", async () => {
      await q(
        `update workspaces set settings = '{"templateGiven":{"acme/pack":{"given":{},"unsure":[]}}}'::jsonb`
      );
      await install(2);
      expect(await names()).toEqual([]);
      expect(await answer(false)).toEqual(["unsure"]);
      // A no is an answer: it is not asked again.
      expect((await choices()).left).toEqual([]);
    });
  });

  describe("an automation that runs a playbook of the same template", () => {
    const runs = (playbookName: string) => ({
      ...automation(1),
      flowDefinition: {
        nodes: [
          {
            id: "run",
            type: "playbook_run",
            position: { x: 0, y: 0 },
            data: { playbookName },
          },
        ],
        edges: [],
      },
    });
    const install = (playbookName: string) =>
      applyPackagePostWorkspace({
        workspaceId: WS,
        userId: PERSON,
        body: {
          playbooks: [{ name: "Produce", goalTemplate: "Produce it" }],
          automations: [runs(playbookName)],
          _meta: { slug: "acme/pack" },
        } as never,
      });

    it("is created with it, on the first install", async () => {
      const bag = await install("Produce");
      expect(bag.playbooks).toMatchObject([{ status: "created" }]);
      expect(bag.automations, JSON.stringify(bag.automations)).toMatchObject([
        { status: "created" },
      ]);
      expect(failedItemLines(bag)).toEqual([]);
    });

    it("is left out when that playbook is the person's own, and the page says why", async () => {
      await q(
        `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, executor, metadata, version)
         values ($1,$2,$3,'Produce','My own way','active','is-agent','{}'::jsonb,1)`,
        [randomUUID(), WS, PERSON]
      );
      const say = async (body: Record<string, unknown>) =>
        spaceUpdatePreviewRows(
          await previewSpaceTemplateUpdate({
            userId: PERSON,
            workspaceId: WS,
            slug: "acme/pack",
            installedVersion: null,
            targetVersion: "2.0.0",
            body,
          })
        )!.find((r) => r.path === "updatePreview.automationsRunTheirs")?.after;
      const declared = {
        playbooks: [{ name: "Produce", goalTemplate: "Produce it" }],
        automations: [runs("Produce")],
      };
      expect(await say(declared)).toEqual(["Digest"]);
      // The same for one the template names and does not declare.
      expect(await say({ automations: declared.automations })).toEqual([
        "Digest",
      ]);

      // At the first install, and at every update after it.
      for (const pass of ["install", "update"]) {
        const bag = await install("Produce");
        expect(bag.automations, pass).toEqual([
          { name: "Digest", status: "kept", message: RUNS_THEIRS },
        ]);
        expect((await q(`select id from automations`)).rows, pass).toEqual([]);
        // Nothing waits for it: the update can finish.
        expect(postWorkspaceLayersConverged(bag), pass).toBe(true);
      }

      // Told by what the row records, not by its name.
      await q(
        `update playbooks set metadata = '{"marketSource":{"packageSlug":"acme/pack","packageVersion":"1","installedAt":"x","baseline":{"name":"Produce"}}}'::jsonb`
      );
      expect((await install("Produce")).automations).toMatchObject([
        { status: "created" },
      ]);
    });

    it.each(AUTOMATION_DOORS)(
      "a button on an automation the person took away (%s) is left out and named, and the rest arrives",
      async (door) => {
        const send = () =>
          applyPackagePostWorkspace({
            workspaceId: WS,
            userId: PERSON,
            body: {
              automations: [automation(1)],
              actionPlacements: [
                {
                  profileSlug: "deal",
                  surface: "entity-detail",
                  kind: "automation",
                  ref: "Digest",
                  label: "Send it",
                },
              ],
              skills: ["system/none/none"],
              _meta: { slug: "acme/pack" },
            } as never,
          });
        expect((await send()).buttons).toBeUndefined();
        await removeAutomations(PERSON, door);
        const bag = await send();
        expect(bag.buttons).toEqual([
          {
            name: "Send it",
            status: "kept",
            message:
              door === "archive"
                ? "its automation is archived"
                : "its automation was deleted",
          },
        ]);
        expect(leftOutLines(bag)).toEqual([
          expect.stringMatching(/^Button "Send it" left out: its automation/),
        ]);
        // What comes after the buttons still ran.
        expect(bag).toHaveProperty("skills");
      }
    );

    it("one that cannot be created is named in the result, with why", async () => {
      const bag = await install("Nowhere");
      expect(failedItemLines(bag)).toEqual([
        expect.stringMatching(/^automations:Digest: .*Nowhere/s),
      ]);
      expect((await q(`select id from automations`)).rows).toEqual([]);
    });
  });

  describe("a schedule the template moved into its playbook", () => {
    const old = {
      name: "Every morning",
      status: "active" as const,
      triggerType: "cron" as const,
      triggerConfig: { expression: "0 8 * * *" },
      flowDefinition: {
        nodes: [
          {
            id: "run",
            type: "playbook_run",
            position: { x: 0, y: 0 },
            data: { playbookName: "Brief" },
          },
        ],
        edges: [],
      },
    };
    const V1 = {
      playbooks: [
        {
          name: "Brief",
          goalTemplate: "Brief the day",
          // A draft's schedule does not run.
          status: "active" as const,
        },
      ],
      automations: [old],
      _meta: { slug: "acme/pack" },
    };
    const V2 = {
      playbooks: [
        {
          ...V1.playbooks[0]!,
          activators: [{ on: "schedule", cron: "0 8 * * *", mode: "propose" }],
        },
      ],
      _meta: V1._meta,
    };
    const install = (body: object) =>
      applyPackagePostWorkspace({
        workspaceId: WS,
        userId: PERSON,
        // The apply writes the ids it finds into the body it is given.
        body: structuredClone(body) as never,
      });
    const status = async () =>
      (
        await q<{ status: string }>(
          `select status from automations where name = 'Every morning'`
        )
      ).rows[0]!.status;
    const read = () =>
      readTemplateItems({
        workspaceId: WS,
        packageSlug: "acme/pack",
        definition: {},
        playbooks: V2.playbooks,
        capabilities: undefined,
        automations: undefined,
        rules: undefined,
      });
    const LINE =
      'Automation "Every morning" is switched off: playbook "Brief" now starts on its own schedule';

    beforeEach(async () => {
      await h.client!.exec(
        `create unique index if not exists idx_links_unique_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
      );
      const bag = await install(V1);
      expect(bag.automations, JSON.stringify(bag)).toMatchObject([
        { status: "created" },
      ]);
      expect(await status()).toBe("active");
    });

    it("nobody changed the old one: the page says it stops, and only one runs", async () => {
      const preview = await previewSpaceTemplateUpdate({
        userId: PERSON,
        workspaceId: WS,
        slug: "acme/pack",
        installedVersion: null,
        targetVersion: "2.0.0",
        body: V2,
      });
      expect(preview.unread).toBeUndefined();
      expect(preview.changes!.alsoChanged).toEqual([LINE]);
      expect((await read()).left).toEqual([]);

      const bag = await install(V2);
      expect(bag.movedSchedules, JSON.stringify(bag)).toEqual([
        { name: LINE, status: "updated" },
      ]);
      expect(await status()).toBe("paused");
      // A person who turns it back on keeps it.
      await q(
        `update automations set status = 'active' where name = 'Every morning'`
      );
      await install(V2);
      expect(await status()).toBe("active");
    });

    it("one a person changed is asked about, and stops only on their yes", async () => {
      await q(
        `update automations set trigger_config = '{"expression":"0 18 * * *"}'::jsonb where name = 'Every morning'`
      );
      await install(V2);
      expect(await status()).toBe("active");
      const items = await read();
      expect(items.left.map((l) => [l.why, l.label])).toEqual([
        ["edited", LINE],
      ]);
      // Accepted with no answer: it is listed. Left unticked: it is said.
      expect(itemsWaiting(items)).toEqual([`Waits for your choice: ${LINE}`]);
      expect(schedulesLeftOn(items, new Set())).toEqual([
        expect.stringMatching(/"Every morning".*both run/),
      ]);
      expect(
        schedulesLeftOn(items, new Set(items.left.map((l) => l.id)))
      ).toEqual([]);
      await applyItemChoices({
        userId: PERSON,
        ids: items.left.map((l) => l.id),
        spaces: [{ workspaceId: WS, packageSlug: "acme/pack", items }],
      });
      await install(V2);
      expect(await status()).toBe("paused");
    });

    it("the old one goes on while the playbook does not start by itself", async () => {
      await install({ ...V1, automations: undefined });
      expect(await status()).toBe("active");
    });
  });

  it("the space update preview announces no status change", async () => {
    await applyPackagePostWorkspace({
      workspaceId: WS,
      userId: PERSON,
      body: {
        automations: [automation(1)],
        _meta: { slug: "acme/pack" },
      } as never,
    });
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
      changes: {
        automationsReplaced: [
          {
            name: "Digest",
            status: "paused",
            differs: ["trigger settings", "flow"],
          },
        ],
      },
    });
    expect(JSON.stringify(preview)).not.toContain("templateStatus");
  });
});

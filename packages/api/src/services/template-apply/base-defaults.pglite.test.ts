/**
 * Synap's defaults on a space that exists (founder, 23 Dec 2026: "ask me
 * first"), through the REAL reconcile, standing, plan and apply on PGlite.
 * Replaced: what the built-in `base` template says.
 *
 * Rows rule out: a start that changes a space; a default a person removed
 * coming back; an automation a person edited overwritten; an update offered
 * where it would change nothing; an accept that reaches a space which is
 * current, runs on defaults that moved, or is made by an agent.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    base: {} as Record<string, unknown>,
    /** The space whose writes fail. */
    failOn: null as string | null,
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  type Opts = { workspaceId: string; dryRun?: boolean };
  const real = actual.reconcileWorkspaceFromDefinition as (
    o: Opts
  ) => Promise<unknown>;
  return {
    ...actual,
    db,
    getDb: async () => db,
    reconcileWorkspaceFromDefinition: async (o: Opts) => {
      if (!o.dryRun && o.workspaceId === h.failOn)
        throw new Error("connection reset");
      return real(o);
    },
  };
});
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) =>
    slug === "base"
      ? { source: "bundle", dependencies: [], workspaceDefinition: h.base }
      : null,
}));

import { db } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  AUTOMATION_DOORS,
  removeAutomations,
} from "../../__tests__/remove-as-a-person.js";
import type { Context } from "../../types/context.js";
import type { ResolvedWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import { applyPackageUpdate } from "../package-updates/apply.js";
import { getPackageUpdatePlan } from "../package-updates/plan.js";
import { listInstalledPackages } from "../package-updates/standing.js";
import {
  latestBaseDefaultsVersion,
  noteBaseDefaultsAtStart,
  reconcileBaseDefaults,
} from "./base-defaults.js";

const OWNER = randomUUID();
const WS = randomUUID();
const OTHER = randomUUID();

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

const flow = (label: string) => ({
  nodes: [
    {
      id: "trigger",
      type: "trigger",
      position: { x: 0, y: 0 },
      data: { triggerType: "manual", label, config: {} },
    },
  ],
  edges: [],
});
const automation = (name: string, label: string) => ({
  name,
  description: label,
  triggerType: "manual",
  triggerConfig: {},
  flowDefinition: flow(label),
});
const command = (title: string) => ({ title, promptTemplate: `do ${title}` });
const relation = (slug: string) => ({ slug, displayName: `Rel ${slug}` });

const V1 = {
  flowAutomations: [automation("Generate report", "first")],
  commands: [command("Summarize"), command("Plan")],
  relationDefs: [relation("blocks")],
};
/** The report automation changed; one of each is new. */
const V2 = {
  flowAutomations: [
    automation("Generate report", "second"),
    automation("Weekly tidy", "tidy"),
  ],
  commands: [...V1.commands, command("Translate")],
  relationDefs: [...V1.relationDefs, relation("mentions")],
};

async function space(id: string, owner = OWNER) {
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
    [id, `Space ${id.slice(0, 4)}`, owner]
  );
}
const start = (id: string) =>
  noteBaseDefaultsAtStart({
    workspaceId: id,
    userId: OWNER,
    base: {
      workspaceDefinition: h.base,
    } as unknown as ResolvedWorkspaceTemplate,
  });
const line = async () =>
  (await listInstalledPackages()).find((p) => p.slug === "base")!;
/** Everything the defaults write on a space. */
const content = async (id: string) => ({
  automations: (
    await q<{ name: string; description: string }>(
      `select name, description from automations where workspace_id = $1 and status <> 'archived' order by name`,
      [id]
    )
  ).map((a) => `${a.name}: ${a.description}`),
  commands: (
    await q<{ title: string }>(
      `select title from intelligence_commands where workspace_id = $1 order by title`,
      [id]
    )
  ).map((c) => c.title),
  relations: (
    await q<{ slug: string }>(
      `select slug from relation_defs where workspace_id = $1 order by slug`,
      [id]
    )
  ).map((r) => r.slug),
});
const person = (): Context =>
  ({ db, authenticated: true, userId: OWNER }) as unknown as Context;
const accept = async (ctx = person()) =>
  applyPackageUpdate(ctx, {
    slug: "base",
    expectedVersion: (await line()).latestVersion!,
    choices: {},
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from automations; delete from intelligence_commands; delete from relation_defs; delete from workspaces;`
  );
  h.base = V1;
  h.failOn = null;
  await space(WS);
  await reconcileBaseDefaults({ workspaceId: WS, userId: OWNER });
});

describe("Synap's defaults", () => {
  it("a space is born with them, and up to date", async () => {
    expect(await content(WS)).toEqual({
      automations: ["Generate report: first"],
      commands: ["Plan", "Summarize"],
      relations: ["blocks"],
    });
    expect(await line()).toMatchObject({ hasUpdate: false, workspaceIds: [] });
  });

  it("a start changes nothing on the space: the new ones wait, and are listed", async () => {
    const before = await content(WS);
    h.base = V2;
    expect(await start(WS)).toBe("waiting");
    expect(await content(WS)).toEqual(before);
    expect(await line()).toMatchObject({
      name: "Synap's defaults",
      hasUpdate: true,
      workspaceIds: [WS],
    });
    const changes = (await getPackageUpdatePlan("base")).spaces![0]!.changes;
    expect(
      Object.fromEntries(changes.map((c) => [c.path.split(".")[1], c.after]))
    ).toEqual({
      linksAdded: ["Rel mentions"],
      automationsAdded: ["Weekly tidy"],
      commandsAdded: ["Translate"],
      automationsUpdated: ["Generate report"],
      records: "None changed: no existing record is edited or deleted",
    });
  });

  it("accepting brings them, on the spaces that are behind only", async () => {
    h.base = V2;
    await space(OTHER);
    await reconcileBaseDefaults({ workspaceId: OTHER, userId: OWNER });
    await q(`delete from intelligence_commands where workspace_id = $1`, [
      OTHER,
    ]);
    expect((await line()).workspaceIds).toEqual([WS]);
    await accept();
    expect(await content(WS)).toEqual({
      automations: ["Generate report: second", "Weekly tidy: tidy"],
      commands: ["Plan", "Summarize", "Translate"],
      relations: ["blocks", "mentions"],
    });
    expect((await content(OTHER)).commands).toEqual([]);
    expect(await line()).toMatchObject({ hasUpdate: false });
  });

  it("what a person removed or edited stays so, at a start and at an accept", async () => {
    await q(`delete from intelligence_commands where title = 'Plan'`);
    await q(`delete from relation_defs where slug = 'blocks'`);
    await q(`update automations set description = 'mine'`);
    h.base = V2;
    await start(WS);
    await accept();
    expect(await content(WS)).toEqual({
      automations: ["Generate report: mine", "Weekly tidy: tidy"],
      commands: ["Summarize", "Translate"],
      relations: ["mentions"],
    });
  });

  it.each(AUTOMATION_DOORS)(
    "a report automation the person took away (%s) does not come back",
    async (door) => {
      await removeAutomations(OWNER, door);
      h.base = V2;
      await start(WS);
      await accept();
      expect((await content(WS)).automations).toEqual(["Weekly tidy: tidy"]);
    }
  );

  it("a new version that changes nothing on the space asks nothing", async () => {
    await q(`update automations set description = 'mine'`);
    h.base = {
      ...V1,
      flowAutomations: [automation("Generate report", "second")],
    };
    expect(await start(WS)).toBe("current");
    expect(await line()).toMatchObject({ hasUpdate: false });
  });

  it("an older space, never recorded: current when it holds them all, else asked, and a removed automation stays removed", async () => {
    await q(`update workspaces set settings = '{}'::jsonb`);
    await removeAutomations(OWNER, "delete");
    expect(await start(WS)).toBe("current");

    await q(`update workspaces set settings = '{}'::jsonb`);
    h.base = { ...V1, commands: V2.commands };
    expect(await start(WS)).toBe("waiting");
    await accept();
    expect(await content(WS)).toMatchObject({
      automations: [],
      commands: ["Plan", "Summarize", "Translate"],
    });
  });

  it("on a space never recorded, only the report automation counts as removed: any other missing one is asked about", async () => {
    await q(`update workspaces set settings = '{}'::jsonb`);
    await removeAutomations(OWNER, "delete");
    h.base = V2;
    expect(await start(WS)).toBe("waiting");
    const [here] = (await getPackageUpdatePlan("base")).spaces!;
    expect(
      here!.changes.find((c) => c.path === "updatePreview.automationsAdded")
        ?.after
    ).toEqual(["Weekly tidy"]);
  });

  describe("a pod admin accepts for a space that is not theirs", () => {
    const THEM = randomUUID();
    const admin = { userId: OWNER };
    beforeEach(async () => {
      await space(OTHER, THEM);
      await reconcileBaseDefaults({ workspaceId: OTHER, userId: THEM });
      h.base = V2;
    });

    it("what it creates there belongs to that space's owner", async () => {
      await accept();
      const owners = async (table: string, column: string) =>
        (
          await q<{ o: string }>(
            `select distinct ${column} as o from ${table} where workspace_id = $1`,
            [OTHER]
          )
        ).map((r) => r.o);
      expect(await owners("automations", "created_by")).toEqual([THEM]);
      expect(await owners("intelligence_commands", "created_by")).toEqual([
        THEM,
      ]);
    });

    it("the page tells them neither its name nor what is in it", async () => {
      const spaces = (await getPackageUpdatePlan("base", admin)).spaces!;
      expect(spaces).toHaveLength(2);
      expect(spaces.find((s) => s.workspaceId === WS)!.name).toBe(
        `Space ${WS.slice(0, 4)}`
      );
      const theirs = JSON.stringify(
        spaces.find((s) => s.workspaceId === OTHER)
      );
      expect(theirs).toContain("A space you are not in");
      for (const told of [
        `Space ${OTHER.slice(0, 4)}`,
        "Generate report",
        "Weekly tidy",
        "Translate",
      ])
        expect(theirs).not.toContain(told);
    });

    it("one space that fails does not stop the next, and applying again finishes it", async () => {
      const [first, second] = (await line()).workspaceIds;
      h.failOn = first!;
      const done = await accept();
      expect(done).toMatchObject({ warning: expect.stringMatching(/^1 of 2/) });
      expect((await content(second!)).commands).toContain("Translate");
      expect((await line()).workspaceIds).toEqual([first]);

      h.failOn = null;
      await accept();
      expect((await content(first!)).commands).toContain("Translate");
      expect(await line()).toMatchObject({ hasUpdate: false });
    });
  });

  it("after a rollback, the older defaults are offered to no space, one born in between included", async () => {
    h.base = V2;
    await start(WS);
    await space(OTHER);
    await reconcileBaseDefaults({ workspaceId: OTHER, userId: OWNER });
    h.base = V1;
    expect(await line()).toMatchObject({ hasUpdate: false, workspaceIds: [] });
    // Forward again: the space that never took them is asked again.
    h.base = V2;
    expect(await line()).toMatchObject({ hasUpdate: true, workspaceIds: [WS] });
  });

  it("the order of things and how a flow is drawn ask nobody", async () => {
    const two = {
      ...V2,
      flowAutomations: V2.flowAutomations.map((a) => ({
        ...a,
        flowDefinition: {
          nodes: [
            ...a.flowDefinition.nodes,
            { id: "b", type: "delay", data: {} },
          ],
          edges: [],
        },
      })),
    };
    const version = () => latestBaseDefaultsVersion();
    h.base = two;
    const before = await version();
    h.base = {
      flowAutomations: [...two.flowAutomations].reverse().map((a) => ({
        ...a,
        flowDefinition: {
          edges: [],
          nodes: [...a.flowDefinition.nodes]
            .reverse()
            .map((n) => ({ ...n, position: { x: 9, y: 9 } })),
        },
      })),
      commands: [...two.commands].reverse(),
      relationDefs: [...two.relationDefs].reverse(),
    };
    expect(await version()).toBe(before);
    h.base = { ...two, commands: [command("Other")] };
    expect(await version()).not.toBe(before);
  });

  it("an accept made on defaults that moved since is refused and writes nothing", async () => {
    h.base = V2;
    const seen = (await line()).latestVersion!;
    h.base = { ...V2, commands: [...V2.commands, command("Later")] };
    const before = await content(WS);
    await expect(
      applyPackageUpdate(person(), {
        slug: "base",
        expectedVersion: seen,
        choices: {},
      })
    ).rejects.toThrow(/Review it again/);
    expect(await content(WS)).toEqual(before);
  });

  it("an agent cannot accept them", async () => {
    h.base = V2;
    const before = await content(WS);
    await expect(
      accept({ ...person(), agentUserId: randomUUID() } as unknown as Context)
    ).rejects.toThrow(/Only a person/);
    expect(await content(WS)).toEqual(before);
  });
});

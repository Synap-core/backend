/**
 * ONE rule for "this installed package has an update", every kind, on
 * PGlite: the founder's pod of 2 Nov 2026, where `synap market update` said
 * "brand-library: content changed h-ee6503 → h-336546" while pod admin's
 * Updates said nothing, because the list read only views, skills and
 * automations.
 *
 * Pinned, through the real `listPackageUpdates` / `getPackageUpdatePlan` /
 * `applyPackageUpdate` over real tables (workspaces, capabilities,
 * cp_catalog_cache):
 *  - a space whose template stamp is behind the catalog is an update, kind
 *    `workspace`, applied as a whole (`comparedBy: package`); so is an overlay
 *    pack on it, and a capability container whose content hash moved;
 *  - an up-to-date one is `hasUpdate: false` in `installed`, not an update;
 *  - a space with no recorded version is offered its update, with why; a
 *    capability without one is "can't check", never "up to date";
 *  - a space's changes to existing records make it `consent`, and the apply
 *    runs only the agreed ones, then the ONE template apply per space;
 *  - a moved catalog answers CONFLICT, for a person and an agent;
 *  - ONE rule for an agent key (founder, 2026-11-02: "the CLI should be able
 *    to do everything"): its space update is filed per space through
 *    `proposeTemplateApply` (an overlay onto its base space), its capability
 *    update as a `capability/capability.update` proposal whose approval runs
 *    the person's apply as the approver; a space update that changes existing
 *    records is NEEDS_PERSON, never filed.
 *
 * Stubbed: the template apply door (`installTemplateFromCatalog`), the
 * catalog body (`resolveCatalogTemplateBody`), the template-apply filing door
 * (`admitTemplateApply` / `proposeTemplateApply`), the pending-proposal
 * insert, the capability reconcile, the conversion engine's pending/run (they
 * need a real Postgres), and the template resolver.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  pending: [] as Array<Record<string, unknown>>,
  installCalls: [] as Array<{ slug: string; workspaceId?: string }>,
  ranOps: [] as string[][],
  reconciled: [] as string[][],
  filed: [] as Array<Record<string, unknown>>,
  pendingProposals: [] as Array<Record<string, unknown>>,
  /** The catalog's template: layer 1, and layer 2's playbooks. */
  template: {} as Record<string, unknown>,
  playbooks: undefined as undefined | Array<Record<string, unknown>>,
  /** True, or the one space whose apply throws. */
  installFails: false as boolean | string,
  podAdmin: false,
  /** The catalog's definition of a capability; null = the real read. */
  capability: null as null | Record<string, unknown>,
  /** The apply lands its version, as the real one does. */
  lands: false,
  locks: new Map<string, Promise<unknown>>(),
  /** What the repositories announced on the event bus. */
  announced: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  // The repositories hold the database package's own event store, bound to a
  // real connection: without this a rename is announced to another database,
  // or fails where there is none.
  const { EventRepository } =
    actual as unknown as typeof import("@synap/database");
  vi.spyOn(EventRepository.prototype, "append").mockImplementation(
    async (event) => {
      h.announced.push(event.type);
      return event as never;
    }
  );
  return {
    ...actual,
    db,
    getDb: async () => db,
    // The real reader is bound to the database package's own connection.
    getCatalogSyncStamps: async () => ({}),
    // What the re-sync leaves for a person has its own suite.
    reconcileWorkspaceFromDefinition: async () => ({
      items: { held: {}, added: {}, left: {} },
    }),
    // One at a time per key, as the real lock.
    withAdvisoryLock: async (k1: string, k2: string, fn: () => unknown) => {
      const key = `${k1}:${k2}`;
      const run = (h.locks.get(key) ?? Promise.resolve()).then(fn, fn);
      h.locks.set(
        key,
        run.then(
          () => undefined,
          () => undefined
        )
      );
      return run;
    },
    pendingTemplateDataChanges: async () => h.pending,
    runConsentedDataChanges: async (_sql: unknown, keys: string[]) => {
      h.ranOps.push([...keys]);
      return {
        dryRun: false,
        destructiveTail: false,
        hadError: false,
        results: [],
      };
    },
  };
});
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async (slug: string) => ({
    source: "cache",
    version: undefined,
    dependencies: [],
    workspaceDefinition: h.template,
    packageDefinition: {
      _meta: { slug },
      profiles: [{ slug: "brand" }],
      ...(h.playbooks ? { playbooks: h.playbooks } : {}),
    },
  }),
}));
vi.mock("../capabilities/marketplace-install.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../capabilities/marketplace-install.js")
    >();
  return {
    ...actual,
    resolveCatalogDefinition: async (
      ...args: Parameters<typeof actual.resolveCatalogDefinition>
    ) => h.capability ?? actual.resolveCatalogDefinition(...args),
  };
});
// Who the pod's admins are has its own suite: a choice asks it.
vi.mock("../../utils/workspace-role.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../utils/workspace-role.js")>();
  return {
    ...actual,
    isPodAdmin: async (userId: string) =>
      h.podAdmin || actual.isPodAdmin(userId),
  };
});
// Synap's defaults have their own suite (`base-defaults.pglite.test.ts`): here
// every space is current with them.
vi.mock("../template-apply/base-defaults.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  latestBaseDefaultsVersion: async () => "h-base",
}));
vi.mock("../../routers/workspaces.js", () => ({
  installTemplateFromCatalog: async (
    _ctx: unknown,
    input: { slug: string; workspaceId?: string }
  ) => {
    if (h.installFails === true || h.installFails === input.workspaceId)
      throw new Error("the template could not be applied");
    h.installCalls.push(input);
    if (h.lands)
      await h.client!.query(
        `update workspaces set settings = jsonb_set(settings, '{template,version}', '"h-336546"') where id = $1`,
        [input.workspaceId]
      );
    return { warning: null };
  },
  // The catalog's body, as the server resolves it (never the caller's).
  resolveCatalogTemplateBody: async (_userId: string, slug: string) => ({
    pkg: {},
    body: { _meta: { slug }, profiles: [{ slug: "brand" }] },
    version: undefined,
  }),
}));
// An overlay pack is filed onto its base space; a space's own template not.
vi.mock("../../routers/workspaces/template-door.js", () => ({
  installTarget: async (workspaceId: string, slug: string) =>
    slug === "business-model" ? workspaceId : undefined,
}));
// What approving changes on the space (its own suite): a stand-in that
// records which versions the filing door handed it.
vi.mock("./space-update-preview.js", () => ({
  previewSpaceTemplateUpdate: async (input: {
    installedVersion: string | null;
    targetVersion: string;
  }) => ({
    installedVersion: input.installedVersion,
    targetVersion: input.targetVersion,
    unread: "stubbed",
  }),
}));
// The facts are owed for real, in the renames' own transaction; delivering
// them is the outbox's (its own suite).
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async (owed: unknown[]) => owed.length,
}));
vi.mock("../template-apply/propose.js", () => ({
  admitTemplateApply: async () => ({ ok: true }),
  proposeTemplateApply: async (input: Record<string, unknown>) => {
    h.filed.push(input);
    return { kind: "proposed", proposalId: `space-proposal-${h.filed.length}` };
  },
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async (input: Record<string, unknown>) => {
    h.pendingProposals.push(input);
    return { id: "cap-proposal-1" };
  },
}));
vi.mock("../capabilities/reconcile-capabilities-to-templates.js", () => ({
  reconcileCapabilitiesToTemplates: async (opts: {
    containerIds: string[];
  }) => {
    h.reconciled.push([...opts.containerIds]);
    return {
      checked: opts.containerIds.length,
      dryRun: false,
      applied: [],
      skipped: [],
      updatesAvailable: [],
      conflicts: [],
    };
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db } from "@synap/database";
import { listWorkspaceTemplates } from "@synap-core/workspace-templates";
import type { Context } from "../../types/context.js";
import { getCatalogChoice, takeCatalogVersion } from "./catalog-choice.js";
import { getPackageUpdatePlan, listPackageUpdates } from "./plan.js";
import { listInstalledPackages } from "./standing.js";
import { nameSpaceTemplate } from "./space-template-choice.js";
import {
  applyItemChoices,
  itemChoices,
  itemsWaiting,
  readTemplateItems,
} from "../template-apply/template-items.js";
import { buildProposalChanges } from "../../routers/proposals/changes.js";
import { applyPackageUpdate as applySent } from "./apply.js";
import { refusalReasonOf } from "./refusals.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerPackageUpdateExecutors } from "../../routers/proposals/executors/package-update.js";

const CP = "https://cp.example.test";
process.env.CONTROL_PLANE_URL = CP; // the official catalog's source key

const OWNER = randomUUID();
const WS_BRAND = randomUUID();
const WS_OPS = randomUUID();
const WS_CRM = randomUUID();
const CAP_GMAIL = randomUUID();
const CAP_CAL = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

async function seedWorkspace(
  id: string,
  name: string,
  template: Record<string, unknown>
) {
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,$4::jsonb)`,
    [
      id,
      name,
      OWNER,
      JSON.stringify({ template, baseDefaults: { version: "h-base" } }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), id, OWNER]
  );
}

async function seedCache(
  kind: "template" | "capability",
  slug: string,
  version: string,
  contentHash: string | null = null
) {
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, content_hash)
     values ($1,$2,$3,$4,$5,$6)`,
    [CP, kind, slug, `${slug} (catalog)`, version, contentHash]
  );
}

async function seedCapability(id: string, templateKey: string, hash: string) {
  await q(
    `insert into capabilities (id, name, template_key, metadata) values ($1,$2,$3,$4::jsonb)`,
    [
      id,
      templateKey,
      templateKey,
      JSON.stringify({ templateKey, contentHash: hash }),
    ]
  );
}

const person = (): Context =>
  ({ db, authenticated: true, userId: OWNER }) as unknown as Context;
/** As their page sends it: with a list of ticks goes what it showed. */
const applyPackageUpdate: typeof applySent = async (ctx, input) => {
  if (!input.acceptItems || input.shownItems) return applySent(ctx, input);
  const plan = await getPackageUpdatePlan(input.slug, {
    userId: ctx.userId as string,
  });
  return applySent(ctx, {
    ...input,
    shownItems: [plan, ...(plan.spaces ?? [])].flatMap((p) =>
      (p.choices ?? []).map((c) => c.id)
    ),
  });
};
const agent = (): Context =>
  ({ ...person(), agentUserId: randomUUID() }) as unknown as Context;

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from workspace_members; delete from workspaces; delete from capabilities; delete from cp_catalog_cache; delete from proposals;`
  );
  h.pending = [];
  h.installCalls = [];
  h.ranOps = [];
  h.reconciled = [];
  h.filed = [];
  h.pendingProposals = [];
  h.template = {};
  h.playbooks = undefined;
  h.installFails = false;
  h.podAdmin = false;
  h.capability = null;
  h.lands = false;
  const at = "2026-10-20T00:00:00.000Z";
  // brand-library: stamped behind the catalog, with an overlay pack behind too.
  await seedWorkspace(WS_BRAND, "Brand Library", {
    slug: "brand-library",
    version: "h-ee6503",
    state: "active",
    at,
    packs: [{ slug: "business-model", version: "h-p1" }],
  });
  // operations: current.
  await seedWorkspace(WS_OPS, "Operations", {
    slug: "operations",
    version: "h-same",
    state: "active",
    at,
  });
  // crm: attached, never stamped.
  await seedWorkspace(WS_CRM, "CRM", {
    slug: "crm",
    version: null,
    state: "active",
    at,
  });
  await seedCache("template", "brand-library", "h-336546");
  await seedCache("template", "business-model", "h-p2");
  await seedCache("template", "operations", "h-same");
  await seedCache("template", "crm", "h-crm");
  // gmail: the catalog's content hash moved; calendar: the same.
  await seedCapability(CAP_GMAIL, "gmail", "a".repeat(64));
  await seedCapability(CAP_CAL, "calendar", "c".repeat(64));
  await seedCache("capability", "gmail", `h-${"b".repeat(12)}`, "b".repeat(64));
  await seedCache(
    "capability",
    "calendar",
    `h-${"c".repeat(12)}`,
    "c".repeat(64)
  );
});

describe("one rule, every installed kind", () => {
  it("lists the space, its overlay and the capability whose catalog moved", async () => {
    const list = await listPackageUpdates();
    const bySlug = Object.fromEntries(list.updates.map((u) => [u.slug, u]));
    expect(bySlug["brand-library"]).toMatchObject({
      kind: "workspace",
      comparedBy: "package",
      name: "Brand Library",
      installedVersion: "h-ee6503",
      latestVersion: "h-336546",
      needs: "review",
      dataChanges: 0,
      reviewUrl: "/open/update/brand-library",
    });
    expect(bySlug["business-model"]).toMatchObject({
      kind: "workspace",
      comparedBy: "package",
      installedVersion: "h-p1",
      latestVersion: "h-p2",
    });
    expect(bySlug["gmail"]).toMatchObject({
      kind: "capability",
      comparedBy: "package",
      installedVersion: `h-${"a".repeat(12)}`,
      latestVersion: `h-${"b".repeat(12)}`,
    });
    expect(Object.keys(bySlug).sort()).toEqual([
      "brand-library",
      "business-model",
      "crm",
      "gmail",
    ]);
  });

  it("carries every package's verdict: up to date is false, a space with no version is offered, a capability without one is not compared", async () => {
    await seedCapability(randomUUID(), "maps", "");
    await seedCache("capability", "maps", `h-${"d".repeat(12)}`);
    const { installed, unreadable } = await listPackageUpdates();
    const verdict = Object.fromEntries(
      installed.map((s) => [`${s.kind}:${s.slug}`, s.hasUpdate])
    );
    expect(verdict).toEqual({
      "capability:calendar": false,
      "capability:gmail": true,
      "capability:maps": null,
      "workspace:base": false,
      "workspace:brand-library": true,
      "workspace:business-model": true,
      "workspace:crm": true,
      "workspace:operations": false,
    });
    expect(unreadable).toEqual([
      expect.objectContaining({
        slug: "maps",
        kind: "capability",
        reason: expect.stringContaining("version stamp"),
      }),
    ]);
  });

  it("a space with no version: offered with why, applied, and offered no more once it is recorded", async () => {
    const crm = async () =>
      (await listInstalledPackages()).find((p) => p.slug === "crm");
    expect(await crm()).toMatchObject({
      hasUpdate: true,
      installedVersion: null,
      reason: expect.stringContaining("never recorded"),
    });
    await applyPackageUpdate(person(), {
      slug: "crm",
      expectedVersion: "h-crm",
      choices: {},
    });
    expect(h.installCalls).toEqual([
      expect.objectContaining({ slug: "crm", workspaceId: WS_CRM }),
    ]);
    // What the apply's finisher records (its own suite).
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,version}', '"h-crm"') where id = $1`,
      [WS_CRM]
    );
    expect(await crm()).toMatchObject({ hasUpdate: false });
  });

  it("an extension with no version is offered too", async () => {
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,packs}', '[{"slug":"business-model","version":null}]') where id = $1`,
      [WS_BRAND]
    );
    expect(
      (await listInstalledPackages()).find((p) => p.slug === "business-model")
    ).toMatchObject({ hasUpdate: true, workspaceIds: [WS_BRAND] });
  });

  describe("a space known only by its old subtype", () => {
    const legacy = async (subtype: string) => {
      await h.client!.exec(`delete from workspaces;`);
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1,'Old one',$2,$3::jsonb)`,
        [WS_OPS, OWNER, JSON.stringify({ workspaceSubtype: subtype })]
      );
      await seedCache("template", subtype, "h-1");
      return (await listInstalledPackages()).filter(
        // Synap's defaults have their own row on every space.
        (p) => p.kind === "workspace" && p.slug !== "base"
      );
    };

    it("is offered its update when one template makes that subtype", async () => {
      expect(await legacy("content-os")).toMatchObject([
        { slug: "content-os", hasUpdate: true, workspaceIds: [WS_OPS] },
      ]);
    });

    it("is offered nothing, with why, when several do", async () => {
      expect(await legacy("crm")).toMatchObject([
        {
          slug: "crm",
          hasUpdate: null,
          reason: expect.stringContaining("More than one template"),
          workspaceIds: [],
        },
      ]);
    });

    it("no real template is offered to a space of a subtype it shares", async () => {
      const bySubtype = new Map<string, string[]>();
      for (const t of listWorkspaceTemplates()) {
        const s = t.workspace.subtype;
        if (s) bySubtype.set(s, [...(bySubtype.get(s) ?? []), t.meta.slug]);
      }
      const shared = [...bySubtype].filter(([, slugs]) => slugs.length > 1);
      expect(shared.map(([s]) => s)).toContain("crm");
      for (const [subtype] of shared)
        expect(await legacy(subtype), subtype).toMatchObject([
          { hasUpdate: null, workspaceIds: [] },
        ]);
    });

    it("a subtype a start saved as the template is still a guess; an install's is not", async () => {
      const saved = async (extra: object, key: string | null) => {
        await legacy("crm");
        await q(
          `update workspaces set package_slug = 'crm', provisioning_proposal_id = $2, settings = $1::jsonb`,
          [
            JSON.stringify({
              workspaceSubtype: "crm",
              template: {
                slug: "crm",
                version: "h-0",
                state: "active",
              },
              ...extra,
            }),
            key,
          ]
        );
        return (await listInstalledPackages()).filter(
          (p) => p.kind === "workspace" && p.slug !== "base"
        );
      };
      for (const [extra, key] of [
        [{}, null],
        // Made by the extension, in the days it made spaces of its own.
        [{}, "networking"],
        [{ templateId: "business-developer" }, null],
      ] as const)
        expect(await saved(extra, key)).toMatchObject([
          { hasUpdate: null, workspaceIds: [] },
        ]);
      for (const [extra, key] of [
        [{}, "crm"],
        [{ templateId: "crm" }, null],
      ] as const)
        expect(await saved(extra, key)).toMatchObject([
          { hasUpdate: true, workspaceIds: [WS_OPS] },
        ]);
    });

    it("a person says which template it has: nothing is applied, and its update is offered from then on", async () => {
      await legacy("crm");
      const readable = () => true;
      const list = () => listPackageUpdates({ userId: OWNER });
      const [space] = (await list()).spacesToName!;
      expect(space).toMatchObject({ workspaceId: WS_OPS, name: "Old one" });
      const slugs = space!.templates.map((t) => t.slug);
      expect(slugs).toContain("crm");
      expect(slugs.length).toBeGreaterThan(1);

      const pick = (slug: string, sees: () => boolean = readable) =>
        nameSpaceTemplate({
          userId: OWNER,
          workspaceId: WS_OPS,
          slug,
          readable: sees,
        });
      // Not one of them, or a space the person is not in: nothing is written.
      await expect(pick("operations")).rejects.toThrow(/no longer waits/);
      await expect(pick("crm", () => false)).rejects.toThrow(/No such space/);
      expect((await list()).spacesToName).toHaveLength(1);

      await pick("crm");
      const after = await list();
      expect(after.spacesToName).toBeUndefined();
      expect(after.updates).toContainEqual(
        expect.objectContaining({ slug: "crm", kind: "workspace" })
      );
      expect(h.installCalls).toEqual([]);
    });

    it("one the person is not in is not named to them", async () => {
      await legacy("crm");
      await q(`update workspaces set owner_id = $2 where id = $1`, [
        WS_OPS,
        randomUUID(),
      ]);
      await q(`delete from workspace_members where workspace_id = $1`, [
        WS_OPS,
      ]);
      const list = await listPackageUpdates({ userId: OWNER });
      expect(list.spacesToName).toBeUndefined();
      expect(JSON.stringify(list)).not.toContain("Old one");
    });

    it("is offered nothing when a second space looks the same", async () => {
      await legacy("content-os");
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1,'Its double',$2,'{"workspaceSubtype":"content-os"}')`,
        [WS_CRM, OWNER]
      );
      expect(
        (await listInstalledPackages()).find((p) => p.slug === "content-os")
      ).toMatchObject({ hasUpdate: null, workspaceIds: [] });
    });

    it("is offered nothing when another space already uses that template", async () => {
      await legacy("content-os");
      await seedWorkspace(WS_CRM, "Content", {
        slug: "content-os",
        version: "h-1",
        state: "active",
        at: "2026-10-20T00:00:00.000Z",
      });
      expect(
        (await listInstalledPackages()).find((p) => p.slug === "content-os")
      ).toMatchObject({ hasUpdate: false, workspaceIds: [WS_CRM] });
    });
  });

  it("an extension switched off is offered no update, and only where it is off", async () => {
    const at = "2026-10-20T00:00:00.000Z";
    const holding = (slug: string, off?: unknown) => ({
      slug,
      version: "h-same",
      state: "active",
      at,
      packs: [
        { slug: "business-model", version: "h-p1", ...(off ? { off } : {}) },
      ],
    });
    const OFF = {
      at,
      by: OWNER,
      hidden: { kinds: [], views: [] },
      paused: { playbooks: [], automations: [] },
      removed: { homeBlocks: [], sidebarItems: [], actionButtons: [] },
    };
    const standing = async () =>
      (await listInstalledPackages()).find((p) => p.slug === "business-model");
    await h.client!.exec(`delete from workspaces;`);
    await seedWorkspace(WS_BRAND, "Brand", holding("brand-library", OFF));

    const list = await listPackageUpdates();
    expect(list.updates.map((u) => u.slug)).not.toContain("business-model");
    expect(list.unreadable.map((u) => u.slug)).not.toContain("business-model");
    expect(
      list.installed.find((p) => p.slug === "business-model")
    ).toMatchObject({
      hasUpdate: false,
      off: true,
      reason: expect.stringContaining("Switched off"),
    });
    await expect(getPackageUpdatePlan("business-model")).rejects.toThrow(
      /Switched off/
    );

    // On, and behind, on a second space: the update reaches that one alone.
    await seedWorkspace(WS_OPS, "Operations", holding("operations"));
    const both = await standing();
    expect(both).toMatchObject({ hasUpdate: true, workspaceIds: [WS_OPS] });
    expect(both).not.toHaveProperty("off");
  });

  it("a space whose update changes records needs consent, and the plan lists them", async () => {
    h.pending = [
      {
        opKey: "brand-rename-asset",
        description: "Renames the asset kind to brand asset",
        affected: 12,
        destructive: false,
        counts: {},
      },
    ];
    const list = await listPackageUpdates();
    expect(list.updates.find((u) => u.slug === "brand-library")).toMatchObject({
      needs: "consent",
      dataChanges: 1,
    });
    const plan = await getPackageUpdatePlan("brand-library");
    expect(plan).toMatchObject({
      kind: "workspace",
      comparedBy: "package",
      rows: [],
      needs: "consent",
      dataChanges: {
        count: 1,
        needsPodAdmin: false,
        items: [
          {
            id: "brand-rename-asset",
            sentence: "Renames the asset kind to brand asset",
            affected: 12,
            destructive: false,
          },
        ],
      },
    });
  });
});

describe("applying a whole-package update", () => {
  it("a person's apply runs the agreed data changes, then the template apply of the space", async () => {
    h.pending = [
      {
        opKey: "op-1",
        description: "x",
        affected: 2,
        destructive: false,
        counts: {},
      },
    ];
    const res = await applyPackageUpdate(person(), {
      slug: "brand-library",
      expectedVersion: "h-336546",
      choices: {},
      acceptDataChanges: ["op-1"],
    });
    expect(res).toEqual({ status: "applied", receipt: null });
    expect(h.ranOps).toEqual([["op-1"]]);
    expect(h.installCalls).toEqual([
      {
        slug: "brand-library",
        workspaceId: WS_BRAND,
        itemChoicesMade: false,
      },
    ]);
  });

  it("refuses without consent to every change to records, and writes nothing", async () => {
    h.pending = [
      {
        opKey: "op-1",
        description: "x",
        affected: 2,
        destructive: false,
        counts: {},
      },
    ];
    await expect(
      applyPackageUpdate(person(), {
        slug: "brand-library",
        expectedVersion: "h-336546",
        choices: {},
      })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(h.ranOps).toEqual([]);
    expect(h.installCalls).toEqual([]);
  });

  it("a capability converges through its reconcile, narrowed to its containers", async () => {
    await applyPackageUpdate(person(), {
      slug: "gmail",
      expectedVersion: `h-${"b".repeat(12)}`,
      choices: {},
    });
    expect(h.reconciled).toEqual([[CAP_GMAIL]]);
  });

  it("refuses a moved catalog, for a person and an agent", async () => {
    for (const ctx of [person(), agent()]) {
      await expect(
        applyPackageUpdate(ctx, {
          slug: "brand-library",
          expectedVersion: "h-ee6503",
          choices: {},
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(h.installCalls).toEqual([]);
    expect(h.filed).toEqual([]);
  });
});

describe("the names a person takes", () => {
  const VIEW = randomUUID();
  const PLAYBOOK = randomUUID();
  const SOMEONE = randomUUID();
  const names = async () =>
    (
      await q(
        `select (select name from workspaces where id = $1) space,
                (select name from views where id = $2) view,
                (select name from playbooks where id = $3) playbook`,
        [WS_BRAND, VIEW, PLAYBOOK]
      )
    ).rows[0];
  const OLD = {
    space: "Brand Library",
    view: "Assets",
    playbook: "Make a kit",
  };
  const NEW = { space: "Brand", view: "All assets", playbook: "Build a kit" };
  const choices = async () =>
    (await getPackageUpdatePlan("brand-library")).spaces![0]!.choices!;
  const update = (acceptItems?: string[], who = OWNER) =>
    applyPackageUpdate({ ...person(), userId: who } as Context, {
      slug: "brand-library",
      expectedVersion: "h-336546",
      choices: {},
      ...(acceptItems ? { acceptItems } : {}),
    });

  beforeEach(async () => {
    await h.client!.exec(`delete from views; delete from playbooks;`);
    h.template = {
      workspaceName: "Brand",
      formerWorkspaceNames: ["Brand Library"],
      views: [{ name: "All assets", formerNames: ["Assets"] }],
    };
    h.playbooks = [
      {
        name: "Build a kit",
        goalTemplate: "Build it",
        formerNames: ["Make a kit"],
        key: "build-kit",
      },
    ];
    // Made by someone who is not the person updating.
    await q(
      `insert into views (id, workspace_id, user_id, name, type, metadata) values ($1,$2,$3,'Assets','table',$4::jsonb)`,
      [
        VIEW,
        WS_BRAND,
        SOMEONE,
        JSON.stringify({
          installedByPackage: "brand-library",
          nameFromTemplate: "Assets",
        }),
      ]
    );
    await q(
      `insert into playbooks (id, workspace_id, created_by, name, goal_template, status, metadata) values ($1,$2,$3,'Make a kit','g','active',$4::jsonb)`,
      [
        PLAYBOOK,
        WS_BRAND,
        SOMEONE,
        JSON.stringify({
          marketSource: {
            packageSlug: "brand-library",
            packageVersion: "h-1",
            installedAt: "",
            created: true,
            baseline: { name: "Make a kit" },
          },
        }),
      ]
    );
  });

  it("shows each, ticked only where the template's name is proven", async () => {
    expect((await choices()).map((c) => [c.label, c.suggested])).toEqual([
      ['Space "Brand Library" becomes "Brand"', false],
      ['View "Assets" becomes "All assets"', true],
      ['Playbook "Make a kit" becomes "Build a kit"', true],
    ]);
  });

  it("another person than the one who made them takes all of them", async () => {
    await q(`delete from event_outbox`);
    await update((await choices()).map((c) => c.id));
    expect(await names()).toEqual(NEW);
    // The space's and the view's facts are recorded with the renames.
    const { rows } = await q(
      `select type, payload->>'subjectId' as subject_id from event_outbox order by type`
    );
    expect(rows).toEqual([
      { type: "view.update.completed", subject_id: VIEW },
      { type: "workspace.update.completed", subject_id: WS_BRAND },
    ]);
    expect(h.installCalls).toEqual([
      expect.objectContaining({ itemChoicesMade: true }),
    ]);
  });

  it("an extension on a private space and on one's own: the ticks on one's own still arrive", async () => {
    const packs = `'[{"slug":"business-model","version":"h-p1","installedAt":""}]'::jsonb`;
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,packs}', ${packs})`
    );
    await q(`update workspaces set owner_id = $2 where id = $1`, [
      WS_OPS,
      SOMEONE,
    ]);
    await q(
      `update workspace_members set user_id = $2 where workspace_id = $1`,
      [WS_OPS, SOMEONE]
    );
    await q(
      `update views set metadata = '{"installedByPackage":"business-model","nameFromTemplate":"Assets"}'::jsonb`
    );
    // The private space has the same rename to choose.
    await q(
      `insert into views (id, workspace_id, user_id, name, type, metadata)
       select gen_random_uuid(), $1, user_id, name, type, metadata from views`,
      [WS_OPS]
    );
    const plan = await getPackageUpdatePlan("business-model", {
      userId: OWNER,
    });
    const own = plan.spaces!.find((s) => s.workspaceId === WS_BRAND)!;
    const theirs = plan.spaces!.find((s) => s.workspaceId === WS_OPS)!;
    expect(theirs).toMatchObject({
      name: "A space you are not in",
      choices: [],
    });
    // The page sends ticks only when every space has its list (`applyInput`).
    expect(plan.spaces!.every((s) => s.choices)).toBe(true);
    const ids = own.choices!.map((c) => c.id);
    expect(ids).toHaveLength(1);

    await applyPackageUpdate(person(), {
      slug: "business-model",
      expectedVersion: plan.latestVersion!,
      choices: {},
      acceptItems: ids,
    });
    expect(await names()).toMatchObject({ view: "All assets" });
    // Nobody saw it there, so nobody said no: it keeps waiting, and nothing is
    // tried on it.
    const { rows } = await q(
      `select v.name, w.settings #> '{template,declinedItems}' as declined
       from workspaces w join views v on v.workspace_id = w.id where w.id = $1`,
      [WS_OPS]
    );
    expect(rows).toEqual([{ name: "Assets", declined: null }]);
    expect(
      Object.fromEntries(
        h.installCalls.map((c) => [
          c.workspaceId,
          (c as { itemChoicesMade?: boolean }).itemChoicesMade,
        ])
      )
    ).toEqual({ [WS_BRAND]: true, [WS_CRM]: true });
  });

  it("an adopted playbook is not ticked for the person", async () => {
    await q(
      `update playbooks set metadata = metadata #- '{marketSource,created}'`
    );
    expect((await choices())[2]).toMatchObject({
      id: `name:playbook:${PLAYBOOK}`,
      suggested: false,
    });
  });

  it("nothing ticked changes nothing and is remembered as a no; no list at all leaves the choice open", async () => {
    await update();
    expect((await choices()).map((c) => c.suggested)).toEqual([
      false,
      true,
      true,
    ]);
    await update([]);
    expect((await choices()).map((c) => c.suggested)).toEqual([
      false,
      false,
      false,
    ]);
    expect(await names()).toEqual(OLD);
    expect(
      h.installCalls.map(
        (c) => (c as { itemChoicesMade?: boolean }).itemChoicesMade
      )
    ).toEqual([false, true]);
  });

  it("the template failing after the renames: the same ticks go through again", async () => {
    const ids = (await choices()).map((c) => c.id);
    // One page, sent twice: what it showed is the same both times.
    const sent = {
      slug: "brand-library",
      expectedVersion: "h-336546",
      choices: {},
      acceptItems: ids,
      shownItems: ids,
    };
    h.installFails = true;
    await expect(applySent(person(), sent)).rejects.toThrow(
      /could not be applied/
    );
    h.installFails = false;
    await applySent(person(), sent);
    expect(await names()).toEqual(NEW);
    expect(h.installCalls).toHaveLength(1);
  });

  it("a name the person changed after the page was shown: refused before any write", async () => {
    const ids = (await choices()).map((c) => c.id);
    await q(`update views set name = 'Mes images' where id = $1`, [VIEW]);
    await expect(update(ids)).rejects.toThrow(/Nothing was written/);
    expect(await names()).toEqual({ ...OLD, view: "Mes images" });
    expect(h.installCalls).toEqual([]);
  });

  it("two people take them at once: both succeed, one rename each, said once", async () => {
    // The write itself, twice at once on ONE database. Two whole updates at
    // once would prove less: vitest gives the second of two simultaneous
    // `import()`s of a mocked module the real one.
    const items = await readTemplateItems({
      workspaceId: WS_BRAND,
      packageSlug: "brand-library",
      definition: h.template,
      playbooks: h.playbooks,
      capabilities: undefined,
      automations: undefined,
      rules: undefined,
    });
    const ids = items.names.map((n) => n.id);
    expect(ids).toHaveLength(3);
    await q(`delete from event_outbox`);
    h.announced = [];
    const take = (userId: string) =>
      applyItemChoices({
        userId,
        ids,
        spaces: [
          { workspaceId: WS_BRAND, packageSlug: "brand-library", items },
        ],
      });
    await Promise.all([take(OWNER), take(SOMEONE)]);
    expect(await names()).toEqual(NEW);
    expect(h.announced).toEqual(["workspaces.update.completed"]);
    const { rows } = await q(`select type from event_outbox order by type`);
    expect(rows).toEqual([
      { type: "view.update.completed" },
      { type: "workspace.update.completed" },
    ]);
  });

  it("a rename that was not read is said in the update's result", async () => {
    h.playbooks = [
      {
        name: "Build a kit",
        goalTemplate: "Build it",
        formerNames: ["Make a kit", "x".repeat(501)],
      },
    ];
    expect(await update([])).toMatchObject({
      status: "applied",
      warning: expect.stringContaining('Not renamed or moved: "Build a kit"'),
    });
    h.playbooks = [
      {
        name: "Build a kit",
        goalTemplate: "Build it",
        formerNames: ["Make a kit"],
      },
    ];
    expect(await update([])).not.toHaveProperty("warning");
  });

  it("a yes that does not say what was shown turns nothing into a no", async () => {
    const before = await choices();
    await applySent(person(), {
      slug: "brand-library",
      expectedVersion: "h-336546",
      choices: {},
      acceptItems: [],
    });
    expect(await choices()).toEqual(before);
    // The same from a page that shows them all: remembered, and folded.
    await update([]);
    expect((await choices()).every((c) => c.saidNo && !c.suggested)).toBe(true);
  });

  it("an agent may not take them", async () => {
    const ids = (await choices()).map((c) => c.id);
    const err = await applyPackageUpdate(agent(), {
      slug: "brand-library",
      expectedVersion: "h-336546",
      choices: {},
      acceptItems: ids,
    }).catch((e: unknown) => e);
    expect(refusalReasonOf(err)).toBe("NEEDS_PERSON");
    expect(await names()).toEqual(OLD);
  });
});

describe("an agent key's whole-package update is filed for the person", () => {
  it("a space: the catalog's body is filed as that space's template update", async () => {
    const ctx = agent();
    const res = await applyPackageUpdate(ctx, {
      slug: "brand-library",
      expectedVersion: "h-336546",
      choices: {},
    });
    expect(res).toEqual({
      status: "proposed",
      proposalIds: ["space-proposal-1"],
    });
    expect(h.filed).toEqual([
      {
        userId: OWNER,
        agentUserId: (ctx as unknown as { agentUserId: string }).agentUserId,
        body: {
          _meta: { slug: "brand-library" },
          profiles: [{ slug: "brand" }],
        },
        via: "package-updates.apply",
        // The body is the catalog's own (L7: never reviewed as app content).
        catalogFixed: true,
        // The card's preview of THIS space, at the version the agent saw.
        updatePreview: {
          installedVersion: "h-ee6503",
          targetVersion: "h-336546",
          unread: "stubbed",
        },
      },
    ]);
    // Filed, not applied.
    expect(h.installCalls).toEqual([]);
    expect(h.ranOps).toEqual([]);
  });

  it("an overlay pack is filed onto the space it is composed on", async () => {
    await applyPackageUpdate(agent(), {
      slug: "business-model",
      expectedVersion: "h-p2",
      choices: {},
    });
    expect(h.filed).toEqual([
      expect.objectContaining({
        body: expect.objectContaining({ targetWorkspaceId: WS_BRAND }),
      }),
    ]);
  });

  it("a space whose update changes existing records needs the person (NEEDS_PERSON), nothing filed", async () => {
    h.pending = [
      {
        opKey: "op-1",
        description: "x",
        affected: 2,
        destructive: false,
        counts: {},
      },
    ];
    const err = await applyPackageUpdate(agent(), {
      slug: "brand-library",
      expectedVersion: "h-336546",
      choices: {},
      acceptDataChanges: ["op-1"],
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("/open/update/brand-library"),
    });
    expect(refusalReasonOf(err)).toBe("NEEDS_PERSON");
    // It says how to ask so that the ask closes by itself, naming each space.
    const refs = [
      ...(err as Error).message.matchAll(/template:([0-9a-f-]{36})/g),
    ].map((m) => m[1]);
    const pkg = (await listInstalledPackages()).find(
      (p) => p.slug === "brand-library"
    );
    expect(refs.length).toBeGreaterThan(0);
    expect(refs).toEqual(pkg?.workspaceIds);
    expect((err as Error).message).toContain("resolvesWhen");
    expect(h.filed).toEqual([]);
    expect(h.ranOps).toEqual([]);
  });

  it("a capability: one capability.update proposal for its containers, nothing reconciled", async () => {
    h.capability = {};
    const ctx = agent();
    const res = await applyPackageUpdate(ctx, {
      slug: "gmail",
      expectedVersion: `h-${"b".repeat(12)}`,
      choices: {},
    });
    expect(res).toEqual({
      status: "proposed",
      proposalIds: ["cap-proposal-1"],
    });
    expect(h.pendingProposals).toEqual([
      expect.objectContaining({
        userId: OWNER,
        workspaceId: null,
        targetType: "capability",
        proposalType: "capability.update",
        agentUserId: (ctx as unknown as { agentUserId: string }).agentUserId,
        data: expect.objectContaining({
          slug: "gmail",
          toVersion: `h-${"b".repeat(12)}`,
          containerIds: [CAP_GMAIL],
        }),
      }),
    ]);
    expect(h.reconciled).toEqual([]);
  });

  it("approving it runs the person's apply as the approver, once", async () => {
    registerPackageUpdateExecutors();
    const executor = proposalExecRegistry.resolve(
      "capability/capability.update",
      "capability.update"
    );
    expect(executor?.widensCredential).toBe(true);
    const proposalId = randomUUID();
    const approver = randomUUID();
    h.podAdmin = true;
    await q(
      `insert into proposals (id, status, target_type, proposal_type, data) values ($1,'pending','capability','capability.update',$2::jsonb)`,
      [
        proposalId,
        JSON.stringify({ slug: "gmail", toVersion: `h-${"b".repeat(12)}` }),
      ]
    );
    const deps = {
      emitProposalReviewed: vi.fn(),
      reportProposalOutcome: vi.fn(),
    };
    const args = {
      proposal: {
        id: proposalId,
        targetType: "capability",
        proposalType: "capability.update",
        workspaceId: null,
        agentUserId: randomUUID(),
        data: { slug: "gmail", toVersion: `h-${"b".repeat(12)}` },
      },
      payload: {},
      userId: approver,
      input: { proposalId },
      deps,
    } as unknown as Parameters<NonNullable<typeof executor>["execute"]>[0];
    await expect(executor!.execute(args)).resolves.toMatchObject({
      success: true,
    });
    expect(h.reconciled).toEqual([[CAP_GMAIL]]);
    const { rows } = await q(
      `select status, reviewed_by from proposals where id = $1`,
      [proposalId]
    );
    expect(rows[0]).toMatchObject({
      status: "approved",
      reviewed_by: approver,
    });
    expect(deps.emitProposalReviewed).toHaveBeenCalledWith(
      proposalId,
      null,
      "approved",
      approver
    );
    // Re-approving converges: nothing runs twice.
    await executor!.execute(args);
    expect(h.reconciled).toEqual([[CAP_GMAIL]]);
  });

  it("approving it after the catalog moved is refused: asked again", async () => {
    registerPackageUpdateExecutors();
    const executor = proposalExecRegistry.resolve(
      "capability/capability.update",
      "capability.update"
    )!;
    const proposalId = randomUUID();
    h.podAdmin = true;
    await expect(
      executor.execute({
        proposal: {
          id: proposalId,
          targetType: "capability",
          proposalType: "capability.update",
          workspaceId: null,
          data: { slug: "gmail", toVersion: "h-older" },
        },
        payload: {},
        userId: randomUUID(),
        input: { proposalId },
        deps: {},
      } as never)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.reconciled).toEqual([]);
  });

  it("a person's apply is unchanged: applied directly, nothing filed", async () => {
    const res = await applyPackageUpdate(person(), {
      slug: "gmail",
      expectedVersion: `h-${"b".repeat(12)}`,
      choices: {},
    });
    expect(res).toEqual({ status: "applied", receipt: null });
    expect(h.reconciled).toEqual([[CAP_GMAIL]]);
    expect(h.pendingProposals).toEqual([]);
    expect(h.filed).toEqual([]);
  });
});

describe("an update that stopped", () => {
  const packOnTwo = () =>
    q(
      `update workspaces set settings = jsonb_set(settings, '{template,packs}', '[{"slug":"business-model","version":"h-p1","installedAt":""}]'::jsonb) where id = any($1)`,
      [[WS_BRAND, WS_OPS]]
    );
  const standing = async (slug: string) =>
    (await listInstalledPackages()).find((p) => p.slug === slug)!;

  it("one space that fails does not stop the spaces after it, and the person is told how many", async () => {
    await packOnTwo();
    const spaces = (await standing("business-model")).workspaceIds;
    expect(spaces).toHaveLength(2);
    const apply = () =>
      applyPackageUpdate(person(), {
        slug: "business-model",
        expectedVersion: "h-p2",
        choices: {},
      });
    h.installFails = spaces[0]!;
    expect(await apply()).toMatchObject({
      status: "applied",
      warning: expect.stringMatching(/stopped half way on 1 of 2 spaces/),
    });
    expect(h.installCalls.map((c) => c.workspaceId)).toEqual([spaces[1]]);
    // None of them: the reason itself, as before.
    h.installFails = true;
    await expect(apply()).rejects.toThrow(/could not be applied/);
  });

  it("the list says so: a space's own template, and an extension", async () => {
    await packOnTwo();
    expect((await standing("brand-library")).reason).toBeUndefined();
    expect((await standing("business-model")).reason).toBeUndefined();
    await q(
      `update workspaces set settings = jsonb_set(jsonb_set(settings, '{template,state}', '"layer-2-not-run"'), '{template,packs,0,started}', 'true') where id = $1`,
      [WS_BRAND]
    );
    for (const slug of ["brand-library", "business-model"])
      expect(await standing(slug), slug).toMatchObject({
        hasUpdate: true,
        unfinished: true,
        reason: expect.stringMatching(/stopped half way\. Accept it again/),
      });
  });
});

describe("a space that is ahead of the catalog, or misses automations", () => {
  const standing = async (slug: string) =>
    (await listInstalledPackages()).find((p) => p.slug === slug)!;
  const template = (patch: Record<string, unknown>) =>
    q(
      `update workspaces set settings = jsonb_set(settings, '{template}', (settings->'template') || $2::jsonb) where id = $1`,
      [WS_BRAND, JSON.stringify(patch)]
    );

  /** As a body sent to the pod leaves it, over what the catalog lists now. */
  async function ahead(newer?: true) {
    const before = await standing("brand-library");
    await template({
      given: {
        "brand-library": {
          version: before.installedVersion,
          catalog: before.latestVersion,
          ...(newer ? { newer } : {}),
        },
      },
    });
    return before;
  }
  const choice = { slug: "brand-library", workspaceId: WS_BRAND };

  it("no update of it is offered or applied, one or all; the reason says what is known", async () => {
    const before = await standing("brand-library");
    expect(before.hasUpdate).toBe(true);
    await ahead();
    expect(await standing("brand-library")).toMatchObject({
      hasUpdate: false,
      workspaceIds: [],
      differsIn: [WS_BRAND],
      reason: expect.stringContaining("it may be newer"),
    });
    expect(
      (await listPackageUpdates()).updates.map((u) => u.slug)
    ).not.toContain("brand-library");
    await expect(getPackageUpdatePlan("brand-library")).rejects.toThrow(
      /it may be newer/
    );
    // Only the live catalog makes it a fact.
    await ahead(true);
    expect((await standing("brand-library")).reason).toMatch(
      /^It is newer than the catalog/
    );
    // Not finished: still not offered, and it does not read as done.
    await template({ state: "layer-2-not-run" });
    expect(await standing("brand-library")).toMatchObject({
      hasUpdate: false,
      reason: expect.stringContaining("Not finished"),
    });
    // The catalog moved since: that one is an update.
    await template({
      state: "active",
      given: {
        "brand-library": {
          version: before.installedVersion,
          catalog: "h-before",
        },
      },
    });
    expect((await standing("brand-library")).hasUpdate).toBe(true);
  });

  it("a person chooses the catalog's version for that space, after reading what is not known and what changes", async () => {
    h.podAdmin = true;
    const { latestVersion } = await ahead();
    const read = await getCatalogChoice(person(), choice);
    expect(read.differs).toContain("it may be newer");
    expect(read.latestVersion).toBe(latestVersion);
    expect(read.spaces).toHaveLength(1);

    const yes = { ...choice, expectedVersion: latestVersion! };
    // Not an agent, and not at a version they were not shown.
    await expect(takeCatalogVersion(agent(), yes)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      takeCatalogVersion(person(), { ...yes, expectedVersion: "h-other" })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.installCalls).toEqual([]);

    expect(await takeCatalogVersion(person(), yes)).toMatchObject({
      status: "applied",
    });
    // That version, on that space; what follows is `owner-update.pglite`'s.
    expect(h.installCalls).toMatchObject([
      { workspaceId: WS_BRAND, chosenVersion: latestVersion },
    ]);
  });

  describe("all of it is there but what waits for the person's setup", () => {
    const WHY = "Needs setup: Apify API key.";
    /** At `version`, as an apply that could not add one thing leaves it. */
    const lacks = (slug: string, version: string, failed = false) =>
      slug === "brand-library"
        ? template({
            state: "partial",
            version: null,
            pendingVersion: version,
            needsSetup: [`capabilities:apify: ${WHY}`],
            ...(failed ? { failures: ["capabilities:other: boom"] } : {}),
          })
        : template({
            packs: [
              {
                slug,
                version: null,
                installedAt: "",
                started: true,
                notAdded: {
                  at: "t",
                  by: OWNER,
                  items: [
                    { name: "apify", why: WHY, setup: true },
                    ...(failed ? [{ name: "other", why: "boom" }] : []),
                  ],
                  ...(failed ? {} : { setupFor: version }),
                },
              },
            ],
          });
    const LATEST: Record<string, string> = {
      "brand-library": "h-336546",
      "business-model": "h-p2",
    };
    const listed = async () =>
      (await listPackageUpdates()).updates.map((u) => u.slug);
    const spaceName = async () =>
      (
        (await q(`select name from workspaces where id = $1`, [WS_BRAND]))
          .rows[0] as { name: string }
      ).name;

    it("each such space is named with what it waits for, to a person who is in it", async () => {
      const list = () => listPackageUpdates({ userId: OWNER });
      await lacks("business-model", LATEST["business-model"]!);
      const seen = await list();
      expect(seen.spacesToSetUp).toEqual([
        {
          workspaceId: WS_BRAND,
          name: await spaceName(),
          slug: "business-model",
          needs: ["Apify API key"],
        },
      ]);
      expect(
        (await getPackageUpdatePlan("business-model", { userId: OWNER }))
          .waitsForSetup
      ).toEqual(["Apify API key"]);
      // Another update of it, or a part that failed: listed there, not here.
      await lacks("business-model", "h-before");
      expect((await list()).spacesToSetUp).toBeUndefined();

      await lacks("business-model", LATEST["business-model"]!);
      await q(`update workspaces set owner_id = $2 where id = $1`, [
        WS_BRAND,
        randomUUID(),
      ]);
      await q(`delete from workspace_members where workspace_id = $1`, [
        WS_BRAND,
      ]);
      expect((await list()).spacesToSetUp).toBeUndefined();
      expect(
        (await getPackageUpdatePlan("business-model", { userId: OWNER }))
          .waitsForSetup
      ).toBeUndefined();
    });

    describe.each(["brand-library", "business-model"])("%s", (slug) => {
      it("at the newest version: no update, not listed, and what waits is named", async () => {
        await lacks(slug, LATEST[slug]!);
        expect(await standing(slug)).toMatchObject({
          hasUpdate: false,
          installedVersion: LATEST[slug],
          waitsForSetup: [`apify: ${WHY}`],
          reason: expect.stringContaining("waits for your setup"),
        });
        expect(await listed()).not.toContain(slug);
      });

      it("…and once they set it up, the same version is accepted to finish it", async () => {
        await lacks(slug, LATEST[slug]!);
        expect((await getPackageUpdatePlan(slug)).slug).toBe(slug);
        await applyPackageUpdate(person(), {
          slug,
          expectedVersion: LATEST[slug]!,
          choices: {},
        });
        expect(h.installCalls).toMatchObject([{ slug, workspaceId: WS_BRAND }]);
      });

      it("a newer version exists: an ordinary update", async () => {
        await lacks(slug, "h-before");
        const now = await standing(slug);
        expect(now).toMatchObject({
          hasUpdate: true,
          installedVersion: "h-before",
        });
        expect(now.unfinished).toBeUndefined();
        expect(now.waitsForSetup).toBeUndefined();
        expect(await listed()).toContain(slug);
      });

      it("a part failed: not finished, to accept again", async () => {
        await lacks(slug, LATEST[slug]!, true);
        expect(await standing(slug)).toMatchObject({
          hasUpdate: true,
          unfinished: true,
        });
        expect((await standing(slug)).waitsForSetup).toBeUndefined();
        expect(await listed()).toContain(slug);
      });
    });
  });

  it("the update's page names the automations that are missing", async () => {
    await template({
      state: "partial",
      version: (await standing("brand-library")).latestVersion,
      failures: [
        'automations:Digest: node "read" names verb "entity.query"',
        "automations:Reminder: refused",
        "playbooks:Qualify: refused",
      ],
    });
    const sentence =
      "2 automations are missing on this space: Digest, Reminder. Accept the update again to add them.";
    expect(await standing("brand-library")).toMatchObject({
      hasUpdate: true,
      unfinished: true,
      reason: sentence,
    });
    expect((await getPackageUpdatePlan("brand-library")).unfinished).toBe(
      sentence
    );
  });
});

describe("a skill the new version lets more people or agents use", () => {
  const SKILL = randomUUID();
  const skill = async () =>
    (await q(`select scope, agent_types from skills where id = $1`, [SKILL]))
      .rows[0];
  const NARROW = { scope: "user", agent_types: ["writer"] };
  const WIDE = {
    skills: [{ name: "send_mail", scope: "pod", agentTypes: [] }],
  };
  const LABELS = [
    'Skill "send_mail" can be used in every space, and its capability\'s tools with it',
    'Skill "send_mail" can be used by every agent',
  ];

  beforeEach(async () => {
    await h.client!.exec(`delete from skills; delete from links;`);
    await q(
      `insert into skills (id, user_id, name, kind, scope, agent_types, approved, status)
       values ($1,$2,'send_mail','code','user',$3,true,'active')`,
      [SKILL, OWNER, ["writer"]]
    );
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, state)
       values (gen_random_uuid(),'skill',$1,'capability',$2,'member_of','active')`,
      [SKILL, CAP_GMAIL]
    );
    h.capability = WIDE;
  });

  const plan = () => getPackageUpdatePlan("gmail");
  const take = async (acceptItems: string[]) =>
    applyPackageUpdate(person(), {
      slug: "gmail",
      expectedVersion: (await plan()).latestVersion!,
      choices: {},
      acceptItems,
    });

  it("the capability's page has one unticked line for each; unticked it stays, ticked it is written", async () => {
    const boxes = (await plan()).choices!;
    expect(boxes.map((c) => c.label)).toEqual(LABELS);
    expect(boxes.map((c) => c.suggested)).toEqual([false, false]);
    await take([]);
    expect(await skill()).toEqual(NARROW);
    await take([boxes[0]!.id]);
    expect(await skill()).toEqual({ ...NARROW, scope: "pod" });
    expect((await plan()).choices!.map((c) => c.label)).toEqual([LABELS[1]]);
  });

  it("an automation of its own that is missing is asked about; a no is remembered, a yes brings it", async () => {
    h.capability = { automations: [{ name: "Weekly sync" }] };
    const boxes = async () =>
      ((await plan()).choices ?? []).map((c) => [c.label, c.note]);
    const LINE = 'Automation "Weekly sync"';
    expect(await boxes()).toEqual([
      [LINE, expect.stringMatching(/^New, or removed by you/)],
    ]);
    // A no is an answer: it is not asked again.
    await take([]);
    expect(await boxes()).toEqual([]);
    await q(
      `update capabilities set metadata = metadata - 'automationsGiven' where id = $1`,
      [CAP_GMAIL]
    );
    await take([(await plan()).choices![0]!.id]);
    // From here on it counts as new: the apply makes it.
    expect(await boxes()).toEqual([]);
  });

  it("a line that is no longer offered refuses the whole update", async () => {
    const [box] = (await plan()).choices!;
    h.capability = { skills: [{ name: "send_mail", scope: "user" }] };
    await expect(take([box!.id])).rejects.toThrow(/can no longer be made/);
    expect(h.reconciled).toEqual([]);
    expect(await skill()).toEqual(NARROW);
  });

  it("an agent's request says it on the card, and an agent cannot tick it", async () => {
    const [box] = (await plan()).choices!;
    const ask = async (acceptItems?: string[]) =>
      applyPackageUpdate(agent(), {
        slug: "gmail",
        expectedVersion: (await plan()).latestVersion!,
        choices: {},
        ...(acceptItems ? { acceptItems } : {}),
      });
    await expect(ask([box!.id])).rejects.toThrow(/Only a person/);
    await ask();
    const { data } = h.pendingProposals[0] as {
      data: Record<string, unknown>;
    };
    expect(
      buildProposalChanges(data, "update").find(
        (r) => r.label === "Not Brought By This Update"
      )?.after
    ).toEqual(LABELS);
  });

  it("a skill of the pod, with no person behind it: every admin reads its two lines, on each page", async () => {
    await q(
      `update skills set scope = 'workspace', workspace_id = null where id = $1`,
      [SKILL]
    );
    await q(`update capabilities set template_key = 'gmail' where id = $1`, [
      CAP_GMAIL,
    ]);
    const boxes = async (userId: string | undefined) => ({
      capability: (
        await getPackageUpdatePlan("gmail", userId ? { userId } : undefined)
      ).choices!.map((c) => c.label),
      space: itemChoices(
        await readTemplateItems({
          workspaceId: WS_BRAND,
          packageSlug: "brand-library",
          definition: {},
          playbooks: undefined,
          capabilities: [{ templateKey: "gmail" }],
          automations: undefined,
          rules: undefined,
          userId,
        })
      ).map((c) => c.label),
    });
    const both = { capability: LABELS, space: LABELS };
    for (const reader of [OWNER, randomUUID(), undefined])
      expect(await boxes(reader)).toEqual(both);
    // The same skill, once it is a person's own: that person alone.
    await q(`update skills set scope = 'user' where id = $1`, [SKILL]);
    expect(await boxes(OWNER)).toEqual(both);
    expect(await boxes(randomUUID())).toEqual({ capability: [], space: [] });
  });

  it("a space's template that sets the capability up: the same line, and a no is remembered so the update can finish", async () => {
    await q(`update capabilities set template_key = 'gmail' where id = $1`, [
      CAP_GMAIL,
    ]);
    const read = () =>
      readTemplateItems({
        workspaceId: WS_BRAND,
        packageSlug: "brand-library",
        definition: {},
        playbooks: undefined,
        capabilities: [{ templateKey: "gmail" }],
        automations: undefined,
        rules: undefined,
        // The skill is this person's own: only they are asked about it.
        userId: OWNER,
      });
    const answer = async (ids: string[]) =>
      applyItemChoices({
        userId: OWNER,
        ids,
        spaces: [
          {
            workspaceId: WS_BRAND,
            packageSlug: "brand-library",
            items: await read(),
          },
        ],
      });
    const first = await read();
    expect(itemChoices(first).map((c) => c.label)).toEqual(LABELS);
    expect(itemsWaiting(first)).toHaveLength(2);
    await answer([]);
    expect(await skill()).toEqual(NARROW);
    expect(itemsWaiting(await read())).toEqual([]);
    expect(itemChoices(await read())).toHaveLength(2);
    await answer([itemChoices(first)[1]!.id]);
    expect(await skill()).toEqual({ scope: "user", agent_types: null });
  });
});

describe("a template held by a space of theirs and by a private one", () => {
  const accept = () =>
    applyPackageUpdate(person(), {
      slug: "brand-library",
      expectedVersion: "h-336546",
      choices: {},
      acceptItems: [],
    });

  it("is applied where they may write; the private space keeps waiting, and it is said", async () => {
    const PRIVATE = randomUUID();
    await seedWorkspace(PRIVATE, "Secret plans", {
      slug: "brand-library",
      version: "h-ee6503",
      state: "active",
    });
    await q(`delete from workspace_members where workspace_id = $1`, [PRIVATE]);
    h.lands = true;
    const done = await accept();
    expect(h.installCalls.map((c) => c.workspaceId)).toEqual([WS_BRAND]);
    expect(done).toMatchObject({
      status: "applied",
      warning: "1 private space on this template keeps waiting for its owner.",
    });
    expect(JSON.stringify(done)).not.toContain("Secret plans");
    // Nothing of theirs left: refused before any write.
    h.installCalls.length = 0;
    await expect(accept()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.installCalls).toEqual([]);
  });

  it("two people at once: one lands, the other is told it is done", async () => {
    h.lands = true;
    const both = await Promise.all([accept(), accept()]);
    expect(h.installCalls).toHaveLength(1);
    expect(both.map((r) => ("warning" in r ? r.warning : null)).sort()).toEqual(
      ["Somebody else accepted this update just before you: it is done.", null]
    );
  });
});

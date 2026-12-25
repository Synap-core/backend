/**
 * What a space older than the record last received whole: only a definition
 * PROVEN to be it is used, and anything else leaves the person asked.
 *
 * Real: the space's rows and its settings (PGlite), the version's hash, the
 * automations' judgement. Faked: the catalog's HTTP answer.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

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

import { TEMPLATE_RECORD_KINDS } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { appliedPackageVersion } from "../applied-package-version.js";
import {
  CATALOG_SILENT,
  installedForStart,
  installedTemplateOf,
  markInstalledAutomations,
} from "./installed-template.js";
import { judgeTemplateAutomation } from "../automations/template-automation-row.js";
import type { ResolvedWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const OWNER = randomUUID();
const CHASE = {
  key: "chase",
  name: "Chase quotes",
  triggerType: "manual",
  triggerConfig: {},
  flowDefinition: { nodes: [], edges: [] },
};
const definitionOf = (text: string) => ({
  workspaceName: "Sales",
  description: text,
  profiles: [{ slug: "deal", displayName: "Deal" }],
  automations: [CHASE],
  dependencies: [],
});
const versionOf = (d: object) =>
  appliedPackageVersion(d as Record<string, unknown>);
const ONE = definitionOf("one");
const TWO = definitionOf("two");
/** The template as a start resolved it. */
const resolved = (d: object, version = versionOf(d)) =>
  ({
    source: "cache",
    version,
    dependencies: [],
    packageDefinition: { ...d, _meta: { slug: "crm" } },
    workspaceDefinition: d,
  }) as unknown as ResolvedWorkspaceTemplate;

let WS = "";
async function space(
  settings: Record<string, unknown>,
  packageSlug: string | null = "crm"
) {
  WS = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Sales',$2,$3,$4::jsonb)`,
    [WS, OWNER, packageSlug, JSON.stringify(settings)]
  );
}
const has = (version: string | null, more: object = {}) => ({
  template: { slug: "crm", version, state: "active", at: "t", ...more },
});
const installed = (r: ResolvedWorkspaceTemplate, slug = "crm") =>
  installedTemplateOf({
    workspaceId: WS,
    slug,
    resolved: r,
    layer: (d) => d,
  });
const proven = async (r: ResolvedWorkspaceTemplate) => {
  const found = await installed(r);
  if (found === CATALOG_SILENT) throw new Error("the catalog is silent");
  return found;
};
const atStart = (r: ResolvedWorkspaceTemplate) =>
  installedForStart({
    workspaceId: WS,
    slug: "crm",
    resolved: r,
    layer: (d) => d,
  });
const catalog = vi.fn();
const gives = (d: object) =>
  catalog.mockImplementation(async () =>
    Response.json({ package: { slug: "crm", definition: d } })
  );

beforeAll(async () => {
  await h.clientPgModule();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
}, 120_000);
beforeEach(() => {
  catalog
    .mockReset()
    .mockImplementation(async () => new Response("no", { status: 404 }));
  vi.stubGlobal("fetch", catalog);
});
afterEach(() => vi.unstubAllGlobals());

describe("the version a space has is proven", () => {
  it("the start applies that very version: it is the installed one, and nothing is fetched", async () => {
    await space(has(versionOf(ONE)));
    const found = await proven(resolved(ONE));
    expect(found?.option).toMatchObject({
      current: true,
      definition: { description: "one" },
      // It has none: never made, or deleted. Nothing can tell.
      automations: { here: [], missing: ["automation:chase"] },
    });
    expect(catalog).not.toHaveBeenCalled();
  });

  it("the space is behind: its exact version is read again from the catalog", async () => {
    await space(has(versionOf(ONE)));
    gives(ONE);
    const found = await proven(resolved(TWO));
    expect(String(catalog.mock.calls[0]![0])).toBe(
      `https://cp.example.test/api/packages/crm/${versionOf(ONE)}`
    );
    expect(found?.option).toMatchObject({
      current: false,
      definition: { description: "one" },
    });
  });

  it("an extension recorded with its version is proven the same way", async () => {
    await space({
      template: {
        slug: "sales",
        version: "h-x",
        state: "active",
        at: "t",
        packs: [{ slug: "crm", version: versionOf(ONE), installedAt: "t" }],
      },
    });
    expect((await proven(resolved(ONE)))?.option.current).toBe(true);
  });
});

describe("what is not proven leaves the person asked", () => {
  it("content that is not the version it is called by", async () => {
    // The recorded version is the catalog's number, on other content.
    await space(has(versionOf(ONE)));
    expect(await installed(resolved(TWO, versionOf(ONE)))).toBeUndefined();
    // The catalog answers another version than the one asked (it may).
    gives(TWO);
    expect(await installed(resolved(definitionOf("three")))).toBeUndefined();
  });

  it("a version the catalog no longer has: for good", async () => {
    await space(has("h-000000000000"));
    expect(await installed(resolved(TWO))).toBeUndefined();
    expect(catalog).toHaveBeenCalledTimes(1);
  });

  it("a catalog that does not answer: not now, and the next start asks again", async () => {
    await space(has(versionOf(ONE)));
    catalog.mockRejectedValueOnce(new Error("down"));
    expect(await atStart(resolved(TWO))).toEqual({ recordLater: true });
    catalog.mockImplementationOnce(
      async () => new Response("no", { status: 503 })
    );
    expect(await atStart(resolved(TWO))).toEqual({ recordLater: true });
    gives(ONE);
    expect((await atStart(resolved(TWO))).installed).toMatchObject({
      current: false,
    });
  });

  it.each([
    "partial",
    "failed",
    "awaiting-approval",
    "layer-2-not-run",
    "building",
  ])("an apply that was not finished (%s)", async (state) => {
    await space(has(versionOf(ONE), { state }));
    expect(await installed(resolved(ONE))).toBeUndefined();
  });

  it("an apply of a newer version that did not finish", async () => {
    await space(has(versionOf(ONE), { pendingVersion: versionOf(TWO) }));
    expect(await installed(resolved(ONE))).toBeUndefined();
  });

  it("a space known only by its subtype, or with no recorded version", async () => {
    await space({ workspaceSubtype: "crm" }, null);
    expect(await installed(resolved(ONE))).toBeUndefined();
    await space(has(null));
    expect(await installed(resolved(ONE))).toBeUndefined();
  });

  it("an extension recorded without a version, or not recorded at all", async () => {
    const packs = (list: object[]) => ({
      template: {
        slug: "sales",
        version: "h-x",
        state: "active",
        at: "t",
        packs: list,
      },
    });
    await space(packs([{ slug: "crm", version: null, installedAt: "t" }]));
    expect(await installed(resolved(ONE))).toBeUndefined();
    await space(packs([]));
    expect(await installed(resolved(ONE))).toBeUndefined();
  });

  it("a space whose record is whole is never read again; a partial one is", async () => {
    const recorded = (record: object) =>
      space({ ...has(versionOf(ONE)), templateGiven: { crm: record } });
    const record = { given: {}, unsure: ["kind:deal"] };
    await recorded({ ...record, knows: TEMPLATE_RECORD_KINDS });
    expect(await installed(resolved(ONE))).toBeUndefined();
    // As the first software to keep one wrote it, and one with a kind less.
    await recorded(record);
    expect(await proven(resolved(ONE))).toBeDefined();
    await recorded({ ...record, knows: TEMPLATE_RECORD_KINDS.slice(1) });
    expect(await proven(resolved(ONE))).toBeDefined();
  });
});

describe("the automations of the installed version", () => {
  const automation = async (over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    const row = { ...CHASE, ...over };
    await q(
      `insert into automations (id, workspace_id, created_by, name, status, trigger_type, trigger_config, flow_definition, metadata)
       values ($1,$2,$3,$4,'active',$5,$6::jsonb,$7::jsonb,'{"templateKey":"chase","installedByPackage":"crm"}'::jsonb)`,
      [
        id,
        WS,
        OWNER,
        row.name,
        row.triggerType,
        JSON.stringify(row.triggerConfig),
        JSON.stringify(row.flowDefinition),
      ]
    );
    return id;
  };
  const marked = async (id: string) =>
    "asInstalled" in
    (
      await q<{ m: object }>(
        `select metadata as m from automations where id = $1`,
        [id]
      )
    )[0]!.m;

  it("an archived one is here; one with no row is missing, and an update asks about it", async () => {
    await space(has(versionOf(ONE)));
    const id = await automation();
    await q(`update automations set status = 'archived' where id = $1`, [id]);
    expect((await proven(resolved(ONE)))!.option.automations).toEqual({
      here: ["automation:chase"],
      missing: [],
    });
    // Put away: its row says so, before an update and in it. A first install
    // brings it all the same: an extension put back has its automations.
    const archived = async (beforeUpdate: boolean) =>
      (
        await judgeTemplateAutomation({
          workspaceId: WS,
          packageSlug: "crm",
          automation: CHASE,
          playbooks: [],
          beforeUpdate,
        })
      ).verdict;
    expect(await archived(true)).toBe("removed");
    expect(await archived(false)).toBe("create");
    await q(
      `update workspaces set settings = jsonb_set(settings, '{templateGiven}', '{"crm":{"given":{"automations:":""},"unsure":[]}}'::jsonb) where id = $1`,
      [WS]
    );
    expect(await archived(true)).toBe("removed");
    expect(await archived(false)).toBe("removed");

    const verdict = async (record?: object, beforeUpdate = false) => {
      await space({
        ...has(versionOf(ONE)),
        ...(record ? { templateGiven: { crm: record } } : {}),
      });
      return (
        await judgeTemplateAutomation({
          workspaceId: WS,
          packageSlug: "crm",
          automation: CHASE,
          playbooks: [],
          beforeUpdate,
        })
      ).verdict;
    };
    const given = { "automations:": "" };
    expect(await verdict({ given, unsure: ["automation:chase"] })).toBe(
      "unsure"
    );
    expect(await verdict({ given, unsure: [] })).toBe("create");
    // No record at all: a page must not promise what the update, which writes
    // one first, will not do. An install has none either, and brings it.
    expect(await verdict(undefined, true)).toBe("unsure");
    expect(await verdict()).toBe("create");
  });

  it("one nobody changed is marked as the template's; one they changed is not", async () => {
    await space(has(versionOf(ONE)));
    const same = await automation();
    await markInstalledAutomations({
      workspaceId: WS,
      slug: "crm",
      installed: (await proven(resolved(ONE)))!,
    });
    expect(await marked(same)).toBe(true);

    await space(has(versionOf(ONE)));
    const theirs = await automation({ triggerConfig: { hour: 7 } });
    await markInstalledAutomations({
      workspaceId: WS,
      slug: "crm",
      installed: (await proven(resolved(ONE)))!,
    });
    expect(await marked(theirs)).toBe(false);
  });
});

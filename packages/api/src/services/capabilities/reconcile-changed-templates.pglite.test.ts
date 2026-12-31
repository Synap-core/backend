/**
 * A catalog publish reaches pods that already installed the pack.
 *
 * After each official catalog sync the api converges the installed
 * containers whose template the cache now holds at a DIFFERENT content hash
 * (`reconcileChangedCapabilityTemplates`, through the boot reconcile's own
 * door). Driven on PGlite (every schema table) with the template fetch
 * stubbed to the cached version:
 *   - only a container whose stamp differs from the cache is picked (not an
 *     up-to-date one, not one with no template key, not one whose template
 *     left the catalog);
 *   - the reconcile converges it: its stamp then equals the cache, and the
 *     next pass finds nothing;
 *   - a container the reconcile cannot converge is attempted ONCE per
 *     published version, not every ten minutes;
 *   - an enforced signature freeze of Synap's catalog pauses the pass
 *     (nothing fetched, nothing marked attempted) until it verifies again.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** The template the stubbed CP fetch serves, by key. */
  templates: new Map<string, Record<string, unknown>>(),
  fetched: [] as string[],
  /** Synap's catalog signature check, as the pod settings would hold it. */
  officialSignature: null as Record<string, unknown> | null,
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
    readMarketplaceSources: async () => ({
      sources: [],
      official: null,
      status: {},
      tombstones: {},
      officialSignature: h.officialSignature,
    }),
  };
});
vi.mock("./cp-template-client.js", () => ({
  fetchCPCapabilityTemplate: vi.fn(async (key: string) => {
    h.fetched.push(key);
    return h.templates.get(key) ?? null;
  }),
}));

/** Each activator pass a playbook write asked for: as a pod start or not. */
const passes = vi.hoisted(() => [] as boolean[]);
vi.mock("../playbooks/playbook-activators.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  convergePlaybookActivatorsSafely: async (i: { atStart?: boolean }) => {
    passes.push(i.atStart === true);
  },
}));

import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import {
  containersWithChangedTemplates,
  reconcileCapabilitiesToTemplates,
  reconcileChangedCapabilityTemplates,
  resetChangedTemplateAttempts,
} from "./reconcile-capabilities-to-templates.js";
import { changeAutomationsGiven } from "./automations-given.js";
import {
  answerMissingAutomations,
  readSkillReach,
  skillReachChoice,
} from "../package-updates/skill-reach.js";
import { DRIFT_COMPARATOR_VERSION } from "./capability-drift.js";

const U = "22222222-2222-2222-2222-222222222222";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function container(
  id: string,
  metadata: Record<string, unknown>
): Promise<void> {
  await q(
    `insert into capabilities (id, name, created_by, metadata) values ($1, $2, $3, $4::jsonb)`,
    [id, `C ${id.slice(-4)}`, U, JSON.stringify(metadata)]
  );
}
async function cached(slug: string, contentHash: string): Promise<void> {
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, content_hash, definition) values ('https://api.synap.live', 'capability', $1, $1, $2, $3::jsonb)`,
    [
      slug,
      contentHash,
      JSON.stringify({ key: slug, name: slug, tools: [], skills: [] }),
    ]
  );
  h.templates.set(slug, {
    key: slug,
    name: slug,
    tools: [],
    skills: [],
    contentHash,
  });
}
const stampOf = async (id: string) =>
  (
    await q<{ metadata: Record<string, unknown> }>(
      `select metadata from capabilities where id = $1`,
      [id]
    )
  ).rows[0]!.metadata;

const CHANGED = "aaaaaaaa-0000-4000-8000-000000000001";
const CURRENT = "aaaaaaaa-0000-4000-8000-000000000002";
const NO_KEY = "aaaaaaaa-0000-4000-8000-000000000003";
const GONE = "aaaaaaaa-0000-4000-8000-000000000004";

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
  expect(seen.has("capabilities")).toBe(true);
  expect(seen.has("cp_catalog_cache")).toBe(true);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from capabilities; delete from cp_catalog_cache;`
  );
  h.templates.clear();
  h.fetched.length = 0;
  resetChangedTemplateAttempts();
  await cached("apify", "h-new");
  await cached("other", "h-same");
  await container(CHANGED, {
    templateKey: "apify",
    contentHash: "h-old",
    comparatorVersion: DRIFT_COMPARATOR_VERSION,
  });
  await container(CURRENT, {
    templateKey: "other",
    contentHash: "h-same",
    comparatorVersion: DRIFT_COMPARATOR_VERSION,
  });
  await container(NO_KEY, {});
  await container(GONE, { templateKey: "retired-pack", contentHash: "h-x" });
});

describe("after a catalog publish, installed templates converge", () => {
  it("picks only the container whose template changed", async () => {
    expect((await containersWithChangedTemplates()).map((c) => c.id)).toEqual([
      CHANGED,
    ]);
  });

  it("converges it through the reconcile door: its stamp then matches, the next pass finds nothing", async () => {
    const report = await reconcileChangedCapabilityTemplates();
    expect(report?.checked).toBe(1);
    expect(h.fetched).toEqual(["apify"]);
    expect(await stampOf(CHANGED)).toMatchObject({
      templateKey: "apify",
      contentHash: "h-new",
      comparatorVersion: DRIFT_COMPARATOR_VERSION,
    });
    expect(await containersWithChangedTemplates()).toEqual([]);
    expect(await reconcileChangedCapabilityTemplates()).toBeNull();
  });

  it("a container that cannot converge is attempted once per published version", async () => {
    // The template fetch fails: the reconcile skips it, the stamp stays old.
    h.templates.delete("apify");
    await reconcileChangedCapabilityTemplates();
    expect(h.fetched).toEqual(["apify"]);
    expect(await reconcileChangedCapabilityTemplates()).toBeNull();
    expect(h.fetched).toEqual(["apify"]);
    // A NEWER publish is a new attempt.
    await q(
      `update cp_catalog_cache set content_hash = 'h-newer' where slug = 'apify'`
    );
    await reconcileChangedCapabilityTemplates();
    expect(h.fetched).toEqual(["apify", "apify"]);
  });

  it("an enforced signature freeze pauses every automatic update until the index verifies", async () => {
    const env = { ...process.env };
    const { generateKeyPairSync } = await import("node:crypto");
    const jwk = generateKeyPairSync("ed25519").publicKey.export({
      format: "jwk",
    }) as { x: string };
    process.env.SYNAP_CATALOG_PUBLIC_KEYS = Buffer.from(
      jwk.x,
      "base64url"
    ).toString("base64");
    process.env.SYNAP_CATALOG_ENFORCE_SIGNATURE = "1";
    try {
      const signature = (state: string) => ({
        state,
        lastCheckAt: new Date().toISOString(),
        lastOkAt: new Date().toISOString(),
        validUntil: new Date(Date.now() + 864e5).toISOString(),
        keysVersion: null,
        keyFingerprint: null,
        packageCount: 1,
        unverifiedRows: 0,
        message: "The index is not signed by a key this pod trusts for it.",
      });
      h.officialSignature = signature("bad_signature");
      expect(await reconcileChangedCapabilityTemplates()).toBeNull();
      expect(h.fetched).toEqual([]);
      // Verified again: the container converges (it was never marked attempted).
      h.officialSignature = signature("ok");
      expect((await reconcileChangedCapabilityTemplates())?.checked).toBe(1);
      expect(h.fetched).toEqual(["apify"]);
    } finally {
      process.env = env;
      h.officialSignature = null;
    }
  });
});

describe("what a new version starts by itself waits for a person", () => {
  const WS = "33333333-3333-4333-8333-333333333333";
  const PACK = "aaaaaaaa-0000-4000-8000-000000000005";
  const automation = (name: string) => ({
    name,
    triggerType: "manual",
    triggerConfig: {},
    flowDefinition: {
      nodes: [
        {
          id: "trigger",
          type: "trigger",
          position: { x: 0, y: 0 },
          data: { triggerType: "manual", label: "Start", config: {} },
        },
      ],
      edges: [],
    },
    status: "active",
  });
  const names = async () =>
    (
      await q<{ name: string }>(`select name from automations order by name`)
    ).rows.map((r) => r.name);

  beforeEach(async () => {
    await h.client!.exec(
      `delete from automations; delete from playbooks; delete from capabilities; delete from workspaces; delete from workspace_members; delete from users; delete from skills; delete from links;`
    );
    await q(`insert into users (id, email) values ($1, 'o@x.test')`, [U]);
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
      [WS, U]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(),$1,$2,'owner')`,
      [WS, U]
    );
    await cached("pack", "h-new");
    await q(
      `insert into capabilities (id, name, created_by, workspace_id, template_key, metadata) values ($1,'pack',$2,$3,'pack',$4::jsonb)`,
      [
        PACK,
        U,
        WS,
        JSON.stringify({
          templateKey: "pack",
          contentHash: "h-old",
          comparatorVersion: DRIFT_COMPARATOR_VERSION,
        }),
      ]
    );
    h.templates.set("pack", {
      ...h.templates.get("pack")!,
      automations: [automation("Nightly sync")],
    });
  });

  const apply = () =>
    reconcileCapabilitiesToTemplates({
      containerIds: [PACK],
      applyNotifyPolicy: true,
    });
  const offered = async () =>
    (await reconcileCapabilitiesToTemplates()).updatesAvailable;

  it("the timer and a start create nothing and keep the update offered; the person's Apply creates a new one", async () => {
    // The record of what it gave says this one is new.
    await changeAutomationsGiven(PACK, () => ({}));
    const timer = await reconcileChangedCapabilityTemplates();
    expect(timer?.updatesAvailable[0]?.reason).toContain("Nightly sync");
    expect(await names()).toEqual([]);
    expect(await stampOf(PACK)).toMatchObject({ contentHash: "h-old" });

    const start = await reconcileCapabilitiesToTemplates();
    expect(start.updatesAvailable[0]?.reason).toContain("Nightly sync");
    expect(await names()).toEqual([]);

    const accepted = await apply();
    expect(accepted.conflicts).toEqual([]);
    expect(accepted.updatesAvailable).toEqual([]);
    expect(await names()).toEqual(["Nightly sync"]);
    expect(await stampOf(PACK)).toMatchObject({ contentHash: "h-new" });
    expect(await offered()).toEqual([]);
  });

  it.each([
    ["ticked", ["Nightly sync"]],
    ["left unticked", []],
  ])(
    "with no record, an Apply that asked nothing says what waits and stays offered, until it is answered: %s",
    async (said, made) => {
      // Twice: what it says is not lost by the first.
      for (const _again of [1, 2]) {
        const { updatesAvailable, conflicts } = await apply();
        expect(conflicts).toEqual([]);
        expect(updatesAvailable.map((u) => u.reason)).toEqual([
          'waits for your choice: Automation "Nightly sync" (new, or removed by you). Review this update to choose.',
        ]);
        expect(await names()).toEqual([]);
        expect(await stampOf(PACK)).toMatchObject({ contentHash: "h-old" });
      }
      // The box its page draws, and the answer sent from it.
      const boxes = await readSkillReach([
        {
          slug: "pack",
          definition: h.templates.get("pack") as never,
          containerIds: [PACK],
        },
      ]);
      expect(boxes.map(skillReachChoice)).toEqual([
        expect.objectContaining({
          label: 'Automation "Nightly sync"',
          suggested: false,
        }),
      ]);
      await answerMissingAutomations(
        boxes,
        new Set(said === "ticked" ? [boxes[0]!.id] : [])
      );
      expect((await apply()).updatesAvailable).toEqual([]);
      expect(await names()).toEqual(made);
      expect(await stampOf(PACK)).toMatchObject({ contentHash: "h-new" });
      expect(await offered()).toEqual([]);
    }
  );

  it("one a person deleted for sure is not announced by the next version, nor made", async () => {
    await changeAutomationsGiven(PACK, () => ({ "Nightly sync": "given" }));
    expect(await offered()).toEqual([]);
    expect((await apply()).updatesAvailable).toEqual([]);
    expect(await names()).toEqual([]);
  });

  describe("a new version of a capability", () => {
    const note = (code: string) => ({
      name: "Notes",
      kind: "instruction",
      scope: "workspace",
      description: "d",
      code,
    });
    const published = (code: string) =>
      h.templates.set("pack", {
        ...h.templates.get("pack")!,
        automations: [],
        playbooks: [
          { name: "By hand", goalTemplate: "Work", status: "active" },
        ],
        skills: [note(code)],
      });
    const notes = async () =>
      (
        await q<{ body: string }>(
          `select coalesce(body, code) as body from skills`
        )
      ).rows.map((r) => r.body);

    it("a start and a catalog sync write nothing of it, and it stays offered until a person's Apply", async () => {
      published("Read the notes.");
      for (const pass of [
        reconcileChangedCapabilityTemplates,
        reconcileCapabilitiesToTemplates,
      ]) {
        const report = (await pass())!;
        expect(report.conflicts).toEqual([]);
        expect(report.applied).toEqual([]);
        expect(report.updatesAvailable.map((u) => u.name)).toEqual(["pack"]);
        expect(await notes()).toEqual([]);
        expect(await stampOf(PACK)).toMatchObject({ contentHash: "h-old" });
      }
      expect((await apply()).updatesAvailable).toEqual([]);
      expect(await notes()).toEqual(["Read the notes."]);
      expect(await stampOf(PACK)).toMatchObject({ contentHash: "h-new" });
    });

    it("an operator's own pass lands it; what starts by itself still waits", async () => {
      published("Read the notes.");
      h.templates.set("pack", {
        ...h.templates.get("pack")!,
        automations: [automation("Nightly sync")],
      });
      const report = await reconcileCapabilitiesToTemplates({
        personAsked: true,
      });
      expect(report.applied.map((a) => a.name)).toEqual(["pack"]);
      expect(await notes()).toEqual(["Read the notes."]);
      expect(await names()).toEqual([]);
      expect(await stampOf(PACK)).toMatchObject({ contentHash: "h-old" });
    });

    it("what the pod now reads better of the version it has is no new version: a start still lands it", async () => {
      published("Read the notes.");
      await q(
        `update capabilities set metadata = metadata || '{"contentHash":"h-new","comparatorVersion":1}'::jsonb where id = $1`,
        [PACK]
      );
      const report = await reconcileCapabilitiesToTemplates();
      expect(report.updatesAvailable).toEqual([]);
      expect(await notes()).toEqual(["Read the notes."]);
    });
  });
});

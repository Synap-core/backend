/**
 * Agent template UPDATES on PGlite: a newer catalog version of an installed
 * agent template is the same field-level keep/drop diff every standalone kind
 * gets (kind `agent` of `reconcile-standalone-configs-to-templates.ts`),
 * written through its governed door (`updateAgentTemplate`). Rows are
 * installed by the real `installAgentTemplate`, so the baseline is the one
 * install writes. Stubbed: the catalog lookup and its signature, the pod
 * owner, and governance (a stub that proposes an agent's write when the door
 * asks for it with `forcePropose`, and grants everything else).
 *
 * Pinned:
 *  - the plan's state per field: untouched → updates, the person's edit →
 *    yours, both changed → both;
 *  - the start-up pass advances untouched fields, keeps the person's, and
 *    never applies `wake` (a manual field): it stays in the plan, and the
 *    version is not stamped, so the update stays listed;
 *  - a person's apply applies `wake`; a `wake.program` change is refused, and
 *    "mine" keeps it;
 *  - an agent's apply of `wake` is proposed and writes nothing; of a field
 *    that is not a person's it goes to the gate as any write does;
 *  - a malformed update is refused at the write;
 *  - approving the agent's proposal replays the door as the approver;
 *  - a change of wake or run clears the run mark (tried_hash, tried_at), and
 *    the old wake brought back is still not tried; any other update keeps it.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  catalogs: {} as Record<string, Record<string, unknown>>,
  owner: "00000000-0000-4000-8000-0000000000aa",
  gate: [] as Array<Record<string, unknown>>,
  approved: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => undefined,
      emitCompleted: async () => undefined,
    },
  };
});
// Governance stub: an agent's write the door flags `forcePropose` is
// proposed; every other write is granted (so the flag is what decides).
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: vi.fn(async (opts: Record<string, unknown>) => {
    h.gate.push(opts);
    return opts.agentUserId && opts.forcePropose
      ? { granted: false, proposalId: "11111111-1111-4111-8111-111111111111" }
      : { granted: true };
  }),
}));
vi.mock("../capabilities/marketplace-install.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookupCatalogEntry: async (_kind: string, slug: string) =>
    h.catalogs[slug] ?? null,
}));
vi.mock(
  "../capabilities/official-catalog-trust.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    admitOfficialDefinition: async () => ({ admitted: true }),
  })
);
vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => userId === h.owner,
}));
vi.mock("../capabilities/pod-owner.js", () => ({
  resolvePodOwnerUserId: async () => h.owner,
  resolvePodAdminUserIds: async () => [h.owner],
}));
vi.mock("../package-updates/capability-update-proposal.js", () => ({
  isPackageUpdateProposalApproved: async () => false,
  markPackageUpdateProposalApproved: async (id: string) => {
    h.approved.push(id);
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db } from "@synap/database";
import type { Context } from "../../types/context.js";
import {
  HELD_FOR_A_PERSON,
  reconcileStandaloneConfigsToTemplates,
} from "../capabilities/reconcile-standalone-configs-to-templates.js";
import { readMarketSource } from "../capabilities/market-source.js";
import {
  getPackageUpdatePlan,
  listPackageUpdates,
} from "../package-updates/plan.js";
import { applyPackageUpdate } from "../package-updates/apply.js";
import { listPackageUpdateReceipts } from "../package-updates/receipts.js";
import { installAgentTemplate } from "./install.js";
import { officialMarketSource } from "../capabilities/market-sources.js";
import { OFFICIAL_VENDOR_SLUG } from "@synap-core/types/marketplace-source";
import {
  loadInstalledAgentTemplates,
  loadServedAgentTemplates,
} from "./installed.js";
import {
  templateRunHash,
  type AgentTemplateWake,
} from "@synap-core/types/agent-template";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerPackageUpdateExecutors } from "../../routers/proposals/executors/package-update.js";

const AGENT = randomUUID();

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
      c.name === "created_at" ||
      c.name === "updated_at" ||
      c.name === "timestamp"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const WAKE_CLAUDE = {
  program: "claude",
  args: ["-p", "{prompt}"],
  params: { prompt: { type: "text", required: true } },
};
const CLAUDE_V1 = {
  name: "Claude Code",
  agent: {
    harness: "claude-code",
    worker: true,
    tried: false,
    detect: { bins: ["claude"] },
    wake: WAKE_CLAUDE,
    practices: { skills: ["synap"] },
  },
};
// The catalog's next version: `tried` (untouched on the pod) advances,
// `detect` was edited by both, `wake` changes its arguments.
const CLAUDE_V2 = {
  name: "Claude Code",
  agent: {
    ...CLAUDE_V1.agent,
    tried: true,
    detect: { bins: ["claude"], homePaths: [".claude"] },
    wake: { ...WAKE_CLAUDE, args: ["-p", "{prompt}", "--verbose"] },
  },
};
const WAKE_HERMES = {
  program: "hermes",
  args: ["chat", "-q", "{prompt}"],
  params: { prompt: { type: "text", required: true } },
};
const HERMES_V1 = {
  name: "Hermes Agent",
  agent: { harness: "hermes", worker: true, tried: true, wake: WAKE_HERMES },
};
const hermes = (agent: Record<string, unknown>) => ({
  name: "Hermes Agent",
  agent: { ...HERMES_V1.agent, ...agent },
});
const WAKE_HERMES_V2 = { ...WAKE_HERMES, args: ["chat", "-Q", "{prompt}"] };

// One of Synap's own templates: the official source, the official vendor.
const catalog = (version: string, definition: Record<string, unknown>) => ({
  source: officialMarketSource().cacheKey,
  vendor: OFFICIAL_VENDOR_SLUG,
  version,
  name: definition.name,
  definition,
});
// Listed by the official source, published by another vendor (#1754).
const thirdParty = (version: string, definition: Record<string, unknown>) => ({
  ...catalog(version, definition),
  vendor: "acme",
});

let CLAUDE_ID = "";
let HERMES_ID = "";

interface Row {
  name: string;
  tried: boolean;
  aliases: string[];
  detect: unknown;
  wake: unknown;
  practices: unknown;
  metadata: Record<string, unknown>;
}
async function row(id: string): Promise<Row> {
  const { rows } = await q<Row>(
    `select name, tried, aliases, detect, wake, practices, metadata from agent_templates where id = $1`,
    [id]
  );
  return rows[0]!;
}

const person = (): Context =>
  ({
    db,
    authenticated: true,
    userId: h.owner,
    workspaceId: null,
    workspaceRole: "owner",
  }) as unknown as Context;
const agent = (): Context =>
  ({ ...person(), agentUserId: AGENT }) as unknown as Context;

// The field names of a report line ("updated: [a,b]"), in one order.
const namesOf = (reason: string) =>
  /\[(.*)\]$/.exec(reason)![1]!.split(",").sort();

const fieldState = async (slug: string) =>
  Object.fromEntries(
    (await getPackageUpdatePlan(slug)).rows[0]!.fields.map((f) => [
      f.key,
      f.state,
    ])
  );

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  // install's conflict target.
  await h.client!.exec(
    `create unique index agent_templates_slug_unique on agent_templates (slug)`
  );
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [h.owner]);
  registerPackageUpdateExecutors();
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(`delete from agent_templates; delete from events;`);
  h.gate.length = 0;
  h.approved.length = 0;
  const install = async (slug: string, def: Record<string, unknown>) => {
    const res = await installAgentTemplate({
      slug,
      packageSlug: slug,
      packageVersion: "h-1",
      official: true,
      name: def.name as string,
      definition: def,
    });
    if (res.status !== "installed") throw new Error(`install ${slug}`);
    return res.id;
  };
  CLAUDE_ID = await install("claude-code", CLAUDE_V1);
  HERMES_ID = await install("hermes", HERMES_V1);
  // The person's own edits since install.
  await q(
    `update agent_templates set practices = $1::jsonb, detect = $2::jsonb where id = $3`,
    [
      JSON.stringify({ skills: ["synap", "house-style"] }),
      JSON.stringify({ bins: ["claude", "claude-code"] }),
      CLAUDE_ID,
    ]
  );
  h.catalogs = {
    "claude-code": catalog("h-2", CLAUDE_V2),
    hermes: catalog("h-2", hermes({ wake: WAKE_HERMES_V2 })),
  };
});

describe("the update plan of an agent template", () => {
  it("names each field's state: untouched updates, the person's stays yours, both changed", async () => {
    const plan = await getPackageUpdatePlan("claude-code");
    expect(plan).toMatchObject({
      kind: "agent",
      comparedBy: "field",
      installedVersion: "h-1",
      latestVersion: "h-2",
      counts: { updates: 2, yours: 1, both: 1, same: 18 },
      needs: "choice",
    });
    expect(plan.rows[0]).toMatchObject({ rowKind: "agent", rowId: CLAUDE_ID });
    expect(await fieldState("claude-code")).toEqual({
      name: "same",
      harness: "same",
      aliases: "same",
      worker: "same",
      tried: "updates",
      detect: "both",
      installPackage: "same",
      wake: "updates",
      practices: "yours",
      toolProfile: "same",
      toolGroups: "same",
      // 0496: declared by neither version, compared all the same.
      mcp: "same",
      home: "same",
      accepts: "same",
      run: "same",
      requires: "same",
      timeoutSeconds: "same",
      launch: "same",
      reopen: "same",
      doors: "same",
      mark: "same",
      connect: "same",
    });
    const wake = plan.rows[0]!.fields.find((f) => f.key === "wake")!;
    expect(wake.label).toBe("How a computer starts it");
    expect(wake.desired).toEqual(CLAUDE_V2.agent.wake);
  });

  it("is listed among the pod's updates", async () => {
    const list = await listPackageUpdates();
    expect(list.updates.map((u) => u.slug).sort()).toEqual([
      "claude-code",
      "hermes",
    ]);
    expect(list.installed.find((p) => p.slug === "hermes")).toMatchObject({
      kind: "agent",
      hasUpdate: true,
    });
  });
});

describe("the start-up pass", () => {
  it("writes no field of Synap's own template, the same program included: it stays listed", async () => {
    const before = await row(HERMES_ID);
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "automatic" },
    });
    expect(report.updated).toEqual([]);
    expect(await row(HERMES_ID)).toEqual(before);
    expect(await listPackageUpdateReceipts({ slug: "hermes" })).toEqual([]);
    expect((await listPackageUpdates()).updates.map((u) => u.slug)).toContain(
      "hermes"
    );
  });
});

describe("an operator's own pass", () => {
  it("keeps the person's fields, applies the same-program wake on its own, and holds tried for a person", async () => {
    const report = await reconcileStandaloneConfigsToTemplates({
      packageSlugs: ["claude-code"],
      receipt: { source: "person" },
    });
    expect(report.updated).toEqual([
      expect.objectContaining({ id: CLAUDE_ID, reason: "updated: [wake]" }),
    ]);
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [tried]`,
    ]);

    const r = await row(CLAUDE_ID);
    expect(r.tried).toBe(false);
    expect(r.wake).toEqual(CLAUDE_V2.agent.wake);
    expect(r.practices).toEqual({ skills: ["synap", "house-style"] });
    expect(r.detect).toEqual({ bins: ["claude", "claude-code"] });
    const source = readMarketSource(r.metadata)!;
    expect(source.baseline.tried).toBe(false);
    expect(source.baseline.wake).toEqual(CLAUDE_V2.agent.wake);

    // Tried still waits for a person; the wake is done.
    expect(await fieldState("claude-code")).toMatchObject({
      tried: "updates",
      wake: "same",
    });
    // The wake came with an Undo receipt, filed as an automatic update.
    expect(
      (await listPackageUpdateReceipts({ slug: "claude-code" })).map(
        (x) => x.changes
      )
    ).toEqual([
      [
        {
          rowKind: "agent",
          rowId: CLAUDE_ID,
          field: "wake",
          before: WAKE_CLAUDE,
          after: CLAUDE_V2.agent.wake,
        },
      ],
    ]);
  });

  it("a catalog wake change alone (same program): applied with a receipt, version stamped, no longer listed", async () => {
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated.map((e) => e.reason)).toEqual(["updated: [wake]"]);
    expect(report.skipped).toEqual([]);
    const r = await row(HERMES_ID);
    expect(r.wake).toEqual(WAKE_HERMES_V2);
    expect(readMarketSource(r.metadata)!.packageVersion).toBe("h-2");
    expect(
      (await listPackageUpdates()).updates.map((u) => u.slug)
    ).not.toContain("hermes");

    // The receipt carries the Undo: the wake goes back.
    const [receipt] = await listPackageUpdateReceipts({ slug: "hermes" });
    expect(receipt).toBeDefined();
    const { undoPackageUpdate } = await import("../package-updates/apply.js");
    expect((await undoPackageUpdate(person(), receipt!.id)).status).toBe(
      "applied"
    );
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
  });

  it("a catalog change of wake.program stays a person's: held, nothing written, no version stamped, still listed", async () => {
    h.catalogs.hermes = catalog(
      "h-3",
      hermes({ wake: { ...WAKE_HERMES, program: "hermes-agent" } })
    );
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated).toEqual([]);
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [wake]`,
    ]);
    const r = await row(HERMES_ID);
    expect(r.wake).toEqual(WAKE_HERMES);
    expect(readMarketSource(r.metadata)!.packageVersion).toBe("h-1");
    expect(await listPackageUpdateReceipts({ slug: "hermes" })).toEqual([]);
    expect(
      (await listPackageUpdates()).updates.find((u) => u.slug === "hermes")
    ).toMatchObject({ counts: { updates: 1 } });
  });

  it("a person's edit of the wake is never overwritten by the same-program update", async () => {
    const MINE = { ...WAKE_HERMES, args: ["chat", "-q", "{prompt}", "-v"] };
    const { updateAgentTemplate } = await import("./update.js");
    await updateAgentTemplate(person(), {
      id: HERMES_ID,
      fields: { wake: MINE },
    });
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated).toEqual([]);
    expect(report.ownerOwnedSkipped).toHaveLength(1);
    expect((await row(HERMES_ID)).wake).toEqual(MINE);
  });

  it("a template that is not Synap's own keeps its wake update for a person, even with the same program", async () => {
    await q(`update agent_templates set official = false where id = $1`, [
      HERMES_ID,
    ]);
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated).toEqual([]);
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [wake]`,
    ]);
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
  });

  it("a catalog that gives Hermes a tool surface: applied as an untouched field (d812debd)", async () => {
    h.catalogs = {
      ...h.catalogs,
      hermes: catalog(
        "h-2",
        hermes({ toolProfile: "entry", toolGroups: ["read"] })
      ),
    };
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated).toEqual([
      expect.objectContaining({
        id: HERMES_ID,
        reason: "updated: [toolGroups,toolProfile]",
      }),
    ]);
    const { rows } = await q<{ tool_profile: string; tool_groups: unknown }>(
      `select tool_profile, tool_groups from agent_templates where id = $1`,
      [HERMES_ID]
    );
    expect(rows[0]).toEqual({ tool_profile: "entry", tool_groups: ["read"] });
  });

  it("applying the surface to the template writes no key: existing agents' keys list what they listed (d812debd)", async () => {
    const hermesAgent = randomUUID();
    await q(
      `insert into users (id, email, agent_type) values ($1, $2, 'hermes')`,
      [hermesAgent, `${hermesAgent}@x.test`]
    );
    await q(
      `insert into api_keys (id, user_id, key_type, tool_profile, tool_groups)
       values ($1, $2, 'hub_inbound', 'entry', '{}'), ($3, $2, 'hub_inbound', null, '{}')`,
      [randomUUID(), hermesAgent, randomUUID()]
    );
    const keys = () =>
      q(`select * from api_keys order by id`).then((r) => r.rows);
    const before = await keys();
    expect(before.length).toBeGreaterThanOrEqual(2);

    h.catalogs = {
      ...h.catalogs,
      hermes: catalog(
        "h-2",
        hermes({ toolProfile: "entry", toolGroups: ["read"] })
      ),
    };
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    // The template row did change…
    expect(report.updated.map((e) => e.reason)).toEqual([
      "updated: [toolGroups,toolProfile]",
    ]);
    // …and not one key did.
    expect(await keys()).toEqual(before);
  });

  it("a template installed before 0407: its baseline lacks the surface; 0407 fills it, and the same update applies", async () => {
    // The row as an earlier build installed it: no surface in the baseline.
    await q(
      `update agent_templates
       set metadata = metadata #- '{marketSource,baseline,toolProfile}' #- '{marketSource,baseline,toolGroups}'
       where id = $1`,
      [HERMES_ID]
    );
    h.catalogs = {
      ...h.catalogs,
      hermes: catalog(
        "h-2",
        hermes({ toolProfile: "entry", toolGroups: ["read"] })
      ),
    };
    const sql = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../database/migrations/0407_agent_template_tool_surface.sql",
          import.meta.url
        )
      ),
      "utf8"
    );
    await h.client!.exec(sql.slice(sql.indexOf("UPDATE")));
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.ownerOwnedSkipped).toEqual([]);
    expect(report.updated.map((e) => e.reason)).toEqual([
      "updated: [toolGroups,toolProfile]",
    ]);
  });

  it("the dry run says the same as the plan: the wake would apply (PARITY)", async () => {
    const report = await reconcileStandaloneConfigsToTemplates({
      dryRun: true,
      packageSlugs: ["hermes"],
    });
    expect(report.updated.map((e) => e.reason)).toEqual([
      "would update: [wake]",
    ]);
    expect(report.skipped).toEqual([]);
    expect((await fieldState("hermes")).wake).toBe("updates");
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
  });
});

describe("review of #1757: tried and the person-only fields", () => {
  it("a template another vendor publishes never takes tried from the catalog: the plan (a person's apply reads it) and the operator's pass", async () => {
    // Claude Code v2 says tried: true; here it is not Synap's own.
    h.catalogs["claude-code"] = thirdParty("h-2", CLAUDE_V2);
    expect((await fieldState("claude-code")).tried).toBe("same");
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["claude-code"],
    });
    expect(report.updated).toEqual([]);
    expect((await row(CLAUDE_ID)).tried).toBe(false);
  });

  it("Synap's own template still takes the catalog's tried (the same update)", async () => {
    expect((await fieldState("claude-code")).tried).toBe("updates");
  });

  it("the pass applies a first mcp on its own and holds run for a person; a person's apply writes run", async () => {
    const RUN = {
      output: "text",
      verdict: "exit-code",
      mcpArgs: ["--mcp", "{mcpConfig}"],
    };
    const MCP = {
      config: "~/.hermes/config.yaml",
      format: "yaml",
      key: "mcp_servers",
    };
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({ run: RUN, mcp: MCP, timeoutSeconds: 3600 })
    );
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    // timeoutSeconds is no person's field; mcp is a person's only when its
    // file changes, and this template had none yet (same program: the CLI
    // writes it under the program's own home).
    expect(report.updated.map((e) => e.id)).toEqual([HERMES_ID]);
    expect(namesOf(report.updated[0]!.reason)).toEqual([
      "mcp",
      "timeoutSeconds",
    ]);
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [run]`,
    ]);
    const before = await q<{ run: unknown; mcp: unknown }>(
      `select run, mcp from agent_templates where id = $1`,
      [HERMES_ID]
    );
    expect(before.rows[0]).toEqual({ run: null, mcp: MCP });

    const res = await applyPackageUpdate(person(), {
      slug: "hermes",
      expectedVersion: "h-2",
    });
    expect(res.status).toBe("applied");
    const after = await q<{ run: unknown; mcp: unknown }>(
      `select run, mcp from agent_templates where id = $1`,
      [HERMES_ID]
    );
    expect(after.rows[0]).toEqual({ run: RUN, mcp: MCP });
  });
});

describe("the same-program split of the person-only fields (D3)", () => {
  const MCP = {
    config: "~/.hermes/config.yaml",
    format: "yaml",
    key: "mcp_servers",
  };
  const LOGIN = { program: "hermes", args: ["auth", "status"], okExit: 0 };
  // The template as an earlier catalog version installed it: mcp and requires
  // set, the baseline knowing them (untouched since).
  const giveHermes = async () => {
    for (const [col, key, v] of [
      ["mcp", "mcp", MCP],
      ["requires", "requires", { login: LOGIN }],
    ] as const) {
      await q(
        `update agent_templates set ${col} = $1::jsonb,
           metadata = jsonb_set(metadata, '{marketSource,baseline,${key}}', $1::jsonb) where id = $2`,
        [JSON.stringify(v), HERMES_ID]
      );
    }
  };
  const column = async (col: "mcp" | "requires") =>
    (
      await q<{ v: unknown }>(
        `select ${col} as v from agent_templates where id = $1`,
        [HERMES_ID]
      )
    ).rows[0]!.v;

  it("an mcp change that keeps the file applies on its own, with an Undo receipt", async () => {
    await giveHermes();
    const NEXT = { ...MCP, key: "mcp.servers" };
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({ mcp: NEXT, requires: { login: LOGIN } })
    );
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated.map((e) => e.reason)).toEqual(["updated: [mcp]"]);
    expect(report.skipped).toEqual([]);
    expect(await column("mcp")).toEqual(NEXT);
    const [receipt] = await listPackageUpdateReceipts({ slug: "hermes" });
    expect(receipt!.changes).toEqual([
      {
        rowKind: "agent",
        rowId: HERMES_ID,
        field: "mcp",
        before: MCP,
        after: NEXT,
      },
    ]);
    const { undoPackageUpdate } = await import("../package-updates/apply.js");
    expect((await undoPackageUpdate(person(), receipt!.id)).status).toBe(
      "applied"
    );
    expect(await column("mcp")).toEqual(MCP);
  });

  it("an mcp change of the file stays a person's: held, nothing written", async () => {
    await giveHermes();
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({
        mcp: { ...MCP, config: "~/.elsewhere/config.yaml" },
        requires: { login: LOGIN },
      })
    );
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated).toEqual([]);
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [mcp]`,
    ]);
    expect(await column("mcp")).toEqual(MCP);
  });

  it("a sign-in check's arguments apply on their own; another program stays a person's", async () => {
    await giveHermes();
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({
        mcp: MCP,
        requires: { login: { ...LOGIN, args: ["login", "--check"] } },
      })
    );
    let report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated.map((e) => e.reason)).toEqual([
      "updated: [requires]",
    ]);

    h.catalogs.hermes = catalog(
      "h-3",
      hermes({
        mcp: MCP,
        requires: { login: { program: "other", args: [], okExit: 0 } },
      })
    );
    report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated).toEqual([]);
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [requires]`,
    ]);
    expect(await column("requires")).toEqual({
      login: { ...LOGIN, args: ["login", "--check"] },
    });
  });

  it("a person's edit of the mcp is never overwritten", async () => {
    await giveHermes();
    const MINE = { ...MCP, key: "my.servers" };
    await q(`update agent_templates set mcp = $1::jsonb where id = $2`, [
      JSON.stringify(MINE),
      HERMES_ID,
    ]);
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({
        mcp: { ...MCP, key: "mcp.servers" },
        requires: { login: LOGIN },
      })
    );
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated).toEqual([]);
    expect(report.ownerOwnedSkipped).toHaveLength(1);
    expect(await column("mcp")).toEqual(MINE);
  });

  it("harness-routing and launch fields never auto-apply: aliases, doors, tried are held", async () => {
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({ aliases: ["hermes-x"], doors: ["account", "pod"], tried: false })
    );
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated).toEqual([]);
    expect(report.skipped).toHaveLength(1);
    expect(report.skipped[0]!.reason).toMatch(HELD_FOR_A_PERSON);
    expect(namesOf(report.skipped[0]!.reason)).toEqual([
      "aliases",
      "doors",
      "tried",
    ]);
  });
});

describe("0575 — connect is copy text, mark is a name (decision: official applies, a stranger's waits)", () => {
  const CONNECT = {
    needsComputer: false,
    address: "managed",
    method: "steps",
    steps: ["Open the settings.", "Add {mcpUrl} as {name}."],
    checked: "2026-12-20",
  };
  const reconcileHermes = () =>
    reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
  const stored = async () =>
    (
      await q<{ mark: string | null; connect: unknown }>(
        `select mark, connect from agent_templates where id = $1`,
        [HERMES_ID]
      )
    ).rows[0]!;

  it("an official template's new connect applies on its own, with an Undo receipt", async () => {
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({ wake: WAKE_HERMES, connect: CONNECT })
    );
    const report = await reconcileHermes();
    expect(report.updated.map((e) => e.reason)).toEqual(["updated: [connect]"]);
    expect(report.skipped).toEqual([]);
    expect((await stored()).connect).toEqual(CONNECT);
    const [receipt] = await listPackageUpdateReceipts({ slug: "hermes" });
    expect(receipt!.changes).toEqual([
      {
        rowKind: "agent",
        rowId: HERMES_ID,
        field: "connect",
        before: null,
        after: CONNECT,
      },
    ]);
  });

  it("an official template with no wake takes its connect on its own too", async () => {
    const id = (await installAgentTemplate({
      slug: "chatgpt",
      packageSlug: "chatgpt",
      packageVersion: "h-1",
      official: true,
      name: "ChatGPT",
      definition: {
        name: "ChatGPT",
        agent: { harness: "chatgpt", worker: false, tried: false },
      },
    })) as { id: string };
    h.catalogs.chatgpt = catalog("h-2", {
      name: "ChatGPT",
      agent: {
        harness: "chatgpt",
        worker: false,
        tried: false,
        connect: CONNECT,
      },
    });
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["chatgpt"],
    });
    expect(report.updated.map((e) => e.reason)).toEqual(["updated: [connect]"]);
    expect(
      (
        await q<{ connect: unknown }>(
          `select connect from agent_templates where id = $1`,
          [id.id]
        )
      ).rows[0]!.connect
    ).toEqual(CONNECT);
  });

  it("a connect rides along when the wake's program changes: the wake is held, the connect applies", async () => {
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({
        wake: { ...WAKE_HERMES, program: "hermes-agent" },
        connect: CONNECT,
      })
    );
    const report = await reconcileHermes();
    expect(report.updated.map((e) => e.reason)).toEqual(["updated: [connect]"]);
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [wake]`,
    ]);
    expect((await stored()).connect).toEqual(CONNECT);
  });

  it("a template that is not Synap's own holds its connect for a person", async () => {
    await q(`update agent_templates set official = false where id = $1`, [
      HERMES_ID,
    ]);
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({ wake: WAKE_HERMES, connect: CONNECT })
    );
    const report = await reconcileHermes();
    expect(report.updated).toEqual([]);
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [connect]`,
    ]);
    expect((await stored()).connect).toBeNull();
  });

  it("a catalog row another vendor publishes holds its connect for a person, on Synap's own template", async () => {
    // The reason also names `tried` (held for a person on any row another
    // vendor publishes, seen in CI); the new fact is that `connect` joins it
    // instead of applying.
    h.catalogs.hermes = thirdParty(
      "h-2",
      hermes({ wake: WAKE_HERMES, connect: CONNECT })
    );
    const report = await reconcileHermes();
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [tried,connect]`,
    ]);
    expect((await stored()).connect).toBeNull();
  });

  it("mark is not person-only: a name applies on its own even on a template that is not Synap's own", async () => {
    await q(`update agent_templates set official = false where id = $1`, [
      HERMES_ID,
    ]);
    h.catalogs.hermes = catalog(
      "h-2",
      hermes({ wake: WAKE_HERMES, mark: "hermes" })
    );
    const report = await reconcileHermes();
    expect(report.updated.map((e) => e.reason)).toEqual(["updated: [mark]"]);
    expect((await stored()).mark).toBe("hermes");
  });

  it("an agent's write of connect is proposed, never applied; its write of mark goes through the gate as any other", async () => {
    const { updateAgentTemplate } = await import("./update.js");
    const asked = await updateAgentTemplate(agent(), {
      id: HERMES_ID,
      fields: { connect: CONNECT },
    });
    expect(asked.status).toBe("proposed");
    expect(h.gate.at(-1)).toMatchObject({ forcePropose: true });
    expect((await stored()).connect).toBeNull();
    const named = await updateAgentTemplate(agent(), {
      id: HERMES_ID,
      fields: { mark: "hermes" },
    });
    expect(named.status).toBe("updated");
    expect(h.gate.at(-1)).toMatchObject({ forcePropose: false });
    expect((await stored()).mark).toBe("hermes");
  });
});

describe("a person's apply", () => {
  it("applies the wake change and writes a receipt", async () => {
    const res = await applyPackageUpdate(person(), {
      slug: "hermes",
      expectedVersion: "h-2",
    });
    expect(res.status).toBe("applied");
    const receipt = res.status === "applied" ? res.receipt! : null!;
    expect(receipt.changes).toEqual([
      {
        rowKind: "agent",
        rowId: HERMES_ID,
        field: "wake",
        before: WAKE_HERMES,
        after: WAKE_HERMES_V2,
      },
    ]);
    const r = await row(HERMES_ID);
    expect(r.wake).toEqual(WAKE_HERMES_V2);
    expect(readMarketSource(r.metadata)!.packageVersion).toBe("h-2");
    expect(
      (await listPackageUpdates()).updates.map((u) => u.slug)
    ).not.toContain("hermes");
  });

  it("a catalog change of wake.program is refused and writes nothing; 'mine' keeps it", async () => {
    h.catalogs.hermes = catalog(
      "h-3",
      hermes({ wake: { ...WAKE_HERMES, program: "hermes-agent" } })
    );
    await expect(
      applyPackageUpdate(person(), { slug: "hermes", expectedVersion: "h-3" })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("wake.program hermes → hermes-agent"),
    });
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
    expect(await listPackageUpdateReceipts()).toEqual([]);

    const kept = await applyPackageUpdate(person(), {
      slug: "hermes",
      expectedVersion: "h-3",
      choices: { [`${HERMES_ID}:wake`]: "mine" },
    });
    expect(kept).toEqual({ status: "applied", receipt: null });
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
    expect((await fieldState("hermes")).wake).toBe("yours");
  });

  it("a malformed update is refused at the write and writes nothing", async () => {
    h.catalogs.hermes = catalog("h-4", hermes({ aliases: ["Not Kebab"] }));
    expect((await fieldState("hermes")).aliases).toBe("updates");
    await expect(
      applyPackageUpdate(person(), { slug: "hermes", expectedVersion: "h-4" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining(
        "aliases.0: an alias must be a kebab-case slug"
      ),
    });
    expect((await row(HERMES_ID)).aliases).toEqual([]);
    // aliases is a person's field: the start-up pass holds it, never forces it.
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.skipped.map((e) => e.reason)).toEqual([
      `${HELD_FOR_A_PERSON}: [aliases]`,
    ]);
    expect((await row(HERMES_ID)).aliases).toEqual([]);
  });
});

describe("an agent's apply", () => {
  it("of wake is proposed and writes nothing; approving it replays the door as the person", async () => {
    const res = await applyPackageUpdate(agent(), {
      slug: "hermes",
      expectedVersion: "h-2",
    });
    expect(res).toEqual({
      status: "proposed",
      proposalIds: ["11111111-1111-4111-8111-111111111111"],
    });
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
    expect(await listPackageUpdateReceipts()).toEqual([]);

    // The gate's proposal, as the approval reads it (nested at `data.data`).
    const filed = h.gate.at(-1)!;
    expect(filed).toMatchObject({
      subjectType: "agentTemplate",
      action: "update",
      agentUserId: AGENT,
      forcePropose: true,
    });
    const executor = proposalExecRegistry.resolveExact("agentTemplate/update")!;
    const deps = {
      reportProposalOutcome: vi.fn(),
      emitProposalReviewed: vi.fn(),
    };
    const result = await executor.execute({
      proposal: {
        id: "11111111-1111-4111-8111-111111111111",
        targetType: "agentTemplate",
        proposalType: "update",
        targetId: HERMES_ID,
        workspaceId: null,
        agentUserId: AGENT,
        sourceMessageId: null,
        data: {
          targetType: "agentTemplate",
          changeType: "update",
          data: filed.data,
        },
      },
      payload: null,
      userId: h.owner,
      input: { proposalId: "11111111-1111-4111-8111-111111111111" },
      ctx: person(),
      deps,
    } as never);
    expect(result).toEqual({ success: true });
    const r = await row(HERMES_ID);
    expect(r.wake).toEqual(WAKE_HERMES_V2);
    expect(readMarketSource(r.metadata)!.packageVersion).toBe("h-2");
    expect(h.approved).toEqual(["11111111-1111-4111-8111-111111111111"]);
    expect(deps.emitProposalReviewed).toHaveBeenCalled();
  });

  it("of a field that is not a person's goes to the gate as any write does", async () => {
    h.catalogs.hermes = catalog("h-5", hermes({ timeoutSeconds: 3600 }));
    const res = await applyPackageUpdate(agent(), {
      slug: "hermes",
      expectedVersion: "h-5",
    });
    expect(res.status).toBe("applied");
    expect(h.gate.at(-1)).toMatchObject({
      agentUserId: AGENT,
      forcePropose: false,
    });
    const t = await q<{ timeout_seconds: number | null }>(
      `select timeout_seconds from agent_templates where id = $1`,
      [HERMES_ID]
    );
    expect(t.rows[0]!.timeout_seconds).toBe(3600);
  });

  // aliases and doors pick which harness's launch, reopen and account door a
  // template supplies (resolveHarnessFacts); tried is the pod's to write.
  it.each([
    ["aliases", { aliases: ["claude-code"] }],
    ["doors", { doors: ["account", "pod"] }],
    ["tried", { tried: false }],
  ] as const)(
    "of %s is proposed and writes nothing; the start-up pass holds it for a person",
    async (field, change) => {
      h.catalogs.hermes = catalog("h-6", hermes(change));
      const before = (
        await q<Record<string, unknown>>(
          `select aliases, doors, tried from agent_templates where id = $1`,
          [HERMES_ID]
        )
      ).rows[0]!;
      const res = await applyPackageUpdate(agent(), {
        slug: "hermes",
        expectedVersion: "h-6",
      });
      expect(res.status).toBe("proposed");
      expect(h.gate.at(-1)).toMatchObject({
        agentUserId: AGENT,
        forcePropose: true,
      });
      const report = await reconcileStandaloneConfigsToTemplates({
        receipt: { source: "person" },
        packageSlugs: ["hermes"],
      });
      expect(report.updated).toEqual([]);
      expect(report.skipped.map((e) => e.reason)).toEqual([
        `${HELD_FOR_A_PERSON}: [${field}]`,
      ]);
      const after = (
        await q<Record<string, unknown>>(
          `select aliases, doors, tried from agent_templates where id = $1`,
          [HERMES_ID]
        )
      ).rows[0]!;
      expect(after).toEqual(before);
    }
  );
});

/**
 * Tried is per pod, per template, per run mark (decision 99fec634): a run
 * mark (`tried_hash`) names the wake and run it proved. Rows a looser rule
 * would get wrong: an update that changes the wake and is then reverted
 * (a mark only compared, never cleared, reads tried again for a wake that
 * changed twice and never ran since); an update that leaves wake and run
 * alone (a rule that clears on any update loses a mark it should keep).
 */
describe("a run-mark update: tried until the wake or run changes", () => {
  const markHermes = async () => {
    // As a non-official template stands: never tried by the catalog's word,
    // proved here by a run of its current wake.
    await q(
      `update agent_templates set tried = false, tried_hash = $1, tried_at = now() where id = $2`,
      [
        await templateRunHash({
          wake: WAKE_HERMES as AgentTemplateWake,
          run: null,
        }),
        HERMES_ID,
      ]
    );
  };
  const mark = async () =>
    (
      await q<{ tried_hash: string | null; tried_at: unknown }>(
        `select tried_hash, tried_at from agent_templates where id = $1`,
        [HERMES_ID]
      )
    ).rows[0]!;
  const servedTried = async () =>
    (await loadServedAgentTemplates("hermes"))[0]!.tried;

  it("a wake change clears the mark; the old wake back is still not tried", async () => {
    await markHermes();
    expect(await servedTried()).toBe(true);

    h.catalogs.hermes = thirdParty("h-2", hermes({ wake: WAKE_HERMES_V2 }));
    expect(
      (
        await applyPackageUpdate(person(), {
          slug: "hermes",
          expectedVersion: "h-2",
        })
      ).status
    ).toBe("applied");
    expect(await mark()).toEqual({ tried_hash: null, tried_at: null });
    expect(await servedTried()).toBe(false);

    h.catalogs.hermes = thirdParty("h-3", hermes({ wake: WAKE_HERMES }));
    expect(
      (
        await applyPackageUpdate(person(), {
          slug: "hermes",
          expectedVersion: "h-3",
        })
      ).status
    ).toBe("applied");
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
    expect(await servedTried()).toBe(false);
  });

  it("a home change clears the mark: the program runs with another sign-in and config (review of #1861, S1)", async () => {
    await markHermes();
    expect(await servedTried()).toBe(true);
    const { updateAgentTemplate } = await import("./update.js");
    expect(
      await updateAgentTemplate(person(), {
        id: HERMES_ID,
        fields: { home: { env: "CODEX_HOME" } },
      })
    ).toEqual({ status: "updated" });
    expect(await mark()).toEqual({ tried_hash: null, tried_at: null });
    expect(await servedTried()).toBe(false);
  });

  it("an update that leaves wake and run alone keeps the mark", async () => {
    await markHermes();
    const before = await mark();
    h.catalogs.hermes = thirdParty("h-2", hermes({ timeoutSeconds: 3600 }));
    const report = await reconcileStandaloneConfigsToTemplates({
      receipt: { source: "person" },
      packageSlugs: ["hermes"],
    });
    expect(report.updated.map((u) => u.id)).toEqual([HERMES_ID]);
    expect(await mark()).toEqual(before);
    expect(await servedTried()).toBe(true);
  });
});

/**
 * The served `tried` (decision of the W4b review round): a run proved here,
 * or the official catalog's word while the template still runs the
 * catalog's wake and run. Row a looser read gets wrong: a person's own edit
 * of the wake keeps `tried` true under `tried OR triedHere`.
 */
describe("the served tried: the catalog's word holds only for the catalog's wake", () => {
  const servedTried = async () =>
    (await loadServedAgentTemplates("hermes"))[0]!.tried;

  it("official and untouched: tried; a person edits the wake: not tried", async () => {
    // Hermes is installed official, tried by the catalog.
    expect(await servedTried()).toBe(true);
    const { updateAgentTemplate } = await import("./update.js");
    expect(
      await updateAgentTemplate(person(), {
        id: HERMES_ID,
        fields: {
          wake: { ...WAKE_HERMES, args: ["chat", "-q", "{prompt}", "-v"] },
        },
      })
    ).toEqual({ status: "updated" });
    expect((await row(HERMES_ID)).tried).toBe(true);
    expect(await servedTried()).toBe(false);
  });

  it("official and untouched: tried; a person gives it a home the catalog's lacks: not tried", async () => {
    expect(await servedTried()).toBe(true);
    const { updateAgentTemplate } = await import("./update.js");
    expect(
      await updateAgentTemplate(person(), {
        id: HERMES_ID,
        fields: { home: { env: "CODEX_HOME" } },
      })
    ).toEqual({ status: "updated" });
    expect((await row(HERMES_ID)).tried).toBe(true);
    expect(await servedTried()).toBe(false);
  });
});

/**
 * The served `official` (0526, review of #1956): Synap's own template AND
 * its wake still the catalog's (equal to the update baseline's). A computer
 * re-pins without a terminal only a wake Synap's catalog wrote.
 */
describe("the served official: Synap's own, while it runs the catalog's wake", () => {
  const served = async () => {
    const [door] = await loadServedAgentTemplates("hermes");
    const roster = (await loadInstalledAgentTemplates()).find(
      (t) => t.slug === "hermes"
    );
    // The agent-templates door and the roster serve the same answer.
    expect(roster!.official).toBe(door!.official);
    return door!.official;
  };

  it("official and untouched: official; a person edits the wake: not official; edited back: official again", async () => {
    expect(await served()).toBe(true);
    const { updateAgentTemplate } = await import("./update.js");
    expect(
      await updateAgentTemplate(person(), {
        id: HERMES_ID,
        fields: {
          wake: { ...WAKE_HERMES, args: ["chat", "-q", "{prompt}", "-v"] },
        },
      })
    ).toEqual({ status: "updated" });
    expect(await served()).toBe(false);
    await updateAgentTemplate(person(), {
      id: HERMES_ID,
      fields: { wake: WAKE_HERMES },
    });
    expect(await served()).toBe(true);
  });

  it("a person applies the catalog's wake update: still official, with the new wake", async () => {
    const res = await applyPackageUpdate(person(), {
      slug: "hermes",
      expectedVersion: "h-2",
    });
    expect(res.status).toBe("applied");
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES_V2);
    expect(await served()).toBe(true);
  });

  it('"Keep mine" over the catalog\'s wake update: not official (the baseline moved, the wake did not)', async () => {
    const kept = await applyPackageUpdate(person(), {
      slug: "hermes",
      expectedVersion: "h-2",
      choices: { [`${HERMES_ID}:wake`]: "mine" },
    });
    expect(kept.status).toBe("applied");
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
    expect(await served()).toBe(false);
  });

  it("an Undo of the applied wake update: not official (the wake went back, the baseline did not)", async () => {
    const res = await applyPackageUpdate(person(), {
      slug: "hermes",
      expectedVersion: "h-2",
    });
    expect(res.status).toBe("applied");
    expect(await served()).toBe(true);
    const { undoPackageUpdate } = await import("../package-updates/apply.js");
    const undone = await undoPackageUpdate(
      person(),
      (res as { receipt: { id: string } }).receipt.id
    );
    expect(undone.status).toBe("applied");
    expect((await row(HERMES_ID)).wake).toEqual(WAKE_HERMES);
    expect(await served()).toBe(false);
  });

  it("a third-party template is never official, its wake untouched", async () => {
    await q(`update agent_templates set official = false where id = $1`, [
      HERMES_ID,
    ]);
    expect(await served()).toBe(false);
  });
});

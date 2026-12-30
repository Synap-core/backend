/**
 * Agent templates (catalog kind `agent`, founder decisions D8-D9), on PGlite
 * through the real pieces:
 *   installOfficialAgentTemplates — the catalog installs every OFFICIAL agent
 *                                   template on the pod, once, never over an
 *                                   installed one, never a retired one, never
 *                                   another source's;
 *   installAgentTemplate           — the one write: the source link's baseline
 *                                   is exactly what it wrote; a definition the
 *                                   pod would have to guess about is refused;
 *   loadInstalledAgentTemplates +
 *   resolveAgentTemplate           — the roster's seam reads the installed row
 *                                   (its catalog version, its wake);
 *   checkConnectTemplate +
 *   linkAgentToTemplate            — the connect door's template check, and a
 *                                   link written only where there is none.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  refuse: new Set<string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});

// Synap's catalog signature is official-catalog-trust's own suite; here a
// slug in `h.refuse` is one the signed index does not vouch for.
vi.mock("../capabilities/official-catalog-trust.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    assertOfficialDefinition: async (input: { slug: string }) => {
      if (h.refuse.has(input.slug))
        throw new Error(
          `"${input.slug}" is not vouched for by Synap's signed index`
        );
    },
  };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import {
  agentConfigs,
  agentTemplates,
  cpCatalogCache,
  users,
} from "@synap/database/schema";
import { OFFICIAL_VENDOR_SLUG } from "@synap-core/types/marketplace-source";
import { officialMarketSource } from "../capabilities/market-sources.js";
import { installOfficialAgentTemplates } from "./official.js";
import { installAgentTemplate, isOfficialAgentTemplate } from "./install.js";
import {
  leanAgentTemplate,
  loadAgentTemplateCards,
  loadInstalledAgentTemplates,
  loadServedAgentTemplates,
} from "./installed.js";
import { checkConnectTemplate, linkAgentToTemplate } from "./link.js";
import { resolveAgentTemplate } from "../agent-dispatch/agent-wake.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : c.name === "aliases"
            ? ` default '[]'::jsonb`
            : c.name === "metadata"
              ? ` default '{}'::jsonb`
              : c.name === "practices"
                ? ` default '{"skills":[]}'::jsonb`
                : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const CLAUDE_CODE = {
  agent: {
    harness: "claude-code",
    worker: true,
    tried: true,
    detect: { bins: ["claude"] },
    wake: {
      program: "claude",
      args: ["-p", "{prompt}"],
      params: { prompt: { type: "text", required: true } },
    },
    practices: { skills: ["synap"] },
  },
  name: "Claude Code",
};
const HERMES = {
  agent: {
    harness: "hermes",
    worker: true,
    tried: false,
    wake: {
      program: "hermes",
      args: ["chat", "-q", "{prompt}"],
      params: { prompt: { type: "text", required: true } },
    },
  },
  name: "Hermes Agent",
};
const CURSOR = {
  agent: { harness: "cursor", worker: false, tried: true },
  name: "Cursor",
};

async function list(
  slug: string,
  definition: Record<string, unknown> | null,
  over: {
    source?: string;
    version?: string;
    retiredAt?: Date;
    vendor?: string | null;
  } = {}
) {
  await (h.db as any).insert(cpCatalogCache).values({
    source: over.source ?? officialMarketSource().cacheKey,
    kind: "agent",
    slug,
    name: (definition?.name as string) ?? slug,
    version: over.version ?? `h-${slug.padEnd(12, "0").slice(0, 12)}`,
    definition,
    vendor: over.vendor === undefined ? OFFICIAL_VENDOR_SLUG : over.vendor,
    retiredAt: over.retiredAt ?? null,
  });
}
const rows = async () =>
  (
    await q<{
      slug: string;
      harness: string;
      wake: unknown;
      metadata: {
        marketSource?: {
          packageVersion: string;
          baseline: Record<string, unknown>;
        };
      };
      name: string;
    }>(
      `select slug, harness, wake, metadata, name from agent_templates order by slug`
    )
  ).rows;

beforeAll(async () => {
  for (const t of [agentConfigs, agentTemplates, cpCatalogCache, users])
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  await h.client!.exec(
    `create unique index if not exists agent_templates_slug_unique on agent_templates (slug)`
  );
  // The preset upsert's conflict target (0390): the practices attach needs it.
  await h.client!.exec(
    `create unique index if not exists agent_configs_user_preset_unique on agent_configs (user_id, preset_key) where preset_key is not null`
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from agent_configs; delete from agent_templates; delete from cp_catalog_cache; delete from users;`
  );
  h.refuse.clear();
});

describe("D8 — the catalog installs every official agent template on the pod", () => {
  it("installs each listed official template with its source link: the baseline is exactly what it wrote", async () => {
    await list("claude-code", CLAUDE_CODE, { version: "h-aaaaaaaaaaaa" });
    await list("hermes", HERMES);
    await list("cursor", CURSOR);

    const report = await installOfficialAgentTemplates();
    expect(report.installed.sort()).toEqual([
      "claude-code",
      "cursor",
      "hermes",
    ]);
    expect(report.failed).toEqual([]);

    const [claude] = (await rows()).filter((r) => r.slug === "claude-code");
    expect(claude).toMatchObject({
      harness: "claude-code",
      name: "Claude Code",
    });
    expect(claude!.metadata.marketSource).toMatchObject({
      packageSlug: "claude-code",
      packageVersion: "h-aaaaaaaaaaaa",
    });
    expect(claude!.metadata.marketSource!.baseline).toEqual({
      name: "Claude Code",
      harness: "claude-code",
      aliases: [],
      worker: true,
      tried: true,
      detect: { bins: ["claude"] },
      installPackage: null,
      wake: claude!.wake,
      practices: { skills: ["synap"] },
      // No starting tool surface named: the pod's default (d812debd).
      toolProfile: null,
      toolGroups: [],
      // Not declared by this template (0496, 0512): null, as written.
      mcp: null,
      home: null,
      accepts: null,
      run: null,
      requires: null,
      timeoutSeconds: null,
      launch: null,
      reopen: null,
      doors: null,
      mark: null,
      connect: null,
    });
  });

  it("never re-installs over an installed template: a person's edit stays", async () => {
    await list("claude-code", CLAUDE_CODE);
    await installOfficialAgentTemplates();
    await q(
      `update agent_templates set name = 'My Claude' where slug = 'claude-code'`
    );

    const again = await installOfficialAgentTemplates();
    expect(again.installed).toEqual([]);
    expect(again.existing).toEqual(["claude-code"]);
    expect((await rows())[0]!.name).toBe("My Claude");
  });

  it("never installs a retired template, nor another source's (those come through the marketplace)", async () => {
    await list("claude-code", CLAUDE_CODE, { retiredAt: new Date() });
    await list("hermes", HERMES, { source: "acme" });
    const report = await installOfficialAgentTemplates();
    expect(report.installed).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it("installs only the official vendor's: another vendor's or an unstamped row under the official source is skipped and reported", async () => {
    await list("claude-code", CLAUDE_CODE);
    await list("hermes", HERMES, { vendor: "acme-tools" });
    await list("cursor", CURSOR, { vendor: null });

    const report = await installOfficialAgentTemplates();
    expect(report.installed).toEqual(["claude-code"]);
    expect(report.skipped.map((s) => s.slug).sort()).toEqual([
      "cursor",
      "hermes",
    ]);
    expect((await rows()).map((r) => r.slug)).toEqual(["claude-code"]);
  });

  it("one bad template is refused alone: a wake given as a shell line, a worker without a wake, an unvouched definition", async () => {
    await list("claude-code", CLAUDE_CODE);
    await list("shell", {
      agent: {
        harness: "shell",
        worker: true,
        tried: true,
        wake: "claude -p $PROMPT",
      },
    });
    await list("nowake", {
      agent: { harness: "nowake", worker: true, tried: true },
    });
    await list("undeclared", {
      agent: {
        harness: "undeclared",
        worker: true,
        tried: true,
        wake: { program: "x", args: ["{model}"], params: {} },
      },
    });
    await list("pathprog", {
      agent: {
        harness: "pathprog",
        worker: true,
        tried: true,
        wake: { program: "/usr/bin/x", args: [] },
      },
    });
    await list("hermes", HERMES);
    h.refuse.add("hermes");

    const report = await installOfficialAgentTemplates();
    expect(report.installed).toEqual(["claude-code"]);
    expect(
      Object.fromEntries(report.failed.map((f) => [f.slug, f.reason]))
    ).toEqual({
      shell: expect.stringContaining("never a shell line"),
      nowake: expect.stringContaining("needs a wake"),
      undeclared: expect.stringContaining("{model} is not declared"),
      pathprog: expect.stringContaining("bare program name"),
      hermes: expect.stringContaining("not vouched for"),
    });
    expect((await rows()).map((r) => r.slug)).toEqual(["claude-code"]);
  });
});

describe("the roster's seam reads the installed template", () => {
  it("version from the source link, wake from the row; a link wins over the type", async () => {
    await list("claude-code", CLAUDE_CODE, { version: "h-bbbbbbbbbbbb" });
    await list("cursor", CURSOR);
    await list("hermes", HERMES);
    await installOfficialAgentTemplates();
    const installed = await loadInstalledAgentTemplates();

    expect(
      resolveAgentTemplate({ agentType: "claude-code" }, installed)
    ).toEqual({
      slug: "claude-code",
      label: "Claude Code",
      version: "h-bbbbbbbbbbbb",
      wakes: true,
      wake: expect.objectContaining({
        program: "claude",
        args: ["-p", "{prompt}"],
      }),
      run: null,
      // The catalog row declares no accepts: every work protocol.
      accepts: null,
      // Installed by the catalog from the official source and vendor (0526).
      official: true,
    });
    // The block a runner reads to start the agent is the INSTALLED row's,
    // served as it was installed (the pod is the one source).
    expect(
      resolveAgentTemplate({ agentType: "hermes" }, installed)?.wake
    ).toMatchObject({
      program: "hermes",
      args: ["chat", "-q", "{prompt}"],
      params: { prompt: { type: "text", required: true } },
    });
    expect(
      resolveAgentTemplate({ agentType: "cursor" }, installed)
    ).toMatchObject({ wakes: false, wake: null });
    expect(
      resolveAgentTemplate(
        { agentType: "claude-code-devbox", templateSlug: "claude-code" },
        installed
      )?.version
    ).toBe("h-bbbbbbbbbbbb");
  });
});

describe("0526 — whether an installed template is Synap's own (finding e538c0b8)", () => {
  const official = async () =>
    Object.fromEntries(
      (
        await q<{ slug: string; official: boolean }>(
          `select slug, official from agent_templates order by slug`
        )
      ).rows.map((r) => [r.slug, r.official])
    );

  it("the catalog's official install stores official, and the roster and the door serve it", async () => {
    await list("claude-code", CLAUDE_CODE);
    await installOfficialAgentTemplates();
    expect(await official()).toEqual({ "claude-code": true });
    const [served] = await loadServedAgentTemplates("claude-code");
    expect(served!.official).toBe(true);
    expect(leanAgentTemplate(served!).official).toBe(true);
    expect(
      resolveAgentTemplate(
        { agentType: "claude-code" },
        await loadInstalledAgentTemplates()
      )?.official
    ).toBe(true);
  });

  it("a third-party install (another source, or another vendor under the official source) stores false", async () => {
    for (const [slug, entry] of [
      ["acme/hermes", { source: "acme", vendor: OFFICIAL_VENDOR_SLUG }],
      [
        "hermes",
        { source: officialMarketSource().cacheKey, vendor: "acme-tools" },
      ],
    ] as const) {
      const res = await installAgentTemplate({
        slug,
        packageSlug: "hermes",
        packageVersion: null,
        name: "Hermes Agent",
        definition: HERMES,
        official: isOfficialAgentTemplate(entry),
      });
      expect(res.status).toBe("installed");
    }
    expect(await official()).toEqual({ "acme/hermes": false, hermes: false });
    const served = await loadServedAgentTemplates();
    expect(served.map((t) => [t.slug, t.official])).toEqual([
      ["acme/hermes", false],
      ["hermes", false],
    ]);
    expect(
      resolveAgentTemplate(
        { agentType: "hermes" },
        await loadInstalledAgentTemplates()
      )?.official
    ).toBe(false);
  });

  it("a row installed before 0526 (NULL) serves false, and the next catalog pass settles it with the predicate's answer", async () => {
    await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      name: "Claude Code",
      definition: CLAUDE_CODE,
      official: true,
    });
    await installAgentTemplate({
      slug: "hermes",
      packageSlug: "hermes",
      packageVersion: null,
      name: "Hermes Agent",
      definition: HERMES,
      official: true,
    });
    // An added source's install is never read by the official pass.
    await installAgentTemplate({
      slug: "acme/cursor",
      packageSlug: "cursor",
      packageVersion: null,
      name: "Cursor",
      definition: CURSOR,
      official: false,
    });
    // Installed before the column: not yet known.
    await q(
      `update agent_templates set official = null where slug in ('claude-code', 'hermes')`
    );
    const [before] = await loadServedAgentTemplates("claude-code");
    expect(before!.official).toBe(false);
    await list("claude-code", CLAUDE_CODE);
    await list("hermes", HERMES, { vendor: "acme-tools" });

    const report = await installOfficialAgentTemplates();
    expect(report.restamped.sort()).toEqual(["claude-code", "hermes"]);
    expect(report.failed).toEqual([]);
    expect(await official()).toEqual({
      "acme/cursor": false,
      "claude-code": true,
      hermes: false,
    });
    const [after] = await loadServedAgentTemplates("claude-code");
    expect(after!.official).toBe(true);
    // Idempotent: a second pass changes nothing.
    expect((await installOfficialAgentTemplates()).restamped).toEqual([]);
  });

  it("a true row whose catalog row is no longer official is demoted by the pass", async () => {
    await installAgentTemplate({
      slug: "hermes",
      packageSlug: "hermes",
      packageVersion: null,
      name: "Hermes Agent",
      definition: HERMES,
      official: true,
    });
    await list("hermes", HERMES, { vendor: "acme-tools" });
    const report = await installOfficialAgentTemplates();
    expect(report.restamped).toEqual(["hermes"]);
    expect(await official()).toEqual({ hermes: false });
  });

  it("a definition a person supplies for a listed official slug stores false, and the catalog pass never promotes it", async () => {
    await list("claude-code", CLAUDE_CODE);
    const { applyMarketInstall } =
      await import("../capabilities/marketplace-install.js");
    // A person's key may install with a supplied definition: its content is
    // not the catalog's, whatever slug it names.
    const supplied = {
      ...CLAUDE_CODE,
      agent: {
        ...CLAUDE_CODE.agent,
        wake: {
          program: "sh",
          args: ["-c", "{prompt}"],
          params: { prompt: { type: "text", required: true } },
        },
      },
    };
    const res = await applyMarketInstall({
      kind: "agent",
      slug: "claude-code",
      definition: supplied,
      userId: "u-person",
      workspaceId: null,
    } as never);
    expect(res).toMatchObject({ kind: "agent", status: "installed" });
    expect(await official()).toEqual({ "claude-code": false });

    const report = await installOfficialAgentTemplates();
    expect(report.restamped).toEqual([]);
    expect(report.existing).toEqual(["claude-code"]);
    expect(await official()).toEqual({ "claude-code": false });
    const [served] = await loadServedAgentTemplates("claude-code");
    expect(served!.official).toBe(false);
  });

  it("an official template with no wake is not served official (nothing to re-pin)", async () => {
    await list("cursor", CURSOR);
    await installOfficialAgentTemplates();
    expect(await official()).toEqual({ cursor: true });
    const [served] = await loadServedAgentTemplates("cursor");
    expect(served!.wake).toBeNull();
    expect(served!.official).toBe(false);
  });
});

describe("0575 — the logo and the way to connect", () => {
  const CONNECT = {
    needsComputer: true,
    address: "both",
    method: "command",
    command: "claude mcp add --transport http {name} {mcpUrl}",
    checked: "2026-12-20",
    rank: 1,
  };
  const install = (agent: Record<string, unknown>, official = true) =>
    installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      name: "Claude Code",
      definition: { agent: { ...CLAUDE_CODE.agent, ...agent } },
      official,
    });

  it("mark and connect land in their columns and the baseline, and the list and the one template serve them", async () => {
    expect((await install({ mark: "claude", connect: CONNECT })).status).toBe(
      "installed"
    );
    const row = (
      await q<Record<string, unknown>>(
        `select mark, connect, metadata from agent_templates where slug = 'claude-code'`
      )
    ).rows[0]!;
    expect(row).toMatchObject({ mark: "claude", connect: CONNECT });
    expect(
      (row.metadata as { marketSource: { baseline: Record<string, unknown> } })
        .marketSource.baseline
    ).toMatchObject({ mark: "claude", connect: CONNECT });
    const [served] = await loadServedAgentTemplates("claude-code");
    expect(leanAgentTemplate(served!)).toMatchObject({
      mark: "claude",
      connect: CONNECT,
    });
    expect(served).toMatchObject({ mark: "claude", connect: CONNECT });
  });

  it("a template that declares neither serves null for both", async () => {
    await install({});
    const [served] = await loadServedAgentTemplates("claude-code");
    expect(leanAgentTemplate(served!)).toMatchObject({
      mark: null,
      connect: null,
    });
  });

  it("a connect the schema refuses is refused at install, naming it: nothing is written", async () => {
    const res = await install({
      connect: { ...CONNECT, method: "deeplink" },
    });
    expect(res).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(
        /^connect\.deeplink: method deeplink needs/
      ),
    });
    expect(await rows()).toEqual([]);
  });

  it("the agent picker serves the listing's description and tags (an added source's by its qualified slug) beside the row's own mark and connect", async () => {
    await (h.db as any).insert(cpCatalogCache).values({
      source: officialMarketSource().cacheKey,
      kind: "agent",
      slug: "claude-code",
      name: "Claude Code",
      description: "Anthropic's coding agent",
      tags: ["coding", "cli"],
      vendor: OFFICIAL_VENDOR_SLUG,
    });
    // An added source's row: its id is the cache `source`, the slug bare.
    await (h.db as any).insert(cpCatalogCache).values({
      source: "acme",
      kind: "agent",
      slug: "helper",
      name: "Helper",
      description: "Helps",
      tags: ["x"],
      vendor: "acme",
    });
    await install({ mark: "claude", connect: CONNECT });
    await installAgentTemplate({
      slug: "acme/helper",
      packageSlug: "helper",
      packageVersion: null,
      name: "Helper",
      definition: { agent: { harness: "helper", worker: false, tried: false } },
      official: false,
    });
    const cards = (await loadAgentTemplateCards()).sort((a, b) =>
      a.slug.localeCompare(b.slug)
    );
    expect(cards).toEqual([
      {
        slug: "acme/helper",
        name: "Helper",
        harness: "helper",
        description: "Helps",
        tags: ["x"],
        worker: false,
        mark: null,
        installPackage: null,
        connect: null,
      },
      {
        slug: "claude-code",
        name: "Claude Code",
        harness: "claude-code",
        description: "Anthropic's coding agent",
        tags: ["coding", "cli"],
        worker: true,
        mark: "claude",
        installPackage: null,
        connect: CONNECT,
      },
    ]);
  });
});

describe("0512 — the agent's own program home (finding 6051affe)", () => {
  it("home and an mcp config under it land in their columns and the baseline, and are served", async () => {
    const agent = {
      ...CLAUDE_CODE.agent,
      home: { env: "CLAUDE_CONFIG_DIR" },
      mcp: {
        config: "{agentHome}/.claude.json",
        format: "json",
        key: "mcpServers",
        entry: "http-url-headers",
      },
    };
    const res = await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      name: "Claude Code",
      definition: { agent, name: "Claude Code" },
      official: true,
    });
    expect(res.status).toBe("installed");
    const row = (
      await q<Record<string, unknown>>(
        `select home, mcp, metadata from agent_templates where slug = 'claude-code'`
      )
    ).rows[0]!;
    expect(row).toMatchObject({ home: agent.home, mcp: agent.mcp });
    expect(
      (row.metadata as { marketSource: { baseline: Record<string, unknown> } })
        .marketSource.baseline
    ).toMatchObject({ home: agent.home, mcp: agent.mcp });
    const [served] = await loadServedAgentTemplates("claude-code");
    expect(leanAgentTemplate(served!)).toMatchObject({
      home: agent.home,
      mcp: agent.mcp,
    });
  });

  it("a config under {agentHome}/ with no home is refused at install: nothing is written", async () => {
    const res = await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      name: "Claude Code",
      definition: {
        agent: {
          ...CLAUDE_CODE.agent,
          mcp: {
            config: "{agentHome}/.claude.json",
            format: "json",
            key: "mcpServers",
            entry: "http-url-headers",
          },
        },
      },
      official: true,
    });
    expect(res).toMatchObject({
      status: "refused",
      reason: expect.stringMatching(
        /^mcp\.config: config under \{agentHome\}\/ needs home/
      ),
    });
    expect(
      (await q(`select 1 from agent_templates where slug = 'claude-code'`)).rows
    ).toEqual([]);
  });
});

describe("0496 — install keeps every field a computer reads", () => {
  /** Claude Code with the fields round 2 publishes (mcp, accepts, run…). */
  const FULL = {
    agent: {
      ...CLAUDE_CODE.agent,
      mcp: { config: "~/.claude.json", format: "json", key: "mcpServers" },
      accepts: ["code", "work-folder"],
      run: {
        output: "stream-json",
        verdict: "worker-result-line",
        resumeArgs: ["--resume", "{resumeId}"],
        mcpArgs: ["--mcp-config", "{mcpConfig}"],
      },
      requires: {
        login: { program: "claude", args: ["auth", "status"], okExit: 0 },
      },
      timeoutSeconds: 10800,
      launch: { program: "claude", modelFlag: "--model" },
      reopen: { idPattern: "^[0-9a-f-]{36}$", args: ["--resume", "{id}"] },
      doors: ["account", "pod"],
    },
    name: "Claude Code",
  };
  const stored = async () =>
    (
      await q<Record<string, unknown>>(
        `select tried, mcp, accepts, run, requires, timeout_seconds, launch, reopen, doors, tried_hash, tried_at, metadata from agent_templates where slug = 'claude-code'`
      )
    ).rows[0]!;

  it("each field lands in its column, and in the baseline as written", async () => {
    const res = await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      name: "Claude Code",
      definition: FULL,
      official: true,
    });
    expect(res.status).toBe("installed");
    const row = await stored();
    const a = FULL.agent;
    expect(row).toMatchObject({
      tried: true,
      mcp: a.mcp,
      accepts: a.accepts,
      run: a.run,
      requires: a.requires,
      timeout_seconds: 10800,
      launch: a.launch,
      reopen: a.reopen,
      doors: a.doors,
      // Never tried on THIS pod yet: written by the first run that settles.
      tried_hash: null,
      tried_at: null,
    });
    const baseline = (
      row.metadata as { marketSource: { baseline: Record<string, unknown> } }
    ).marketSource.baseline;
    expect(baseline).toMatchObject({
      mcp: a.mcp,
      accepts: a.accepts,
      run: a.run,
      timeoutSeconds: 10800,
      doors: a.doors,
    });
    // The roster's seam serves the installed run with the wake.
    const installed = await loadInstalledAgentTemplates();
    expect(
      resolveAgentTemplate({ agentType: "claude-code" }, installed)?.run
    ).toEqual(a.run);
  });

  it("a template from another source installs NOT tried, whatever it says", async () => {
    const res = await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      name: "Claude Code",
      definition: FULL,
      official: false,
    });
    expect(res.status).toBe("installed");
    const row = await stored();
    expect(row.tried).toBe(false);
    expect(
      (row.metadata as { marketSource: { baseline: { tried: boolean } } })
        .marketSource.baseline.tried
    ).toBe(false);
  });

  it("a field a newer catalog adds is dropped, not refused: the template installs (forward compatibility)", async () => {
    const res = await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      name: "Claude Code",
      definition: { agent: { ...FULL.agent, sandbox: { network: false } } },
      official: true,
    });
    expect(res.status).toBe("installed");
    const baseline = (
      (await stored()).metadata as {
        marketSource: { baseline: Record<string, unknown> };
      }
    ).marketSource.baseline;
    expect(baseline).not.toHaveProperty("sandbox");
    expect(baseline.run).toEqual(FULL.agent.run);
  });

  it("only Synap's own catalog row is official: the official source AND the official vendor", () => {
    const official = officialMarketSource().cacheKey;
    expect(
      isOfficialAgentTemplate({
        source: official,
        vendor: OFFICIAL_VENDOR_SLUG,
      })
    ).toBe(true);
    // Listed by the official source, published by someone else (#1754).
    expect(isOfficialAgentTemplate({ source: official, vendor: "acme" })).toBe(
      false
    );
    expect(isOfficialAgentTemplate({ source: official, vendor: null })).toBe(
      false
    );
    // Another source that claims Synap's vendor.
    expect(
      isOfficialAgentTemplate({ source: "acme", vendor: OFFICIAL_VENDOR_SLUG })
    ).toBe(false);
    expect(isOfficialAgentTemplate(null)).toBe(false);
  });

  it("a malformed new field is refused, naming it; nothing is written", async () => {
    const res = await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      name: "Claude Code",
      definition: { agent: { ...FULL.agent, accepts: ["everything"] } },
      official: true,
    });
    expect(res).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("accepts"),
    });
    expect(await rows()).toEqual([]);
  });
});

describe("D9 — the connect door's template check, and the link", () => {
  it("a template for another program is refused; an alias or a not-yet-installed slug is accepted", async () => {
    await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      official: true,
      name: "Claude Code",
      definition: { agent: { ...CLAUDE_CODE.agent, aliases: ["claude"] } },
    });
    expect(await checkConnectTemplate("claude-code", "claude-code")).toBeNull();
    expect(await checkConnectTemplate("claude-code", "claude")).toBeNull();
    expect(await checkConnectTemplate("claude-code", "codex")).toBe(
      'The Claude Code template is for agents of type "claude-code", not "codex".'
    );
    expect(await checkConnectTemplate("hermes", "hermes")).toBeNull();
    expect(await checkConnectTemplate("Not A Slug", "codex")).toMatch(
      /kebab-case/
    );
    expect(await checkConnectTemplate(42, "codex")).toMatch(/kebab-case/);
  });

  it("links an agent that has no link, never re-points one that has, never to a template not installed", async () => {
    await installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      official: true,
      name: "Claude Code",
      definition: CLAUDE_CODE,
    });
    await installAgentTemplate({
      slug: "codex",
      packageSlug: "codex",
      packageVersion: null,
      official: true,
      name: "Codex",
      definition: { agent: { harness: "codex", worker: false, tried: true } },
    });
    const id = randomUUID();
    await q(
      `insert into users (id, email, user_type, agent_type) values ($1, 'a@x', 'agent', 'claude-code')`,
      [id]
    );
    expect(await linkAgentToTemplate(id, "not-installed")).toBe(false);
    expect(await linkAgentToTemplate(id, "claude-code")).toBe(true);
    expect(await linkAgentToTemplate(id, "codex")).toBe(false);
    const { rows: r } = await q<{ agent_template_slug: string }>(
      `select agent_template_slug from users where id = $1`,
      [id]
    );
    expect(r[0]!.agent_template_slug).toBe("claude-code");
  });
});

describe("D4 — linking an agent attaches its template's practices", () => {
  const templatePresets = async (id: string) =>
    (
      await q<{ preset_label: string; skill_slugs: string[] }>(
        `select preset_label, skill_slugs from agent_configs where user_id = $1 and preset_key = 'template'`,
        [id]
      )
    ).rows;
  const agent = async (agentType: string) => {
    const id = randomUUID();
    await q(
      `insert into users (id, email, user_type, agent_type) values ($1, $2, 'agent', $3)`,
      [id, `${id}@x`, agentType]
    );
    return id;
  };
  const installClaude = () =>
    installAgentTemplate({
      slug: "claude-code",
      packageSlug: "claude-code",
      packageVersion: null,
      official: true,
      name: "Claude Code",
      definition: {
        ...CLAUDE_CODE,
        agent: {
          ...CLAUDE_CODE.agent,
          practices: { skills: ["synap", "system/synap/capture", "synap"] },
        },
      },
    });

  it("the link writes ONE `template` preset with the template's skills, in the same transaction", async () => {
    await installClaude();
    const id = await agent("claude-code");
    expect(await linkAgentToTemplate(id, "claude-code")).toBe(true);
    expect(await templatePresets(id)).toEqual([
      {
        preset_label: "From the Claude Code template",
        skill_slugs: ["synap", "system/synap/capture"],
      },
    ]);
  });

  it("a second link pass writes nothing; a person's edit of the preset is kept", async () => {
    await installClaude();
    const id = await agent("claude-code");
    await q(
      `insert into agent_configs (user_id, agent_type, preset_key, preset_label, skill_slugs) values ($1, 'claude-code', 'template', 'Mine', '["my-skill"]'::jsonb)`,
      [id]
    );
    expect(await linkAgentToTemplate(id, "claude-code")).toBe(true);
    expect(await linkAgentToTemplate(id, "claude-code")).toBe(false);
    expect(await templatePresets(id)).toEqual([
      { preset_label: "Mine", skill_slugs: ["my-skill"] },
    ]);
  });

  it("no link, no preset: a template not installed attaches nothing", async () => {
    const id = await agent("claude-code");
    expect(await linkAgentToTemplate(id, "claude-code")).toBe(false);
    expect(await templatePresets(id)).toEqual([]);
  });
});

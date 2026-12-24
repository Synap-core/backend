/**
 * Read-only work runs freely (founder, 30 Nov 2026: "all read only search
 * should runs freely, don't hardcode only for sound").
 *
 * An agent's `computer.run_recipe` through the REAL agent door (MCP
 * `synap_run_capability`), the REAL `executeCapability`, the REAL capability
 * gate (`@synap/capability-gate`) and the REAL handler and queue
 * (`queueRecipeRun`), on PGlite. Stand-ins: the person's computers (as in
 * `hosted-verbs.pglite.test.ts`), the room notice, the proposal writer (it
 * records what would be filed) and the audit writer (`emitAiDecision`, it
 * records the row it would write).
 *
 *   - a recipe whose approved copy IS Synap's catalog recipe declaring
 *     `effect: "read"` runs at once: one host job, no proposal, the audit row
 *     written, the job marked read and pinned to the computer checked;
 *   - a write still proposes, an undeclared recipe still proposes, a local
 *     copy claiming read (not the catalog's) still proposes;
 *   - a key without the grant is refused: the `mcp.write` scope at the door,
 *     and the person's "Never" rule at the gate, before the read short-circuit;
 *   - past the read ceiling, the next read asks: 5 by default, else the
 *     `read_recipe_open_runs` limit a pod sets (0467);
 *   - the pod's `governance.read_recipe_trust` setting (founder, 30 Nov 2026:
 *     "mine too, but make it a setting we can update"): under
 *     `official_and_mine` the person's own read recipe, as they approved it on
 *     the computer, runs at once; one the person never approved still asks.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  proposals: [] as Array<Record<string, unknown>>,
  audits: [] as Array<Record<string, unknown>>,
  notices: [] as string[],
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

vi.mock("../agent-dispatch/binding-call.js", () => ({
  postSessionNotice: async (_sessionId: string, content: string) => {
    h.notices.push(content);
    return true;
  },
}));

// The recall deposit after a direct run is best-effort: no embedding call here.
vi.mock("@synap/ai-embeddings", () => ({
  generateEmbedding: async () => {
    throw new Error("no embeddings in this test");
  },
}));

vi.mock("../../utils/ai-feedback-events.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    emitAiDecision: async (opts: Record<string, unknown>) => {
      h.audits.push(opts);
    },
  };
});

vi.mock("../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createPendingProposal: async (input: Record<string, unknown>) => {
      h.proposals.push(input);
      return { id: `prop-${h.proposals.length}` };
    },
  };
});

vi.mock("../installations/request-installation.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    listPersonsComputers: async (personId: string) =>
      personId === "person-a"
        ? [
            {
              id: "machine-mac",
              ownerUserId: "person-a",
              name: "MacBook-Pro",
              os: "darwin",
              arch: "arm64",
              installsFromPod: true,
              hostRunnerKey: true,
            },
          ]
        : [],
  };
});

// A read recipe's run is waited for up to 10 s (Libraries P3); no runner
// takes it here, so the wait reads the run once and answers its handle
// (`stillRunning`, still `status: "queued"`). The wait itself is covered by
// `host-jobs/hosted-verbs.pglite.test.ts`.
vi.mock("../host-jobs/hosted-verbs.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../host-jobs/hosted-verbs.js")>();
  return {
    ...actual,
    awaitHostVerbRun: (userId: string, hostJobId: string) =>
      actual.readHostVerbAnswer(userId, hostJobId),
  };
});

import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { READ_RECIPE_OPEN_RUNS_DEFAULT } from "@synap/governance-policy";

const { capabilityHandlers } =
  await import("../../routers/mcp/handlers/capability.js");

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const PERSON = "person-a";
const MAC = "machine-mac";
const AGENT = "agent-1";
const SPACE = randomUUID();
const INSTALL = randomUUID();
const RUN_RECIPE_SKILL = randomUUID();

const step = (program: string) => [{ program, args: ["{query}", "{out}"] }];
const params = {
  query: { type: "string", description: "Words.", required: true },
  out: { type: "output", description: "The matches.", required: true },
};
/** Synap's catalog recipe: a search of the local sound index, declared a read. */
const SFX_SEARCH = {
  name: "sfx-search",
  description: "Search the local sound index.",
  params,
  steps: step("sfx-index"),
  gotchas: ["Reads the index only."],
  effect: "read",
};
/** A write: it rebuilds the index. */
const SFX_REINDEX = {
  name: "sfx-reindex",
  description: "Rebuild the sound index.",
  params,
  steps: step("sfx-index"),
  gotchas: ["Rewrites the index."],
  effect: "write",
};
/** A recipe that says nothing: every recipe written before the field. */
const SFX_TAGS = {
  name: "sfx-tags",
  description: "List the index's tags.",
  params,
  steps: step("sfx-index"),
  gotchas: ["Slow on a cold index."],
};
/** The catalog's sfx-peek is undeclared; the computer's copy claims read. */
const SFX_PEEK_CATALOG = {
  name: "sfx-peek",
  description: "Peek at one sound.",
  params,
  steps: step("sfx-index"),
  gotchas: ["Reads one file."],
};
const SFX_PEEK_LOCAL = { ...SFX_PEEK_CATALOG, effect: "read" };

const run = (recipe: string, scopes = ["mcp.read", "mcp.write"]) =>
  capabilityHandlers.synap_run_capability!({
    toolName: "synap_run_capability",
    args: {
      verbId: "computer.run_recipe",
      parameters: {
        capability: "media-sfx",
        recipe,
        params: { query: "door slam", out: "matches.json" },
      },
    },
    userId: PERSON,
    apiKeyScopes: scopes,
    agentUserId: AGENT,
    requestedWorkspaceId: SPACE,
    sessionId: null,
  } as never).then(
    (r) =>
      JSON.parse(
        (r as { content: Array<{ text: string }> }).content[0]!.text
      ) as Record<string, unknown>
  );

const jobs = () =>
  q<{
    machine_user_id: string;
    agent_user_id: string | null;
    proposal_id: string | null;
    spec: Record<string, unknown>;
  }>(
    `SELECT machine_user_id, agent_user_id, proposal_id, spec FROM host_jobs ORDER BY queued_at`
  ).then((r) => r.rows);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `INSERT INTO users (id, email, name, agent_type, created_by_user_id) VALUES
      ($1, 'a@x', 'person', NULL, NULL),
      ($2, 'm@x', 'MacBook-Pro', 'machine', $1),
      ($3, 'g@x', 'agent', 'ai', $1)`,
    [PERSON, MAC, AGENT]
  );
  await q(
    `INSERT INTO skills (id, name, kind, scope, user_id, status, approved)
     VALUES ($1, 'computer.run_recipe', 'builtin', 'user', $2, 'active', true)`,
    [RUN_RECIPE_SKILL, PERSON]
  );
  // The computer's APPROVED copy: what the person approved on the Mac.
  await q(
    `INSERT INTO installations (id, user_id, workspace_id, kind, capability_key, machine_user_id, status, manifest, digests, verified_at, health)
     VALUES ($1, $2, $3, 'tool', 'media-sfx', $4, 'installed', $5::jsonb, '{}'::jsonb, now(),
             jsonb_build_object('verify', jsonb_build_object('ok', true, 'exitCode', 0)))`,
    [
      INSTALL,
      PERSON,
      SPACE,
      MAC,
      JSON.stringify({
        recipes: [SFX_SEARCH, SFX_REINDEX, SFX_TAGS, SFX_PEEK_LOCAL],
      }),
    ]
  );
  // Synap's own catalog, as the pod cached it.
  await q(
    `INSERT INTO cp_catalog_cache (source, kind, slug, name, definition)
     VALUES ($1, 'capability', 'media-sfx', 'Sound effects', $2::jsonb)`,
    [
      officialCatalogUrl(),
      JSON.stringify({
        capability: {
          key: "media-sfx",
          recipes: [SFX_SEARCH, SFX_REINDEX, SFX_TAGS, SFX_PEEK_CATALOG],
        },
      }),
    ]
  );
}, 60_000);

beforeEach(async () => {
  h.proposals.length = 0;
  h.audits.length = 0;
  h.notices.length = 0;
  await q(`DELETE FROM host_jobs`);
  await q(`DELETE FROM governance_rules`);
  await q(`DELETE FROM governance_ceilings`);
  // No row: the code default, `official` (a new pod's).
  await q(`DELETE FROM config_settings`);
  // The person approved the Mac's copy (`applyInstallationRequest`).
  await q(
    `UPDATE installations SET approved_at = now(), approved_by = $2 WHERE id = $1`,
    [INSTALL, PERSON]
  );
});

/** The pod's choice, as pod admin writes it (one active row, 0467's shape). */
const trustMine = () =>
  q(
    `INSERT INTO config_settings (scope_kind, key, value, workspace_id, source, created_by)
     VALUES ('default', 'governance.read_recipe_trust', '{"value": "official_and_mine"}'::jsonb, NULL, 'user', $1)`,
    [PERSON]
  );

describe("an agent's read recipe runs at once; everything else asks as before", () => {
  it("THE FOUNDER'S CASE: a search declared read by Synap's catalog runs with no proposal, audited", async () => {
    const out = await run("sfx-search");
    expect(out, JSON.stringify(out)).toMatchObject({
      kind: "run",
      ackState: "applied",
      result: { status: "queued", recipe: "sfx-search" },
    });
    expect(h.proposals).toHaveLength(0);
    // ONE job, the agent's, on the computer that was checked, marked read,
    // with no approval behind it.
    expect(await jobs()).toEqual([
      expect.objectContaining({
        machine_user_id: MAC,
        agent_user_id: AGENT,
        proposal_id: null,
        spec: expect.objectContaining({ recipe: "sfx-search", effect: "read" }),
      }),
    ]);
    // The audit row: the run is in activity, not in approvals.
    expect(h.audits).toEqual([
      expect.objectContaining({
        action: "capability_run",
        userId: PERSON,
        workspaceId: SPACE,
        correlationId: out.correlationId,
        data: expect.objectContaining({
          kind: "capability_run",
          verbId: "computer.run_recipe",
          skillId: RUN_RECIPE_SKILL,
        }),
      }),
    ]);
  });

  it("a write still proposes, and queues nothing", async () => {
    const out = await run("sfx-reindex");
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "proposed" });
    expect(h.proposals).toEqual([
      expect.objectContaining({
        agentUserId: AGENT,
        proposalType: "capability.run",
        governanceReason: "CAPABILITY_PROPOSE",
      }),
    ]);
    expect(await jobs()).toEqual([]);
  });

  it("an undeclared recipe still proposes (absent = write)", async () => {
    const out = await run("sfx-tags");
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "proposed" });
    expect(h.proposals).toHaveLength(1);
    expect(await jobs()).toEqual([]);
  });

  it("a copy that claims read where Synap's catalog does not still proposes", async () => {
    const out = await run("sfx-peek");
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "proposed" });
    expect(h.proposals).toHaveLength(1);
    expect(await jobs()).toEqual([]);
  });

  it("a key without the write grant is refused at the door, the read included", async () => {
    await expect(run("sfx-search", ["mcp.read"])).rejects.toThrow(
      /requires the 'mcp\.write' scope/
    );
    expect(h.proposals).toHaveLength(0);
    expect(await jobs()).toEqual([]);
  });

  it("the person's Never for this agent refuses the read: no run, no proposal", async () => {
    await q(
      `INSERT INTO governance_rules (principal_kind, agent_user_id, scope_kind, target_kind, target_pattern, verdict, created_by)
       VALUES ('agent', $1, 'pod', 'capability', 'computer.run_recipe', 'deny', $2)`,
      [AGENT, `user:${PERSON}`]
    );
    const out = await run("sfx-search");
    expect(out, JSON.stringify(out)).toMatchObject({
      kind: "deny",
      reasonCode: "DENIED_BY_RULE",
    });
    expect(h.proposals).toHaveLength(0);
    expect(await jobs()).toEqual([]);
  });

  it("past the read ceiling (5 by default), the next read asks", async () => {
    expect(READ_RECIPE_OPEN_RUNS_DEFAULT).toBe(5);
    for (let i = 0; i < READ_RECIPE_OPEN_RUNS_DEFAULT; i++)
      expect(await run("sfx-search")).toMatchObject({ kind: "run" });
    expect(h.proposals).toHaveLength(0);
    const out = await run("sfx-search");
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "proposed" });
    expect(h.proposals).toHaveLength(1);
    expect(await jobs()).toHaveLength(READ_RECIPE_OPEN_RUNS_DEFAULT);
  });

  it("the read ceiling is the `read_recipe_open_runs` axis: a pod-wide limit of 2 asks at the third", async () => {
    await q(
      `INSERT INTO governance_ceilings (axis, principal_kind, scope_kind, limit_value, created_by)
       VALUES ('read_recipe_open_runs', 'any', 'pod', 2, $1)`,
      [PERSON]
    );
    expect(await run("sfx-search")).toMatchObject({ kind: "run" });
    expect(await run("sfx-search")).toMatchObject({ kind: "run" });
    const out = await run("sfx-search");
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "proposed" });
    expect(await jobs()).toHaveLength(2);
  });

  it("an agent's own limit outranks the pod's: 1 for this agent asks at the second", async () => {
    await q(
      `INSERT INTO governance_ceilings (axis, principal_kind, scope_kind, limit_value, created_by)
       VALUES ('read_recipe_open_runs', 'any', 'pod', 10, $1)`,
      [PERSON]
    );
    await q(
      `INSERT INTO governance_ceilings (axis, principal_kind, agent_user_id, scope_kind, limit_value, created_by)
       VALUES ('read_recipe_open_runs', 'agent', $2, 'pod', 1, $1)`,
      [PERSON, AGENT]
    );
    expect(await run("sfx-search")).toMatchObject({ kind: "run" });
    expect(await run("sfx-search")).toMatchObject({ kind: "proposed" });
  });
});

describe("the pod's setting: which read recipes run without asking", () => {
  it("`official` (no row, a new pod's default): the person's own read recipe asks", async () => {
    const out = await run("sfx-peek");
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "proposed" });
    expect(await jobs()).toEqual([]);
  });

  it("`official_and_mine`: the person's own read recipe, as they approved it, runs at once", async () => {
    await trustMine();
    const out = await run("sfx-peek");
    expect(out, JSON.stringify(out)).toMatchObject({
      kind: "run",
      result: { status: "queued", recipe: "sfx-peek" },
    });
    expect(h.proposals).toHaveLength(0);
    expect(await jobs()).toEqual([
      expect.objectContaining({
        machine_user_id: MAC,
        proposal_id: null,
        spec: expect.objectContaining({ recipe: "sfx-peek", effect: "read" }),
      }),
    ]);
  });

  it("`official_and_mine` still asks for a write and an undeclared recipe", async () => {
    await trustMine();
    expect(await run("sfx-reindex")).toMatchObject({ kind: "proposed" });
    expect(await run("sfx-tags")).toMatchObject({ kind: "proposed" });
    expect(await jobs()).toEqual([]);
  });

  it("an agent-written read recipe the person never approved asks, even under `official_and_mine`", async () => {
    await trustMine();
    // The copy on the Mac was never approved by the person (an agent's).
    await q(
      `UPDATE installations SET approved_at = NULL, approved_by = NULL WHERE id = $1`,
      [INSTALL]
    );
    const unapproved = await run("sfx-peek");
    expect(unapproved, JSON.stringify(unapproved)).toMatchObject({
      kind: "proposed",
    });
    // Approved by someone else than the person whose computer it is: the same.
    await q(
      `UPDATE installations SET approved_at = now(), approved_by = $2 WHERE id = $1`,
      [INSTALL, AGENT]
    );
    expect(await run("sfx-peek")).toMatchObject({ kind: "proposed" });
    expect(await jobs()).toEqual([]);
  });
});

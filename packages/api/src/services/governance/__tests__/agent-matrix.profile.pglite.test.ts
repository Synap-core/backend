/**
 * THE AGENT × WORK MATRIX at the founder pod's size (`agent-matrix.ts`):
 * 52 agents (some on a computer), 6 spaces × 4 processes (30 columns shown,
 * one cut), ~350 governance rules (an "ask first" posture over 66 actions
 * for 4 agents, ~90 auto rows). One `readAgentMatrix` call, timed under a
 * CPU profile (`node:inspector`); the test prints the total, the dry runs,
 * the snapshot's query-key builds and the top functions by self time.
 *
 * It also checks the answer: a sample of agents (one of each shape) is
 * compared cell by cell with the one resolver's direct dry run.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";
import { Session } from "node:inspector/promises";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  dryRuns: 0,
  snapshots: [] as Array<() => { queries: number; hits: number }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client) };
});

// Count the matrix's dry runs and its snapshot's key builds (queries + hits).
vi.mock("@synap/database/agent-governance", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@synap/database/agent-governance")>();
  return {
    ...actual,
    dryRunAgentGovernanceDecision: (
      ...args: Parameters<typeof actual.dryRunAgentGovernanceDecision>
    ) => {
      h.dryRuns++;
      return actual.dryRunAgentGovernanceDecision(...args);
    },
    createReadSnapshot: (
      ...args: Parameters<typeof actual.createReadSnapshot>
    ) => {
      const s = actual.createReadSnapshot(...args);
      h.snapshots.push(s.stats);
      return s;
    },
  };
});

import type { PgTable } from "drizzle-orm/pg-core";
import * as database from "@synap/database";
import { dryRunAgentGovernanceDecision } from "@synap/database/agent-governance";
import { REVERSIBILITY_DOOR_CLASS } from "@synap/governance-policy";
import { readAgentMatrix } from "../agent-matrix.js";
import { pgliteSchemaDdl } from "../../../__tests__/pglite-ddl.js";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A stable uuid per name, so two runs print the same answer hash. */
const id = (name: string) => {
  const x = createHash("sha1").update(name).digest("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-4${x.slice(13, 16)}-8${x.slice(17, 20)}-${x.slice(20, 32)}`;
};

const OWNER = id("owner");
const OTHER = id("other");
const SPACES = Array.from({ length: 6 }, (_, i) => id(`space-${i}`));
const AGENT_TYPES = ["claude-code", "codex", "assistant", "openclaw", "custom"];
// Two computers that belong to the agent (its rules seed onto them), two
// that are the person's own (their agents are guests: the computer asks).
const COMPUTERS = [
  { id: id("mac-agent-0"), belongsTo: "agent" },
  { id: id("mac-agent-1"), belongsTo: "agent" },
  { id: id("mac-person-0"), belongsTo: null },
  { id: id("mac-person-1"), belongsTo: null },
];
const AGENTS = Array.from({ length: 52 }, (_, i) => ({
  id: id(`agent-${i}`),
  name: `Agent ${String(i).padStart(2, "0")}`,
  type: AGENT_TYPES[i % AGENT_TYPES.length]!,
  owner: i % 9 === 8 ? OTHER : OWNER,
  // 16 on a computer: 8 seeded, 8 guests.
  host: i < 16 ? COMPUTERS[i % 4]!.id : null,
}));
// The fixture's posture rows, frozen with the answer hash: a door added since
// would push the last one out and renumber every rule after it.
// `connection/delete_account` (30 Dec 2026, an agent asks to disconnect an
// account) did: the matrix with and without it differs in no verdict, rung or
// reason, only in the ids of the rules after it.
// `capability/delete` (1 Jan 2027, an agent asks to uninstall) sorts there too.
const ADDED_SINCE = [
  "entity/delete_pack",
  "connection/delete_account",
  "capability/delete",
  "cell/allow_sites",
];
const ACTIONS = Object.keys(REVERSIBILITY_DOOR_CLASS)
  .filter((door) => !ADDED_SINCE.includes(door))
  .sort()
  .map((door) => door.replace("/", "."))
  .slice(0, 66);
const POSTURE_AGENTS = [0, 17, 30, 44].map((i) => AGENTS[i]!.id);
const AUTO_ACTIONS = [
  "entity.create",
  "entity.update",
  "entity.transition",
  "document.update",
  "entity.delete",
  "document.create",
];

beforeAll(async () => {
  const d = database as unknown as Record<string, PgTable>;
  await h.client!.exec(
    pgliteSchemaDdl(
      [
        "users",
        "workspaces",
        "workspaceMembers",
        "apiKeys",
        "podMembers",
        "playbooks",
        "governanceRules",
        "governanceCeilings",
        "events",
        "entities",
        "apps",
        "projectMembers",
      ].map((name) => d[name]!)
    )
  );
  await q(
    `insert into users (id, email, user_type) values ($1, 'o@x', 'human'), ($2, 'p@x', 'human')`,
    [OWNER, OTHER]
  );
  for (const [i, c] of COMPUTERS.entries()) {
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, computer_belongs_to) values ($1, $2, $3, 'agent', 'machine', $4, $5)`,
      [c.id, `${c.id}@x`, `Mac ${i}`, OWNER, c.belongsTo]
    );
  }
  for (const [i, a] of AGENTS.entries()) {
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, agent_metadata) values ($1, $2, $3, 'agent', $4, $5, $6, $7::jsonb)`,
      [
        a.id,
        `${a.id}@x`,
        a.name,
        a.type,
        a.owner,
        a.host,
        i % 13 === 5 ? JSON.stringify({ writesRequireProposal: true }) : null,
      ]
    );
  }
  for (const [s, ws] of SPACES.entries()) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}')`,
      [ws, `Space ${s}`, OWNER]
    );
    for (let p = 0; p < 4; p++) {
      await q(
        `insert into playbooks (id, name, workspace_id, subject_profile) values ($1, $2, $3, $4::jsonb)`,
        [
          id(`pb-${s}-${p}`),
          `Process ${s}.${p}`,
          ws,
          JSON.stringify({
            profileSlug: `kind-${s}-${p}`,
            statusProperty: "status",
          }),
        ]
      );
    }
  }
  const rules: unknown[][] = [];
  const rule = (
    principal: string,
    agentId: string | null,
    pattern: string,
    verdict: string,
    ws: string | null,
    posture: string | null = null
  ) =>
    rules.push([
      id(`rule-${rules.length}`),
      principal,
      agentId,
      ws ? "workspace" : "pod",
      ws,
      pattern,
      verdict,
      posture,
    ]);
  // An "ask first" posture over 66 actions for 4 agents (264 rows).
  for (const agentId of POSTURE_AGENTS)
    for (const action of ACTIONS)
      rule("agent", agentId, action, "propose", null, "ask-first");
  // ~90 auto rows: 15 agents trusted on six actions, half of them in one space.
  for (let i = 0; i < 15; i++)
    for (const action of AUTO_ACTIONS)
      rule(
        "agent",
        AGENTS[(i * 3 + 1) % AGENTS.length]!.id,
        action,
        "auto",
        i % 2 ? SPACES[i % SPACES.length]! : null
      );
  rule("any", null, "@reversible", "auto", null);
  for (let i = 0; i < rules.length; i += 50) {
    const chunk = rules.slice(i, i + 50);
    await q(
      `insert into governance_rules (id, principal_kind, agent_user_id, scope_kind, workspace_id, target_kind, target_pattern, verdict, posture, created_by) values ${chunk
        .map(
          (_, j) =>
            `($${j * 8 + 1}, $${j * 8 + 2}, $${j * 8 + 3}, $${j * 8 + 4}, $${j * 8 + 5}, 'action', $${j * 8 + 6}, $${j * 8 + 7}, $${j * 8 + 8}, 'x')`
        )
        .join(", ")}`,
      chunk.flat()
    );
  }
  expect(rules.length).toBeGreaterThan(340);
}, 300_000);

afterAll(async () => {
  await h.client?.close();
});

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  hitCount?: number;
}

describe("readAgentMatrix at the founder pod's size", () => {
  it("prints the time, dry runs, key builds and top functions by self time", async () => {
    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
    h.dryRuns = 0;
    h.snapshots.length = 0;
    const t0 = performance.now();
    const m = await readAgentMatrix({ userId: OWNER, lens: "pod" });
    const ms = performance.now() - t0;
    const { profile } = (await session.post("Profiler.stop")) as {
      profile: { nodes: ProfileNode[]; startTime: number; endTime: number };
    };
    session.disconnect();

    const nodes = profile.nodes;
    const samples = nodes.reduce((s, n) => s + (n.hitCount ?? 0), 0) || 1;
    const perSample = (profile.endTime - profile.startTime) / 1000 / samples;
    const self = new Map<string, number>();
    for (const n of nodes) {
      const f = n.callFrame;
      const key = `${f.functionName || "(anonymous)"} ${f.url.replace(/^.*\/(packages|node_modules)\//, "$1/")}:${f.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + (n.hitCount ?? 0) * perSample);
    }
    const total = [...self.values()].reduce((a, b) => a + b, 0) || 1;
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
    const keyBuilds = h.snapshots.reduce((s, st) => {
      const x = st();
      return s + x.queries + x.hits;
    }, 0);
    const roundTrips = h.snapshots.reduce((s, st) => s + st().queries, 0);
    const rows = m.groups.flatMap((g) => g.computers.flatMap((c) => c.agents));
    const answerHash = createHash("sha256")
      .update(JSON.stringify(m))
      .digest("hex")
      .slice(0, 16);

    console.log(
      [
        "MATRIX-PROFILE",
        `total_ms=${ms.toFixed(0)} agents=${rows.length} columns=${m.columns.length} probes=${m.columns.reduce((s, c) => s + c.probes.length, 0)}`,
        `dry_runs=${h.dryRuns} key_builds=${keyBuilds} db_round_trips=${roundTrips}`,
        `answer_hash=${answerHash}`,
        "top 15 by self time:",
        ...top.map(
          ([k, v]) =>
            `  ${v.toFixed(0).padStart(7)} ms ${((v / total) * 100).toFixed(1).padStart(5)}%  ${k}`
        ),
        "END-MATRIX-PROFILE",
      ].join("\n")
    );

    expect(rows.length).toBe(52);
    expect(m.columns.length).toBe(30);
    // The whole answer, as read before the snapshot keyed reads by their
    // inputs (28 Dec 2026): a cheaper key must not change one cell. A
    // deliberate change to the ladder's answers re-pins it (the cell-by-cell
    // case below says which cells moved).
    expect(answerHash).toBe("0afec80cbe6e70d6");
  }, 900_000);

  it("a sample of every agent shape is the one resolver's direct dry run, cell by cell", async () => {
    const m = await readAgentMatrix({ userId: OWNER, lens: "pod" });
    const rows = m.groups.flatMap((g) => g.computers.flatMap((c) => c.agents));
    // A posture agent on its own computer, a trusted one, two guests on a
    // person's computer, a careful one, one of another person, a plain one.
    const sample = [0, 1, 2, 3, 5, 8, 20].map((i) => AGENTS[i]!);
    let checked = 0;
    let computerAsks = 0;
    for (const a of sample) {
      const row = rows.find((r) => r.agentUserId === a.id)!;
      // A guest unless its computer belongs to the agent and has its owner
      // (`seedsOntoHost`); every computer here is OWNER's.
      const guestHost =
        a.host &&
        !(
          COMPUTERS.find((c) => c.id === a.host)!.belongsTo === "agent" &&
          a.owner === OWNER
        )
          ? a.host
          : null;
      for (const col of m.columns)
        for (const [i, probe] of col.probes.entries()) {
          const ask = (agentUserId: string, userId = a.owner) =>
            dryRunAgentGovernanceDecision({
              db: database.db as never,
              userId,
              agentUserId,
              workspaceId: col.workspaceId,
              action: probe.action,
              profileSlug: probe.profileSlug,
              door: "chat",
            });
          const direct = await ask(a.id);
          const answer = row.cells[col.id]!.answers![i]!;
          expect(answer).toMatchObject({
            probeKey: probe.key,
            rung: direct.rung,
            reason: direct.reason,
            ruleId: direct.winningRule?.ruleId ?? null,
          });
          const hostAsks =
            !!guestHost &&
            answer.verdict === "ask" &&
            (await ask(guestHost, OWNER)).outcome !== "auto";
          expect(answer.computerAsks === true).toBe(hostAsks);
          if (hostAsks) computerAsks++;
          checked++;
        }
    }
    // Non-vacuity: every sampled cell, and some computer asks.
    expect(checked).toBeGreaterThan(sample.length * 100);
    expect(computerAsks).toBeGreaterThan(0);
  }, 900_000);
});

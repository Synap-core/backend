/**
 * "Who can take my work, and on which computer" — `readAgentsForHandoff`,
 * read back out of PGlite with every @synap/database table.
 *
 * Pinned:
 *   - an agent's computer is its `host_user_id` machine, and only that; the
 *     label of its last-seen key is its `lastSeenOn` (without `.local`),
 *     never a computer (29 Nov 2026);
 *   - machines are not agent rows; they are listed under `computers` — only
 *     YOURS (a teammate's "devbox" never answers "my devbox"), and never a
 *     key label;
 *   - app agents are not listed;
 *   - paused is said, and a paused agent cannot take your work;
 *   - live: a pull agent inside `PULL_LIVE_WINDOW_MS`, not outside it; a
 *     dispatch agent only when its binding resolves;
 *   - servedAt / nobodyRuns: the newest runner stamp over the agent's keys; a
 *     pull agent on a computer served outside the window is run by nobody,
 *     one never stamped is NOT MEASURED (null), an agent the question does not
 *     apply to (dispatch, pod, no computer) is null too, and `live` ignores both;
 *   - handOff: what a hand-off FROM THE CALLING AGENT would do — the route's
 *     refusal ⇒ blocked; else the governance dry run for
 *     `focus_session.assign_agent` (no rule ⇒ proposes ⇒ asks_you); the
 *     caller itself and a person (no caller) ⇒ direct;
 *   - open: the command the pod renders from the agent's harness launch
 *     template (Claude Code, Codex), and none for a harness that has no
 *     template (Cursor, a dispatch or house agent, no type at all);
 *   - template + wake: the template is the agent type's (built in, version
 *     null; none for a type that names none); the wake state is THE rule
 *     (`deriveAgentWake`) over this row's own facts; an agent with no host
 *     computer (a key label only) is `no_computer`; a computer with no
 *     waker leaves its agents `no_waker`, and a waker holding the lease with
 *     "Wakes agents" on makes them `can_wake` (plan v2 slice 4);
 *   - PARITY: for every row, `canTakeYourWork` is exactly what the real
 *     `route()` answers when a hand-off NAMES that agent for this person;
 *   - the narrow read (`readAgentWakes`) is the same floor: the rows it
 *     returns equal the full roster's, and an agent outside the floor or a
 *     computer is never returned, whatever ids it is asked for;
 *   - ROLES (orchestration round, 15 Dec 2026): each row's default role and
 *     what it can also be (live personalities only, never the default twice),
 *     read by ONE grouped query for the whole roster (`readAgentRoles`, shared
 *     with the playbook runner), never one per agent;
 *   - LEAN (`leanRoster`): the same rows projected; 50 agents fit one MCP
 *     reply (`REPLY_CAP_CHARS`), where the full roster does not.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  leanRoster,
  readAgentWakes,
  readAgentsForHandoff,
  type HandoffAgent,
} from "../agents-for-handoff.js";
import { readAgentRoles } from "../agent-roles.js";
import { REPLY_CAP_CHARS } from "../../../routers/mcp/reply-cap-budget.js";
import { PULL_LIVE_WINDOW_MS } from "../../agent-presence.js";
import { HAND_OFF_ACCEPT, route } from "../route.js";
import { officialAgentTemplateOf } from "@synap-core/types/agent-template";
import { CLI_MIN_VERSION } from "@synap-core/types/agents";
import { officialAgentDutiesSeedSql } from "../../../__tests__/agent-duties-seed.js";
import { AGENT_PENDING_PROPOSAL_CAP } from "../../../utils/permission-check.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = t.endsWith("[]") ? t : BASIC.test(t) ? t : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key default gen_random_uuid()" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const NOW = new Date("2026-10-15T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const OWNER = randomUUID();
const TEAMMATE = randomUUID();
/** The owner's computer, renamed "devbox" by the owner. */
const DEVBOX = randomUUID();
/** A teammate's computer, also called "devbox". */
const THEIR_DEVBOX = randomUUID();
/** On DEVBOX, seen a minute ago — its key still says "MacBook" (minted there). */
const ON_DEVBOX = randomUUID();
/** No machine; its key says "MacBook-Pro.local"; seen two hours ago. */
const ON_LABEL = randomUUID();
/** No machine; its key label is "Devbox" — the person's devbox by name. */
const ON_LABEL_DEVBOX = randomUUID();
/** The owner's, live, but a person paused it. */
const PAUSED = randomUUID();
/** A teammate's pull agent (its key acts for the teammate). */
const THEIRS = randomUUID();
/** A teammate's agent on the teammate's devbox. */
const THEIRS_ON_DEVBOX = randomUUID();
/** The owner's house agent: the pod runs it; it never picks work up. */
const HOUSE = randomUUID();
/** The owner's agent bound for dispatch, binding healthy. */
const BOUND = randomUUID();
/** The owner's agent bound for dispatch to a tool that no longer exists. */
const BOUND_BROKEN = randomUUID();
/** An app's own agent — shown as its app, never here. */
const APP_AGENT = randomUUID();
/** A never-seen agent with no machine and no key. */
const NEVER = randomUUID();
/** The owner's Cursor, not paused, key never used: a client nothing can start. */
const IDLE_CURSOR = randomUUID();
const TOOL = randomUUID();
/** The owner's agent that would do the handing — already at its proposal limit. */
const CAPPED_CALLER = randomUUID();
/** A third person with two computers that share one name. */
const OWNER_B = randomUUID();
const LAPTOP_1 = randomUUID();
const LAPTOP_2 = randomUUID();

const BINDING = {
  protocol: "a2a",
  provider: "acme",
  supports: { push: false, inputRequired: true, cancel: false },
  verbs: { start: "acme_start_task", send: "acme_send_message" },
};

let roster: Awaited<ReturnType<typeof readAgentsForHandoff>>;
const row = (id: string): HandoffAgent => {
  const r = roster.agents.find((a) => a.agentUserId === id);
  if (!r) throw new Error(`no row for ${id}`);
  return r;
};

beforeAll(async () => {
  for (const t of Object.values(schema)) {
    if (is(t, PgTable)) await h.client!.exec(ddlFor(t));
  }
  // The column's default (`state = 'active'`): the fixture's DDL emits
  // none, and every reader of these links reads live rows only (L7a).
  await h.client!.exec(
    `alter table links alter column state set default 'active'`
  );
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'Owner', 'human'), ($2, 't@x.test', 'Teammate', 'human')`,
    [OWNER, TEAMMATE]
  );
  // A teammate is someone who shares a space: an agent of a person in none
  // is read by a pod admin only.
  const shared = randomUUID();
  await q(
    `insert into workspaces (id, owner_id, name) values ($1, $2, 'Shared')`,
    [shared, OWNER]
  );
  for (const [userId, role] of [
    [OWNER, "owner"],
    [TEAMMATE, "editor"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), shared, userId, role]
    );
  }
  const agent = (
    id: string,
    owner: string,
    name: string,
    agentType: string | null,
    host: string | null = null
  ) =>
    q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id) values ($1, $2, $3, 'agent', $4, $5, $6)`,
      [id, `${id}@x.test`, name, agentType, owner, host]
    );
  await agent(DEVBOX, OWNER, "devbox", "machine");
  await agent(THEIR_DEVBOX, TEAMMATE, "devbox", "machine");
  await agent(ON_DEVBOX, OWNER, "Claude Code", "claude-code", DEVBOX);
  await agent(ON_LABEL, OWNER, "Claude Code (Mac)", "claude-code");
  await agent(ON_LABEL_DEVBOX, OWNER, "Codex", "codex");
  await agent(PAUSED, OWNER, "Cursor", "cursor");
  await agent(THEIRS, TEAMMATE, "Their Claude", "claude-code");
  await agent(
    THEIRS_ON_DEVBOX,
    TEAMMATE,
    "Their worker",
    "claude-code",
    THEIR_DEVBOX
  );
  await agent(HOUSE, OWNER, "Twin", "meta");
  await agent(BOUND, OWNER, "Acme agent", "acme");
  await agent(BOUND_BROKEN, OWNER, "Broken agent", "acme");
  await agent(APP_AGENT, OWNER, "Raycast", "raycast");
  await agent(NEVER, OWNER, "Fresh", null);
  await agent(IDLE_CURSOR, OWNER, "Cursor (idle)", "cursor");
  await q(
    `update users set agent_paused_at = now(), agent_paused_by = $2 where id = $1`,
    [PAUSED, OWNER]
  );
  // Whose computer it is (0388): the owner's devbox is an agent's box, the
  // teammate's is their own.
  await q(`update users set computer_belongs_to = 'agent' where id = $1`, [
    DEVBOX,
  ]);
  await q(`update users set computer_belongs_to = 'person' where id = $1`, [
    THEIR_DEVBOX,
  ]);
  await q(
    `insert into apps (id, owner_user_id, name, agent_user_id) values ($1, $2, 'Raycast', $3)`,
    [randomUUID(), OWNER, APP_AGENT]
  );
  const key = (
    agentId: string,
    linkedTo: string,
    lastUsedAt: string | null,
    label: string | null,
    workerServedAt: string | null = null
  ) =>
    q(
      `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, instance_label, worker_served_at, created_at)
       values ($1, $2, 'hub_inbound', $3, true, $4, $5, $6, now())`,
      [randomUUID(), agentId, linkedTo, lastUsedAt, label, workerServedAt]
    );
  await key(ON_DEVBOX, OWNER, ago(60_000), "MacBook", ago(30_000));
  // An older runner stamp on a second key: the newest one counts.
  await key(ON_DEVBOX, OWNER, null, null, ago(3 * 3_600_000));
  await key(
    ON_LABEL,
    OWNER,
    ago(2 * 3_600_000),
    "MacBook-Pro.local",
    ago(2 * 3_600_000)
  );
  await key(
    ON_LABEL_DEVBOX,
    OWNER,
    ago(PULL_LIVE_WINDOW_MS - 60_000),
    "Devbox"
  );
  // Used 30 s ago, but its runner last served it outside the window.
  await key(
    PAUSED,
    OWNER,
    ago(30_000),
    "MacBook-Pro",
    ago(PULL_LIVE_WINDOW_MS + 60_000)
  );
  await key(THEIRS, TEAMMATE, ago(30_000), "their-laptop");
  await key(THEIRS_ON_DEVBOX, TEAMMATE, ago(30_000), null);
  // A client holds its own door key (never used, never served): without one,
  // THE reach rule reads a typed agent as the pod's own (reach 'pod').
  await key(IDLE_CURSOR, OWNER, null, null);
  await q(
    `insert into tools (id, workspace_id, created_by, name, kind, executor, config, status, approved, metadata, input_schema, capabilities)
     values ($1, null, $2, 'acme', 'external', 'external-agent', $3::jsonb, 'active', true, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb)`,
    [TOOL, OWNER, JSON.stringify({ agentBinding: BINDING })]
  );
  const bind = (agentId: string, toolId: string) =>
    q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata) values ($1, 'participant', $2, 'tool', $3, 'dispatched_via', '{}'::jsonb)`,
      [randomUUID(), agentId, toolId]
    );
  await bind(BOUND, TOOL);
  await bind(BOUND_BROKEN, randomUUID());

  await q(
    `insert into users (id, email, name, user_type) values ($1, 'b@x.test', 'B', 'human')`,
    [OWNER_B]
  );
  await agent(LAPTOP_1, OWNER_B, "laptop", "machine");
  await agent(LAPTOP_2, OWNER_B, "laptop", "machine");

  await agent(CAPPED_CALLER, OWNER, "Busy Claude", "claude-code");
  // Never seen and no label, so it moves no computer count and no ranking.
  await key(CAPPED_CALLER, OWNER, null, null);
  // AGENT_PENDING_PROPOSAL_CAP pending proposals: the gate's limit is reached.
  for (let i = 0; i < AGENT_PENDING_PROPOSAL_CAP; i++) {
    await q(
      `insert into proposals (id, agent_user_id, status, created_at) values ($1, $2, 'pending', now())`,
      [randomUUID(), CAPPED_CALLER]
    );
  }

  // Duties (0469): one agent is the Reviewer; one holds a value the catalog
  // no longer lists.
  await h.client!.exec(officialAgentDutiesSeedSql());
  await q(`update users set agent_role = 'reviewer' where id = $1`, [
    ON_DEVBOX,
  ]);
  await q(`update users set agent_role = 'legacy-job' where id = $1`, [
    ON_LABEL,
  ]);
  // What some can also be (0506): the reviewer can also research and
  // orchestrate; an archived personality it still holds is never listed.
  await q(
    `insert into personalities (id, slug, name, scope, origin, archived_at, skills, instructions, context_refs, tool_emphasis, worker, metadata)
     values ($1, 'old-hat', 'Old hat', 'pod', 'person', now(), '{}', '', '[]', '{}', false, '{}')`,
    [randomUUID()]
  );
  for (const [agentId, slug] of [
    [ON_DEVBOX, "researcher"],
    [ON_DEVBOX, "orchestrator"],
    [ON_DEVBOX, "old-hat"],
    [PAUSED, "editor"],
  ] as const) {
    await q(
      `insert into agent_personalities (agent_user_id, personality_id, created_at)
       select $1, id, now() from personalities where slug = $2 and scope = 'pod'`,
      [agentId, slug]
    );
  }

  roster = await readAgentsForHandoff(OWNER, { now: NOW });
}, 120_000);

describe("readAgentsForHandoff — each agent's duty (synap_list_agents)", () => {
  it("names the duty from the catalog, so another agent can hand work to 'my reviewer'", () => {
    expect(row(ON_DEVBOX).duty).toEqual({
      slug: "reviewer",
      label: "Reviewer",
      sentence: "Reads others’ work and says what must change; never ships.",
    });
  });

  it("shows a value the catalog does not list by its slug, never as General", () => {
    expect(row(ON_LABEL).duty).toEqual({
      slug: "legacy-job",
      label: "legacy-job",
      sentence: null,
    });
  });

  it("General (no duty) is null", () => {
    expect(row(PAUSED).duty).toBeNull();
  });
});

describe("readAgentsForHandoff — each agent's roles (who to hand a piece to)", () => {
  it("the default role and what it can also be, with the catalog's words; never an archived one", () => {
    expect(row(ON_DEVBOX).roles).toEqual({
      default: {
        slug: "reviewer",
        label: "Reviewer",
        sentence: "Reads others’ work and says what must change; never ships.",
      },
      also: [
        {
          slug: "orchestrator",
          label: "Orchestrator",
          sentence:
            "Plans the work, hands each piece to an agent with a role, and brings the results to you.",
        },
        {
          slug: "researcher",
          label: "Researcher",
          sentence: "Finds and reads sources, and files what it learned.",
        },
      ],
    });
    // `duty` stays the default, for the readers typed against it.
    expect(row(ON_DEVBOX).duty).toEqual(row(ON_DEVBOX).roles.default);
  });

  it("General with roles it can also be; none at all reads empty", () => {
    expect(row(PAUSED).roles.default).toBeNull();
    expect(row(PAUSED).roles.also.map((r) => r.slug)).toEqual(["editor"]);
    expect(row(NEVER).roles).toEqual({ default: null, also: [] });
    // A default the catalog no longer lists keeps its slug.
    expect(row(ON_LABEL).roles.default).toEqual({
      slug: "legacy-job",
      label: "legacy-job",
      sentence: null,
    });
  });

  it("ONE grouped query reads every agent's roles, whatever the roster's size", async () => {
    const seen: string[] = [];
    const real = h.client!.query.bind(h.client!);
    const spy = vi.spyOn(h.client!, "query").mockImplementation(((
      sql: string,
      params?: unknown[],
      opts?: unknown
    ) => {
      seen.push(sql);
      return (real as (...a: unknown[]) => Promise<{ rows: unknown[] }>)(
        sql,
        params,
        opts
      );
    }) as never);
    try {
      const again = await readAgentsForHandoff(OWNER, { now: NOW });
      const rolesQueries = seen.filter((s) => /agent_personalities/.test(s));
      // Non-vacuity: the roster has many agents with roles.
      expect(again.agents.length).toBeGreaterThan(8);
      expect(rolesQueries).toHaveLength(1);

      seen.length = 0;
      const many = await readAgentRoles(again.agents.map((a) => a.agentUserId));
      expect(seen.filter((s) => /agent_personalities/.test(s))).toHaveLength(1);
      expect(many.get(ON_DEVBOX)).toEqual({
        default: "reviewer",
        also: ["orchestrator", "researcher"],
      });
    } finally {
      spy.mockRestore();
    }
  });
});

afterAll(async () => {
  await h.client?.close();
});

describe("readAgentsForHandoff — is anything running it (servedAt)", () => {
  it("servedAt is the newest runner stamp over the agent's keys", () => {
    expect(row(ON_DEVBOX).servedAt).toBe(ago(30_000));
    expect(row(ON_LABEL).servedAt).toBe(ago(2 * 3_600_000));
  });

  it("a pull agent on a computer served inside the window: somebody runs it", () => {
    expect(row(ON_DEVBOX).nobodyRuns).toBe(false);
  });

  it("served outside the window: nobody runs it, so it is not live (a key use is no runner)", () => {
    expect(row(ON_LABEL).nobodyRuns).toBe(true);
    expect(row(ON_LABEL).live).toBe(false);
    // Called 30 s ago, but no runner within the window: not live (0497,
    // decision 99fec634: live = a runner serves it).
    expect(row(PAUSED).nobodyRuns).toBe(true);
    expect(row(PAUSED).live).toBe(false);
  });

  it("never stamped: not measured (null), never 'nobody runs it'", () => {
    expect(row(ON_LABEL_DEVBOX).servedAt).toBeNull();
    expect(row(ON_LABEL_DEVBOX).nobodyRuns).toBeNull();
    // Its key was used a minute ago, but no runner ever served it.
    expect(row(ON_LABEL_DEVBOX).live).toBe(false);
  });

  it("not a pull agent on a computer: not applicable (null), never 'somebody runs it'", () => {
    expect(row(HOUSE).nobodyRuns).toBeNull();
    expect(row(BOUND).nobodyRuns).toBeNull();
    // Pull, but no computer at all.
    expect(row(NEVER).computer).toBeNull();
    expect(row(NEVER).nobodyRuns).toBeNull();
  });
});

describe("readAgentsForHandoff — how to open it", () => {
  it("the pod renders the open command from the harness's launch template", () => {
    expect(row(ON_DEVBOX).open).toEqual({
      harness: "claude-code",
      command: "claude",
    });
    expect(row(ON_LABEL_DEVBOX).open).toEqual({
      harness: "codex",
      command: "codex",
    });
  });

  it("a harness with no launch template has no open door, never a guess", () => {
    for (const id of [PAUSED, HOUSE, BOUND, NEVER])
      expect(row(id).open).toBeNull();
  });
});

describe("readAgentsForHandoff — which computer", () => {
  it("the machine an agent runs on (host_user_id) names its computer, over its key's label", () => {
    expect(row(ON_DEVBOX).computer).toEqual({
      agentUserId: DEVBOX,
      name: "devbox",
      belongsTo: "agent",
    });
    // Where its key was last seen is said apart, never as its computer.
    expect(row(ON_DEVBOX).lastSeenOn).toBe("MacBook");
  });

  it("an agent with no machine has no computer: its key's label is where it was last seen", () => {
    // A key label is no computer of record (29 Nov 2026), and one Mac is one
    // name: "MacBook-Pro.local" reads "MacBook-Pro".
    expect(row(ON_LABEL).computer).toBeNull();
    expect(row(ON_LABEL).lastSeenOn).toBe("MacBook-Pro");
    expect(row(ON_LABEL_DEVBOX).computer).toBeNull();
    expect(row(ON_LABEL_DEVBOX).lastSeenOn).toBe("Devbox");
  });

  it("an agent with neither has no computer", () => {
    expect(row(NEVER).computer).toBeNull();
    expect(row(NEVER).lastSeenOn).toBeNull();
    expect(row(NEVER).lastSeenAt).toBeNull();
  });

  it("machines are not agent rows, app agents are not listed", () => {
    const ids = roster.agents.map((a) => a.agentUserId);
    expect(ids).not.toContain(DEVBOX);
    expect(ids).not.toContain(THEIR_DEVBOX);
    expect(ids).not.toContain(APP_AGENT);
    // Non-vacuity: the roster did read the other agents.
    expect(ids).toEqual(
      expect.arrayContaining([ON_DEVBOX, ON_LABEL, HOUSE, BOUND, THEIRS])
    );
  });

  it("computers are YOURS and only machines: a key label is never a computer row", () => {
    // ON_DEVBOX runs on devbox; ON_LABEL_DEVBOX's key only SAYS "Devbox".
    expect(roster.computers).toEqual([
      {
        agentUserId: DEVBOX,
        name: "devbox",
        belongsTo: "agent",
        agents: 1,
      },
    ]);
    // Every row has a principal: no `agentUserId: null` row any more.
    expect(roster.computers.every((c) => c.agentUserId !== null)).toBe(true);
    // The teammate's devbox and laptop never answer "my devbox".
    expect(roster.computers.map((c) => c.agentUserId)).not.toContain(
      THEIR_DEVBOX
    );
    expect(
      roster.computers.some(
        (c) => c.name === "MacBook-Pro" || c.name === "their-laptop"
      )
    ).toBe(false);
  });

  it("two of your computers with one name stay two (the person picks); others' labels never count", async () => {
    const b = await readAgentsForHandoff(OWNER_B, { now: NOW });
    expect(b.computers).toEqual(
      expect.arrayContaining([
        { agentUserId: LAPTOP_1, name: "laptop", belongsTo: null, agents: 0 },
        { agentUserId: LAPTOP_2, name: "laptop", belongsTo: null, agents: 0 },
      ])
    );
    // Neither OWNER's agents nor their computers are B's.
    expect(b.computers).toHaveLength(2);
  });

  it("a teammate's agent names neither their computer nor their key's label", () => {
    expect(row(THEIRS_ON_DEVBOX).computer).toBeNull();
    expect(row(THEIRS).lastSeenOn).toBeNull();
    // Still listed, by name: a teammate is mentionable.
    expect(row(THEIRS).name).toBe("Their Claude");
  });
});

describe("readAgentsForHandoff — can it take your work, now", () => {
  it("paused is said, and a paused agent cannot take your work", () => {
    expect(row(PAUSED)).toMatchObject({
      paused: true,
      canTakeYourWork: false,
      whyNot: "paused",
      live: false,
    });
    expect(row(ON_DEVBOX)).toMatchObject({
      paused: false,
      canTakeYourWork: true,
      whyNot: null,
    });
  });

  it("a teammate's agent is not yours to hand work to; a house agent never picks work up", () => {
    expect(row(THEIRS)).toMatchObject({
      canTakeYourWork: false,
      whyNot: "not_owned",
    });
    expect(row(HOUSE)).toMatchObject({
      reach: "pod",
      canTakeYourWork: false,
      whyNot: "wrong_reach",
      live: true,
    });
  });

  it("pull is live only while a runner serves it, never on key use alone", () => {
    expect(row(ON_DEVBOX).live).toBe(true); // served 30 s ago
    expect(row(ON_LABEL_DEVBOX).live).toBe(false); // key used, never served
    expect(row(ON_LABEL).live).toBe(false); // served two hours ago
    expect(row(NEVER).live).toBe(false);
  });

  it("dispatch is live only when its binding resolves", () => {
    expect(row(BOUND)).toMatchObject({
      reach: "dispatch",
      live: true,
      canTakeYourWork: true,
    });
    expect(row(BOUND_BROKEN)).toMatchObject({ reach: "dispatch", live: false });
  });

  it("ready agents come first: can take it and live, then can take it, then the rest", () => {
    const rank = (a: HandoffAgent) =>
      a.canTakeYourWork ? (a.live ? 0 : 1) : 2;
    const ranks = roster.agents.map(rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(roster.agents[0]!.agentUserId).toBe(ON_DEVBOX);
  });
});

describe("readAgentsForHandoff — what YOUR hand-off would do", () => {
  it("from an agent, with no rule: the gate proposes, so it asks you; the caller itself is direct; the route's refusal is blocked", async () => {
    const r = await readAgentsForHandoff(OWNER, {
      callerAgentUserId: ON_LABEL,
      now: NOW,
    });
    const by = (id: string) => r.agents.find((a) => a.agentUserId === id)!;
    expect(by(ON_DEVBOX)).toMatchObject({ handOff: "asks_you" });
    expect(by(ON_DEVBOX).handOffReason).toBeTruthy();
    expect(by(ON_LABEL)).toMatchObject({
      handOff: "direct",
      handOffReason: null,
    });
    expect(by(PAUSED)).toMatchObject({
      handOff: "blocked",
      handOffReason: expect.stringMatching(/^It is paused/),
    });
    expect(by(THEIRS)).toMatchObject({ handOff: "blocked" });
  });

  it("a calling agent at its proposal limit is BLOCKED, in the refusal's own words", async () => {
    const r = await readAgentsForHandoff(OWNER, {
      callerAgentUserId: CAPPED_CALLER,
      now: NOW,
    });
    const target = r.agents.find((a) => a.agentUserId === ON_DEVBOX)!;
    expect(target.handOff).toBe("blocked");
    expect(target.handOffReason).toMatch(
      new RegExp(
        `^Agent proposal limit reached \\(${AGENT_PENDING_PROPOSAL_CAP} pending\\)`
      )
    );
    expect(target.handOffReason).toMatch(/raise this limit/);
  });

  it("a person (no calling agent) staffs directly", () => {
    expect(row(ON_DEVBOX)).toMatchObject({
      handOff: "direct",
      handOffReason: null,
    });
    expect(row(PAUSED)).toMatchObject({ handOff: "blocked" });
  });
});

describe("readAgentsForHandoff — its template and whether it can be woken", () => {
  it("the template is the agent type's, built in (no catalog version yet)", () => {
    // Built in: the official template's wake and run, as the catalog publishes them.
    expect(row(ON_DEVBOX).template).toEqual({
      slug: "claude-code",
      label: "Claude Code",
      version: null,
      wake: officialAgentTemplateOf("claude-code")!.spec.wake,
      run: officialAgentTemplateOf("claude-code")!.spec.run,
      official: true,
    });
    expect(row(ON_LABEL_DEVBOX).template).toEqual({
      slug: "codex",
      label: "Codex",
      version: null,
      wake: officialAgentTemplateOf("codex")!.spec.wake,
      run: officialAgentTemplateOf("codex")!.spec.run,
      official: true,
    });
    // A type that names no template: none, never a guess.
    for (const id of [HOUSE, BOUND, NEVER]) expect(row(id).template).toBeNull();
  });

  it("awake: the pod's own agent, a healthy connector, a pull agent a runner served in the window", () => {
    expect(row(HOUSE).wake).toEqual({
      state: "awake",
      how: "built_in",
      why: null,
    });
    expect(row(BOUND).wake).toEqual({
      state: "awake",
      how: "binding",
      why: null,
    });
    expect(row(ON_DEVBOX).wake).toEqual({
      state: "awake",
      how: "runner",
      why: null,
    });
  });

  it("key use is not a runner: a key used but never served is neither live nor awake", () => {
    expect(row(ON_LABEL_DEVBOX).live).toBe(false);
    // Its key's label ("Devbox") is not a computer: nothing can start it
    // there, so its fix is moving it onto one, never installing a waker.
    expect(row(ON_LABEL_DEVBOX).wake).toEqual({
      state: "cant_wake",
      how: "runner",
      why: "no_computer",
    });
  });

  it("cant_wake says the one reason the row's facts give", () => {
    expect(row(PAUSED).wake).toEqual({
      state: "cant_wake",
      how: null,
      why: "paused",
    });
    expect(row(BOUND_BROKEN).wake).toEqual({
      state: "cant_wake",
      how: "binding",
      why: "binding_broken",
    });
    expect(row(NEVER).wake).toEqual({
      state: "cant_wake",
      how: null,
      why: "no_template",
    });
    expect(row(IDLE_CURSOR).wake).toEqual({
      state: "cant_wake",
      how: null,
      why: "no_template_wake",
    });
    // Claude Code with no machine and no key label: no computer.
    expect(row(CAPPED_CALLER).wake).toEqual({
      state: "cant_wake",
      how: "runner",
      why: "no_computer",
    });
    // Served two hours ago on a key labelled "MacBook-Pro", with no host
    // computer: the label is not a computer, so no_computer, never no_waker
    // (bug b876ff78: pod admin then offered the waker command).
    expect(row(ON_LABEL).wake).toEqual({
      state: "cant_wake",
      how: "runner",
      why: "no_computer",
    });
  });

  it("with no waker on any of this person's computers, no row reads can_wake", () => {
    // Non-vacuity: the roster holds both other states.
    const states = new Set(roster.agents.map((a) => a.wake.state));
    expect(states).toEqual(new Set(["awake", "cant_wake"]));
  });
});

describe("readAgentsForHandoff — a computer's waker (plan v2 slice 4)", () => {
  const OWNER_W = randomUUID();
  const WAKES = randomUUID(); // waker polled 30 s ago, "Wakes agents" on
  const SWITCH_OFF = randomUUID(); // waker polled 30 s ago, switch off
  const LAPSED = randomUUID(); // waker last polled 5 min ago, switch on
  const OLD_CLI = randomUUID(); // waker polled 30 s ago on a CLI below the minimum
  const NO_VERSION = randomUUID(); // waker polled 30 s ago, said no version (not outdated)
  const AGENT_ON = (m: string) => `${m.slice(0, 8)}-agent`;
  let wr: Awaited<ReturnType<typeof readAgentsForHandoff>>;
  const wrow = (machine: string) =>
    wr.agents.find((a) => a.computer?.agentUserId === machine)!;

  beforeAll(async () => {
    await q(
      `insert into users (id, email, name, user_type) values ($1, 'w@x.test', 'W', 'human')`,
      [OWNER_W]
    );
    for (const [m, on, polledAgo, version] of [
      [WAKES, true, 30_000, CLI_MIN_VERSION],
      [SWITCH_OFF, false, 30_000, CLI_MIN_VERSION],
      [LAPSED, true, 5 * 60_000, CLI_MIN_VERSION],
      [OLD_CLI, true, 30_000, "1.12.0"],
      [NO_VERSION, true, 30_000, null],
    ] as const) {
      await q(
        `insert into users (id, email, name, user_type, agent_type, created_by_user_id, agent_metadata) values ($1, $2, $3, 'agent', 'machine', $4, $5::jsonb)`,
        [
          m,
          `${m}@x.test`,
          `computer-${m.slice(0, 4)}`,
          OWNER_W,
          JSON.stringify(on ? { wakesAgents: true } : {}),
        ]
      );
      // The waker's lease: the stamp on the COMPUTER's own key, a `user_pat`
      // as the device flow mints it (`machine-connect.ts`), never hub_inbound.
      await q(
        `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, worker_served_at, worker_served_version, created_at)
         values ($1, $2, 'user_pat', $3, true, $4, $4, $5, now())`,
        [randomUUID(), m, OWNER_W, ago(polledAgo), version]
      );
      // A Claude Code on it that nothing runs now (used, never served).
      const a = randomUUID();
      await q(
        `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id) values ($1, $2, $3, 'agent', 'claude-code', $4, $5)`,
        [a, `${a}@x.test`, AGENT_ON(m), OWNER_W, m]
      );
      await q(
        `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, last_used_at, created_at)
         values ($1, $2, 'hub_inbound', $3, true, $4, now())`,
        [randomUUID(), a, OWNER_W, ago(2 * 3_600_000)]
      );
    }
    wr = await readAgentsForHandoff(OWNER_W, { now: NOW });
  }, 60_000);

  it("a waker holding the lease with Wakes agents on: its computer's agents read can_wake", () => {
    expect(wrow(WAKES).wake).toEqual({
      state: "can_wake",
      how: "runner",
      why: null,
    });
  });

  it("the switch off reads wakes_off; a lapsed lease reads computer_offline (the rules, untouched)", () => {
    expect(wrow(SWITCH_OFF).wake).toEqual({
      state: "cant_wake",
      how: "runner",
      why: "wakes_off",
    });
    expect(wrow(LAPSED).wake).toEqual({
      state: "cant_wake",
      how: "runner",
      why: "computer_offline",
    });
  });

  it("a waker whose CLI is below the minimum reads cli_outdated (plan d8d386c6 §2)", () => {
    expect(wrow(OLD_CLI).wake).toEqual({
      state: "cant_wake",
      how: "runner",
      why: "cli_outdated",
    });
  });

  it("a waker that said no version reads can_wake: the poll's door lets it work, so the roster agrees (cliVersionBelow)", () => {
    // The door is the one rule: `cliOutdatedRefusal` refuses only a version
    // it can read below the minimum, so the wake rule never calls a computer
    // out of date that the door lets work.
    expect(wrow(NO_VERSION).wake).toEqual({
      state: "can_wake",
      how: "runner",
      why: null,
    });
  });
});

describe("readAgentsForHandoff — parity with the route", () => {
  it("canTakeYourWork === route() admits it when a hand-off NAMES it, for every row", async () => {
    // Non-vacuity: both answers occur, so a constant cannot pass.
    expect(roster.agents.some((a) => a.canTakeYourWork)).toBe(true);
    expect(roster.agents.some((a) => !a.canTakeYourWork)).toBe(true);
    for (const a of roster.agents) {
      const r = await route({
        ownerId: OWNER,
        accept: HAND_OFF_ACCEPT,
        selector: { agentUserId: a.agentUserId },
        pool: "owned",
      });
      expect({ id: a.agentUserId, admitted: r.kind === "routed" }).toEqual({
        id: a.agentUserId,
        admitted: a.canTakeYourWork,
      });
      expect(r.kind === "refused" ? r.reason : null).toBe(a.whyNot);
    }
  });
});

// Rules out: a narrow read that widens past the floor (an id asked is an id
// read), or that derives a row its own way.
describe("readAgentWakes — the roster's rows for a few agents, on its floor", () => {
  it("visible agents read exactly as the full roster reads them; an agent outside the floor and a computer are absent", async () => {
    // A third person in a space the owner cannot see, with their own agent:
    // outside the owner's floor (tied to a membership the owner cannot see).
    const outsider = randomUUID();
    const space = randomUUID();
    const foreign = randomUUID();
    await q(
      `insert into users (id, email, name, user_type) values ($1, 'out@x.test', 'Outsider', 'human')`,
      [outsider]
    );
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id) values ($1, 'f@x.test', 'Foreign Claude', 'agent', 'claude-code', $2)`,
      [foreign, outsider]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), space, outsider]
    );
    try {
      const full = await readAgentsForHandoff(OWNER, { now: NOW });
      // Non-vacuity: the floor really leaves the foreign agent out, and
      // DEVBOX is a computer, not an agent row.
      expect(full.agents.map((a) => a.agentUserId)).not.toContain(foreign);
      expect(full.computers.map((c) => c.agentUserId)).toContain(DEVBOX);
      // Own agents of every kind of row, and a teammate's visible one.
      const visible = [ON_DEVBOX, ON_LABEL, PAUSED, BOUND, NEVER, THEIRS];
      const wakes = await readAgentWakes(OWNER, [...visible, foreign, DEVBOX], {
        now: NOW,
      });
      expect([...wakes.keys()].sort()).toEqual([...visible].sort());
      for (const id of visible) {
        const {
          duty: _duty,
          roles: _roles,
          orchestrator: _orchestrator,
          open: _open,
          allowedWork: _work,
          handOff: _handOff,
          handOffReason: _reason,
          ...rest
        } = full.agents.find((a) => a.agentUserId === id)!;
        expect(wakes.get(id)).toEqual(rest);
      }
    } finally {
      await q(`delete from workspace_members where user_id = $1`, [outsider]);
      await q(`delete from users where id = any($1::text[])`, [
        [outsider, foreign],
      ]);
    }
  });
});

// Rules out (decision a47cab7b): a picker offering an agent the pod then
// refuses `wrong_work`. The roster says what each agent may be handed, from
// the same reader the refusal uses (`readAllowedWork`).
describe("readAgentsForHandoff — the work each agent may be handed", () => {
  it("an agent on a computer that takes one protocol reads that one; one on none reads every protocol", async () => {
    const meta = await q<{ agent_metadata: unknown }>(
      `select agent_metadata from users where id = $1`,
      [DEVBOX]
    );
    const before = JSON.stringify(meta.rows[0]?.agent_metadata ?? {});
    await q(
      `update users set agent_metadata = coalesce(agent_metadata, '{}'::jsonb) || '{"takes":["work-folder"]}'::jsonb where id = $1`,
      [DEVBOX]
    );
    try {
      const fresh = await readAgentsForHandoff(OWNER, { now: NOW });
      const of = (id: string) =>
        fresh.agents.find((a) => a.agentUserId === id)!.allowedWork;
      expect(of(ON_DEVBOX)).toEqual(["work-folder"]);
      expect(of(NEVER)).toEqual(["code", "work-folder"]);
    } finally {
      await q(`update users set agent_metadata = $2::jsonb where id = $1`, [
        DEVBOX,
        before,
      ]);
    }
  });
});

// The live read of 15 Dec 2026: 50 agents came back from synap_list_agents in
// three fitted pages. Lean is the same rows, projected, in one reply.
describe("leanRoster — what choosing who takes work needs, in one reply", () => {
  it("50 more agents with roles: the lean roster fits one MCP reply, the full one does not", async () => {
    const extra = Array.from({ length: 50 }, () => randomUUID());
    try {
      for (const [i, id] of extra.entries()) {
        await q(
          `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, agent_role) values ($1, $2, $3, 'agent', 'claude-code', $4, $5, 'developer')`,
          [id, `${id}@x.test`, `Claude Code worker ${i}`, OWNER, DEVBOX]
        );
        // Its own door key, never used: a pull agent acting for the owner.
        await q(
          `insert into api_keys (id, user_id, key_type, linked_user_id, is_active, created_at) values ($1, $2, 'hub_inbound', $3, true, now())`,
          [randomUUID(), id, OWNER]
        );
        await q(
          `insert into agent_personalities (agent_user_id, personality_id, created_at)
           select $1, id, now() from personalities where slug = 'reviewer' and scope = 'pod'`,
          [id]
        );
      }
      // From an agent (the MCP caller): its hand-offs ask the person first.
      const full = await readAgentsForHandoff(OWNER, {
        now: NOW,
        callerAgentUserId: ON_DEVBOX,
      });
      const lean = leanRoster(full);
      expect(full.agents.length).toBeGreaterThanOrEqual(60);
      // What one synap_list_agents reply carries: a page of 50 rows
      // (LIST_PAGE_DEFAULT, routers/mcp/handlers/shared.ts) beside the
      // computers, the roles' words and the orchestrator.
      const PAGE = 50;
      const leanChars = JSON.stringify({
        ...lean,
        agents: lean.agents.slice(0, PAGE),
      }).length;
      const fullChars = JSON.stringify({
        ...full,
        agents: full.agents.slice(0, PAGE),
      }).length;
      // Room for the reply's paging and fit notice (reply-cap.ts).
      expect(leanChars).toBeLessThan(REPLY_CAP_CHARS - 1_200);
      expect(fullChars).toBeGreaterThan(REPLY_CAP_CHARS);

      // The same rows, never a second derivation.
      expect(lean.agents.map((a) => a.agentUserId)).toEqual(
        full.agents.map((a) => a.agentUserId)
      );
      const one = lean.agents.find((a) => a.agentUserId === extra[0])!;
      expect(one).toEqual({
        agentUserId: extra[0],
        name: "Claude Code worker 0",
        agentType: "claude-code",
        computer: "devbox",
        role: "developer",
        also: ["reviewer"],
        // Not live and not measured (its key never served it): left out.
        wake: full.agents.find((a) => a.agentUserId === extra[0])!.wake.state,
        ...(full.agents.find((a) => a.agentUserId === extra[0])!.wake.why
          ? {
              wakeWhy: full.agents.find((a) => a.agentUserId === extra[0])!.wake
                .why,
            }
          : {}),
        canTakeYourWork: true,
        handOff: "asks_you",
      });
      // Each role's words once, beside the rows.
      expect(lean.roles.map((r) => r.slug)).toEqual(
        expect.arrayContaining(["developer", "reviewer", "orchestrator"])
      );
      expect(new Set(lean.roles.map((r) => r.slug)).size).toBe(
        lean.roles.length
      );
      // A field that only says "no" is left out; a "yes" is said.
      const paused = lean.agents.find((a) => a.agentUserId === PAUSED)!;
      expect(paused).toMatchObject({
        paused: true,
        canTakeYourWork: false,
        whyNot: "paused",
        handOff: "blocked",
      });
      expect(paused.handOffReason).toEqual(expect.any(String));
      expect(one).not.toHaveProperty("paused");
      expect(lean.orchestrator).toEqual(full.orchestrator);
    } finally {
      await q(`delete from api_keys where user_id = any($1::text[])`, [extra]);
      await q(
        `delete from agent_personalities where agent_user_id = any($1::text[])`,
        [extra]
      );
      await q(`delete from users where id = any($1::text[])`, [extra]);
    }
  });
});

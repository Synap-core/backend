/**
 * `continuation` (the continuation packet) ARRIVES on the session read, driven
 * through the REAL `focusSessions.get` procedure and the REAL MCP
 * `synap_get_session` handler on PGlite — reachability, not shape.
 *
 * Real: both doors, `projectContinuationPacket`, `projectOwedSlots`,
 * `listSessionOutputs` (artifacts + produced links + titles),
 * `assessRerunAvailability`, the pending-proposal read and its vocabulary title.
 * Tables are generated from the Drizzle definitions.
 *
 * Stubbed, and why:
 *  - `getParentSessionId(s)` — lineage lives on `@synap/database`'s own
 *    connection (the `links` walk); pinned to "no parent".
 *
 * NOT covered: the Hub `GET /focus-sessions/:id` door (same function, attached
 * in one line; typecheck only).
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  failRerun: false,
}));

// Wrapped (importOriginal), not replaced: a toggle makes the rerun read throw,
// to prove it marks `rerun` instead of failing the whole session read.
vi.mock(
  "../services/focus-sessions/rerun-session.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../services/focus-sessions/rerun-session.js")
      >();
    return {
      ...actual,
      assessRerunAvailability: async (
        ...args: Parameters<typeof actual.assessRerunAvailability>
      ) => {
        if (h.failRerun) {
          throw new Error('relation "pgboss.job" does not exist');
        }
        return actual.assessRerunAvailability(...args);
      },
    };
  }
);

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  // Every table, as the pod's own client has: a read of what a person's role
  // lets them see asks more than the session's.
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    getParentSessionId: async () => null,
    getParentSessionIds: async () => new Map(),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { db, links, messages, projects } from "@synap/database";
import { focusSessionsRouter } from "./focus-sessions.js";
import { sessionHandlers } from "./mcp/handlers/session.js";
import {
  SECTION_UPDATE_ACTION,
  SESSION_NARRATIVE_ACTION,
} from "../services/session-document/governance-keys.js";
import { allSchemaTables } from "../__tests__/pglite-ddl.js";

const USER = "user-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});${
    // A raw fixture insert is a LIVE link, as on a pod (state defaults to active).
    cfg.name === "links"
      ? ` alter table "links" alter column "state" set default 'active';`
      : ""
  }`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWED = {
  kind: "credential",
  label: "Stripe key",
  owner: "human",
  blockedReason: "credential",
  why: "the live restricted key",
  owedSince: "2026-09-01T00:00:00.000Z",
};
const AGENT_SLOT = { kind: "document", label: "Draft brief" };

async function seed(opts: { owed: boolean }): Promise<string> {
  const id = randomUUID();
  const slots = opts.owed ? [OWED, AGENT_SLOT] : [AGENT_SLOT];
  await q(
    `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, current_stage, progress, created_at, updated_at, started_at)
     values ($1, $2, 'Launch billing', 'active', $3::jsonb, '{}'::jsonb, 'draft', 40, now(), now(), now())`,
    [id, USER, JSON.stringify(slots)]
  );
  await q(
    `insert into proposals (id, session_id, status, proposal_type, target_type, target_id, data, created_at, updated_at)
     values ($1, $2, 'pending', 'create', 'company', $3, $4::jsonb, now(), now())`,
    [randomUUID(), id, randomUUID(), JSON.stringify({ targetName: "Acme" })]
  );
  await q(
    `insert into artifacts (id, user_id, kind, ref_id, title, origin_kind, session_id, state, props, created_at, updated_at)
     values ($1, $2, 'document', $3, 'Pricing notes', 'agent', $4, 'kept', '{}'::jsonb, now(), now())`,
    [randomUUID(), USER, randomUUID(), id]
  );
  return id;
}

const get = (id: string) =>
  focusSessionsRouter
    .createCaller({ db, authenticated: true, userId: USER } as never)
    .get({ id });

async function mcpGet(id: string): Promise<Record<string, unknown>> {
  const res = await sessionHandlers.synap_get_session!({
    toolName: "synap_get_session",
    args: { sessionId: id },
    userId: USER,
    apiKeyScopes: ["mcp.read"],
    workspaceAccessible: false,
    caller: null as never,
    lensCaller: null as never,
  });
  const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
  return JSON.parse(text) as Record<string, unknown>;
}

/**
 * The two doors return the same packet. Two fields differ per read by design,
 * so they are compared by shape, never by value: `live.measuredAt` (the
 * instant each door judged liveness) and a room message's `fenced` copy (each
 * fence carries a fresh random nonce).
 */
function expectSamePacket(mcp: unknown, trpc: unknown): void {
  const norm = (packet: unknown) => {
    const copy = JSON.parse(JSON.stringify(packet)) as {
      live?: { measuredAt?: unknown };
      room?: { items?: Array<{ fenced?: unknown }> };
    };
    if (copy.live && "measuredAt" in copy.live) {
      expect(typeof copy.live.measuredAt).toBe("string");
      copy.live.measuredAt = "<measuredAt>";
    }
    for (const item of copy.room?.items ?? []) {
      expect(typeof item.fenced).toBe("string");
      item.fenced = "<fenced>";
    }
    return copy;
  };
  expect(norm(mcp)).toEqual(norm(trpc));
}

describe("focusSessions.get returns the continuation packet", () => {
  beforeAll(async () => {
    // Every schema table: a hand-picked list rots the day the code under test
    // reads one more (pglite-ddl.ts allSchemaTables).
    for (const t of allSchemaTables()) {
      await h.client!.exec(ddlFor(t));
    }
    await h.client!.exec(
      `create schema pgboss; create table pgboss.job (id uuid primary key default gen_random_uuid(), name text, state text, data jsonb);`
    );
  });
  beforeEach(async () => {
    await h.client!.exec(
      "delete from focus_sessions; delete from proposals; delete from artifacts; delete from messages; delete from users; delete from projects;"
    );
  });

  it("an owed human slot, a pending proposal, an open agent slot and an output land in the right sections", async () => {
    const id = await seed({ owed: true });
    const { continuation: c, rerun } = await get(id);

    expect(c.session).toMatchObject({
      id,
      goal: "Launch billing",
      status: "active",
      currentStage: "draft",
      progress: 40,
    });
    expect(c.userMustDecide.owedSlots).toMatchObject({
      status: "ok",
      total: 1,
      items: [{ label: "Stripe key", blockedReason: "credential" }],
    });
    expect(c.userMustDecide.pendingProposals).toMatchObject({
      status: "ok",
      total: 1,
      items: [{ title: 'Create Company "Acme"', proposalType: "create" }],
    });
    expect(c.aiCanDo).toEqual({
      status: "ok",
      total: 1,
      items: [
        {
          label: "Draft brief",
          kind: "document",
          noun: "Document",
          glyph: "▤",
        },
      ],
    });
    expect(c.blockers).toMatchObject({
      status: "ok",
      total: 1,
      items: [{ label: "Stripe key", why: "the live restricted key" }],
    });
    expect(c.outputs).toMatchObject({
      status: "ok",
      total: 1,
      items: [{ kind: "document", title: "Pricing notes", state: "kept" }],
    });
    expect(c.run).toBeNull();
    expect(c.nextMove).toMatchObject({ kind: "owed_slot", actor: "user" });
    // `rerun` is the packet's own value, never a second computation.
    expect(rerun).toEqual(c.rerun);
  });

  it("with nothing owed, the oldest pending proposal is the next move", async () => {
    const id = await seed({ owed: false });
    const { continuation: c } = await get(id);
    const first = c.userMustDecide.pendingProposals;
    expect(first.status).toBe("ok");
    expect(c.nextMove).toMatchObject({
      kind: "pending_proposal",
      proposalId: first.status === "ok" ? first.items[0]!.id : "",
    });
  });

  it("an empty session reads undeclared, never ready to close", async () => {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
       values ($1, $2, 'Blocked by another session', 'active', '[]'::jsonb, '{}'::jsonb, now(), now(), now())`,
      [id, USER]
    );
    const { continuation: c } = await get(id);
    expect(c.nextMove).toMatchObject({ kind: "undeclared", actor: "ai" });
  });

  it("an open blocker past PACKET_TOP_N closed ones still makes the session wait", async () => {
    const id = await seed({ owed: false });
    await q(`delete from proposals where session_id = $1`, [id]);
    const blockers: Array<[string, string]> = [
      ...Array.from(
        { length: 5 },
        (_, i) => [`Old ${i}`, "closed"] as [string, string]
      ),
      ["Ship pricing", "active"],
    ];
    try {
      for (const [n, [goal, status]] of blockers.entries()) {
        const bid = randomUUID();
        await q(
          `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
           values ($1, $2, $3, $4, '[]'::jsonb, '{}'::jsonb, now() - make_interval(mins => $5::int), now(), now())`,
          [bid, USER, goal, status, 60 - n]
        );
        await q(
          `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
           values ($1, 'session', $2, 'session', $3, 'blocked_by', '{}'::jsonb, now())`,
          [randomUUID(), id, bid]
        );
      }
      const { continuation: c } = await get(id);
      expect(c.blockedBy).toMatchObject({ status: "ok", total: 6 });
      expect(c.nextMove).toMatchObject({
        kind: "waiting_on_session",
        label: 'Waiting on "Ship pricing"',
      });
    } finally {
      await q(`delete from links where link_type = 'blocked_by'`);
    }
  });

  it("declared work done but an open sub-session past PACKET_TOP_N closed ones makes the parent wait", async () => {
    const id = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
       values ($1, $2, 'Parent', 'active', $3::jsonb, '{}'::jsonb, now(), now(), now())`,
      [
        id,
        USER,
        JSON.stringify([{ kind: "document", label: "Brief", status: "done" }]),
      ]
    );
    const children: Array<[string, string]> = [
      ...Array.from(
        { length: 5 },
        (_, i) => [`Old ${i}`, "closed"] as [string, string]
      ),
      ["Pricing detour", "active"],
    ];
    try {
      for (const [n, [goal, status]] of children.entries()) {
        const cid = randomUUID();
        await q(
          `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
           values ($1, $2, $3, $4, '[]'::jsonb, '{}'::jsonb, now() - make_interval(mins => $5::int), now(), now())`,
          [cid, USER, goal, status, 60 - n]
        );
        await q(
          `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
           values ($1, 'session', $2, 'session', $3, 'spawned_from', '{}'::jsonb, now())`,
          [randomUUID(), cid, id]
        );
      }
      const { continuation: c } = await get(id);
      expect(c.children).toMatchObject({ status: "ok", total: 6 });
      expect(c.nextMove).toMatchObject({
        kind: "waiting_on_session",
        label: 'Waiting on "Pricing detour"',
      });
    } finally {
      await q(`delete from links where link_type = 'spawned_from'`);
    }
  });

  it("a failed outputs read is marked unavailable, not empty", async () => {
    const id = await seed({ owed: true });
    await h.client!.exec(`drop table "links";`);
    try {
      const { continuation: c } = await get(id);
      expect(c.outputs.status).toBe("unavailable");
      expect(c.outputs).not.toHaveProperty("items");
      // A fixed sentence — never the driver's text (`relation "links" …`),
      // which would reach MCP, Hub and the IS prompt verbatim.
      expect(c.outputs).toEqual({
        status: "unavailable",
        reason: "This session's outputs could not be read.",
      });
      expect(JSON.stringify(c.outputs)).not.toMatch(/links|relation/);
      // The other sections still read.
      expect(c.userMustDecide.pendingProposals.status).toBe("ok");
    } finally {
      await h.client!.exec(ddlFor(links as unknown as PgTable));
    }
  });

  it("a failed rerun read marks rerun availability_unknown on both doors, not a failed get", async () => {
    const id = await seed({ owed: true });
    h.failRerun = true;
    try {
      const { continuation: c, rerun } = await get(id);
      // Its own state: never folded into `no_manifest`.
      expect(c.rerun).toEqual({
        available: false,
        reason: "availability_unknown",
      });
      expect(rerun).toEqual(c.rerun);
      expect(c.outputs.status).toBe("ok");
      const mcp = await mcpGet(id);
      expect(mcp.continuation).toMatchObject({
        rerun: { available: false, reason: "availability_unknown" },
      });
    } finally {
      h.failRerun = false;
    }
  });

  it("externalAgent: the newest dispatched run, with the agent's reported links — the same on both doors", async () => {
    const id = await seed({ owed: false });
    expect((await get(id)).continuation.externalAgent).toEqual({
      status: "ok",
      agent: null,
    });
    const agentId = randomUUID();
    await q(
      `insert into users (id, email, name, timezone, user_type) values ($1, 'b@x', 'Builder', 'UTC', 'agent')`,
      [agentId]
    );
    const runId = randomUUID();
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, external_agent, started_at)
       values ($1, $2, $3, 'external-agent', 'running', '{}'::jsonb, $4, $5::jsonb, now())`,
      [
        runId,
        randomUUID(),
        id,
        USER,
        JSON.stringify({
          agentUserId: agentId,
          toolId: "tool-9",
          provider: "acme",
          externalId: "t-1",
          url: "https://acme/t/1",
          status: "needs_input",
          startedAt: "2026-10-08T00:00:00.000Z",
          polledAt: "2026-10-08T00:02:00.000Z",
          pollError: {
            firstSeenAt: "2026-10-08T00:01:00.000Z",
            count: 2,
            message: "502",
          },
          reportedAt: { prUrl: "2026-10-08T00:01:30.000Z" },
          lastState: {
            state: "needs_input",
            prUrl: "https://gh/pr/4",
            branch: "feat/x",
            previewUrl: "https://preview/x",
            summary: "Which DB?",
          },
        }),
      ]
    );
    const expected = {
      status: "ok",
      agent: {
        runId,
        runStatus: "running",
        agentUserId: agentId,
        // Router-shape: the agent's NAME rides on the section (F6).
        agentName: "Builder",
        provider: "acme",
        status: "needs_input",
        proposalId: null,
        url: "https://acme/t/1",
        prUrl: "https://gh/pr/4",
        branch: "feat/x",
        previewUrl: "https://preview/x",
        summary: "Which DB?",
        // The streak without its reason (the reason stays pod-side).
        pollError: { firstSeenAt: "2026-10-08T00:01:00.000Z", count: 2 },
        // Unbound agent (no dispatch edge) ⇒ unknown, never "it stops".
        cancelStopsAgent: null,
        reportedAt: { pull_request: "2026-10-08T00:01:30.000Z" },
        polledAt: "2026-10-08T00:02:00.000Z",
        startedAt: "2026-10-08T00:00:00.000Z",
        // No agent post in the room yet ⇒ the newest sign of life is the start.
        lastNewsAt: "2026-10-08T00:00:00.000Z",
        // Unbound agent ⇒ no usable binding ⇒ never marked quiet.
        quietAfterMs: null,
      },
    };
    expect((await get(id)).continuation.externalAgent).toEqual(expected);
    expect(
      ((await mcpGet(id)).continuation as Record<string, unknown>).externalAgent
    ).toEqual(expected);
    await h.client!.exec("delete from playbook_runs;");
  });

  it("externalAgent: a start waiting on approval is pending_start with its proposal; a rejected one reads cancelled", async () => {
    const id = await seed({ owed: false });
    const proposalId = randomUUID();
    await q(`insert into proposals (id, status) values ($1, 'pending')`, [
      proposalId,
    ]);
    await q(
      `insert into playbook_runs (id, playbook_id, session_id, executor, status, input, created_by, external_agent, started_at)
       values ($1, $2, $3, 'external-agent', 'proposed', '{}'::jsonb, $4, $5::jsonb, now())`,
      [
        randomUUID(),
        randomUUID(),
        id,
        USER,
        JSON.stringify({
          agentUserId: randomUUID(),
          toolId: "tool-9",
          provider: "acme",
          externalId: null,
          url: null,
          status: "pending_start",
          proposalId,
          startedAt: "2026-10-08T00:00:00.000Z",
        }),
      ]
    );
    const agent = (
      (await get(id)).continuation.externalAgent as unknown as {
        agent: Record<string, unknown>;
      }
    ).agent;
    expect(agent).toMatchObject({
      runStatus: "proposed",
      status: "pending_start",
      proposalId,
    });
    await q(`update proposals set status = 'rejected' where id = $1`, [
      proposalId,
    ]);
    const after = (
      (await get(id)).continuation.externalAgent as unknown as {
        agent: Record<string, unknown>;
      }
    ).agent;
    expect(after).toMatchObject({ status: "cancelled", proposalId: null });
    await h.client!.exec("delete from playbook_runs;");
  });

  it("MCP synap_get_session carries the same packet as tRPC get", async () => {
    const id = await seed({ owed: true });
    const trpc = (await get(id)).continuation;
    const mcp = await mcpGet(id);
    // Non-vacuity: the packet is populated, not two matching absences.
    expect(trpc.userMustDecide.owedSlots).toMatchObject({ total: 1 });
    expectSamePacket(mcp.continuation, trpc);
  });

  it("title, displayTitle and children arrive — the same on both doors", async () => {
    await h.client!.exec("delete from links;");
    const parent = await seed({ owed: false });
    await q(`update focus_sessions set title = 'Billing' where id = $1`, [
      parent,
    ]);
    const child = randomUUID();
    const strangersChild = randomUUID();
    for (const [id, user] of [
      [child, USER],
      [strangersChild, "user-2"],
    ] as const) {
      await q(
        `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
         values ($1, $2, E'Wire the Stripe webhook\nthen test it', 'active', '[]'::jsonb, '{}'::jsonb, now(), now(), now())`,
        [id, user]
      );
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type)
         values ($1, 'session', $2, 'session', $3, 'spawned_from')`,
        [randomUUID(), id, parent]
      );
    }

    const trpc = (await get(parent)).continuation;
    expect(trpc.session).toMatchObject({
      title: "Billing",
      displayTitle: "Billing",
    });
    // Owner floor: the stranger's child is not listed. Untitled ⇒ goal's first line.
    expect(trpc.children).toEqual({
      status: "ok",
      total: 1,
      items: [
        {
          id: child,
          title: "Wire the Stripe webhook",
          status: "active",
          statusLabel: expect.any(String),
          closedAs: null,
        },
      ],
    });
    const untitled = (await get(child)).continuation.session;
    expect(untitled).toMatchObject({
      title: null,
      displayTitle: "Wire the Stripe webhook",
    });
    const mcp = await mcpGet(parent);
    expectSamePacket(mcp.continuation, trpc);
  });

  it("a child names the parent output it was spawned to deliver (W7 forOutput) — the same on both doors", async () => {
    await h.client!.exec("delete from links;");
    const parent = await seed({ owed: false });
    await q(
      `update focus_sessions set expected_outputs = $2::jsonb where id = $1`,
      [
        parent,
        JSON.stringify([
          { key: "pull-request", kind: "pull_request", label: "Pull request" },
        ]),
      ]
    );
    const lane = randomUUID();
    const gone = randomUUID();
    const plain = randomUUID();
    for (const [id, goal, metadata] of [
      [lane, "Open the pull request", { forOutput: "pull-request" }],
      [gone, "Write the notes", { forOutput: "release-notes" }],
      [plain, "Look around", {}],
    ] as const) {
      await q(
        `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
         values ($1, $2, $3, 'active', '[]'::jsonb, '{}'::jsonb, now(), now(), now())`,
        [id, USER, goal]
      );
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata)
         values ($1, 'session', $2, 'session', $3, 'spawned_from', $4::jsonb)`,
        [randomUUID(), id, parent, JSON.stringify(metadata)]
      );
    }

    const trpc = (await get(parent)).continuation;
    if (trpc.children.status !== "ok") throw new Error("children unavailable");
    const byId = new Map(trpc.children.items.map((c) => [c.id, c]));
    expect(byId.get(lane)).toMatchObject({
      forOutput: "pull-request",
      forOutputLabel: "Pull request",
    });
    // The parent no longer declares that key: the key, and no label.
    expect(byId.get(gone)?.forOutput).toBe("release-notes");
    expect(byId.get(gone)).not.toHaveProperty("forOutputLabel");
    // Spawned for no output: both absent, never an empty string.
    expect(byId.get(plain)).not.toHaveProperty("forOutput");
    expect(byId.get(plain)).not.toHaveProperty("forOutputLabel");
    const mcp = await mcpGet(parent);
    expectSamePacket(mcp.continuation, trpc);
  });

  it("parent and blockedBy arrive from the edges, owner-floored — the same on both doors", async () => {
    await h.client!.exec("delete from links;");
    const session = await seed({ owed: false });
    const insertSession = (
      id: string,
      user: string,
      goal: string,
      status: string
    ) =>
      q(
        `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
         values ($1, $2, $3, $4, '[]'::jsonb, '{}'::jsonb, now(), now(), now())`,
        [id, user, goal, status]
      );
    const edge = (from: string, to: string, linkType: string) =>
      q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type)
         values ($1, 'session', $2, 'session', $3, $4)`,
        [randomUUID(), from, to, linkType]
      );
    const parent = randomUUID();
    const blocker = randomUUID();
    const strangersBlocker = randomUUID();
    await insertSession(parent, USER, "Root: billing\nall of it", "active");
    await insertSession(blocker, USER, "Get the Stripe key", "closed");
    await insertSession(strangersBlocker, "user-2", "Not yours", "active");
    await edge(session, parent, "spawned_from");
    await edge(session, blocker, "blocked_by");
    await edge(session, strangersBlocker, "blocked_by");
    // An inbound edge must not read as this session's own parent/blocker.
    await edge(blocker, session, "blocked_by");

    const trpc = (await get(session)).continuation;
    expect(trpc.parent).toEqual({
      status: "ok",
      session: {
        id: parent,
        title: "Root: billing",
        status: "active",
        statusLabel: expect.any(String),
      },
    });
    expect(trpc.blockedBy).toEqual({
      status: "ok",
      total: 1,
      items: [
        {
          id: blocker,
          title: "Get the Stripe key",
          status: "closed",
          statusLabel: expect.any(String),
          closedAs: "done",
        },
      ],
    });
    // A parent owned by someone else reads as no parent, never disclosed.
    const orphan = await seed({ owed: false });
    await edge(orphan, strangersBlocker, "spawned_from");
    const o = (await get(orphan)).continuation;
    expect(o.parent).toEqual({ status: "ok", session: null });
    expect(o.blockedBy).toEqual({ status: "ok", total: 0, items: [] });

    const mcp = await mcpGet(session);
    expectSamePacket(mcp.continuation, trpc);
  });

  it("a failed edge read marks parent and blockedBy unavailable, not 'no parent'", async () => {
    const id = await seed({ owed: false });
    await h.client!.exec(`drop table "links";`);
    try {
      const { continuation: c } = await get(id);
      expect(c.parent).toEqual({
        status: "unavailable",
        reason: "This session's parent session could not be read.",
      });
      expect(c.blockedBy).toEqual({
        status: "unavailable",
        reason: "The sessions this one waits on could not be read.",
      });
      expect(c.unblocks).toEqual({
        status: "unavailable",
        reason: "The sessions waiting on this one could not be read.",
      });
      expect(c.orchestratedBy).toEqual({
        status: "unavailable",
        reason: "The orchestrator coordinating this session could not be read.",
      });
      expect(c.orchestrates).toEqual({
        status: "unavailable",
        reason: "The sessions this orchestrator coordinates could not be read.",
      });
    } finally {
      await h.client!.exec(ddlFor(links as unknown as PgTable));
    }
  });

  const insertSession = (
    id: string,
    user: string,
    goal: string,
    status: string,
    extra: { minsAgo?: number; channelId?: string; slots?: unknown[] } = {}
  ) =>
    q(
      `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, channel_id, created_at, updated_at, started_at)
       values ($1, $2, $3, $4, $5::jsonb, '{}'::jsonb, $6, now() - make_interval(mins => $7::int), now(), now())`,
      [
        id,
        user,
        goal,
        status,
        JSON.stringify(extra.slots ?? []),
        extra.channelId ?? null,
        extra.minsAgo ?? 0,
      ]
    );
  const edge = (from: string, to: string, linkType: string) =>
    q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type)
       values ($1, 'session', $2, 'session', $3, $4)`,
      [randomUUID(), from, to, linkType]
    );

  it("unblocks lists the sessions blocked by this one, open first, owner-floored — the same on both doors", async () => {
    await h.client!.exec("delete from links;");
    const session = randomUUID();
    const waitingOpen = randomUUID();
    const waitingClosed = randomUUID();
    const strangers = randomUUID();
    const myBlocker = randomUUID();
    await insertSession(session, USER, "Get the Stripe key", "active");
    await insertSession(waitingClosed, USER, "Old launch", "closed", {
      minsAgo: 60,
    });
    await insertSession(waitingOpen, USER, "Launch billing", "active");
    await insertSession(strangers, "user-2", "Not yours", "active");
    await insertSession(myBlocker, USER, "Legal review", "active");
    await edge(waitingClosed, session, "blocked_by");
    await edge(waitingOpen, session, "blocked_by");
    await edge(strangers, session, "blocked_by");
    // An OUTBOUND edge is `blockedBy`, never `unblocks`.
    await edge(session, myBlocker, "blocked_by");

    const trpc = (await get(session)).continuation;
    expect(trpc.unblocks).toEqual({
      status: "ok",
      total: 2,
      items: [
        {
          id: waitingOpen,
          title: "Launch billing",
          status: "active",
          statusLabel: expect.any(String),
          closedAs: null,
        },
        {
          id: waitingClosed,
          title: "Old launch",
          status: "closed",
          statusLabel: expect.any(String),
          closedAs: "done",
        },
      ],
    });
    expect(trpc.blockedBy).toMatchObject({
      total: 1,
      items: [{ id: myBlocker }],
    });
    const mcp = await mcpGet(session);
    expectSamePacket(mcp.continuation, trpc);
  });

  it("orchestratedBy names the orchestrator, orchestrates its sessions, owner-floored — the same on both doors", async () => {
    await h.client!.exec("delete from links;");
    const orchestrator = randomUUID();
    const coordinatedOpen = randomUUID();
    const coordinatedClosed = randomUUID();
    const strangers = randomUUID();
    await insertSession(orchestrator, USER, "Orchestrate the launch", "active");
    await insertSession(coordinatedClosed, USER, "Old copy", "closed", {
      minsAgo: 60,
    });
    await insertSession(coordinatedOpen, USER, "Pricing page", "paused");
    await insertSession(strangers, "user-2", "Not yours", "active");
    await edge(coordinatedClosed, orchestrator, "orchestrated_by");
    await edge(coordinatedOpen, orchestrator, "orchestrated_by");
    await edge(strangers, orchestrator, "orchestrated_by");

    const o = (await get(orchestrator)).continuation;
    expect(o.orchestrates).toEqual({
      status: "ok",
      total: 2,
      items: [
        {
          id: coordinatedOpen,
          title: "Pricing page",
          status: "paused",
          statusLabel: expect.any(String),
          closedAs: null,
        },
        {
          id: coordinatedClosed,
          title: "Old copy",
          status: "closed",
          statusLabel: expect.any(String),
          closedAs: "done",
        },
      ],
    });
    expect(o.orchestratedBy).toEqual({ status: "ok", total: 0, items: [] });
    // Neither is a blocker nor a child: orchestration is its own edge.
    expect(o.unblocks).toMatchObject({ total: 0 });
    expect(o.children).toMatchObject({ total: 0 });

    const k = (await get(coordinatedOpen)).continuation;
    expect(k.orchestratedBy).toEqual({
      status: "ok",
      total: 1,
      items: [
        {
          id: orchestrator,
          title: "Orchestrate the launch",
          status: "active",
          statusLabel: expect.any(String),
          closedAs: null,
        },
      ],
    });
    expect(k.orchestrates).toEqual({ status: "ok", total: 0, items: [] });
    expect(k.blockedBy).toMatchObject({ total: 0 });
    const mcp = await mcpGet(orchestrator);
    expectSamePacket(mcp.continuation, o);
  });

  const questionPart = (sessionId: string, status: string, question: string) =>
    JSON.stringify({
      capturePart: {
        kind: "capture_question",
        v: 1,
        sessionId,
        round: 1,
        question,
        why: "It decides which company this lands on",
        chips: [],
        partialCount: 0,
        status,
        resolvedByMessageId: null,
      },
    });
  const insertMessage = (
    channelId: string,
    metadata: string,
    deleted = false
  ) =>
    q(
      `insert into messages (id, channel_id, role, content, metadata, user_id, "timestamp", hash, deleted_at)
       values ($1, $2, 'assistant', 'q', $3::jsonb, $4, now(), 'h', $5)`,
      [randomUUID(), channelId, metadata, USER, deleted ? new Date() : null]
    );

  it("openQuestions lists only OPEN capture questions in this session's room", async () => {
    const session = randomUUID();
    const room = randomUUID();
    const otherRoom = randomUUID();
    await insertSession(session, USER, "Capture: Acme call", "active", {
      channelId: room,
    });
    await insertMessage(room, questionPart(session, "open", "Which Acme?"));
    await insertMessage(room, questionPart(session, "answered", "Answered"));
    await insertMessage(room, questionPart(session, "superseded", "Old"));
    await insertMessage(room, questionPart(session, "open", "Deleted"), true);
    await insertMessage(room, JSON.stringify({ agentState: {} }));
    await insertMessage(otherRoom, questionPart(session, "open", "Elsewhere"));

    const c = (await get(session)).continuation;
    expect(c.openQuestions).toEqual({
      status: "ok",
      total: 1,
      items: [
        {
          id: expect.any(String),
          question: "Which Acme?",
          why: "It decides which company this lands on",
          askedAt: expect.any(String),
        },
      ],
    });
    // A session with no room was asked nothing: a true empty.
    const roomless = randomUUID();
    await insertSession(roomless, USER, "No room", "active");
    expect((await get(roomless)).continuation.openQuestions).toEqual({
      status: "ok",
      total: 0,
      items: [],
    });
  });

  it("openRoomQuestions lists the agent questions still open in the room — open or awaiting the tap — with the relay address", async () => {
    const session = randomUUID();
    const room = randomUUID();
    const agent = randomUUID();
    await insertSession(session, USER, "Ship billing", "active", {
      channelId: room,
    });
    const roomQuestion = async (
      roomPost: Record<string, unknown>,
      content: string,
      at: string
    ) => {
      const id = randomUUID();
      await q(
        `insert into messages (id, channel_id, role, author_type, content, metadata, user_id, routed_teammate_id, "timestamp", hash)
         values ($1, $2, 'assistant', 'ai_agent', $3, $4::jsonb, $5, $6, $7::timestamptz, 'h')`,
        [id, room, content, JSON.stringify({ roomPost }), USER, agent, at]
      );
      return id;
    };
    const open = await roomQuestion(
      { kind: "question" },
      "Tuesday or Wednesday?",
      "2026-10-26T09:00:00Z"
    );
    const pending = await roomQuestion(
      {
        kind: "question",
        slotLabel: "Deploy",
        pendingRelay: {
          text: "Yes",
          relayedBy: agent,
          relayedAt: "2026-10-26T10:30:00Z",
        },
      },
      "Deploy to prod?",
      "2026-10-26T10:00:00Z"
    );
    await roomQuestion(
      {
        kind: "question",
        answer: {
          messageId: "m",
          answeredBy: USER,
          answeredAt: "2026-10-26T11:30:00Z",
          text: "EU",
        },
      },
      "Answered",
      "2026-10-26T11:00:00Z"
    );
    await roomQuestion({ kind: "update" }, "Progress", "2026-10-26T12:00:00Z");

    const c = (await get(session)).continuation;
    expect(c.openRoomQuestions).toEqual({
      status: "ok",
      total: 2,
      items: [
        {
          messageId: open,
          shortId: `Q-${open.slice(0, 8)}`,
          text: "Tuesday or Wednesday?",
          askedAt: expect.any(String),
          askedBy: agent,
          disposition: "open",
        },
        {
          messageId: pending,
          shortId: `Q-${pending.slice(0, 8)}`,
          text: "Deploy to prod?",
          askedAt: expect.any(String),
          askedBy: agent,
          slotLabel: "Deploy",
          disposition: "awaiting_your_tap",
        },
      ],
    });
  });

  it("a failed questions read is unavailable, not 'no questions'", async () => {
    const session = randomUUID();
    await insertSession(session, USER, "Capture", "active", {
      channelId: randomUUID(),
    });
    await h.client!.exec(`drop table "messages";`);
    try {
      const c = (await get(session)).continuation;
      expect(c.openQuestions).toEqual({
        status: "unavailable",
        reason: "This session's open questions could not be read.",
      });
      expect(c.outputs.status).toBe("ok");
    } finally {
      await h.client!.exec(ddlFor(messages as unknown as PgTable));
    }
  });

  it("alreadyDone lists landed outputs, done deliverables and applied proposals — each once", async () => {
    const session = randomUUID();
    const p1 = randomUUID(); // named by the done Brief slot
    const p2 = randomUUID(); // auto-approved, named by nothing
    await insertSession(session, USER, "Launch billing", "active", {
      slots: [
        {
          kind: "document",
          label: "Brief",
          status: "done",
          satisfiedByProposalId: p1,
        },
        {
          kind: "credential",
          label: "Stripe key",
          owner: "human",
          attestedBy: USER,
          attestedAt: "2026-09-10T00:00:00.000Z",
        },
        { kind: "spreadsheet", label: "Pricing sheet" },
      ],
    });
    for (const [title, state] of [
      ["Pricing notes", "kept"],
      ["WIP draft", "working"],
    ]) {
      await q(
        `insert into artifacts (id, user_id, kind, ref_id, title, origin_kind, session_id, state, props, created_at, updated_at)
         values ($1, $2, 'document', $3, $4, 'agent', $5, $6, '{}'::jsonb, now(), now())`,
        [randomUUID(), USER, randomUUID(), title, session, state]
      );
    }
    for (const [id, status] of [
      [p1, "approved"],
      [p2, "auto_approved"],
      [randomUUID(), "pending"],
      [randomUUID(), "rejected"],
    ]) {
      await q(
        `insert into proposals (id, session_id, status, proposal_type, target_type, target_id, data, reviewed_at, created_at, updated_at)
         values ($1, $2, $3, 'create', 'company', $4, $5::jsonb, now(), now(), now())`,
        [
          id,
          session,
          status,
          randomUUID(),
          JSON.stringify({ targetName: "Acme" }),
        ]
      );
    }

    const c = (await get(session)).continuation;
    expect(c.alreadyDone.status).toBe("ok");
    if (c.alreadyDone.status !== "ok") return;
    expect(c.alreadyDone.total).toBe(4);
    expect(
      c.alreadyDone.items.map((i) => [i.source, i.title, i.sourceId]).sort()
    ).toEqual(
      [
        ["output", "Pricing notes", expect.any(String)],
        ["deliverable", "Brief", p1],
        ["deliverable", "Stripe key", null],
        ["proposal", expect.stringContaining("Acme"), p2],
      ].sort()
    );
    const mcp = await mcpGet(session);
    expectSamePacket(mcp.continuation, c);
  });

  it("alreadyDone excludes the session's own governance receipts but keeps a child-session create", async () => {
    await h.client!.exec("delete from links;");
    const session = randomUUID();
    const child = randomUUID();
    await insertSession(session, USER, "Launch billing", "active");
    await insertSession(child, USER, "Detour", "active");
    await edge(child, session, "spawned_from");
    const ownUpdate = randomUUID(); // (a) the session's own lifecycle write
    const sectionUpdate = randomUUID(); // (b) session-document section write
    const narrativeUpdate = randomUUID(); // (b) session-document narrative write
    const childCreate = randomUUID(); // real work: NOT excluded
    for (const [id, targetType, targetId, proposalType] of [
      [ownUpdate, "focus_session", session, "update"],
      [sectionUpdate, "document", randomUUID(), SECTION_UPDATE_ACTION],
      [narrativeUpdate, "document", randomUUID(), SESSION_NARRATIVE_ACTION],
      [childCreate, "focus_session", child, "create"],
    ] as const) {
      await q(
        `insert into proposals (id, session_id, status, proposal_type, target_type, target_id, data, reviewed_at, created_at, updated_at)
         values ($1, $2, 'auto_approved', $3, $4, $5, '{}'::jsonb, now(), now(), now())`,
        [id, session, proposalType, targetType, targetId]
      );
    }

    const c = (await get(session)).continuation;
    expect(c.alreadyDone.status).toBe("ok");
    if (c.alreadyDone.status !== "ok") return;
    expect(c.alreadyDone.total).toBe(1);
    expect(c.alreadyDone.items.map((i) => i.sourceId)).toEqual([childCreate]);
    const mcp = await mcpGet(session);
    expectSamePacket(mcp.continuation, c);
  });

  it("a failed applied-proposals read marks alreadyDone unavailable while outputs still read", async () => {
    const session = await seed({ owed: false });
    // Only `updated_at` breaks: the router's participants read and the pending
    // read never select it, so the failure stays inside the packet.
    await h.client!.exec(`alter table "proposals" drop column "updated_at";`);
    try {
      const c = (await get(session)).continuation;
      expect(c.alreadyDone).toEqual({
        status: "unavailable",
        reason: "What this session already did could not be read.",
      });
      expect(c.outputs.status).toBe("ok");
      expect(c.userMustDecide.pendingProposals.status).toBe("ok");
    } finally {
      await h.client!.exec(
        `alter table "proposals" add column "updated_at" timestamp with time zone;`
      );
    }
  });

  it("lastDecision is the newest approved or rejected proposal, with its reviewer's kind", async () => {
    const session = randomUUID();
    await insertSession(session, USER, "Launch billing", "active");
    expect((await get(session)).continuation.lastDecision).toEqual({
      status: "ok",
      decision: null,
    });
    await q(
      `insert into users (id, email, user_type) values ('human-1', 'h@x.io', 'human'), ('agent-1', 'a@x.io', 'agent')`
    );
    const rejected = randomUUID();
    for (const [id, status, by, hoursAgo, reason] of [
      [randomUUID(), "approved", "human-1", 3, null],
      [rejected, "rejected", "agent-1", 2, "Wrong Acme"],
      [randomUUID(), "auto_approved", null, 1, null],
      [randomUUID(), "pending", null, 0, null],
    ] as const) {
      await q(
        `insert into proposals (id, session_id, status, proposal_type, target_type, target_id, data, reviewed_by, reviewed_at, rejection_reason, created_at, updated_at)
         values ($1, $2, $3, 'create', 'company', $4, $5::jsonb, $6, now() - make_interval(hours => $7::int), $8, now() - interval '1 day', now() - make_interval(hours => $7::int))`,
        [
          id,
          session,
          status,
          randomUUID(),
          JSON.stringify({ targetName: "Acme" }),
          by,
          hoursAgo,
          reason,
        ]
      );
    }

    const c = (await get(session)).continuation;
    expect(c.lastDecision).toEqual({
      status: "ok",
      decision: {
        proposalId: rejected,
        title: 'Create Company "Acme"',
        outcome: "rejected",
        outcomeLabel: expect.any(String),
        decidedAt: expect.any(String),
        reviewer: "agent",
        reason: "Wrong Acme",
      },
    });
    const mcp = await mcpGet(session);
    expectSamePacket(mcp.continuation, c);
  });

  it("a failed decision read is unavailable, never 'no decision'", async () => {
    const session = await seed({ owed: false });
    // Break ONLY the decision read (its reviewer join). Dropping `users` would
    // also break the session read itself: the read predicate's roster branch
    // joins `users` (decision C).
    await h.client!.exec(
      `alter table "proposals" rename column "reviewed_by" to "reviewed_by_off";`
    );
    try {
      const c = (await get(session)).continuation;
      expect(c.lastDecision).toEqual({
        status: "unavailable",
        reason: "This session's last decision could not be read.",
      });
    } finally {
      await h.client!.exec(
        `alter table "proposals" rename column "reviewed_by_off" to "reviewed_by";`
      );
    }
  });

  // Live repro: session 266aeea9 read `ready_to_close` after its only child
  // 5e99cb00 was cancelled. A cancelled child produced nothing.
  it("a parent whose only sub-session was cancelled reads undeclared, not ready to close", async () => {
    await h.client!.exec("delete from links;");
    const parent = randomUUID();
    const child = randomUUID();
    await insertSession(parent, USER, "Parent", "active");
    await insertSession(child, USER, "Detour", "cancelled");
    await edge(child, parent, "spawned_from");
    const c = (await get(parent)).continuation;
    expect(c.children).toMatchObject({ status: "ok", total: 1 });
    expect(c.nextMove).toMatchObject({ kind: "undeclared" });
  });

  it("a closed sub-session behind PACKET_TOP_N older cancelled ones is still evidence of work", async () => {
    await h.client!.exec("delete from links;");
    const parent = randomUUID();
    await insertSession(parent, USER, "Parent", "active");
    for (let i = 0; i < 6; i++) {
      const child = randomUUID();
      await insertSession(
        child,
        USER,
        `Child ${i}`,
        i < 5 ? "cancelled" : "closed",
        { minsAgo: 60 - i }
      );
      await edge(child, parent, "spawned_from");
    }
    const c = (await get(parent)).continuation;
    expect(c.children).toMatchObject({ status: "ok", total: 6 });
    // REACHABILITY, not shape: the actor the pure rule assigns must survive the
    // whole read and land on the wire the phone and the workbench parse. It is
    // `user` — everything promised is produced, so the close is the person's
    // call — and `user` is the field every needs-you reader keys on.
    expect(c.nextMove).toMatchObject({
      kind: "ready_to_close",
      actor: "user",
    });
  });

  it("more than PACKET_TOP_N children and outputs: totals stay exact, items stop at 5", async () => {
    await h.client!.exec("delete from links;");
    const parent = await seed({ owed: false }); // seeds 1 output artifact
    for (let i = 0; i < 6; i++) {
      await q(
        `insert into artifacts (id, user_id, kind, ref_id, title, origin_kind, session_id, state, props, created_at, updated_at)
         values ($1, $2, 'document', $3, $4, 'agent', $5, 'kept', '{}'::jsonb, now(), now())`,
        [randomUUID(), USER, randomUUID(), `Doc ${i}`, parent]
      );
    }
    const kids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const id = randomUUID();
      kids.push(id);
      await q(
        `insert into focus_sessions (id, user_id, goal, status, expected_outputs, metadata, created_at, updated_at, started_at)
         values ($1, $2, $3, 'active', '[]'::jsonb, '{}'::jsonb, now() + ($4::text || ' seconds')::interval, now(), now())`,
        [id, USER, `Child ${i}`, String(i)]
      );
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type)
         values ($1, 'session', $2, 'session', $3, 'spawned_from')`,
        [randomUUID(), id, parent]
      );
    }

    const c = (await get(parent)).continuation;
    expect(c.children).toMatchObject({ status: "ok", total: 7 });
    // The OLDEST five, in order — the LIMIT keeps the same ordering.
    expect(
      c.children.status === "ok" ? c.children.items.map((i) => i.id) : null
    ).toEqual(kids.slice(0, 5));
    expect(c.outputs).toMatchObject({ status: "ok", total: 7 });
    expect(c.outputs.status === "ok" ? c.outputs.items : null).toHaveLength(5);
  });

  it("the project section carries name + goal for a session filed under a project", async () => {
    const session = randomUUID();
    const project = randomUUID();
    await q(
      `insert into projects (id, user_id, name, description, status, created_at, updated_at)
       values ($1, $2, 'Q3 Launch', 'Ship the Q3 billing overhaul', 'active', now(), now())`,
      [project, USER]
    );
    await insertSession(session, USER, "Wire Stripe", "active");
    await q(`update focus_sessions set project_id = $1 where id = $2`, [
      project,
      session,
    ]);
    const c = (await get(session)).continuation;
    expect(c.project).toEqual({
      status: "ok",
      project: {
        id: project,
        name: "Q3 Launch",
        goal: "Ship the Q3 billing overhaul",
      },
    });
    const mcp = await mcpGet(session);
    expectSamePacket(mcp.continuation, c);
  });

  it("no project reads project: null", async () => {
    const session = randomUUID();
    await insertSession(session, USER, "No project", "active");
    const c = (await get(session)).continuation;
    expect(c.project).toEqual({ status: "ok", project: null });
  });

  it("a project not visible to the caller reads null, never leaking its name", async () => {
    const session = randomUUID();
    const project = randomUUID();
    // Owned by another user, no workspace: owner-private, invisible to USER.
    await q(
      `insert into projects (id, user_id, name, description, status, created_at, updated_at)
       values ($1, $2, 'Secret plan', 'Their own thing', 'active', now(), now())`,
      [project, "user-2"]
    );
    await insertSession(session, USER, "Mine", "active");
    await q(`update focus_sessions set project_id = $1 where id = $2`, [
      project,
      session,
    ]);
    const c = (await get(session)).continuation;
    expect(c.project).toEqual({ status: "ok", project: null });
    expect(JSON.stringify(c.project)).not.toMatch(/Secret plan/);
  });

  it("a failed project read marks project, and what names things by who reads them, unavailable; the other sections stay ok", async () => {
    const session = await seed({ owed: true });
    await q(`update focus_sessions set project_id = $1 where id = $2`, [
      randomUUID(),
      session,
    ]);
    await h.client!.exec(`drop table "projects";`);
    try {
      const c = (await get(session)).continuation;
      expect(c.project).toEqual({
        status: "unavailable",
        reason: "This session's project could not be read.",
      });
      // What the outputs NAME is what every reader of them may open
      // (`readByAll`): when the project read fails nobody can say who reads, so
      // they are unavailable (never empty, never shown). A section that does not
      // depend on who reads stays as it was.
      expect(c.outputs.status).toBe("unavailable");
      expect(c.userMustDecide.pendingProposals.status).toBe("ok");
    } finally {
      await h.client!.exec(ddlFor(projects as unknown as PgTable));
    }
  });
  it("precedents: the reader's earlier SUCCESSFUL runs of the same playbook, what each used, and the scorecard", async () => {
    const playbookId = randomUUID();
    const toolId = randomUUID();
    await q(
      `insert into tools (id, created_by, name, kind, created_at, updated_at) values ($1, $2, 'web.read', 'read', now(), now())`,
      [toolId, USER]
    );
    const CRITERIA = JSON.stringify([
      {
        key: "tsc",
        statement: "Typecheck passes",
        required: true,
        check: { kind: "judge" },
      },
    ]);
    const earlier = async (
      title: string,
      verdict: "pass" | "fail",
      daysAgo: number
    ) => {
      const id = randomUUID();
      await q(
        `insert into focus_sessions (id, user_id, goal, title, status, playbook_id, criteria, expected_outputs, metadata, created_at, updated_at, closed_at)
         values ($1, $2, 'Ship it', $3, 'closed', $4, $5::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now(), now() - ($6::int * interval '1 day'))`,
        [id, USER, title, playbookId, CRITERIA, daysAgo]
      );
      await q(
        `insert into session_evaluations (id, session_id, criterion_key, verdict, evaluator_kind, attempt, created_at)
         values ($1, $2, 'tsc', $3, 'ai', 1, now())`,
        [randomUUID(), id, verdict]
      );
      return id;
    };
    const older = await earlier("Ship v1", "pass", 9);
    const newer = await earlier("Ship v2", "pass", 2);
    await earlier("Ship v3", "fail", 1);
    // Outside the learning window: never a precedent, never counted.
    await earlier("Ship v0", "pass", 100);
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_by, created_at)
       values ($1, 'session', $2, 'tool', $3, 'used', $4, now())`,
      [randomUUID(), newer, toolId, USER]
    );
    const id = await seed({ owed: false });
    await q(`update focus_sessions set playbook_id = $1 where id = $2`, [
      playbookId,
      id,
    ]);

    const c = (await get(id)).continuation;
    expect(c.precedents).toEqual({
      status: "ok",
      playbookId,
      scorecard: expect.objectContaining({ closedRuns: 3, evaluatedRuns: 3 }),
      runs: {
        status: "ok",
        total: 2,
        // Newest first; the failed run is no precedent.
        items: [
          expect.objectContaining({
            sessionId: newer,
            title: "Ship v2",
            used: ["web.read"],
          }),
          expect.objectContaining({
            sessionId: older,
            title: "Ship v1",
            used: [],
          }),
        ],
      },
    });
    expectSamePacket((await mcpGet(id)).continuation, c);
  });

  it("precedents is null for a session that follows no playbook", async () => {
    const id = await seed({ owed: false });
    expect((await get(id)).continuation.precedents).toBeNull();
  });
});

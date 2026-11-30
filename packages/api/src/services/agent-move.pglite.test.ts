/**
 * Move an agent onto a computer — the one re-host door (founder-approved
 * 29 Nov 2026, pod note 836e13e2: no more duplicate agents), on PGlite with
 * every @synap/database table and 0395's unique identity index:
 *
 *   - with TWO computers, the old adoption still guesses nothing (a second
 *     "<engine> on <computer>" would be minted), and the explicit move takes
 *     the SAME agent (same id) onto the computer the caller names;
 *   - after the move its keys are clipped to the computer's reach;
 *   - refused: another person's agent (NOT_FOUND), another engine
 *     (WRONG_TYPE), an agent already on a computer through the computer's
 *     key (ALREADY_ON_A_COMPUTER), a place another agent holds (TAKEN, named),
 *     a Synap account agent (SYNAP_ACCOUNT_AGENT), and a person who is neither
 *     its owner nor a pod admin (NOT_ALLOWED);
 *   - its owner, signed in, moves it from one computer to another (its OS
 *     user stays behind), and a move onto where it already runs writes
 *     nothing;
 *   - a held place (TAKEN) has a way out that keeps the agent: its owner
 *     gives it a job with the move, in one write (same id; a job another
 *     agent holds there is still refused, and nothing is written), and the
 *     refusal says what frees a place (a job, or removing one), never
 *     "retire"; the move's list names who holds its place on each computer;
 *   - through the doors: `POST /computers/me/agents/move` with the
 *     computer's own key (any other key is NOT_A_COMPUTER), and
 *     `agentUsers.move`, which every key is refused.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    eventRepository: { append: async () => undefined },
    EventRepository: class {
      async append() {
        return undefined;
      }
    },
  };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
// The pod admin is named, not derived from memberships this test never sets.
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => userId === "admin-move",
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { officialAgentDutiesSeedSql } from "../__tests__/agent-duties-seed.js";
import { attachGrantsOrRevoke, liveGrantsOfKey } from "./key-grant.js";
import { findOrCreateServiceAgentUser } from "./agent-identity-service.js";
import { moveAgentToComputer, agentMoveTargets } from "./agent-move.js";
import { registerComputerAgentsRoutes } from "../routers/hub-protocol/rest/computer-agents.js";
import type {
  HubHono,
  HubVariables,
} from "../routers/hub-protocol/rest/_shared.js";

const PERSON = "human-move";
const OTHER = "human-move-other";
const ADMIN = "admin-move";
const DEVBOX = "machine-move-devbox";
const MAC = "machine-move-mac";
const THEIR_BOX = "machine-move-theirs";
/** Made by `/setup/agent` with the person's own key: on no computer. */
const CC = "agent-move-cc";
/** Already on devbox, seat-less: holds devbox's plain Codex place. */
const CODEX_ON_DEVBOX = "agent-move-codex-devbox";
/** A Codex on no computer: its place on devbox is taken. */
const CODEX = "agent-move-codex";
/** On the Mac, as OS user "antoine". */
const CURSOR_ON_MAC = "agent-move-cursor-mac";
/** Reached through the Synap account. */
const VIA_ACCOUNT = "agent-move-account";
/** The other person's agent on no computer. */
const THEIRS = "agent-move-theirs";
/** An OpenCode on no computer (the founder's case: its Mac place is held). */
const OPEN = "agent-move-opencode";
/** Holds the Mac's plain OpenCode place. */
const OPEN_ON_MAC = "agent-move-opencode-mac";
/** Holds the Mac's OpenCode "crm-worker" place. */
const OPEN_CRM_ON_MAC = "agent-move-opencode-crm-mac";

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = join(
  here,
  "../../../database/migrations/0395_agents_inside_a_computer.sql"
);

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const hostOf = async (id: string) =>
  (
    await q<{ host_user_id: string | null; host_seat: string | null }>(
      `select host_user_id, host_seat from users where id = $1`,
      [id]
    )
  )[0]!;
const jobOf = async (id: string) =>
  (
    await q<{
      host_user_id: string | null;
      agent_role: string | null;
      name: string | null;
    }>(`select host_user_id, agent_role, name from users where id = $1`, [id])
  )[0]!;

async function addKey(userId: string, origin: string | null = null) {
  const id = randomUUID();
  await q(
    `insert into api_keys (id, user_id, linked_user_id, key_name, key_prefix, key_hash,
       key_type, scope, is_active, usage_count, origin, created_at)
     values ($1, $2, $3, 'k', 'synap_', $4, 'hub_inbound',
       '{hub-protocol.read,hub-protocol.write}', true, 0, $5, now())`,
    [id, userId, PERSON, `hash-${id}`, origin]
  );
  return id;
}
const mint = (apiKeyId: string, principal: string, permissions: string[]) =>
  attachGrantsOrRevoke({
    apiKeyId,
    principalUserId: principal,
    onBehalfOf: PERSON,
    grants: [{ permissions }],
    expiresAt: null,
    createdBy: PERSON,
  });
const perms = async (keyId: string) =>
  (await liveGrantsOfKey(keyId)).flatMap((g) => g.permissions).sort();

let ccKey: string;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(officialAgentDutiesSeedSql());
  if (existsSync(MIGRATION)) {
    const index = readFileSync(MIGRATION, "utf8").match(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_users_service_agent_identity_unique[\s\S]*?;/
    );
    if (index) await h.client!.exec(index[0]);
  }
  for (const id of [PERSON, OTHER, ADMIN])
    await q(
      `insert into users (id, email, user_type, email_verified, timezone, locale, is_personal_agent)
       values ($1, $1 || '@x', 'human', true, 'UTC', 'en', false)`,
      [id]
    );
  const agent = (
    id: string,
    owner: string,
    name: string,
    agentType: string,
    host: string | null = null,
    seat: string | null = null,
    role: string | null = null
  ) =>
    q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, host_seat,
         agent_role, email_verified, timezone, locale, is_personal_agent, created_at, updated_at)
       values ($1, $1 || '@x', $2, 'agent', $3, $4, $5, $6, $7, true, 'UTC', 'en', false, now(), now())`,
      [id, name, agentType, owner, host, seat, role]
    );
  await agent(DEVBOX, PERSON, "devbox", "machine");
  await agent(MAC, PERSON, "MacBook-Pro", "machine");
  await agent(THEIR_BOX, OTHER, "their-box", "machine");
  await agent(CC, PERSON, "Claude Code", "claude-code");
  await agent(CODEX_ON_DEVBOX, PERSON, "Codex", "codex", DEVBOX);
  await agent(CODEX, PERSON, "Codex (old)", "codex");
  await agent(CURSOR_ON_MAC, PERSON, "Cursor", "cursor", MAC, "antoine");
  await agent(VIA_ACCOUNT, PERSON, "Claude", "claude-ai");
  await agent(THEIRS, OTHER, "Their Claude Code", "claude-code");
  await agent(OPEN, PERSON, "OpenCode (old)", "opencode");
  await agent(OPEN_ON_MAC, PERSON, "OpenCode", "opencode", MAC);
  await agent(
    OPEN_CRM_ON_MAC,
    PERSON,
    "CRM worker",
    "opencode",
    MAC,
    null,
    "crm-worker"
  );
  await addKey(VIA_ACCOUNT, "synap-account");

  // Devbox may read entities only; the agent's key was minted wide open.
  await mint(await addKey(DEVBOX), DEVBOX, ["entity.read"]);
  ccKey = await addKey(CC);
  await mint(ccKey, CC, ["*"]);
}, 120_000);

describe("moving an agent onto a computer", () => {
  it("with two computers the adoption guesses nothing; the move takes the SAME agent, its keys clipped", async () => {
    // Before: the one-computer adoption refuses to guess between two.
    expect(await perms(ccKey)).toEqual(["*"]);

    const moved = await moveAgentToComputer({
      machineUserId: DEVBOX,
      agentUserId: CC,
      agentType: "claude-code",
      door: { kind: "computer" },
    });
    expect(moved).toMatchObject({
      ok: true,
      agentUserId: CC,
      machineUserId: DEVBOX,
      computerName: "devbox",
      fromMachineUserId: null,
      moved: true,
      clippedKeys: 1,
    });
    expect(await hostOf(CC)).toEqual({
      host_user_id: DEVBOX,
      host_seat: null,
    });
    // Never more than its computer.
    expect(await perms(ccKey)).toEqual(["entity.read"]);

    // The identity door now finds the moved agent: no second one is made.
    const again = await findOrCreateServiceAgentUser({
      creatorId: PERSON,
      agentType: "claude-code",
      label: "Claude Code",
      hostUserId: DEVBOX,
    });
    expect(again.agentUserId).toBe(CC);
  });

  it("a move onto where it already runs writes nothing", async () => {
    const res = await moveAgentToComputer({
      machineUserId: DEVBOX,
      agentUserId: CC,
      door: { kind: "computer" },
    });
    expect(res).toMatchObject({ ok: true, moved: false, clippedKeys: 0 });
  });

  it("refuses a place another agent holds, and names it", async () => {
    const res = await moveAgentToComputer({
      machineUserId: DEVBOX,
      agentUserId: CODEX,
      door: { kind: "computer" },
    });
    expect(res).toMatchObject({
      ok: false,
      code: "TAKEN",
      holder: { agentUserId: CODEX_ON_DEVBOX, name: "Codex" },
    });
    expect(res.ok ? "" : res.message).toContain(CODEX_ON_DEVBOX);
    expect((await hostOf(CODEX)).host_user_id).toBeNull();
  });

  it("refuses another person's agent, another engine, and a Synap account agent", async () => {
    expect(
      await moveAgentToComputer({
        machineUserId: DEVBOX,
        agentUserId: THEIRS,
        door: { kind: "computer" },
      })
    ).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(
      await moveAgentToComputer({
        machineUserId: MAC,
        agentUserId: CODEX,
        agentType: "claude-code",
        door: { kind: "computer" },
      })
    ).toMatchObject({ ok: false, code: "WRONG_TYPE" });
    expect(
      await moveAgentToComputer({
        machineUserId: MAC,
        agentUserId: VIA_ACCOUNT,
        door: { kind: "computer" },
      })
    ).toMatchObject({ ok: false, code: "SYNAP_ACCOUNT_AGENT" });
    expect((await hostOf(VIA_ACCOUNT)).host_user_id).toBeNull();
  });

  it("a computer's key never takes an agent off another computer; its person can", async () => {
    expect(
      await moveAgentToComputer({
        machineUserId: DEVBOX,
        agentUserId: CURSOR_ON_MAC,
        door: { kind: "computer" },
      })
    ).toMatchObject({ ok: false, code: "ALREADY_ON_A_COMPUTER" });
    expect(
      await moveAgentToComputer({
        machineUserId: DEVBOX,
        agentUserId: CURSOR_ON_MAC,
        door: { kind: "person", callerId: OTHER },
      })
    ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });

    const moved = await moveAgentToComputer({
      machineUserId: DEVBOX,
      agentUserId: CURSOR_ON_MAC,
      door: { kind: "person", callerId: PERSON },
    });
    expect(moved).toMatchObject({
      ok: true,
      moved: true,
      fromMachineUserId: MAC,
    });
    // Its OS user was the Mac's: it stays behind.
    expect(await hostOf(CURSOR_ON_MAC)).toEqual({
      host_user_id: DEVBOX,
      host_seat: null,
    });
  });

  it("a pod admin may move a member's agent, onto that member's computers only", async () => {
    expect(
      await moveAgentToComputer({
        machineUserId: MAC,
        agentUserId: CURSOR_ON_MAC,
        door: { kind: "person", callerId: ADMIN },
      })
    ).toMatchObject({ ok: true, moved: true, fromMachineUserId: DEVBOX });
    expect(
      await moveAgentToComputer({
        machineUserId: THEIR_BOX,
        agentUserId: CURSOR_ON_MAC,
        door: { kind: "person", callerId: ADMIN },
      })
    ).toMatchObject({ ok: false, code: "NOT_FOUND" });
  });

  it("lists where it may go to its owner or a pod admin, nobody else", async () => {
    const targets = await agentMoveTargets({
      callerId: PERSON,
      agentUserId: CURSOR_ON_MAC,
    });
    expect(targets).toEqual({
      current: { id: MAC, name: "MacBook-Pro" },
      computers: [{ id: DEVBOX, name: "devbox", holder: null }],
    });
    expect(
      await agentMoveTargets({ callerId: ADMIN, agentUserId: CURSOR_ON_MAC })
    ).not.toBeNull();
    expect(
      await agentMoveTargets({ callerId: OTHER, agentUserId: CURSOR_ON_MAC })
    ).toBeNull();
  });
});

// The founder's dead end (29 Nov 2026): a computer-less agent whose place on
// the Mac another agent of its engine holds. "Retire it" freed nothing (a
// disconnected or paused agent keeps its row, so its place), and the agent
// had no Job section to take a job before moving.
describe("a held place: a job is the way out", () => {
  it("the move's list names who holds its place on each computer", async () => {
    expect(
      await agentMoveTargets({ callerId: PERSON, agentUserId: OPEN })
    ).toEqual({
      current: null,
      computers: [
        { id: DEVBOX, name: "devbox", holder: null },
        {
          id: MAC,
          name: "MacBook-Pro",
          holder: { id: OPEN_ON_MAC, name: "OpenCode" },
        },
      ],
    });
  });

  it("the refusal says what frees the place, never 'retire'", async () => {
    const res = await moveAgentToComputer({
      machineUserId: MAC,
      agentUserId: OPEN,
      door: { kind: "person", callerId: PERSON },
    });
    expect(res).toMatchObject({
      ok: false,
      code: "TAKEN",
      holder: { agentUserId: OPEN_ON_MAC, name: "OpenCode" },
    });
    const message = res.ok ? "" : res.message;
    expect(message).toContain("give one of them a duty");
    expect(message).toContain("a duty keeps the same agent and key");
    expect(message).toContain("does not free its place");
    expect(message).not.toMatch(/retire/i);
  });

  it("a job another agent holds there is still refused, and nothing is written", async () => {
    const res = await moveAgentToComputer({
      machineUserId: MAC,
      agentUserId: OPEN,
      door: { kind: "person", callerId: PERSON },
      job: { role: "crm-worker" },
    });
    expect(res).toMatchObject({
      ok: false,
      code: "TAKEN",
      holder: { agentUserId: OPEN_CRM_ON_MAC },
    });
    expect(res.ok ? "" : res.message).toContain("already has this duty");
    expect(await jobOf(OPEN)).toEqual({
      host_user_id: null,
      agent_role: null,
      name: "OpenCode (old)",
    });
  });

  it("only its owner gives it a job: a pod admin and the computer's key are refused", async () => {
    for (const door of [
      { kind: "person", callerId: ADMIN },
      { kind: "computer" },
    ] as const)
      expect(
        await moveAgentToComputer({
          machineUserId: MAC,
          agentUserId: OPEN,
          door,
          job: { role: "reviewer" },
        })
      ).toMatchObject({ ok: false, code: "NOT_ALLOWED" });
    expect(await jobOf(OPEN)).toEqual({
      host_user_id: null,
      agent_role: null,
      name: "OpenCode (old)",
    });
  });

  it("a duty the pod does not list is refused, and nothing is written", async () => {
    await expect(
      moveAgentToComputer({
        machineUserId: MAC,
        agentUserId: OPEN,
        door: { kind: "person", callerId: PERSON },
        job: { role: "sound-mixer" },
      })
    ).rejects.toMatchObject({ reasonCode: "UNKNOWN_AGENT_DUTY" });
    expect(await jobOf(OPEN)).toEqual({
      host_user_id: null,
      agent_role: null,
      name: "OpenCode (old)",
    });
  });

  it("its owner gives it a duty and moves it in one write: the SAME agent, its name kept", async () => {
    const res = await moveAgentToComputer({
      machineUserId: MAC,
      agentUserId: OPEN,
      door: { kind: "person", callerId: PERSON },
      job: { role: "reviewer" },
    });
    expect(res).toMatchObject({
      ok: true,
      agentUserId: OPEN,
      machineUserId: MAC,
      fromMachineUserId: null,
      moved: true,
    });
    // A duty never renames the agent (founder, 30 Nov 2026).
    expect(await jobOf(OPEN)).toEqual({
      host_user_id: MAC,
      agent_role: "reviewer",
      name: "OpenCode (old)",
    });
    // Its skills ride with it, as its `duty` preset.
    expect(
      await q<{ skill_slugs: string[] }>(
        `select skill_slugs from agent_configs where user_id = $1 and preset_key = 'duty'`,
        [OPEN]
      )
    ).toEqual([{ skill_slugs: ["system/synap/reading", "system/synap/asks"] }]);
    // The holder is untouched.
    expect(await jobOf(OPEN_ON_MAC)).toEqual({
      host_user_id: MAC,
      agent_role: null,
      name: "OpenCode",
    });
  });
});

describe("the doors", () => {
  const WRITE = ["hub-protocol.read", "hub-protocol.write"];
  function appAs(vars: { userId: string; agentUserId?: string }): HubHono {
    const app = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("*", async (c, next) => {
      c.set("scopes", WRITE);
      c.set("userId", vars.userId);
      if (vars.agentUserId) c.set("agentUserId", vars.agentUserId);
      await next();
    });
    registerComputerAgentsRoutes(app);
    return app;
  }
  const post = (app: HubHono, body: unknown) =>
    app.request("/computers/me/agents/move", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("POST /computers/me/agents/move: the computer's own key binds its person's agent on no computer", async () => {
    const LATE = "agent-move-late";
    await q(
      `insert into users (id, email, name, user_type, agent_type, created_by_user_id,
         email_verified, timezone, locale, is_personal_agent, created_at, updated_at)
       values ($1, $1 || '@x', 'Gemini', 'agent', 'gemini-cli', $2, true, 'UTC', 'en', false, now(), now())`,
      [LATE, PERSON]
    );
    const res = await post(appAs({ userId: PERSON, agentUserId: MAC }), {
      agentUserId: LATE,
      agentType: "gemini-cli",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      agent: {
        agentUserId: LATE,
        computer: { id: MAC, name: "MacBook-Pro" },
        moved: true,
        fromComputerId: null,
        clippedKeys: 0,
      },
    });
    expect((await hostOf(LATE)).host_user_id).toBe(MAC);
  });

  it("answers each refusal with its status and code", async () => {
    const mac = appAs({ userId: PERSON, agentUserId: MAC });
    const taken = await post(appAs({ userId: PERSON, agentUserId: DEVBOX }), {
      agentUserId: CODEX,
    });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({
      code: "TAKEN",
      holder: { agentUserId: CODEX_ON_DEVBOX },
    });
    const notFound = await post(mac, { agentUserId: randomUUID() });
    expect(notFound.status).toBe(404);
    const bad = await post(mac, { agentUserId: 42 });
    expect(bad.status).toBe(400);
  });

  it("every other key is NOT_A_COMPUTER: a person's, an agent's (the agent itself), another person's computer", async () => {
    for (const vars of [
      { userId: PERSON },
      { userId: PERSON, agentUserId: CODEX },
      { userId: PERSON, agentUserId: THEIR_BOX },
    ]) {
      const res = await post(appAs(vars), { agentUserId: CODEX });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "NOT_A_COMPUTER" });
    }
    expect((await hostOf(CODEX)).host_user_id).toBeNull();
  });

  it("agentUsers.move refuses every key (person-only, signed in)", async () => {
    const { agentUsersRouter } = await import("../routers/agent-users.js");
    for (const keyCtx of [
      { agentUserId: CODEX, keyType: "hub_inbound" },
      { agentUserId: MAC, keyType: "user_pat" },
      { keyType: "user_pat" },
    ]) {
      const caller = agentUsersRouter.createCaller({
        db: h.db,
        authenticated: true,
        userId: PERSON,
        session: { id: "s" },
        ...keyCtx,
      } as never);
      await expect(
        caller.move({ agentUserId: randomUUID(), computerId: randomUUID() })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      // A job with the move is no way around it.
      await expect(
        caller.move({
          agentUserId: randomUUID(),
          computerId: randomUUID(),
          role: "reviewer",
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
});

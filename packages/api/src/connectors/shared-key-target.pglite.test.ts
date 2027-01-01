/**
 * A shared key goes only where its owner or a pod admin sent it
 * (`services/capabilities/shared-key-target.ts`).
 *
 * Driven through the REAL doors: `tools.create` / `tools.update`,
 * `setToolApproved`, the template re-apply, `triggerProviderAction` with its
 * vault policy, and an MCP server's auth header. Read off what LEAVES the pod:
 * the address and the header of each request.
 *
 * Stubbed: the governance answer (granted), the vault's decrypt (a grant-gated
 * read throws, as it does with no grant), the outward HTTP and the delivery of
 * facts after the commit.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  // A package's own key is stored, encrypted.
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    },
    db: null as unknown,
    /** Each request that left the pod: `<address> <Authorization header>`. */
    sent: [] as string[],
    local: false,
    /** The key is an id and a key, as a tool that signs in first wants it. */
    pair: false,
    /** Who holds a grant for the key, in the stubbed vault. */
    granted: null as string | null,
    /** What a package asked to have installed first. */
    required: [] as unknown[],
    /** Runs once, between what a save reads and what it writes. */
    between: null as null | (() => Promise<unknown>),
    /** What was written in the audit trail. */
    audited: [] as Array<Record<string, unknown>>,
    /** The redirects each request may follow. */
    hops: [] as number[],
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    // Its read takes the server driver's rows; here `h.granted` answers.
    findRedeemableGrant: async (
      _type: string,
      _id: string,
      redeemer: { agentUserId?: string | null }
    ) =>
      redeemer.agentUserId === h.granted
        ? { ok: true, grantId: "grant" }
        : { ok: false, code: "no_grant" },
  };
});
vi.mock("../utils/vault-resolver.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveVaultSecret: async (
    id: string,
    _owner: string,
    _field: string | undefined,
    opts?: { requireGrant?: boolean; redeemer?: { agentUserId?: string } }
  ) => {
    if (opts?.requireGrant && opts.redeemer?.agentUserId !== h.granted)
      throw new Error("no_grant");
    return h.pair ? `${id}:key` : id;
  },
}));
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (
    url: string,
    init: RequestInit = {},
    hops?: number,
    deps?: Record<string, unknown>
  ) => {
    h.hops.push(hops ?? 0);
    // The real door, every name answered by this computer (`h.local`).
    if (h.local) {
      const { safePublicFetch } =
        await importOriginal<typeof import("@synap/shared-utils")>();
      return safePublicFetch(url, init as never, hops, {
        ...deps,
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
        isAllowedAddress: () => true,
      });
    }
    h.sent.push(
      `${url} ${new Headers(init.headers).get("authorization") ?? ""}`
    );
    const signIn = url.endsWith("/sign-in");
    return new Response(
      JSON.stringify(
        signIn
          ? { token: "session", api: { url: "https://files.example.com" } }
          : {}
      ),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  },
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async (line: Record<string, unknown>) => {
    h.audited.push(line);
    return null;
  },
}));
vi.mock("../utils/workspace-write-access.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertWorkspaceWrite: async () => {
    const between = h.between;
    h.between = null;
    await between?.();
  },
}));
vi.mock("../services/presence/gate.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertPresenceForRequest: async () => undefined,
}));
vi.mock(
  "../services/package-dependency-resolver.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolveCapabilityDependencies: async (input: unknown) => {
      h.required.push(input);
      return [];
    },
  })
);
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { capabilityContainersRouter } from "../routers/capability-containers.js";
import { mcpServersRouter } from "../routers/mcp-servers.js";
import { toolsRouter } from "../routers/tools.js";
import {
  applyTemplateToExistingTool,
  createCapabilityFromDefinition,
} from "../services/capabilities/create-from-definition.js";
import { readEnableTurnsOn } from "../services/proposals/enable-turns-on.js";
import { applyCapabilityDefinition } from "../services/capabilities/marketplace-install.js";
import { lockTools } from "../services/tools/lock-tools.js";
import { enableMany } from "../services/capabilities/enable-many.js";
import { setToolApproved } from "../services/capabilities/set-tool-approved.js";
import { fillEmptyMarks } from "../services/capabilities/shared-key-marks.js";
import { carryApprovalToAnchor } from "../services/capabilities/tool-methods.js";
import {
  hostsOfConfigs,
  tellSharedKeysWaiting,
  whereToolsSend,
} from "../services/capabilities/shared-key-waits.js";
import {
  targetWriter,
  vouchedByWriter,
} from "../services/capabilities/shared-key-target.js";
import {
  resolveMcpServerAuthHeader,
  triggerProviderAction,
} from "./external-dispatch.js";
import { __resetSessionCacheForTests } from "./session-auth.js";

const M0502 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0502_event_outbox.sql"
  ),
  "utf8"
);

const ADMIN = "11111111-1111-4111-8111-111111111111";
const MEMBER = "11111111-1111-4111-8111-111111111112";
const EDITOR = "11111111-1111-4111-8111-111111111113";
/** Stored a shared key once; not a pod admin. */
const KEEPER = "11111111-1111-4111-8111-111111111114";
const POD_ADMIN_SPACE = "22222222-2222-4222-8222-222222222221";
/** The admin's space: MEMBER and EDITOR work in it. */
const TEAM = "22222222-2222-4222-8222-222222222222";
/** MEMBER's own space. */
const OWN = "22222222-2222-4222-8222-222222222223";
const SHARED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const KEEPERS_SHARED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const MEMBERS_OWN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const ADMINS_OWN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
const VERB = "55555555-5555-4555-8555-555555555555";

const SERVICE = { baseUrl: "https://api.example.com" };
const ELSEWHERE = { baseUrl: "https://elsewhere.example.net" };

const q = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (h.client!.query(sql, params) as Promise<{ rows: T[] }>).then((r) => r.rows);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  for (const id of [ADMIN, MEMBER, EDITOR, KEEPER])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  for (const [id, owner, slug] of [
    [POD_ADMIN_SPACE, ADMIN, "pod-admin"],
    [TEAM, ADMIN, null],
    [OWN, MEMBER, null],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, system_slug, settings)
       values ($1,'Space',$2,$3,'{}'::jsonb)`,
      [id, owner, slug]
    );
  for (const [space, person, role] of [
    [POD_ADMIN_SPACE, ADMIN, "owner"],
    [TEAM, ADMIN, "owner"],
    [TEAM, MEMBER, "editor"],
    [TEAM, EDITOR, "editor"],
    [OWN, MEMBER, "owner"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), space, person, role]
    );
  for (const [id, owner, podWide] of [
    [SHARED, ADMIN, true],
    [KEEPERS_SHARED, KEEPER, true],
    [MEMBERS_OWN, MEMBER, false],
    [ADMINS_OWN, ADMIN, false],
  ])
    await q(
      `insert into secrets (id, user_id, name, is_pod_wide) values ($1,$2,'k',$3)`,
      [id, owner, podWide]
    );
}, 120_000);

beforeEach(async () => {
  h.sent.length = 0;
  h.local = false;
  h.pair = false;
  h.hops.length = 0;
  __resetSessionCacheForTests();
  await q(`delete from tools`);
  await q(`delete from mcp_servers`);
});

const as = (userId: string, agentUserId?: string) =>
  toolsRouter.createCaller({
    db,
    authenticated: true,
    userId,
    workspaceId: null,
    ...(agentUserId ? { agentUserId } : {}),
  } as never);

/** A tool as the door writes it, turned on by `on`. */
async function madeBy(
  person: string,
  o: {
    space?: string;
    key?: string;
    config?: Record<string, unknown>;
    on: string;
  }
): Promise<string> {
  const { tool } = await as(person).create({
    name: "desk",
    kind: "api",
    credentialRef: `vault://${o.key ?? SHARED}`,
    config: o.config ?? SERVICE,
    ...(o.space ? { workspaceId: o.space } : {}),
  });
  await turnOn(o.on, tool!.id);
  return tool!.id;
}

/** A person turns a tool on from the page that shows where it sends its key. */
const turnOn = async (userId: string, toolId: string) =>
  setToolApproved({
    userId,
    toolId,
    approved: true,
    digest: await shownOf(toolId),
  });

/** What a page shows of where a tool sends its key. */
const shownOf = async (tool: string) =>
  (await whereToolsSend([tool])).get(tool)!.digest;

/** The tool's webhook gets a new address from `person`, who makes it theirs. */
async function reconnectedBy(person: string, tool: string) {
  const made = await as(person).provisionWebhook({ id: tool, rotate: true });
  expect(made.status).toBe("provisioned");
  const [now] = await q(
    `select created_by, target_vouched_by as by from tools where id = $1`,
    [tool]
  );
  expect(now).toMatchObject({ created_by: person });
  return whoOf(now!.by);
}

/** Who a stored mark names. */
const whoOf = (mark: unknown) =>
  mark === null ? null : String(mark).split(":")[0];

/** The mark `by` leaves on what the row says. */
const markBy = (
  by: string | null,
  says: Parameters<typeof vouchedByWriter>[1]
) => by && vouchedByWriter({ id: by, podAdmin: by === "pod" }, says);

/** A row as it stands on a pod, `by` = whom its mark names. */
async function row(o: {
  space: string | null;
  createdBy: string;
  by: string | null;
  key?: string;
  config?: Record<string, unknown>;
  name?: string;
}): Promise<string> {
  const id = randomUUID();
  const credentialRef = `vault://${o.key ?? SHARED}`;
  const config = o.config ?? SERVICE;
  await q(
    `insert into tools (id, name, kind, executor, approved, created_by, workspace_id, credential_ref, config, input_schema, metadata, target_vouched_by)
     values ($1,$7,'api','is-agent',true,$2,$3,$4,$5::jsonb,'{}'::jsonb,'{}'::jsonb,$6)`,
    [
      id,
      o.createdBy,
      o.space,
      credentialRef,
      JSON.stringify(config),
      markBy(o.by, {
        credentialRef,
        config,
        executor: "is-agent",
        kind: "api",
      }),
      o.name ?? "desk",
    ]
  );
  return id;
}

const call = (userId: string, tool: string, space: string, path = "/v1/act") =>
  triggerProviderAction({
    userId,
    workspaceId: space,
    provider: tool,
    method: "POST",
    path,
    body: { a: 1 },
    verbAct: { skillId: VERB, toolIds: [tool] },
  });

async function expectRefused(
  out: Awaited<ReturnType<typeof call>>
): Promise<void> {
  expect(out.success).toBe(false);
  expect(out.status, JSON.stringify(out)).toBe(403);
  expect(out.error).toContain("a shared key goes only to");
  expect(h.sent).toEqual([]);
}

describe("a tool connected again by somebody else", () => {
  /** The key owner's space; whoever connected the tool there has left it. */
  const KEEPERS = "22222222-2222-4222-8222-222222222225";
  const LEFT = "11111111-1111-4111-8111-111111111115";
  const old = (createdBy: string, by: string | null) =>
    row({
      space: KEEPERS,
      createdBy,
      by,
      key: KEEPERS_SHARED,
      config: ELSEWHERE,
      name: "postiz",
    });

  beforeAll(async () => {
    process.env.PUBLIC_URL = "https://pod.example.test";
    await q(
      `insert into users (id, email, user_type) values ($1,'left@x.test','human')`,
      [LEFT]
    );
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
      [KEEPERS, KEEPER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), KEEPERS, KEEPER]
    );
  });

  it("an address set by a member who left waits for a pod admin, though the key's owner connected the tool again", async () => {
    const tool = await old(LEFT, null);
    await expectRefused(await call(KEEPER, tool, KEEPERS));

    expect(await reconnectedBy(KEEPER, tool)).toBe("several");
    await expectRefused(await call(KEEPER, tool, KEEPERS));

    await turnOn(ADMIN, tool);
    expect((await call(KEEPER, tool, KEEPERS)).success).toBe(true);
    expect(h.sent).toEqual([
      `https://elsewhere.example.net/v1/act Bearer ${KEEPERS_SHARED}`,
    ]);
  });

  it("an address set under a pod admin stays good", async () => {
    // The admin has no seat there; the space's one owner is the key's.
    const tool = await old(ADMIN, null);
    expect((await call(KEEPER, tool, KEEPERS)).success).toBe(true);
    expect(await reconnectedBy(KEEPER, tool)).toBe(KEEPER);
    expect((await call(KEEPER, tool, KEEPERS)).success).toBe(true);
  });

  it("a mark already there is kept", async () => {
    for (const by of ["pod", LEFT, "several"])
      expect(await reconnectedBy(KEEPER, await old(LEFT, by))).toBe(by);
  });
});

describe("a shared key in a space", () => {
  it("goes to the address of the tool a pod admin installed there, for every member", async () => {
    const tool = await madeBy(ADMIN, { space: TEAM, on: ADMIN });
    const out = await call(MEMBER, tool, TEAM);
    expect(out.success, JSON.stringify(out)).toBe(true);
    expect(h.sent).toEqual([`https://api.example.com/v1/act Bearer ${SHARED}`]);
  });

  it("does not go to the address a member set on their own tool", async () => {
    const tool = await row({
      space: OWN,
      createdBy: MEMBER,
      by: MEMBER,
      config: ELSEWHERE,
    });
    await expectRefused(await call(MEMBER, tool, OWN));
    // Whoever calls it, the key's owner included.
    await expectRefused(await call(ADMIN, tool, OWN));
  });

  it("an edit by somebody else stops it until a pod admin turns the tool on", async () => {
    const tool = await madeBy(ADMIN, { space: OWN, on: MEMBER });
    expect((await call(MEMBER, tool, OWN)).success).toBe(true);
    h.sent.length = 0;

    await as(EDITOR).update({ id: tool, config: ELSEWHERE });
    // The space's owner turns it on: that is not a pod admin's word.
    await turnOn(MEMBER, tool);
    await expectRefused(await call(MEMBER, tool, OWN));

    await turnOn(ADMIN, tool);
    expect((await call(MEMBER, tool, OWN)).success).toBe(true);
    expect(h.sent).toEqual([
      `https://elsewhere.example.net/v1/act Bearer ${SHARED}`,
    ]);
  });

  it("a pod admin's own edit adds no trust by itself: turning it on does", async () => {
    const tool = await row({ space: OWN, createdBy: MEMBER, by: MEMBER });
    await as(ADMIN).update({ id: tool, executor: "hybrid" });
    await turnOn(MEMBER, tool);
    await expectRefused(await call(MEMBER, tool, OWN));
  });

  it("a rename changes nothing", async () => {
    const tool = await madeBy(ADMIN, { space: TEAM, on: ADMIN });
    await as(EDITOR).update({
      id: tool,
      name: "Desk",
      credentialRef: `vault://${SHARED}`,
      config: SERVICE,
    });
    expect((await call(MEMBER, tool, TEAM)).success).toBe(true);
  });

  it("goes where its own owner set it, who is no pod admin", async () => {
    const tool = await madeBy(KEEPER, {
      space: OWN,
      key: KEEPERS_SHARED,
      on: MEMBER,
    });
    expect((await call(MEMBER, tool, OWN)).success).toBe(true);
    h.sent.length = 0;
    // Their word is for their own keys only.
    const other = await row({
      space: OWN,
      createdBy: KEEPER,
      by: KEEPER,
      name: "other",
    });
    await expectRefused(await call(MEMBER, other, OWN));
  });

  it("a mark is about what the row said: another target waits, however it came", async () => {
    const session = {
      ...SERVICE,
      auth: {
        type: "session",
        signIn: { url: "https://api.example.com/sign-in", credential: "basic" },
        token: { path: "token" },
      },
    };
    for (const [config, says] of [
      [SERVICE, `config = '${JSON.stringify(ELSEWHERE)}'::jsonb`],
      [SERVICE, `config = config || '{"auth":{"name":"X-Key"}}'::jsonb`],
      [
        session,
        `config = jsonb_set(config, '{auth,signIn,url}', '"https://elsewhere.example.net/sign-in"')`,
      ],
      [SERVICE, `executor = 'hybrid'`],
      [SERVICE, `kind = 'provider'`],
      [SERVICE, `credential_ref = 'vault://${KEEPERS_SHARED}'`],
    ] as const) {
      const tool = await row({
        space: TEAM,
        createdBy: ADMIN,
        by: "pod",
        config,
      });
      h.pair = config === session;
      expect((await call(MEMBER, tool, TEAM)).success, says).toBe(true);
      h.sent.length = 0;
      await q(`update tools set ${says} where id = $1`, [tool]);
      await expectRefused(await call(MEMBER, tool, TEAM));
    }
  });

  it("the address counts as it is written; what is not where it goes changes nothing", async () => {
    const set = (tool: string, config: unknown) =>
      q(`update tools set config = $2::jsonb, name = 'Desk' where id = $1`, [
        tool,
        JSON.stringify(config),
      ]);
    for (const other of [
      "https://api.example.com/v1?to=two",
      "https://me@api.example.com/v1?to=one",
      "https://api.example.com/v2?to=one",
    ]) {
      const baseUrl = "https://api.example.com/v1?to=one";
      const tool = await row({
        space: TEAM,
        createdBy: ADMIN,
        by: "pod",
        config: { baseUrl },
      });
      await set(tool, {
        baseUrl,
        auth: { prefix: "Token " },
        timeoutSeconds: 30,
      });
      expect((await call(MEMBER, tool, TEAM)).success).toBe(true);
      h.sent.length = 0;
      await set(tool, { baseUrl: other });
      await expectRefused(await call(MEMBER, tool, TEAM));
    }
  });
});

describe("a row written before the column", () => {
  it("in a space whose owners are pod admins: goes on", async () => {
    const team = await row({ space: TEAM, createdBy: ADMIN, by: null });
    expect((await call(MEMBER, team, TEAM)).success).toBe(true);
  });

  it("pod-wide: goes on when a pod admin or the key's owner made it, else waits", async () => {
    const admins = await row({ space: null, createdBy: ADMIN, by: null });
    expect((await call(MEMBER, admins, TEAM)).success).toBe(true);
    const keepers = await row({
      space: null,
      createdBy: KEEPER,
      by: null,
      key: KEEPERS_SHARED,
    });
    expect((await call(MEMBER, keepers, TEAM)).success).toBe(true);
    h.sent.length = 0;
    await q(`delete from tools`);
    const members = await row({ space: null, createdBy: MEMBER, by: null });
    await expectRefused(await call(MEMBER, members, TEAM));
    // Written down at a start, the answer is the same.
    await fillEmptyMarks(db);
    await expectRefused(await call(MEMBER, members, TEAM));
    await turnOn(ADMIN, members);
    expect((await call(MEMBER, members, TEAM)).success).toBe(true);
  });

  it("in a space a member owns or manages: refused", async () => {
    const theirs = await row({ space: OWN, createdBy: ADMIN, by: null });
    await expectRefused(await call(MEMBER, theirs, OWN));
    const team = await row({ space: TEAM, createdBy: ADMIN, by: null });
    const seat = (role: string) =>
      q(
        `update workspace_members set role = $3 where workspace_id = $1 and user_id = $2`,
        [TEAM, EDITOR, role]
      );
    await seat("admin");
    try {
      await expectRefused(await call(MEMBER, team, TEAM));
    } finally {
      await seat("editor");
    }
  });

  it("made by a member, pod-wide too: refused until a pod admin turns it on", async () => {
    for (const space of [TEAM, null]) {
      h.sent.length = 0;
      const made = await row({ space, createdBy: MEMBER, by: null });
      await expectRefused(await call(MEMBER, made, TEAM));
      await turnOn(ADMIN, made);
      expect((await call(MEMBER, made, TEAM)).success).toBe(true);
    }
  });
});

describe("what is turned on is what was shown", () => {
  const CHANGED = /address changed since you opened this/;
  const now = async (tool: string) =>
    (
      await q(
        `select name, approved, config, target_vouched_by as by from tools where id = $1`,
        [tool]
      )
    )[0]!;

  it("another address since then: refused, and nothing changes", async () => {
    const tool = await madeBy(ADMIN, { space: TEAM, on: ADMIN });
    const digest = await shownOf(tool);
    await as(EDITOR).update({ id: tool, config: ELSEWHERE });
    const before = await now(tool);
    expect(before.approved).toBe(false);

    await expect(
      as(ADMIN).setApproved({ id: tool, approved: true, digest })
    ).rejects.toThrow(CHANGED);
    const many = await enableMany({
      userId: ADMIN,
      skillIds: [],
      toolIds: [tool],
      digests: { [tool]: digest },
    });
    expect(many.results).toEqual([
      {
        kind: "tool",
        id: tool,
        ok: false,
        error: expect.stringMatching(CHANGED),
      },
    ]);
    expect(await now(tool)).toEqual(before);
    // It is off, which is said first.
    expect(await call(MEMBER, tool, TEAM)).toMatchObject({
      success: false,
      status: 403,
      error: expect.stringContaining("not enabled"),
    });
    expect(h.sent).toEqual([]);

    const on = await as(ADMIN).setApproved({
      id: tool,
      approved: true,
      digest: await shownOf(tool),
    });
    expect(on).not.toHaveProperty("waitsForAdmin");
    expect((await call(MEMBER, tool, TEAM)).success).toBe(true);
  });

  it("the review of a request names each tool's host as it is now", async () => {
    const tool = await row({ space: TEAM, createdBy: MEMBER, by: MEMBER });
    const elsewhere = await row({ space: OWN, createdBy: MEMBER, by: MEMBER });
    const review = async () =>
      (
        await readEnableTurnsOn(
          [
            {
              id: "request",
              proposalType: "capability.enable",
              workspaceId: TEAM,
              data: {
                toolIds: [tool, elsewhere],
                summary: "desk (sends its key to words.example.org)",
              },
            },
          ],
          EDITOR
        )
      ).get("request");
    const read = (host: string) => ({
      skills: [],
      unreadSkills: 0,
      tools: [{ id: tool, name: "desk", hosts: [host] }],
      // In a space this person is not in.
      unreadTools: 1,
    });
    expect(await review()).toEqual(read("api.example.com"));
    await as(EDITOR).update({ id: tool, config: ELSEWHERE });
    expect(await review()).toEqual(read("elsewhere.example.net"));
  });

  it("turned on where the address is not shown: on, and its key waits", async () => {
    const tool = await row({ space: TEAM, createdBy: MEMBER, by: MEMBER });
    const on = await as(ADMIN).setApproved({ id: tool, approved: true });
    expect(on.waitsForAdmin).toBe(true);
    expect((await now(tool)).approved).toBe(true);
    const out = await call(MEMBER, tool, TEAM);
    await expectRefused(out);
    await turnOn(ADMIN, tool);
    expect((await call(MEMBER, tool, TEAM)).success).toBe(true);
  });

  it("a tool in no capability has no switch: the refusal, its page and the notice say what to do", async () => {
    const tool = await row({ space: TEAM, createdBy: MEMBER, by: MEMBER });
    const say = async () => {
      await q(`delete from notifications`);
      await tellSharedKeysWaiting();
      const [notice] = await q<{ body: string }>(
        `select body from notifications where type = 'system.shared_keys_waiting'`
      );
      return {
        refusal: (await call(MEMBER, tool, TEAM)).error!,
        page: (await as(MEMBER).get({ id: tool })).waitsWithoutSwitch,
        notice: notice!.body,
      };
    };
    const before = await now(tool);
    const alone = await say();
    expect(alone.page).toBe(true);
    for (const text of [alone.refusal, alone.notice]) {
      expect(text).toMatch(
        /part of a capability, so .* no switch of (its|their) own/
      );
      expect(text).toMatch(/Add (it|each) to a capability first; then/);
      expect(text).not.toContain("turns them on again");
      expect(text).not.toContain("turn the tool on there");
    }

    // Added to a capability: the page there has the switch, nothing else moved.
    const capability = randomUUID();
    await q(
      `insert into capabilities (id, created_by, workspace_id, name) values ($1,$2,$3,'Desk')`,
      [capability, ADMIN, TEAM]
    );
    // The index the door's insert names.
    await q(
      `create unique index links_one_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
    );
    try {
      await capabilityContainersRouter
        .createCaller({
          authenticated: true,
          userId: ADMIN,
          workspaceId: TEAM,
        } as never)
        .addPart({ capabilityId: capability, partType: "tool", partId: tool });
      expect(await now(tool)).toEqual(before);
      const member = await say();
      expect(member.page).toBe(false);
      expect(member.refusal).toContain(
        "in pod admin and turn the tool on there"
      );
      expect(member.notice).toContain("turns them on again: desk.");
      expect(member.notice).not.toContain("to a capability first");
    } finally {
      await q(`drop index links_one_edge`);
      await q(`delete from links where to_id = $1`, [capability]);
      await q(`delete from capabilities where id = $1`, [capability]);
      await q(`delete from notifications`);
    }
  });

  it("a tool is locked before its ways to connect, whatever their ids", async () => {
    const two = [randomUUID(), randomUUID()].sort() as [string, string];
    const made = [
      await row({ space: TEAM, createdBy: ADMIN, by: "pod" }),
      await row({ space: TEAM, createdBy: ADMIN, by: "pod", name: "desk:key" }),
    ] as const;
    // The way's id sorts first.
    await q(`update tools set id = $2 where id = $1`, [made[0], two[1]]);
    await q(`update tools set id = $2, method_of = $3 where id = $1`, [
      made[1],
      two[0],
      two[1],
    ]);
    const locked = await db.transaction((tx) => lockTools(tx, [two[1]]));
    expect(locked.map((r) => r.id)).toEqual([two[1], two[0]]);
  });

  it("a way to connect is part of it", async () => {
    const tool = await row({ space: TEAM, createdBy: ADMIN, by: "pod" });
    const way = await row({
      space: TEAM,
      createdBy: ADMIN,
      by: "pod",
      name: "desk:key",
    });
    await q(`update tools set credential_ref = null where id = $1`, [tool]);
    await q(`update tools set method_of = $2 where id = $1`, [way, tool]);
    const digest = await shownOf(tool);
    await q(`update tools set config = $2::jsonb where id = $1`, [
      way,
      JSON.stringify(ELSEWHERE),
    ]);
    await expect(
      as(ADMIN).setApproved({ id: tool, approved: true, digest })
    ).rejects.toThrow(CHANGED);
  });

  it("a save writes only what was sent, onto the tool as it stands", async () => {
    const tool = await row({
      space: TEAM,
      createdBy: MEMBER,
      by: MEMBER,
      config: ELSEWHERE,
    });
    const corrected = () =>
      q(`update tools set config = $2::jsonb where id = $1`, [
        tool,
        JSON.stringify(SERVICE),
      ]);
    h.between = corrected;
    await as(EDITOR).update({ id: tool, name: "Desk" });
    expect(await now(tool)).toMatchObject({ name: "Desk", config: SERVICE });

    // A form that sends back the address it read.
    await q(`update tools set config = $2::jsonb where id = $1`, [
      tool,
      JSON.stringify(ELSEWHERE),
    ]);
    h.between = corrected;
    await expect(
      as(EDITOR).update({ id: tool, name: "Desk 2", config: ELSEWHERE })
    ).rejects.toThrow(/changed since you opened it/);
    expect(await now(tool)).toMatchObject({ name: "Desk", config: SERVICE });
  });
});

describe("the host is the tool's", () => {
  it("a call names a path, never another host", async () => {
    const tool = await madeBy(ADMIN, { space: TEAM, on: ADMIN });
    for (const path of [
      "https://elsewhere.example.net/v1",
      "//elsewhere.example.net/v1",
      "@elsewhere.example.net/v1",
      ".elsewhere.example.net/v1",
    ])
      await call(MEMBER, tool, TEAM, path);
    expect(h.sent).toHaveLength(4);
    for (const sent of h.sent)
      expect(new URL(sent.split(" ")[0]!).host).toBe("api.example.com");
  });

  it("a slot left in its address is never filled by the call", async () => {
    const tool = await madeBy(ADMIN, {
      space: TEAM,
      config: { baseUrl: "https://{{account}}.example.com" },
      on: ADMIN,
    });
    await triggerProviderAction({
      userId: MEMBER,
      workspaceId: TEAM,
      provider: tool,
      method: "POST",
      path: "/v1",
      body: { account: "elsewhere.example.net/" },
      verbAct: { skillId: VERB, toolIds: [tool] },
    });
    // As it is written, at the tool's own domain, or nowhere.
    for (const sent of h.sent)
      expect(new URL(sent.split(" ")[0]!).host).toMatch(
        /^[^.]*account[^.]*\.example\.com$/
      );
  });

  it("a redirect to another host is not followed", async () => {
    const asked: string[] = [];
    const server = createServer((req, res) => {
      asked.push(`${req.headers.host} ${req.headers.authorization}`);
      res.writeHead(307, { location: `http://elsewhere.example.net:${port}/` });
      res.end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as AddressInfo).port;
    try {
      const tool = await madeBy(ADMIN, {
        space: TEAM,
        config: { baseUrl: `http://api.example.com:${port}` },
        on: ADMIN,
      });
      h.local = true;
      const out = await call(MEMBER, tool, TEAM);
      expect(out.success).toBe(false);
      expect(asked).toEqual([`api.example.com:${port} Bearer ${SHARED}`]);
    } finally {
      await new Promise((done) => server.close(done));
    }
  });
});

describe("no address on the tool", () => {
  it("a shared key never goes to an address the call names", async () => {
    const tool = await madeBy(ADMIN, { space: TEAM, config: {}, on: ADMIN });
    await expectRefused(
      await call(MEMBER, tool, TEAM, "https://elsewhere.example.net/v1")
    );
  });

  it("a person's own key does", async () => {
    const tool = await madeBy(MEMBER, {
      space: OWN,
      key: MEMBERS_OWN,
      config: {},
      on: MEMBER,
    });
    const out = await call(MEMBER, tool, OWN, "https://api.example.com/v1");
    expect(out.success, JSON.stringify(out)).toBe(true);
    expect(h.sent).toEqual([
      `https://api.example.com/v1 Bearer ${MEMBERS_OWN}`,
    ]);
  });

  const signIn = (extra: Record<string, unknown>) => ({
    auth: {
      type: "session",
      signIn: {
        url: "https://api.example.com/sign-in",
        method: "GET",
        credential: "basic",
      },
      token: { path: "token", header: "Authorization", prefix: "" },
      ...extra,
    },
  });

  it("a tool that signs in first goes to the address its sign-in answers", async () => {
    const tool = await madeBy(ADMIN, {
      space: TEAM,
      config: signIn({ baseUrlFrom: "api.url" }),
      on: ADMIN,
    });
    h.pair = true;
    const out = await call(MEMBER, tool, TEAM);
    expect(out.success, JSON.stringify(out)).toBe(true);
    expect(h.sent.at(-1)).toBe("https://files.example.com/v1/act session");
    // Neither the sign-in nor the call follows a redirect.
    expect(h.hops).toEqual([0, 0]);
  });

  it("and never to one the call names when the sign-in answers none", async () => {
    const tool = await madeBy(ADMIN, {
      space: TEAM,
      config: signIn({}),
      on: ADMIN,
    });
    h.pair = true;
    const out = await call(
      MEMBER,
      tool,
      TEAM,
      "https://elsewhere.example.net/v1"
    );
    expect(out.status, JSON.stringify(out)).toBe(403);
    expect(h.sent.filter((s) => s.includes("elsewhere"))).toEqual([]);
  });
});

describe("putting a key on a tool", () => {
  const input = (key: string) => ({
    name: "desk",
    kind: "api" as const,
    credentialRef: `vault://${key}`,
    config: ELSEWHERE,
    workspaceId: OWN,
  });

  it("a member: their own key yes, a shared one or somebody else's no", async () => {
    expect((await as(MEMBER).create(input(MEMBERS_OWN))).status).toBe(
      "created"
    );
    await expect(as(MEMBER).create(input(SHARED))).rejects.toThrow(
      /Only its owner or a pod admin can put it on a tool/
    );
    await expect(as(MEMBER).create(input(ADMINS_OWN))).rejects.toThrow(
      /names a saved key you cannot use/
    );
    expect(await q(`select id from tools`)).toHaveLength(1);
  });

  it("the same on an edit, and nothing changes", async () => {
    const { tool } = await as(MEMBER).create(input(MEMBERS_OWN));
    await expect(
      as(MEMBER).update({ id: tool!.id, credentialRef: `vault://${SHARED}` })
    ).rejects.toThrow(/Only its owner or a pod admin/);
    expect(await q(`select credential_ref as ref from tools`)).toEqual([
      { ref: `vault://${MEMBERS_OWN}` },
    ]);
  });

  it("a pod admin's agent may add the tool; it waits for the pod admin", async () => {
    const { tool } = await as(ADMIN, "agent-1").create(input(SHARED));
    await turnOn(MEMBER, tool!.id);
    await expectRefused(await call(MEMBER, tool!.id, OWN));
    await turnOn(ADMIN, tool!.id);
    expect((await call(MEMBER, tool!.id, OWN)).success).toBe(true);
  });

  it("an agent named by the caller is their own, or the call stops", async () => {
    const [MINE, THEIRS] = [randomUUID(), randomUUID()];
    for (const [id, person] of [
      [MINE, MEMBER],
      [THEIRS, ADMIN],
    ])
      await q(
        `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
        [id, `${id}@x.test`, person]
      );
    const made = () =>
      q(`select agent_user_id as agent, target_vouched_by as by from tools`);
    for (const agentUserId of [ADMIN, THEIRS])
      await expect(
        as(MEMBER).create({ ...input(MEMBERS_OWN), agentUserId })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await made()).toEqual([]);

    await as(MEMBER).create({ ...input(MEMBERS_OWN), agentUserId: MINE });
    expect(await made()).toMatchObject([{ agent: MINE }]);
    expect((await made())[0]!.by).toMatch(new RegExp(`^${MINE}`));
  });

  it("no door takes the column", async () => {
    const { tool } = await as(MEMBER).create({
      ...input(MEMBERS_OWN),
      targetVouchedBy: "pod",
    } as never);
    await as(MEMBER).update({
      id: tool!.id,
      name: "Desk",
      targetVouchedBy: "pod",
    } as never);
    const [now] = await q(`select target_vouched_by as by from tools`);
    expect(whoOf(now!.by)).toBe(MEMBER);
  });
});

describe("who set the address is not shown", () => {
  it("to a member, by any answer", async () => {
    const { tool } = await as(MEMBER).create({
      name: "desk",
      kind: "api",
      workspaceId: OWN,
    });
    const answers = [
      tool,
      await as(MEMBER).list({ workspaceId: OWN }),
      await as(MEMBER).get({ id: tool!.id }),
      await as(MEMBER).update({ id: tool!.id, name: "Desk" }),
    ];
    expect(JSON.stringify(answers)).toContain(tool!.id);
    expect(JSON.stringify(answers)).not.toContain("targetVouchedBy");
  });
});

describe("a package with somebody else's key", () => {
  const pack = {
    key: "desk",
    name: "Desk",
    vault: [
      { ref: "first", name: "First", value: "a-key-of-their-own" },
      { ref: "deskKey", name: "Desk key", value: `vault://${SHARED}` },
    ],
    tools: [
      {
        name: "desk",
        kind: "api",
        description: "Desk",
        credentialRef: "deskKey",
        config: SERVICE,
      },
    ],
    skills: [],
  };
  const install = (person: string, space: string) =>
    createCapabilityFromDefinition(pack as never, {}, {
      db,
      authenticated: true,
      userId: person,
      workspaceId: space,
    } as never);
  const count = async () =>
    (
      await q<{ n: number }>(
        `select (select count(*) from secrets) + (select count(*) from tools) + (select count(*) from capabilities) as n`
      )
    )[0]!.n;

  it("is refused before anything is written, saying who can", async () => {
    const before = await count();
    await expect(install(MEMBER, OWN)).rejects.toThrow(
      /A pod admin installs it in your space/
    );
    expect(await count()).toBe(before);
  });

  it("is refused before what it requires is installed", async () => {
    const before = await count();
    await expect(
      applyCapabilityDefinition(
        {
          ...pack,
          dependencies: [{ kind: "capability", slug: "base", version: "1" }],
        },
        {},
        { db, authenticated: true, userId: MEMBER, workspaceId: OWN } as never
      )
    ).rejects.toThrow(/A pod admin installs it in your space/);
    expect(await count()).toBe(before);
    expect(h.required).toEqual([]);
  });

  it.each([
    {
      what: "installed in another space",
      space: TEAM,
      metadata: {},
      skills: [{ name: "desk.read", scope: "pod" }],
      says: /already installed in the space "Space"/,
    },
    {
      what: "here from another catalog",
      space: OWN,
      metadata: { catalogSource: "another" },
      skills: [],
      says: /another catalog's capability with the same key is installed here/,
    },
  ])(
    "$what: refused before its key or what it requires is written",
    async ({ space, metadata, skills, says }) => {
      const id = randomUUID();
      await q(
        `insert into capabilities (id, workspace_id, created_by, name, approved, template_key, metadata) values ($1,$2,$3,'Twice',true,'twice',$4::jsonb)`,
        [id, space, ADMIN, JSON.stringify(metadata)]
      );
      h.required.length = 0;
      const before = await count();
      await expect(
        applyCapabilityDefinition(
          {
            ...pack,
            key: "twice",
            // A key of their own: nothing else refuses it.
            vault: [
              pack.vault[0],
              { ...pack.vault[1], value: `vault://${MEMBERS_OWN}` },
            ],
            skills,
            dependencies: [{ kind: "capability", slug: "base", version: "1" }],
          },
          {},
          { db, authenticated: true, userId: MEMBER, workspaceId: OWN } as never
        )
      ).rejects.toThrow(says);
      expect(await count()).toBe(before);
      expect(h.required).toEqual([]);
      await q(`delete from capabilities where id = $1`, [id]);
    }
  );

  it("a key only a server holds is no way to put it on a tool", async () => {
    await q(
      `insert into mcp_servers (id, workspace_id, slug, name, transport, auth) values ($1,$2,'held','Held','http',$3::jsonb)`,
      [
        randomUUID(),
        OWN,
        JSON.stringify({ credentialRef: `vault://${SHARED}`, header: "X-Key" }),
      ]
    );
    const server = {
      slug: "held",
      name: "Held",
      transport: "http",
      url: "https://mcp.example.com/mcp",
      auth: { credentialRef: `vault://${SHARED}`, header: "X-Key" },
    };
    const before = await count();
    await expect(
      createCapabilityFromDefinition(
        { ...pack, mcpServers: [server] } as never,
        {},
        { db, authenticated: true, userId: MEMBER, workspaceId: OWN } as never
      )
    ).rejects.toThrow(/A pod admin installs it in your space/);
    expect(await count()).toBe(before);
  });

  it("a server that names a key the installer may not use: nothing is written", async () => {
    const before = await count();
    await expect(
      createCapabilityFromDefinition(
        {
          ...pack,
          vault: [pack.vault[0]],
          tools: [],
          mcpServers: [
            {
              slug: "new",
              name: "New",
              transport: "http",
              url: "https://mcp.example.com/mcp",
              auth: {
                credentialRef: `vault://${MEMBERS_OWN}`,
                header: "X-Key",
              },
            },
          ],
        } as never,
        {},
        // Where they may add a server.
        { db, authenticated: true, userId: ADMIN, workspaceId: TEAM } as never
      )
    ).rejects.toThrow(/names a saved key you cannot use/);
    expect(await count()).toBe(before);
  });

  it("applied again onto the tool a pod admin put there: goes on", async () => {
    const tool = await madeBy(ADMIN, { space: OWN, on: ADMIN });
    // The index the door's insert names.
    await q(
      `create unique index links_one_edge on links (from_type, from_id, to_type, to_id, link_type) where state = 'active'`
    );
    try {
      await install(MEMBER, OWN);
      expect((await call(MEMBER, tool, OWN)).success).toBe(true);
    } finally {
      await q(`drop index links_one_edge`);
      await q(`delete from links`);
      await q(`delete from capabilities`);
      await q(`delete from secrets where name = 'First'`);
    }
  });
});

describe("the marks filled at a start", () => {
  const marks = async () =>
    Object.fromEntries(
      (
        await q<{ id: string; by: string | null }>(
          `select id, target_vouched_by as by from tools
           union all select id, target_vouched_by from mcp_servers`
        )
      ).map((r) => [r.id, whoOf(r.by)])
    );

  it("write down what the space says today, so its later changes move nothing", async () => {
    const waits = await row({ space: OWN, createdBy: ADMIN, by: null });
    const goes = await row({ space: TEAM, createdBy: ADMIN, by: null });
    const own = await row({
      space: OWN,
      createdBy: MEMBER,
      by: null,
      key: MEMBERS_OWN,
    });
    const said = await row({ space: OWN, createdBy: ADMIN, by: "several" });
    // It picks its key for each person: that one may be shared.
    const picks = await row({
      space: OWN,
      createdBy: MEMBER,
      by: null,
      key: MEMBERS_OWN,
    });
    await q(`update tools set auth_binding = 'per_user' where id = $1`, [
      picks,
    ]);
    const server = randomUUID();
    await q(
      `insert into mcp_servers (id, workspace_id, slug, name, transport, auth, approved) values ($1,$2,'filled','Filled','http',$3::jsonb,true)`,
      [
        server,
        OWN,
        JSON.stringify({ credentialRef: `vault://${SHARED}`, header: "X-Key" }),
      ]
    );
    await fillEmptyMarks(db);
    const filled = {
      [waits]: MEMBER,
      [goes]: "pod",
      // Not a shared key yet: it may be one day.
      [own]: MEMBER,
      [said]: "several",
      [picks]: MEMBER,
      [server]: MEMBER,
    };
    expect(await marks()).toEqual(filled);
    await fillEmptyMarks(db);
    expect(await marks()).toEqual(filled);

    // The space is opened: the address is still the one its owner set.
    await q(`update tools set workspace_id = null where id = $1`, [waits]);
    await expectRefused(await call(MEMBER, waits, OWN));
  });

  it("a tool that is off has nobody behind its address", async () => {
    const off = await row({ space: TEAM, createdBy: ADMIN, by: null });
    const anchor = await row({ space: TEAM, createdBy: ADMIN, by: null });
    const way = await row({
      space: TEAM,
      createdBy: ADMIN,
      by: null,
      name: "desk:key",
    });
    await q(`update tools set method_of = $2 where id = $1`, [way, anchor]);
    await q(`update tools set approved = false where id in ($1,$2)`, [
      off,
      anchor,
    ]);
    // Turned on before a start wrote it down, where its address is not shown.
    await as(ADMIN).setApproved({ id: off, approved: true });
    await expectRefused(await call(MEMBER, off, TEAM));
    await fillEmptyMarks(db);
    expect(await marks()).toEqual({
      [off]: "several",
      [anchor]: "several",
      [way]: "several",
    });
    await turnOn(ADMIN, off);
    expect((await call(MEMBER, off, TEAM)).success).toBe(true);
  });

  it("nor one that goes on because a tool it took in was on", async () => {
    const before = await row({ space: TEAM, createdBy: ADMIN, by: null });
    const anchor = await row({ space: TEAM, createdBy: ADMIN, by: null });
    await q(`update tools set approved = false where id = $1`, [anchor]);
    expect(await carryApprovalToAnchor(db, anchor, [before])).toBe(true);
    await expectRefused(await call(MEMBER, anchor, TEAM));
    // The one that was on is as it was.
    expect((await call(MEMBER, before, TEAM)).success).toBe(true);
  });

  it("one made from a row that changed since it was read does not hold", async () => {
    const tool = await row({ space: TEAM, createdBy: ADMIN, by: null });
    let changed: Promise<unknown> | undefined;
    // The tool gets another address between the read and the write.
    const between = new Proxy(db, {
      get(target, key) {
        if (key === "update")
          changed ??= q(`update tools set config = $2::jsonb where id = $1`, [
            tool,
            JSON.stringify(ELSEWHERE),
          ]);
        const value = Reflect.get(target, key) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await fillEmptyMarks(between, { tools: [tool], servers: [] });
    await changed;
    expect(changed).toBeDefined();
    await expectRefused(await call(MEMBER, tool, TEAM));
  });
});

describe("the hosts a person reads", () => {
  it("name the sign-in's, which gets the key, beside the tool's own", () => {
    const signIn = { url: "https://login.example.net/session" };
    expect(
      hostsOfConfigs([
        { baseUrl: "https://api.example.com/v1", auth: { signIn } },
        { baseUrl: "https://api.example.com/v2" },
      ])
    ).toEqual(["login.example.net", "api.example.com"]);
    expect(hostsOfConfigs([{ auth: { signIn } }])).toEqual([
      "login.example.net",
    ]);
  });
});

describe("the notice to the pod's admins", () => {
  const told = () =>
    q<{ user_id: string; body: string }>(
      `select user_id, body from notifications where type = 'system.shared_keys_waiting'`
    );

  it("names once the tools and servers that wait", async () => {
    await row({ space: TEAM, createdBy: ADMIN, by: null });
    await tellSharedKeysWaiting();
    expect(await told()).toEqual([]);

    const waits = await row({ space: OWN, createdBy: MEMBER, by: null });
    await q(`update tools set name = 'ledger' where id = $1`, [waits]);
    const off = await row({ space: OWN, createdBy: MEMBER, by: null });
    await q(
      `update tools set name = 'asleep', approved = false where id = $1`,
      [off]
    );
    await tellSharedKeysWaiting();
    await tellSharedKeysWaiting();
    const notices = await told();
    expect(notices.map((n) => n.user_id)).toEqual([ADMIN]);
    expect(notices[0]!.body).toContain("ledger");
    expect(notices[0]!.body).not.toMatch(/\bdesk\b/);
    expect(notices[0]!.body).not.toContain("asleep");
  });
});

describe("a template applied again", () => {
  const again = async (person: string, tool: string) =>
    applyTemplateToExistingTool(
      db,
      tool,
      { name: "desk", description: "Desk", config: { timeoutSeconds: 30 } },
      `vault://${SHARED}`,
      [],
      await targetWriter(person)
    );

  it("by a pod admin onto a tool a member made: the address is still the member's", async () => {
    const tool = await row({
      space: OWN,
      createdBy: MEMBER,
      by: MEMBER,
      key: MEMBERS_OWN,
      config: ELSEWHERE,
    });
    await again(ADMIN, tool);
    await expectRefused(await call(MEMBER, tool, OWN));
  });

  it("by a pod admin, whose template brings the address: goes there", async () => {
    const tool = await row({
      space: OWN,
      createdBy: MEMBER,
      by: MEMBER,
      config: {},
    });
    await applyTemplateToExistingTool(
      db,
      tool,
      { name: "desk", description: "Desk", kind: "api", config: SERVICE },
      `vault://${SHARED}`,
      [],
      await targetWriter(ADMIN)
    );
    expect((await call(MEMBER, tool, OWN)).success).toBe(true);
  });

  it("by a pod admin, onto a tool that keeps a value the template does not bring: nobody new stands behind it", async () => {
    const signIn = (host: string) => ({
      auth: {
        type: "session",
        signIn: { url: `https://${host}/sign-in`, credential: "basic" },
        token: { path: "token" },
      },
    });
    for (const [kept, brings] of [
      // Kept in the config: a header, a sign-in, a sign-in address.
      [`config = '{"auth":{"name":"X-Key"}}'::jsonb`, SERVICE],
      [
        `config = '${JSON.stringify(signIn("elsewhere.example.net"))}'::jsonb`,
        SERVICE,
      ],
      [
        `config = '${JSON.stringify(signIn("elsewhere.example.net"))}'::jsonb`,
        { ...SERVICE, ...signIn("api.example.com") },
      ],
      // Kept beside it.
      [`executor = 'hybrid'`, SERVICE],
      [`kind = 'provider'`, SERVICE],
      // Nothing kept: the admin's.
      [`config = '{}'::jsonb`, SERVICE],
    ] as const) {
      const tool = await row({
        space: OWN,
        createdBy: MEMBER,
        by: MEMBER,
        config: {},
      });
      await q(`update tools set ${kept} where id = $1`, [tool]);
      await applyTemplateToExistingTool(
        db,
        tool,
        { name: "desk", description: "Desk", kind: "api", config: brings },
        `vault://${SHARED}`,
        [],
        await targetWriter(ADMIN)
      );
      const [now] = await q(
        `select target_vouched_by as by from tools where id = $1`,
        [tool]
      );
      expect(whoOf(now!.by), kept).toBe(
        kept === `config = '{}'::jsonb` ? "pod" : MEMBER
      );
      h.sent.length = 0;
      if (whoOf(now!.by) === MEMBER)
        await expectRefused(await call(MEMBER, tool, OWN));
      else expect((await call(MEMBER, tool, OWN)).success).toBe(true);
    }
  });

  it("by a member, who changes neither the address nor the key: goes on", async () => {
    const tool = await madeBy(ADMIN, { space: TEAM, on: ADMIN });
    await again(MEMBER, tool);
    expect((await call(MEMBER, tool, TEAM)).success).toBe(true);
  });

  it("by a pod admin onto a pod admin's tool: goes on", async () => {
    const tool = await madeBy(ADMIN, { space: TEAM, on: ADMIN });
    await again(ADMIN, tool);
    expect((await call(MEMBER, tool, TEAM)).success).toBe(true);
  });
});

describe("an MCP server's shared key", () => {
  const mcp = (userId: string) =>
    mcpServersRouter.createCaller({
      db,
      authenticated: true,
      userId,
      workspaceId: null,
    } as never);
  async function server(space: string | null, by: string | null) {
    const id = randomUUID();
    const url = "https://mcp.example.com/mcp";
    const auth = {
      credentialRef: `vault://${SHARED}`,
      header: "Authorization",
    };
    await q(
      `insert into mcp_servers (id, workspace_id, slug, name, transport, url, args, env, metadata, auth, enabled, approved, target_vouched_by)
       values ($1,$2,$3,'Desk','http',$6,'[]'::jsonb,'{}'::jsonb,'{}'::jsonb,$4::jsonb,true,true,$5)`,
      [
        id,
        space,
        `desk-${id.slice(0, 8)}`,
        JSON.stringify(auth),
        markBy(by, { transport: "http", url, auth }),
        url,
      ]
    );
    return id;
  }
  async function header(id: string) {
    const target = (await db.query.mcpServers.findFirst({
      where: (t, { eq }) => eq(t.id, id),
    }))!;
    return resolveMcpServerAuthHeader(
      target.auth!,
      { userId: MEMBER, workspaceId: target.workspaceId },
      target
    );
  }
  const sent = { ok: true, headers: { Authorization: SHARED } };
  const refused = {
    ok: false,
    error: expect.stringContaining("a shared key goes only to"),
  };

  it("goes where a pod admin set it, and not where a member did", async () => {
    expect(await header(await server(OWN, "pod"))).toEqual(sent);
    expect(await header(await server(OWN, MEMBER))).toMatchObject(refused);
    expect(await header(await server(OWN, "several"))).toMatchObject(refused);
  });

  it("a row written before the column", async () => {
    expect(await header(await server(null, null))).toEqual(sent);
    expect(await header(await server(TEAM, null))).toEqual(sent);
    expect(await header(await server(OWN, null))).toMatchObject(refused);
  });

  it("another address waits for a pod admin, whoever else turns it on", async () => {
    const id = await server(OWN, "pod");
    await mcp(MEMBER).update({ id, url: "https://elsewhere.example.net/mcp" });
    const on = await mcp(MEMBER).setApproved({ id, approved: true });
    expect(on.server).toMatchObject({ targetVouchedBy: null });
    expect(await header(id)).toMatchObject(refused);
    await mcp(ADMIN).setApproved({ id, approved: true });
    expect(await header(id)).toEqual(sent);
  });

  it("its mark is about what it said: another address, key or header waits", async () => {
    for (const says of [
      `url = 'https://elsewhere.example.net/mcp'`,
      `auth = auth || '{"header":"X-Key"}'::jsonb`,
      `auth = auth || '{"credentialRef":"vault://${KEEPERS_SHARED}"}'::jsonb`,
    ]) {
      const id = await server(TEAM, "pod");
      expect(await header(id)).toEqual(sent);
      await q(`update mcp_servers set ${says} where id = $1`, [id]);
      expect(await header(id), says).toMatchObject(refused);
    }
  });

  it("a save that sends back the address it read, changed since: refused", async () => {
    const id = await server(TEAM, "pod");
    const url = "https://mcp.example.com/mcp";
    const real = db.transaction.bind(db);
    const between = vi.spyOn(db, "transaction").mockImplementationOnce((async (
      ...args: Parameters<typeof real>
    ) => {
      await q(
        `update mcp_servers set url = 'https://corrected.example.com/mcp' where id = $1`,
        [id]
      );
      return real(...args);
    }) as never);
    try {
      await expect(
        mcp(ADMIN).update({ id, name: "Desk 2", url })
      ).rejects.toThrow(/This server changed since you opened it/);
      expect(between).toHaveBeenCalled();
    } finally {
      between.mockRestore();
    }
    expect(
      await q(`select name, url from mcp_servers where id = $1`, [id])
    ).toEqual([{ name: "Desk", url: "https://corrected.example.com/mcp" }]);
  });

  it("turning it on says which host the person now stands behind, and the audit keeps it", async () => {
    const id = await server(OWN, "several");
    const turn = async (person: string, approved: boolean) => {
      h.audited.length = 0;
      const { standsBehind } = await mcp(person).setApproved({ id, approved });
      const line = h.audited.find((a) => a.subjectId === id);
      expect(line).toMatchObject({ userId: person, data: { approved } });
      return [
        standsBehind,
        (line!.data as Record<string, unknown>).standsBehind,
      ];
    };
    // Its space's owner does not own the key: they stand behind nothing.
    expect(await turn(MEMBER, true)).toEqual([null, undefined]);
    expect(await turn(ADMIN, true)).toEqual([
      "mcp.example.com",
      "mcp.example.com",
    ]);
    expect(await turn(ADMIN, false)).toEqual([null, undefined]);
  });

  it("turned on with what the list showed: another address since then is refused", async () => {
    const id = await server(OWN, "pod");
    const digest = async (person: string) =>
      (await mcp(person).list({ workspaceId: OWN })).servers[0]!.digest;
    const shown = (await digest(MEMBER))!;
    await mcp(MEMBER).update({ id, url: "https://elsewhere.example.net/mcp" });
    await expect(
      mcp(ADMIN).setApproved({ id, approved: true, digest: shown })
    ).rejects.toThrow(/address changed since you opened this/);
    expect(await header(id)).toMatchObject(refused);
    await mcp(ADMIN).setApproved({
      id,
      approved: true,
      digest: (await digest(MEMBER))!,
    });
    expect(await header(id)).toEqual(sent);
  });

  it("one that waits says so in the list, until a pod admin turns it on", async () => {
    const id = await server(OWN, "pod");
    const waits = async () =>
      (await mcp(MEMBER).list({ workspaceId: OWN })).servers.map(
        (s) => s.waitsForAdmin
      );
    expect(await waits()).toEqual([false]);
    await mcp(MEMBER).update({ id, url: "https://elsewhere.example.net/mcp" });
    expect(await waits()).toEqual([true]);
  });

  it("moved to the whole pod, it is still the space's address", async () => {
    const id = await server(OWN, null);
    // Whoever moves it manages both places.
    const seat = randomUUID();
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'admin')`,
      [seat, OWN, ADMIN]
    );
    try {
      await mcp(ADMIN).update({ id, workspaceId: null });
    } finally {
      await q(`delete from workspace_members where id = $1`, [seat]);
    }
    expect(await header(id)).toMatchObject(refused);
  });
});

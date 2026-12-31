/**
 * AN ACCOUNT WITH NO SEAT IS NOBODY HERE: signed in, and not of this pod. It
 * can accept an invite; it reads nothing of the pod's and changes nothing.
 *
 * EVERY query of the served router is asked, derived from the router itself,
 * with nothing and with a space open to the pod; none answers a marked row. The
 * same sweep as a member finds them (non-vacuity). A query added tomorrow joins
 * by existing. Changes are refused before any procedure runs.
 *
 * Beside it: the Hub, where a person needs a key and making one is a refused
 * change (checked here), and realtime (`room-authz.pglite.test.ts`).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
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
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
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
    eventRepository: { append: async () => undefined },
    ensureTeamPersonForMember: async () => undefined,
  };
});
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("../services/synap-ai-ceiling.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  grantSynapAiDefaultReach: vi.fn(async () => undefined),
}));

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { expectNoneFound } from "../__tests__/scan-count.js";
import {
  markServedRequest,
  NO_SEAT_REFUSED_MESSAGE,
} from "./guest-containment.js";
import { coreRouter } from "../root.js";

const OWNER = randomUUID();
const MEMBER = randomUUID();
const POD_ADMIN = randomUUID();
const OPEN = randomUUID();
const AGENT = randomUUID();
/** In every name, title and email of the pod's: found anywhere, it was read. */
const MARK = "marked-by-the-pod";

const migration = (file: string) =>
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      `../../../database/migrations/${file}`
    ),
    "utf8"
  );
const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;
const user = (id: string, email: string) =>
  q(
    `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
    [id, email, `${MARK} ${id}`]
  );

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const file of [
    "0505_grant_roles_pod_wide.sql",
    "0597_team_roles.sql",
    "0607_default_role_edits.sql",
  ])
    await h.client!.exec(migration(file));
  await user(OWNER, `owner-${MARK}@x.test`);
  await user(MEMBER, `member-${MARK}@x.test`);
  for (const [id, slug, visibility] of [
    [POD_ADMIN, "pod-admin", "members"],
    [OPEN, null, "pod_visible"],
  ])
    await q(
      `insert into workspaces (id, name, system_slug, owner_id, settings) values ($1, $2, $3, $4, jsonb_build_object('workspaceVisibility', $5::text))`,
      [id, `${MARK} ${slug ?? "open"}`, slug, OWNER, visibility]
    );
  for (const [space, who, role] of [
    [POD_ADMIN, OWNER, "owner"],
    [OPEN, OWNER, "owner"],
    [OPEN, MEMBER, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
      [space, who, role]
    );
  for (const [who, role] of [
    [OWNER, "owner"],
    [MEMBER, "member"],
  ])
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, $2)`,
      [who, role]
    );
  await q(
    `insert into entities (id, user_id, title, type, workspace_id, properties, system_data) values (gen_random_uuid(), $1, $2, 'note', $3, '{}'::jsonb, '{}'::jsonb)`,
    [OWNER, MARK, OPEN]
  );
  await q(
    `insert into documents (id, user_id, title, type, workspace_id, current_version, content_revision) values (gen_random_uuid(), $1, $2, 'markdown', $3, 1, 1)`,
    [OWNER, MARK, OPEN]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope) values (gen_random_uuid(), 'note', $1, 'kind', 'system')`,
    [MARK]
  );
  // A kind of the space: a member asking by meaning is answered with their
  // spaces' own kinds.
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, workspace_id, semantic_slug, is_active)
     values (gen_random_uuid(), 'space-note', $1, 'kind', 'workspace', $2, 'space-note', true)`,
    [MARK, OPEN]
  );
  await q(
    `insert into property_defs (id, slug, value_type) values (gen_random_uuid(), 'marked-field', 'string')`
  );
  await q(
    `insert into agents (id, name, agent_slug, owner_type, active) values ($1, $2, 'marked', 'system', true)`,
    [AGENT, MARK]
  );
  for (const table of ["views", "projects"])
    await q(
      `insert into ${table} (id, user_id, name, workspace_id) values (gen_random_uuid(), $1, $2, $3)`,
      [OWNER, MARK, OPEN]
    );
  await q(
    `insert into automations (id, created_by, name, trigger_type, workspace_id) values (gen_random_uuid(), $1, $2, 'manual', $3)`,
    [OWNER, MARK, OPEN]
  );
  await q(
    `insert into focus_sessions (id, user_id, title, workspace_id, status) values (gen_random_uuid(), $1, $2, $3, 'active')`,
    [OWNER, MARK, OPEN]
  );
  await q(
    `insert into channels (id, user_id, title, channel_type, status, workspace_id, metadata) values (gen_random_uuid(), $1, $2, 'group', 'active', $3, '{}'::jsonb)`,
    [OWNER, MARK, OPEN]
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 }))
  );
});

describe("an account with no seat", () => {
  const caller = (userId: string) => {
    const req = new Request("http://pod.test/trpc/x");
    markServedRequest(req);
    return coreRouter.createCaller({
      db: h.db,
      authenticated: true,
      userId,
      user: { id: userId },
      session: { id: "s" },
      workspaceId: null,
      req,
    } as never) as never;
  };
  const queries = Object.entries(
    (
      coreRouter as unknown as {
        _def: { procedures: Record<string, { _def: { type: string } }> };
      }
    )._def.procedures
  )
    .filter(([, p]) => p._def.type === "query")
    .map(([path]) => path);
  const at = (root: unknown, path: string) =>
    path
      .split(".")
      .reduce((o, k) => (o as Record<string, unknown>)[k], root as unknown) as (
      input?: unknown
    ) => Promise<unknown>;

  /** The queries that answered the mark, asked with nothing and with the open space. */
  async function answersMark(userId: string): Promise<string[]> {
    const as = caller(userId);
    const found: string[] = [];
    for (const path of queries) {
      for (const input of [undefined, {}, { workspaceId: OPEN }]) {
        const answer = await Promise.race([
          at(
            as,
            path
          )(input).then(
            (v) => JSON.stringify(v) ?? "",
            () => ""
          ),
          new Promise<string>((done) => setTimeout(() => done(""), 3_000)),
        ]);
        if (answer.includes(MARK)) {
          found.push(path);
          break;
        }
      }
    }
    return found;
  }

  it("reads nothing of the pod's, through any query, and changes nothing", async () => {
    const id = randomUUID();
    // Their own name carries no mark: finding it would be somebody else's row.
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, 'Nobody', 'human')`,
      [id, `${id}@x.test`]
    );
    // Non-vacuity: the sweep finds the rows for a member.
    const member = await answersMark(MEMBER);
    expect(queries.length).toBeGreaterThan(200);
    expect(member.length).toBeGreaterThan(10);
    expect(member.includes("workspaces.list")).toBe(true);

    expectNoneFound(
      await answersMark(id),
      "queries answered a row of the pod's"
    );

    const as = caller(id);
    for (const [path, input] of [
      ["workspaces.create", { name: "mine" }],
      [
        "apiKeys.create",
        {
          keyName: "k",
          scope: ["hub-protocol.read"],
          grant: { permissions: ["*"] },
        },
      ],
    ] as const)
      await expect(at(as, path)(input)).rejects.toMatchObject({
        message: NO_SEAT_REFUSED_MESSAGE,
      });
  });

  it.each<[string, unknown, string]>([
    ["profiles.list", undefined, MARK],
    ["profiles.listMulti", {}, MARK],
    ["profiles.getBySemanticSlug", { semanticSlug: "space-note" }, MARK],
    ["profiles.get", { identifier: "note" }, MARK],
    ["propertyDefs.get", { slug: "marked-field" }, "marked-field"],
    ["agents.list", {}, MARK],
    ["agents.getById", { id: AGENT }, MARK],
    // The default rows every pod has.
    ["grantRoles.list", undefined, "Viewer"],
  ])("%s answers a member, and nothing to it", async (path, input, sign) => {
    const id = randomUUID();
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, 'Nobody', 'human')`,
      [id, `${id}@x.test`]
    );
    const answer = async (userId: string) =>
      at(
        caller(userId),
        path
      )(input).then(
        (v) => JSON.stringify(v),
        (err: { code?: string }) => {
          expect(err).toMatchObject({ code: "NOT_FOUND" });
          return "";
        }
      );
    expect((await answer(MEMBER)).includes(sign)).toBe(true);
    expect((await answer(id)).includes(sign)).toBe(false);
  });
});

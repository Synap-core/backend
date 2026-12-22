/**
 * The COMMAND BAR for a key pinned to spaces (plan "one input", lane E): an
 * app's server feeds the ⌘K bar it publishes through `POST /frame/read` with
 * `{kind: "cell", typeKey: <the pod's command bar cell>}` and its own key,
 * pinned to the spaces the person granted. Before this arm such a key was
 * admitted by the fence through the ROOM arm only and every other surface was
 * refused 403 `FRAME_ROOM_ONLY`.
 *
 * Driven through the REAL hub auth door (`hubAuthMiddleware`: the W1 fence,
 * identity remap, `runWithGrant`) with REAL `grants` rows, the REAL route and
 * the REAL `frameRead` (the bar check, the lens against the grant, the cell's
 * declared reads, the log), on PGlite. Stood in: the op itself
 * (`runFrameReadOp`, `readProjectPaletteSearch`: each has its own floor
 * tests) — what is proven here is WHETHER it runs and the lens the door hands
 * it; and the key lookup (`apiKeyService`) and the guest check, as the room
 * precedent `frame-read.room.app-grant.pglite.test.ts`.
 *
 * Keys (all on behalf of OWNER, who owns spaces A, B and C):
 *   KB  space A: the ten reads of the frame floor + event.read (a space's read
 *       floor, `readsWorkspace`); space C: entity.read + event.read only.
 *   KR  space A: channel.read only (a room's app).
 *   KF  `*`, unpinned (the whole floor).
 *
 * Rows rule out:
 *  - the bar arm missing: KB's palette.search on the bar in A is 200, run in A
 *    (it was 403 FRAME_ROOM_ONLY);
 *  - the arm reaching past the bar: another cell declaring the same read is
 *    still FRAME_ROOM_ONLY, nothing logged, and with no bar named by the pod
 *    the bar's own key is refused the same way (the old refusal, the arm off);
 *  - the arm reaching past the grant: space C (granted, but not whole) and
 *    space B (not granted) are 403 FRAME_SPACE_FORBIDDEN with what it lacks,
 *    nothing run; KR (channel.read only) is refused in A;
 *  - pod-wide or no lens from KB: 403, nothing run, nothing logged (so no row
 *    of a space outside the grant can come back);
 *  - a project lens reading a space the key does not read whole: the project's
 *    spaces are narrowed to A (C is one the caller reads, non-vacuity);
 *  - a person and the full key losing their pod-wide bar read (regression);
 *  - a room read of the bar key changing.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  getApiKeyStatus: vi.fn(),
  ran: [] as Array<{ op: string; workspaceId: string | null }>,
  projectRan: [] as Array<{ op: string; spaceIds: string[] }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));
vi.mock(
  "../../../services/surfaces/frame-read-ops.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    runFrameReadOp: vi.fn(
      async (_ctx: unknown, op: string, _p: unknown, ws: string | null) => {
        h.ran.push({ op, workspaceId: ws });
        return { ran: op };
      }
    ),
    readProjectPaletteSearch: vi.fn(
      async (_ctx: unknown, _projectId: string, spaceIds: string[]) => {
        h.projectRan.push({ op: "palette.search", spaceIds: [...spaceIds] });
        return { ran: "palette.search" };
      }
    ),
  })
);

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
// Registers the grant read provider the database floors call (as the API does
// at load): otherwise a scoped grant reads deny-all, not narrowed.
import "../../../access/grant-read.js";
import { FRAME_READ_FULL } from "../../../access/grant-door-fence.js";
import { hubAuthMiddleware } from "../_middleware/auth.js";
import { registerFrameReadRoutes } from "./frame-read.js";
import type { HubHono, HubVariables } from "./_shared.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const WS_A = randomUUID();
const WS_B = randomUUID();
const WS_C = randomUUID();
const PROJECT = randomUUID(); // homed in A, uses C
const C_A = randomUUID(); // a room of A
const BAR = "cell:synap-renderers:command-bar";
const NOT_BAR = "cell:synap-renderers:notes";

const TEN_READS = FRAME_READ_FULL.map((s) => `${s}.read`);

const KEYS = {
  KB: {
    id: randomUUID(),
    scopes: [
      { permissions: [...TEN_READS, "event.read"], workspaceIds: [WS_A] },
      { permissions: ["entity.read", "event.read"], workspaceIds: [WS_C] },
    ] as Array<{ permissions: string[]; workspaceIds: string[] | null }>,
  },
  KR: {
    id: randomUUID(),
    scopes: [{ permissions: ["channel.read"], workspaceIds: [WS_A] }],
  },
  KF: {
    id: randomUUID(),
    scopes: [{ permissions: ["*"], workspaceIds: null }],
  },
} as const;
type KeyName = keyof typeof KEYS;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const BAR_DEFAULTS = '{"command-bar":"command-bar"}';

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, name, email, user_type) values ($1,'Me','owner@example.test','human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'agent@example.test','agent',$2)`,
    [AGENT, OWNER]
  );
  for (const [ws, name] of [
    [WS_A, "Space A"],
    [WS_B, "Space B"],
    [WS_C, "Space C"],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
      [ws, name, OWNER]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), ws, OWNER]
    );
  }
  await q(
    `insert into projects (id, user_id, workspace_id, name) values ($1,$2,$3,'Launch')`,
    [PROJECT, OWNER, WS_A]
  );
  await q(
    `insert into links (workspace_id, from_type, from_id, to_type, to_id, link_type)
     values ($1::uuid,'project',$2,'workspace',$3,'uses')`,
    [WS_C, PROJECT, WS_C]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title)
     values ($1,$2,$3,'group','workspace','active','Room')`,
    [C_A, OWNER, WS_A]
  );
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, role) values (gen_random_uuid(), $1, $2, 'human', 'owner')`,
    [C_A, OWNER]
  );
  // The pod's one pack names its bar (`defaults["command-bar"]`).
  await q(
    `insert into renderer_bundles (slug, version, set_sha256, react_version, source, installed_by, defaults)
     values ('synap-renderers','1.0.0','a','19','synap',$1,$2::jsonb)`,
    [OWNER, BAR_DEFAULTS]
  );
  const reads = JSON.stringify([
    { op: "palette.search" },
    { op: "search.records" },
    { op: "find.things" },
    { op: "entities.recent" },
  ]);
  for (const [key, kind] of [
    [BAR, "command-bar"],
    // Another installed cell declaring the very same reads.
    [NOT_BAR, "widget"],
  ] as const) {
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, content_kind, is_active, reads, trust_level)
       values ($1, null, 'Cell', 'frame', 'export default () => null', $2, true, $3::jsonb, 'installed')`,
      [key, kind, reads]
    );
  }
  for (const k of Object.values(KEYS)) {
    for (const scope of k.scopes) {
      await q(
        `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, workspace_ids, created_by)
         values ($1,$2,$3,$4,$5::text[],$6::uuid[],$4)`,
        [
          randomUUID(),
          k.id,
          AGENT,
          OWNER,
          `{${scope.permissions.join(",")}}`,
          scope.workspaceIds ? `{${scope.workspaceIds.join(",")}}` : null,
        ]
      );
    }
  }
}, 120_000);

beforeEach(() => {
  h.ran.length = 0;
  h.projectRan.length = 0;
  h.getApiKeyStatus.mockImplementation(async (bearer: string) => {
    const name = bearer.replace(/^synap_/, "") as KeyName;
    return {
      status: "valid",
      record: {
        id: KEYS[name].id,
        userId: AGENT,
        linkedUserId: OWNER,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
        keyType: "hub_inbound",
        workspaceId: null,
        expiresAt: null,
      },
    };
  });
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  registerFrameReadRoutes(hub);
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

interface Body {
  error?: string;
  code?: string;
  missing?: string[];
  [k: string]: unknown;
}

async function frame(key: KeyName, body: Record<string, unknown>) {
  const res = await app().request("/api/hub/frame/read", {
    method: "POST",
    headers: {
      authorization: `Bearer synap_${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Body = {};
  try {
    parsed = JSON.parse(text) as Body;
  } catch {
    /* a non-JSON answer is asserted on by status */
  }
  return { status: res.status, body: parsed, text };
}

/** A person's own session: the route with no key and no grant in force. */
async function personFrame(body: Record<string, unknown>) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerFrameReadRoutes(hub);
  const res = await hub.request("/frame/read", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text() };
}

const palette = (extra: Record<string, unknown> = {}) => ({
  surface: { kind: "cell", typeKey: BAR },
  op: "palette.search",
  params: { query: "acme" },
  ...extra,
});

const logCount = async () =>
  Number(
    (await q<{ n: string }>(`select count(*)::text as n from frame_read_log`))
      .rows[0]!.n
  );

describe("the command bar for a key pinned to spaces, never wider than its grant", () => {
  it("KB reads the bar's palette.search in a space it reads whole: 200, run in that space", async () => {
    const r = await frame("KB", palette({ workspaceId: WS_A }));
    expect(r.status, r.text).toBe(200);
    expect(h.ran).toEqual([{ op: "palette.search", workspaceId: WS_A }]);
  });

  it("another cell declaring the same read is still refused FIRST (room only), nothing logged, nothing run", async () => {
    const before = await logCount();
    const r = await frame(
      "KB",
      palette({
        surface: { kind: "cell", typeKey: NOT_BAR },
        workspaceId: WS_A,
      })
    );
    expect(r.status, r.text).toBe(403);
    expect(r.body.code).toBe("FRAME_ROOM_ONLY");
    expect(await logCount()).toBe(before);
    expect(h.ran).toEqual([]);
  });

  it("without the arm (the pod names no command bar), the bar's own read is the old refusal", async () => {
    await q(`update renderer_bundles set defaults = '{}'::jsonb`);
    try {
      const r = await frame("KB", palette({ workspaceId: WS_A }));
      expect(r.status, r.text).toBe(403);
      expect(r.body.code).toBe("FRAME_ROOM_ONLY");
      expect(h.ran).toEqual([]);
    } finally {
      await q(`update renderer_bundles set defaults = $1::jsonb`, [
        BAR_DEFAULTS,
      ]);
    }
  });

  it("KB in a space it is granted but does not read whole (C): 403 naming what it lacks there, nothing run", async () => {
    const r = await frame("KB", palette({ workspaceId: WS_C }));
    expect(r.status, r.text).toBe(403);
    expect(r.body.code).toBe("FRAME_SPACE_FORBIDDEN");
    expect(r.body.missing).toEqual(
      expect.arrayContaining(["document.read", "channel.read"])
    );
    expect(r.body.missing).not.toContain("entity.read");
    expect(h.ran).toEqual([]);
  });

  it("KB in a space outside its grant (B): 403, nothing run", async () => {
    const r = await frame("KB", palette({ workspaceId: WS_B }));
    expect(r.status, r.text).toBe(403);
    expect(r.body.code).toBe("FRAME_SPACE_FORBIDDEN");
    expect(h.ran).toEqual([]);
  });

  it("KB pod-wide, or with no lens: 403, nothing run, nothing logged (no row of another space can come back)", async () => {
    const before = await logCount();
    for (const body of [
      palette({ workspaceId: WS_A, podWide: true }),
      palette({ podWide: true }),
      palette(),
    ]) {
      const r = await frame("KB", body);
      expect(r.status, r.text).toBe(403);
      expect(r.body.code).toBe("FRAME_SPACE_FORBIDDEN");
    }
    expect(h.ran).toEqual([]);
    expect(h.projectRan).toEqual([]);
    expect(await logCount()).toBe(before);
  });

  it("KR (channel.read only) is admitted to the bar but reads it in no space: 403 naming what it lacks", async () => {
    const r = await frame("KR", palette({ workspaceId: WS_A }));
    expect(r.status, r.text).toBe(403);
    expect(r.body.code).toBe("FRAME_SPACE_FORBIDDEN");
    expect(r.body.missing).toEqual(expect.arrayContaining(["entity.read"]));
    expect(r.body.missing).not.toContain("channel.read");
    expect(h.ran).toEqual([]);
  });

  it("a project lens reads only the project's spaces the key reads whole (A, never C)", async () => {
    // Non-vacuity: without the arm's narrowing, KB's caller spaces of the
    // project include C (it is granted there and the person owns it).
    const { readCallerProjectSpaces } =
      await import("../../../services/surfaces/frame-read.js");
    const { runWithGrant } = await import("@synap/database");
    const grant = {
      scopes: KEYS.KB.scopes.map((s) => ({ ...s })),
      clientId: null,
    } as never;
    const unnarrowed = await runWithGrant(grant, () =>
      readCallerProjectSpaces(
        { userId: OWNER, agentUserId: AGENT, grant } as never,
        PROJECT
      )
    );
    expect(unnarrowed).toEqual(expect.arrayContaining([WS_A, WS_C]));

    const r = await frame("KB", palette({ projectId: PROJECT }));
    expect(r.status, r.text).toBe(200);
    expect(h.projectRan).toEqual([{ op: "palette.search", spaceIds: [WS_A] }]);
  });

  it("a person and the full key read the bar pod-wide as before", async () => {
    const person = await personFrame(
      palette({ workspaceId: WS_A, podWide: true })
    );
    expect(person.status, person.text).toBe(200);
    const full = await frame(
      "KF",
      palette({ workspaceId: WS_A, podWide: true })
    );
    expect(full.status, full.text).toBe(200);
    expect(h.ran).toEqual([
      { op: "palette.search", workspaceId: null },
      { op: "palette.search", workspaceId: null },
    ]);
  });

  it("a room read of the bar's key is unchanged", async () => {
    const r = await frame("KB", {
      surface: { kind: "room", channelId: C_A },
      op: "chat.channel",
      params: { channelId: C_A },
    });
    expect(r.status, r.text).toBe(200);
    expect(h.ran).toEqual([{ op: "chat.channel", workspaceId: WS_A }]);
  });
});

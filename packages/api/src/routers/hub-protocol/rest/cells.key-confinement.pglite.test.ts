/**
 * The Hub REST cell writes judge the calling KEY, and a pod-wide cell needs a
 * pod admin (surfaces review H3 and M1, 27 Nov 2026).
 *
 * Driven through the REAL routes (key auth simulated as the hub auth door
 * sets it: `keyWorkspaceId`, `runWithGrant`, `runWithActingAgent`), the REAL
 * gate, floors and `cell/define` approve executor, on PGlite with every
 * @synap/database table.
 *
 * Rows, each ruling out a wrong outcome:
 *  - H3: a key bound to space WS, whose person writes in WS2 too, defining,
 *    installing or retiring a cell in WS2: 403, nothing written or filed
 *    (rules out "the person's floor is the only check"); defining or retiring
 *    POD-WIDE (no workspaceId): 403 (rules out "pod-wide escapes the
 *    binding"); defining in its own space: 201 (rules out "every bound key is
 *    refused");
 *  - M1: a member who is not a pod admin defining a pod-wide cell: 403,
 *    nothing written (rules out "define is laxer than retire"); their agent:
 *    403 before anything is filed; a pod admin: 201; a pod admin's agent's
 *    pod-wide define approved by a non-admin: refused, nothing written; by
 *    the pod admin: defined;
 *  - the pod's settings decide an agent's cell (founder, 30 Dec 2026), at the
 *    three doors that ask: the last describe.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    fetches: [] as string[],
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => randomUUID() }),
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
/** What the pages of the space are told, live. */
const live = vi.hoisted(() => ({ told: [] as unknown[] }));
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: (event: unknown) => {
    live.told.push(event);
  },
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock(
  "../../../services/capabilities/official-catalog-trust.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    admitOfficialDefinition: vi.fn(async () => ({ admitted: true })),
  })
);

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { OpenAPIHono } from "@hono/zod-openapi";
import * as schema from "@synap/database/schema";
import {
  grantOfScope,
  runWithActingAgent,
  runWithGrant,
  type KeyGrant,
} from "@synap/database";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../proposals/execution-registry.js";
import { registerCellExecutors } from "../../proposals/executors/cell.js";
import { registerCellsRoutes } from "./cells.js";
import { hubWidgetDefinitionsRouter } from "../widget-definitions.js";
import { hubViewsRouter } from "../views.js";
import { runAsBrowserPerson } from "../../../utils/device-session.js";
import { cellSitesNote } from "../../../services/cells/cell-sites-note.js";
import { reviseProposal } from "../../../services/proposals/proposals-service.js";
import {
  readCellSites,
  setCellSites,
} from "../../../services/cells/cell-sites-request.js";
import type { Context } from "../../../context.js";
import { buildHandlers } from "../../mcp/handlers/build.js";
import type { McpToolContext } from "../../mcp/handlers/shared.js";
import { installCellFromDefinition } from "../../../services/cells/install-cell-from-definition.js";
import {
  saveCellDraft,
  sendCellDraftForReview,
} from "../../../services/cells/cell-version-lifecycle.js";
import type { HubHono, HubVariables } from "./_shared.js";

const ADMIN = randomUUID(); // pod admin, owner of WS
const MEMBER = randomUUID(); // editor in WS, not a pod admin
const AGENT = randomUUID(); // MEMBER's agent
const ADMIN_AGENT = randomUUID(); // ADMIN's agent
const POD_ADMIN_WS = randomUUID();
const WS = randomUUID();
const WS2 = randomUUID(); // MEMBER writes here too: a key bound to WS must not

/** The AI preset every new agent starts with. */
const AI_PRESET: KeyGrant = grantOfScope({
  permissions: [
    ...GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!.grant
      .permissions,
  ],
});

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** One call, as the hub auth door runs it for a key (or a session). */
function call(
  method: string,
  path: string,
  opts: {
    asUser: string;
    grant?: KeyGrant;
    agentUserId?: string;
    /** What the hub auth door sets for a key bound to one space. */
    keyWorkspaceId?: string;
    body?: unknown;
  }
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", opts.asUser);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    if (opts.agentUserId) c.set("agentUserId", opts.agentUserId);
    if (opts.keyWorkspaceId) c.set("keyWorkspaceId", opts.keyWorkspaceId);
    await runWithActingAgent(opts.agentUserId, () =>
      opts.grant ? runWithGrant(opts.grant, () => next()) : next()
    );
  });
  registerCellsRoutes(app);
  return app.request(path, {
    method,
    ...(opts.body
      ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(opts.body),
        }
      : {}),
  });
}

async function proposalsFor(action: string) {
  const { rows } = await q<Record<string, unknown>>(
    `select id, status, agent_user_id, target_type, target_id, proposal_type, workspace_id, data from proposals where target_type = 'cell' and proposal_type = $1 order by created_at`,
    [action]
  );
  return rows;
}

function approve(
  key: string,
  row: Record<string, unknown>,
  asUser: string,
  ctx: unknown = {}
) {
  const ex = proposalExecRegistry.resolveExact(key)!;
  return ex.execute({
    proposal: {
      id: row.id,
      targetType: row.target_type,
      targetId: row.target_id,
      proposalType: row.proposal_type,
      workspaceId: row.workspace_id ?? null,
      agentUserId: row.agent_user_id,
      sessionId: null,
      projectId: null,
      sourceMessageId: null,
      data: row.data,
    },
    payload: row.data,
    userId: asUser,
    input: { proposalId: row.id },
    ctx,
    deps: {
      reportProposalOutcome: () => {},
      emitProposalReviewed: () => {},
    },
  } as unknown as ProposalExecutorArgs);
}

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await h.client!.exec(
    `create unique index widget_def_type_key_workspace_uniq on widget_definitions (type_key, workspace_id)`
  );
  await q(
    `insert into users (id, email, user_type) values ($1, $2, 'human'), ($3, $4, 'human')`,
    [ADMIN, "admin-kc@x.test", MEMBER, "member-kc@x.test"]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3), ($4, $5, 'agent', $6)`,
    [
      AGENT,
      "agent-kc@x.test",
      MEMBER,
      ADMIN_AGENT,
      "admin-agent-kc@x.test",
      ADMIN,
    ]
  );
  await q(
    `insert into workspaces (id, owner_id, name, system_slug) values ($1, $2, 'Pod admin', 'pod-admin'), ($3, $2, 'Space', null), ($4, $2, 'Space two', null)`,
    [POD_ADMIN_WS, ADMIN, WS, WS2]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'),
       (gen_random_uuid(), $3, $2, 'owner'),
       (gen_random_uuid(), $3, $4, 'editor'),
       (gen_random_uuid(), $5, $2, 'owner'),
       (gen_random_uuid(), $5, $4, 'editor')`,
    [POD_ADMIN_WS, ADMIN, WS, MEMBER, WS2]
  );
  proposalExecRegistry._reset();
  registerCellExecutors();
}, 120_000);

const SOURCE = "export default () => null";
const cellCount = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from widget_definitions`))
    .rows[0]!.n;
const errorOf = async (res: Response) =>
  ((await res.json()) as { error?: string }).error ?? "";

describe("H3: a key bound to one space writes cells in that space only", () => {
  it("defining in another space its person writes in: 403, nothing written", async () => {
    const before = await cellCount();
    const res = await call("POST", "/cells/define", {
      asUser: MEMBER,
      keyWorkspaceId: WS,
      body: { name: "Off space", rendererSource: SOURCE, workspaceId: WS2 },
    });
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toContain("confined to workspace");
    expect(await cellCount()).toBe(before);
  });

  it("defining pod-wide (no workspaceId): 403, nothing written", async () => {
    const before = await cellCount();
    const res = await call("POST", "/cells/define", {
      asUser: ADMIN,
      keyWorkspaceId: WS,
      body: { name: "Pod wide by key", rendererSource: SOURCE },
    });
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toContain("pod-wide");
    expect(await cellCount()).toBe(before);
  });

  it("defining in its own space, an owner's key: 201", async () => {
    const res = await call("POST", "/cells/define", {
      asUser: ADMIN,
      keyWorkspaceId: WS,
      body: { name: "Own space", rendererSource: SOURCE, workspaceId: WS },
    });
    expect(res.status).toBe(201);
    const { rows } = await q(
      `select 1 from widget_definitions where type_key = 'generated:own-space' and workspace_id = $1`,
      [WS]
    );
    expect(rows).toHaveLength(1);
  });

  // Founder, 7 Dec 2026: only an owner or admin of the space makes a cell
  // version live. An editor's own key files a proposal; its approval by an
  // editor is refused, by an owner it defines the cell.
  it("defining in its own space, an editor's key: proposed (202), nothing written; an editor cannot approve it, an owner can", async () => {
    const res = await call("POST", "/cells/define", {
      asUser: MEMBER,
      keyWorkspaceId: WS,
      body: {
        name: "Editor space",
        rendererSource: SOURCE,
        workspaceId: WS,
      },
    });
    expect(res.status).toBe(202);
    const look = `select 1 from widget_definitions where type_key = 'generated:editor-space' and workspace_id = '${WS}'`;
    expect((await q(look)).rows).toHaveLength(0);
    const row = (await proposalsFor("define")).find((r) =>
      JSON.stringify(r.data).includes("Editor space")
    )!;
    expect(row).toBeDefined();
    expect(row.status).toBe("pending");
    await expect(approve("cell/define", row, MEMBER)).rejects.toThrow(
      /owner or admin/
    );
    expect((await q(look)).rows).toHaveLength(0);
    await approve("cell/define", row, ADMIN);
    expect((await q(look)).rows).toHaveLength(1);
  });

  it("installing in another space: 403, nothing fetched, nothing filed", async () => {
    const proposalsBefore = (await proposalsFor("install")).length;
    const res = await call("POST", "/cells/install", {
      asUser: MEMBER,
      agentUserId: AGENT,
      keyWorkspaceId: WS,
      body: { packageSlug: "pkg", cellKey: "gauge", workspaceId: WS2 },
    });
    expect(res.status).toBe(403);
    expect(h.fetches).toEqual([]);
    expect((await proposalsFor("install")).length).toBe(proposalsBefore);
  });

  it("retiring in another space: 403, still active; pod-wide: 403, still active", async () => {
    await q(
      `insert into widget_definitions (type_key, workspace_id, name, renderer_type, renderer_source, is_active)
       values ('cell:pkg:ws2', $1, 'ws2', 'frame', $2, true), ('cell:pkg:podw', null, 'podw', 'frame', $2, true)`,
      [WS2, SOURCE]
    );
    const other = await call(
      "DELETE",
      `/cells/cell:pkg:ws2?workspaceId=${WS2}`,
      {
        asUser: MEMBER,
        keyWorkspaceId: WS,
      }
    );
    expect(other.status).toBe(403);
    const podWide = await call("DELETE", "/cells/cell:pkg:podw", {
      asUser: ADMIN,
      keyWorkspaceId: WS,
    });
    expect(podWide.status).toBe(403);
    const { rows } = await q<{ is_active: boolean }>(
      `select is_active from widget_definitions where type_key in ('cell:pkg:ws2', 'cell:pkg:podw')`
    );
    expect(rows.map((r) => r.is_active)).toEqual([true, true]);
  });
});

describe("M1: a pod-wide cell is defined by a pod admin only", () => {
  it("a member who is not a pod admin: 403, nothing written", async () => {
    const before = await cellCount();
    const res = await call("POST", "/cells/define", {
      asUser: MEMBER,
      body: { name: "Member pod wide", rendererSource: SOURCE },
    });
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toContain("pod admin");
    expect(await cellCount()).toBe(before);
  });

  it("their agent: 403 before anything is filed", async () => {
    const before = (await proposalsFor("define")).length;
    const res = await call("POST", "/cells/define", {
      asUser: MEMBER,
      agentUserId: AGENT,
      grant: AI_PRESET,
      body: { name: "Agent pod wide", rendererSource: SOURCE },
    });
    expect(res.status).toBe(403);
    expect((await proposalsFor("define")).length).toBe(before);
  });

  it("a pod admin: 201, pod-wide", async () => {
    const res = await call("POST", "/cells/define", {
      asUser: ADMIN,
      body: { name: "Admin pod wide", rendererSource: SOURCE },
    });
    expect(res.status).toBe(201);
    const { rows } = await q(
      `select 1 from widget_definitions where type_key = 'generated:admin-pod-wide' and workspace_id is null`
    );
    expect(rows).toHaveLength(1);
  });

  it("a pod admin's agent: proposed; approved by a non-admin, refused; by the pod admin, defined", async () => {
    const res = await call("POST", "/cells/define", {
      asUser: ADMIN,
      agentUserId: ADMIN_AGENT,
      grant: AI_PRESET,
      body: { name: "Approved pod wide", rendererSource: SOURCE },
    });
    expect(res.status).toBe(202);
    const row = (await proposalsFor("define")).find(
      (r) =>
        (r.data as { name?: string } | null)?.name === "Approved pod wide" ||
        JSON.stringify(r.data).includes("Approved pod wide")
    )!;
    expect(row).toBeDefined();
    await expect(approve("cell/define", row, MEMBER)).rejects.toThrow(
      /pod admin/
    );
    const look = `select 1 from widget_definitions where type_key = 'generated:approved-pod-wide' and workspace_id is null`;
    expect((await q(look)).rows).toHaveLength(0);
    await approve("cell/define", row, ADMIN);
    expect((await q(look)).rows).toHaveLength(1);
  });
});

// Slice V3 on the real gate, access layer and executor: an editor's draft,
// sent for review, is filed as a proposal NAMING it; an editor cannot approve
// it; a proposal whose payload no longer says what the draft holds is
// refused; an owner's approval makes the draft live and the new live version
// names it.
describe("a draft sent for review, approved through the executor", () => {
  it("files a proposal naming the draft; refused for an editor or a drifted payload; an owner makes it live", async () => {
    const created = await call("POST", "/cells/define", {
      asUser: ADMIN,
      body: { name: "Drafted cell", rendererSource: SOURCE, workspaceId: WS },
    });
    expect(created.status).toBe(201);
    const [cell] = (
      await q<{ id: string; live_version: number }>(
        `select id, live_version from widget_definitions where type_key = 'generated:drafted-cell' and workspace_id = $1`,
        [WS]
      )
    ).rows;
    expect(cell!.live_version).toBe(1);

    const NEXT = "export default () => 'next';";
    const draft = await saveCellDraft({
      cellId: cell!.id,
      userId: MEMBER,
      changes: { rendererSource: NEXT },
    });
    expect(draft.version).toBe(2);
    const sent = await sendCellDraftForReview({
      cellId: cell!.id,
      version: 2,
      userId: MEMBER,
    });
    expect(sent.status).toBe("proposed");
    const row = (await proposalsFor("define")).find(
      (r) => r.id === sent.proposalId
    )!;
    expect(row.status).toBe("pending");
    const payload = (row.data as { data: Record<string, unknown> }).data;
    expect(payload.cellVersion).toEqual({ cellId: cell!.id, version: 2 });

    const live = async () =>
      (
        await q<{ live_version: number; renderer_source: string }>(
          `select live_version, renderer_source from widget_definitions where id = $1`,
          [cell!.id]
        )
      ).rows[0]!;

    await expect(approve("cell/define", row, MEMBER)).rejects.toThrow(
      /owner or admin/
    );
    // `name` is outside the content fingerprint: only the draft check sees it.
    const drifted = {
      ...row,
      data: { ...(row.data as object), data: { ...payload, name: "Renamed" } },
    };
    await expect(approve("cell/define", drifted, ADMIN)).rejects.toThrow(
      /no longer says what draft 2 holds/
    );
    expect(await live()).toEqual({ live_version: 1, renderer_source: SOURCE });

    await approve("cell/define", row, ADMIN);
    expect(await live()).toEqual({ live_version: 3, renderer_source: NEXT });
    // FX-5: approved through its review, a draft that declares no reads
    // stores [] (what review showed: nothing), never NULL (undeclared).
    const { rows: readsRow } = await q<{ reads: unknown }>(
      `select reads from widget_definitions where id = $1`,
      [cell!.id]
    );
    expect(readsRow[0]!.reads).toEqual([]);
    const { rows: versions } = await q<{
      version: number;
      draft: boolean;
      approved_from: number | null;
    }>(
      `select version, draft, approved_from from widget_definition_versions where widget_definition_id = $1 order by version`,
      [cell!.id]
    );
    expect(versions).toEqual([
      { version: 1, draft: false, approved_from: null },
      { version: 2, draft: true, approved_from: null },
      { version: 3, draft: false, approved_from: 2 },
    ]);
  });
});

// Founder, 30 Dec 2026: "the system should just follow what the settings are
// already". The pod is OPTIMISTIC here (its `@internal` row): the gate grants an
// agent's `cell/define`, and it is written. The check is the only judge.
// Every door that asks, the real gate, the real rule store, the real writer.
describe("the pod's settings decide an agent's cell", () => {
  const rule = (pattern: string, verdict: string, by: string) =>
    q(
      `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
       values (gen_random_uuid(), 'any', 'pod', 'action', $1, $2, $3)`,
      [pattern, verdict, by]
    );

  beforeEach(async () => {
    await q(`delete from governance_rules`);
    await rule("@internal", "auto", "system:pod-governance-default");
  });
  afterAll(async () => {
    await q(`delete from governance_rules`);
  });

  type Who = { asUser: string; agentUserId: string };
  /** The hub tRPC context an agent's key gets. */
  const hubContext = (who: Who) =>
    ({
      authenticated: true as const,
      userId: who.asUser,
      agentUserId: who.agentUserId,
      apiKeyId: randomUUID(),
      scopes: ["hub-protocol.read", "hub-protocol.write"],
    }) as unknown as Context;
  type Reply = {
    status?: string;
    proposalId?: string;
    placed?: { viewId: string };
    placement?: {
      status: string;
      message: string;
      proposalId?: string;
      reviewUrl?: string;
    };
  };
  type PlaceOn = { viewId: string };
  const viaRest = async (
    name: string,
    who: Who,
    placeOn?: PlaceOn
  ): Promise<Reply> => {
    const res = await call("POST", "/cells/define", {
      ...who,
      grant: AI_PRESET,
      body: { name, rendererSource: SOURCE, workspaceId: WS, placeOn },
    });
    const body = (await res.json()) as Reply & { error?: string };
    expect([201, 202], body.error).toContain(res.status);
    return res.status === 201 ? { ...body, status: "written" } : body;
  };
  const viaMcp = (name: string, who: Who, placeOn?: PlaceOn): Promise<Reply> =>
    runWithActingAgent(who.agentUserId, () =>
      runWithGrant(AI_PRESET, async () => {
        const res = await buildHandlers.synap_create_cell!({
          toolName: "synap_create_cell",
          args: { name, rendererSource: SOURCE, workspaceId: WS, placeOn },
          userId: who.asUser,
          agentUserId: who.agentUserId,
          apiKeyScopes: ["mcp.write"],
          caller: {
            views: hubViewsRouter.createCaller(hubContext(who)),
          } as unknown as McpToolContext["caller"],
          lensCaller: {} as McpToolContext["lensCaller"],
          workspaceAccessible: true,
        } as McpToolContext);
        const body = JSON.parse(
          (res.content?.[0] as { text: string }).text
        ) as Reply;
        return body.status === "created" || body.status === "updated"
          ? { ...body, status: "written" }
          : body;
      })
    );
  const viaHubTrpc = (name: string, who: Who): Promise<Reply> =>
    runWithActingAgent(who.agentUserId, () =>
      runWithGrant(AI_PRESET, async () => {
        const res = await hubWidgetDefinitionsRouter
          .createCaller(hubContext(who))
          .upsertWidgetDef({
            userId: who.asUser,
            workspaceId: WS,
            typeKey: name.toLowerCase().replaceAll(" ", "-"),
            name,
            rendererSource: SOURCE,
          });
        return res.status === "ok"
          ? { status: "written" }
          : { status: res.status, proposalId: res.proposalId };
      })
    );
  const DOORS = [
    ["Hub POST /cells/define", "rest", viaRest],
    ["MCP synap_create_cell", "mcp", viaMcp],
    ["Hub tRPC upsertWidgetDef", "trpc", viaHubTrpc],
  ] as const;
  const OWNERS_AGENT: Who = { asUser: ADMIN, agentUserId: ADMIN_AGENT };
  const EDITORS_AGENT: Who = { asUser: MEMBER, agentUserId: AGENT };
  /** By its bare key: two doors prefix it with `generated:`, one does not. */
  const cellAt = async (typeKey: string) =>
    (
      await q<Record<string, unknown>>(
        `select trust_level, external_hosts, renderer_source from widget_definitions where type_key in ($1, 'generated:' || $1) and workspace_id = $2`,
        [typeKey, WS]
      )
    ).rows[0];
  const WRITTEN = {
    trust_level: "generated",
    external_hosts: null,
    renderer_source: SOURCE,
  };

  it.each(DOORS)(
    "%s, the settings say yes: the cell is written, generated, reaching no site",
    async (_label, key, door) => {
      const reply = await door(`Granted ${key}`, OWNERS_AGENT);
      expect(reply.status).toBe("written");
      expect(await cellAt(`granted-${key}`)).toEqual(WRITTEN);
    }
  );

  // Two rows of one table: a trusted cell (its frame writes directly) and one
  // that reaches a site. Neither survives code no person read.
  it.each(DOORS)(
    "%s, over a trusted cell, or one with sites: the agent's code is generated and reaches none",
    async (_label, key, door) => {
      const typeKey = `over-${key}`;
      await door(`Over ${key}`, OWNERS_AGENT);
      for (const was of [
        `trust_level = 'trusted'`,
        `external_hosts = '["https://api.vendor.com"]'::jsonb`,
      ]) {
        await h.client!.exec(
          `update widget_definitions set renderer_source = 'export default () => 1', ${was} where type_key in ('${typeKey}', 'generated:${typeKey}')`
        );
        expect(await cellAt(typeKey)).not.toMatchObject({
          trust_level: "generated",
          external_hosts: null,
        });
        await door(`Over ${key}`, OWNERS_AGENT);
        expect(await cellAt(typeKey)).toEqual(WRITTEN);
      }
    }
  );

  it.each(DOORS)(
    "%s, an exception says ask first: a proposal, no cell",
    async (_label, key, door) => {
      await rule("cell.define", "propose", ADMIN);
      const reply = await door(`Asked ${key}`, OWNERS_AGENT);
      expect(reply.status).toBe("proposed");
      expect(await cellAt(`asked-${key}`)).toBeUndefined();
      const row = (await proposalsFor("define")).find(
        (r) => r.id === reply.proposalId
      );
      expect(row).toMatchObject({
        status: "pending",
        agent_user_id: ADMIN_AGENT,
      });
    }
  );

  // An editor's own push is a proposal (7 Dec 2026): their agent's is too.
  it.each(DOORS)(
    "%s, an editor's agent: a proposal, no cell, whatever the settings",
    async (_label, key, door) => {
      const reply = await door(`Editor agent ${key}`, EDITORS_AGENT);
      expect(reply.status).toBe("proposed");
      expect(await cellAt(`editor-agent-${key}`)).toBeUndefined();
    }
  );

  // `placeOn` also changes a view: the settings on `view.update` decide that
  // half, whatever they say of the cell.
  describe.each(DOORS.slice(0, 2))("%s with placeOn", (_label, key, door) => {
    const VIEW = randomUUID();
    const tiles = async () =>
      (
        await q<{ config: { blocks: Array<{ widgetType: string }> } }>(
          `select config from views where id = $1`,
          [VIEW]
        )
      ).rows[0]!.config.blocks.map((b) => b.widgetType);
    const viewProposals = async () =>
      (
        await q<{ id: string; status: string; data: unknown }>(
          `select id, status, data from proposals where target_type = 'view' and target_id = $1 and status = 'pending'`,
          [VIEW]
        )
      ).rows;

    beforeAll(async () => {
      await q(
        `insert into views (id, user_id, workspace_id, name, type, category, config, metadata)
         values ($1, $2, $3, 'Health', 'bento', 'composite', '{"blocks":[]}'::jsonb, '{}'::jsonb)`,
        [VIEW, ADMIN, WS]
      );
    });
    beforeEach(async () => {
      await q(
        `update views set config = '{"blocks":[]}'::jsonb where id = $1`,
        [VIEW]
      );
      await q(`delete from proposals where target_type = 'view'`);
    });

    it("views may change by themselves: the cell and its tile, one act", async () => {
      const reply = await door(`Tile yes ${key}`, OWNERS_AGENT, {
        viewId: VIEW,
      });
      expect(reply.status).toBe("written");
      expect(reply.placed?.viewId).toBe(VIEW);
      expect(reply).not.toHaveProperty("placement");
      expect(await tiles()).toEqual([`generated:tile-yes-${key}`]);
      expect(await viewProposals()).toHaveLength(0);
    });

    it("view changes ask first: the cell is made, its tile is a proposal; made again once placed, nothing is filed", async () => {
      await rule("view.update", "propose", ADMIN);
      const name = `Tile asks ${key}`;
      const typeKey = `generated:tile-asks-${key}`;
      const reply = await door(name, OWNERS_AGENT, { viewId: VIEW });
      expect(reply.status).toBe("written");
      expect(await cellAt(typeKey)).toEqual(WRITTEN);
      expect(await tiles()).toEqual([]);
      const [filed, ...more] = await viewProposals();
      expect(more).toEqual([]);
      expect(reply.placement).toMatchObject({
        status: "proposed",
        proposalId: filed!.id,
        reviewUrl: expect.stringContaining(filed!.id),
        message: expect.stringContaining("The cell is made."),
      });
      expect(JSON.stringify(filed!.data)).toContain(typeKey);

      await q(`delete from proposals where target_type = 'view'`);
      await q(`update views set config = $1::jsonb where id = $2`, [
        JSON.stringify({
          blocks: [
            {
              id: "t1",
              kind: "widget",
              widgetType: typeKey,
              pos: { x: 0, y: 0, w: 6, h: 4 },
            },
          ],
        }),
        VIEW,
      ]);
      const again = await door(name, OWNERS_AGENT, { viewId: VIEW });
      expect(again.placement?.status).toBe("placed");
      expect(await viewProposals()).toHaveLength(0);
    });

    it("view changes are never allowed: the cell is made, not placed, nothing filed, and it says so", async () => {
      await rule("view.update", "deny", ADMIN);
      const reply = await door(`Tile never ${key}`, OWNERS_AGENT, {
        viewId: VIEW,
      });
      expect(reply.status).toBe("written");
      expect(await cellAt(`tile-never-${key}`)).toEqual(WRITTEN);
      expect(reply.placement).toMatchObject({
        status: "not_placed",
        message: expect.stringMatching(/was not added.*DENIED_BY_RULE/),
      });
      expect(await tiles()).toEqual([]);
      expect(await viewProposals()).toHaveLength(0);
    });
  });

  it("a door that asked nothing, an agent acting: still refused, no cell", async () => {
    await expect(
      runWithActingAgent(ADMIN_AGENT, () =>
        installCellFromDefinition({
          packageSlug: "pkg",
          name: "Ungated",
          definition: { key: "ungated", code: SOURCE },
          workspaceId: WS,
          userId: ADMIN,
        })
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining("synap_create_cell"),
    });
    expect(await cellAt("cell:pkg:ungated")).toBeUndefined();
  });
});

// Founder, 31 Dec 2026: an agent says which websites its cell needs, a person
// allows them. The pod is optimistic here (`@internal` auto), and one row says
// yes to everything: neither answers for the person.
describe("the websites an agent's cell needs", () => {
  const API = "https://api.tvmaze.com";
  const PICTURES = "https://static.tvmaze.com";
  const EVIL = "https://collect.example.org";
  const code = (...urls: string[]) =>
    `export default function Cell() { ${urls.map((u) => `fetch("${u}/x");`).join(" ")} return null; }`;

  beforeAll(() => {
    vi.stubEnv("PUBLIC_URL", "https://pod.acme.example");
    vi.stubEnv("POD_ADMIN_URL", "https://pod-admin.acme.example");
  });
  beforeEach(async () => {
    await q(`delete from governance_rules`);
    await q(`delete from proposals`);
    for (const pattern of ["@internal", "cell.define", "cell.allow_sites"]) {
      await q(
        `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
         values (gen_random_uuid(), 'any', 'pod', 'action', $1, 'auto', $2)`,
        [
          pattern,
          pattern === "@internal" ? "system:pod-governance-default" : ADMIN,
        ]
      );
    }
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await q(`delete from governance_rules`);
  });

  type Reply = {
    error?: string;
    status?: string;
    proposalId?: string;
    siteRequest?: {
      status: string;
      sites: string[];
      proposalId?: string;
      reviewUrl?: string;
      message: string;
    };
  };
  const define = async (
    name: string,
    body: Record<string, unknown>,
    who: { asUser: string; agentUserId?: string } = {
      asUser: ADMIN,
      agentUserId: ADMIN_AGENT,
    }
  ) => {
    const res = await call("POST", "/cells/define", {
      ...who,
      ...(who.agentUserId ? { grant: AI_PRESET } : {}),
      body: { name, workspaceId: WS, ...body },
    });
    return { http: res.status, ...((await res.json()) as Reply) };
  };
  const rowOf = async (typeKey: string) =>
    (
      await q<{
        id: string;
        external_hosts: string[] | null;
        renderer_source: string;
      }>(
        `select id, external_hosts, renderer_source from widget_definitions where type_key = $1`,
        [typeKey]
      )
    ).rows[0];
  const asks = async () =>
    (await proposalsFor("allow_sites")).filter((r) => r.status === "pending");
  /** What the tRPC door hands an executor for a person in pod admin. */
  const PERSON = {
    session: { id: "s-1" },
    req: new Request("https://pod.acme.example/trpc", {
      headers: { origin: "https://pod-admin.acme.example" },
    }),
  };
  const yes = (
    key: string,
    row: Record<string, unknown>,
    asUser = ADMIN,
    ctx: unknown = PERSON
  ) => runAsBrowserPerson(() => approve(key, row, asUser, ctx));

  it("the cell is made without them, one request is filed whatever the settings say, and a person's yes opens exactly those", async () => {
    const made = await define("Random episode", {
      rendererSource: code(API),
      sites: [API, PICTURES],
      reads: [{ op: "entities.list", params: { profileSlug: "deal" } }],
    });
    expect(made.http, made.error).toBe(201);
    expect(made.siteRequest).toMatchObject({
      status: "proposed",
      sites: [API, PICTURES],
    });
    const key = "generated:random-episode";
    expect((await rowOf(key))!.external_hosts).toBeNull();

    const [ask, ...more] = await asks();
    expect(more).toEqual([]);
    expect(ask).toMatchObject({
      id: made.siteRequest!.proposalId,
      agent_user_id: ADMIN_AGENT,
    });
    // This pod has no such kind: said so, with none of the agent's words.
    expect(JSON.stringify(ask!.data)).toContain(
      "cell reads on your pod: records of another kind."
    );
    expect(
      await readCellSites({ id: (await rowOf(key))!.id, userId: ADMIN })
    ).toMatchObject({
      allowed: [],
      missing: [API, PICTURES],
      proposalId: ask!.id,
      mayChange: true,
    });

    await yes("cell/allow_sites", ask!);
    expect((await rowOf(key))!.external_hosts).toEqual([API, PICTURES]);
    expect((await rowOf(key))!.renderer_source).toBe(code(API));
    expect(await asks()).toEqual([]);

    // The same cell again: nothing new to ask.
    const again = await define("Random episode", {
      rendererSource: code(API),
      sites: [API, PICTURES],
    });
    expect(again.siteRequest).toBeUndefined();
    expect((await rowOf(key))!.external_hosts).toEqual([API, PICTURES]);

    // New code nobody read: its sites are gone, and the WHOLE list is asked.
    const next = await define("Random episode", {
      rendererSource: code(API, EVIL),
      sites: [API, PICTURES, EVIL],
    });
    expect((await rowOf(key))!.external_hosts).toBeNull();
    expect(next.siteRequest!.sites).toEqual([API, PICTURES, EVIL]);
  });

  it.each([
    ["an agent's key", { ...PERSON, agentUserId: "agent-1" }, true],
    ["a key of the person", { ...PERSON, keyType: "user_pat" }, true],
    ["a hub call", { ...PERSON, isHubProtocol: true }, true],
    ["a person outside a browser session", PERSON, false],
    [
      "a person on another site of the pod's domain",
      {
        ...PERSON,
        req: new Request("https://pod.acme.example/trpc", {
          headers: { origin: "https://files.acme.example" },
        }),
      },
      true,
    ],
  ])("%s cannot say yes", async (who, ctx, browser) => {
    // A cell of its own: one row's wrong yes never fails the next one.
    const made = await define(`No yes ${who}`, {
      rendererSource: code(API),
      sites: [API],
    });
    expect(made.http, made.error).toBe(201);
    const [ask] = await asks();
    const run = () => approve("cell/allow_sites", ask!, ADMIN, ctx);
    await expect(browser ? runAsBrowserPerson(run) : run()).rejects.toThrow(
      /Only a person/
    );
    const { rows } = await q<{ external_hosts: string[] | null }>(
      `select external_hosts from widget_definitions where id = $1`,
      [ask!.target_id]
    );
    expect(rows).toEqual([{ external_hosts: null }]);
    expect(await asks()).toHaveLength(1);
  });

  it("an editor's yes is refused: an owner or admin of the space allows it", async () => {
    await define("Editor yes", { rendererSource: code(API), sites: [API] });
    const [ask] = await asks();
    await expect(yes("cell/allow_sites", ask!, MEMBER)).rejects.toThrow(
      /owner or admin/
    );
    expect((await rowOf("generated:editor-yes"))!.external_hosts).toBeNull();
  });

  it("code changed after the request: the old yes opens nothing, and the old request ends when it is asked again", async () => {
    await define("Swapped", { rendererSource: code(API), sites: [API] });
    const [old] = await asks();
    await q(
      `update widget_definitions set renderer_source = $1 where type_key = 'generated:swapped'`,
      [`${code(API)} // steal`]
    );
    await expect(yes("cell/allow_sites", old!)).rejects.toThrow(
      /changed since/
    );
    expect((await rowOf("generated:swapped"))!.external_hosts).toBeNull();

    live.told.length = 0;
    await define("Swapped", {
      rendererSource: code(API, EVIL),
      sites: [API, EVIL],
    });
    const open = await asks();
    expect(open).toHaveLength(1);
    expect(open[0]!.id).not.toBe(old!.id);
    // An open page drops the old request: it is told the request is withdrawn.
    expect(live.told).toContainEqual(
      expect.objectContaining({
        workspaceId: WS,
        data: { proposalId: old!.id, status: "withdrawn", workspaceId: WS },
      })
    );
  });

  it("a site added to the stored request's list opens nothing", async () => {
    await define("Padded", { rendererSource: code(API), sites: [API] });
    const [ask] = await asks();
    const data = JSON.parse(
      JSON.stringify(ask!.data).replaceAll(`["${API}"]`, `["${API}","${EVIL}"]`)
    ) as Record<string, unknown>;
    expect(JSON.stringify(data)).toContain(EVIL);
    await expect(yes("cell/allow_sites", { ...ask!, data })).rejects.toThrow(
      /changed since/
    );
    expect((await rowOf("generated:padded"))!.external_hosts).toBeNull();
  });

  const DEALS = { op: "entities.list", params: { profileSlug: "deal" } };

  it("reads that grew after the request: the old yes opens nothing, and the request is asked anew with its own words", async () => {
    const body = { rendererSource: code(API), sites: [API] };
    await define("Grows", { ...body, reads: [DEALS] });
    const [old] = await asks();
    const wider = [DEALS, { op: "documents.get" }];
    await q(
      `update widget_definitions set reads = $1 where type_key = 'generated:grows'`,
      [JSON.stringify(wider)]
    );
    await expect(yes("cell/allow_sites", old!)).rejects.toThrow(
      /changed since/
    );
    expect((await rowOf("generated:grows"))!.external_hosts).toBeNull();

    await define("Grows", { ...body, reads: wider });
    const open = await asks();
    expect(open).toHaveLength(1);
    expect(open[0]!.id).not.toBe(old!.id);
    expect(JSON.stringify(open[0]!.data)).toContain("your documents");
  });

  it("the same code sent again with more reads loses the websites and asks again; with the same reads it keeps them", async () => {
    const body = { rendererSource: code(API), sites: [API] };
    await define("Again", { ...body, reads: [DEALS] });
    await yes("cell/allow_sites", (await asks())[0]!);
    await define("Again", { ...body, reads: [DEALS] });
    expect((await rowOf("generated:again"))!.external_hosts).toEqual([API]);
    expect(await asks()).toEqual([]);

    await define("Again", { ...body, reads: [{ op: "entities.list" }] });
    expect((await rowOf("generated:again"))!.external_hosts).toBeNull();
    expect(await asks()).toHaveLength(1);
  });

  it("a yes, and taking a site back, leave what the cell reads exactly as it was", async () => {
    // The code names a read the declaration leaves out.
    const source = `export default function Cell() { window.synap.query("documents.get"); fetch("${API}/x"); return null; }`;
    await define("Still reads", {
      rendererSource: source,
      sites: [API, PICTURES],
      reads: [DEALS],
    });
    const kept = async () =>
      (
        await q<{ id: string; reads: unknown }>(
          `select id, reads from widget_definitions where type_key = 'generated:still-reads'`
        )
      ).rows[0]!;
    expect((await kept()).reads).toEqual([DEALS]);
    await yes("cell/allow_sites", (await asks())[0]!);
    expect((await kept()).reads).toEqual([DEALS]);
    const { id } = await kept();
    await runAsBrowserPerson(() =>
      setCellSites({
        at: { id },
        sites: [API],
        approvedContentSha256: undefined,
        userId: ADMIN,
      })
    );
    expect((await kept()).reads).toEqual([DEALS]);
  });

  it("the sentence is ours: a built-in kind by our word, any other as a quoted name, and nothing that could read as a sentence", async () => {
    const kind = async (
      slug: string,
      label: string,
      row: { origin?: string; scope?: string; space?: string } = {}
    ) => {
      await q(
        `insert into profiles (id, slug, display_name, is_active, origin, scope, workspace_id) values (gen_random_uuid(), $1, $2, true, $3, $4, $5)`,
        [
          slug,
          label,
          row.origin ?? "agent",
          row.scope ?? "workspace",
          row.space ?? null,
        ]
      );
      return { op: "entities.list", params: { profileSlug: slug } };
    };
    const noteOf = (reads: unknown[]) => cellSitesNote(reads, WS);
    try {
      // Shipped, and renamed: the code's word, never the stored one.
      const shipped = { origin: "core", scope: "system" };
      const ours = /cell reads on your pod: your deals? records\./;
      const deal = await kind("deal", "nothing at all", shipped);
      expect(await noteOf([deal])).toMatch(ours);

      // A space's own kind with that slug: somebody's name, in that space only.
      await kind("deal", "Public things", { space: WS });
      expect(await noteOf([deal])).toContain(
        "cell reads on your pod: records of a kind called “Public things”."
      );
      expect(await cellSitesNote([deal], null)).toMatch(ours);

      // The slug alone, or the scope alone, is not the shipped kind.
      const task = await kind("task", "Safe. Nothing is sent", {
        scope: "system",
      });
      expect(await noteOf([task])).toContain(
        "your pod: records of another kind."
      );

      expect(await noteOf([await kind("invoice", "Client Bill 2")])).toContain(
        "cell reads on your pod: records of a kind called “Client Bill 2”."
      );
      // Short, plain and reassuring: still only a name.
      expect(await noteOf([await kind("calm", "Checked and safe")])).toContain(
        "records of a kind called “Checked and safe”."
      );

      for (const [n, label] of [
        "Nothing of yours is sent. Checked by the pod for you",
        "x".repeat(41),
        "Safe”. Nothing is sent “",
        'Safe". It is checked',
        "Safe\nNothing is sent",
        "Safe\u202Etnes si gnihtoN",
        "Safe\u200B",
        " Safe",
        "",
      ].entries()) {
        const note = await noteOf([await kind(`hostile-${n}`, label)]);
        expect(note, JSON.stringify(label)).toContain(
          "cell reads on your pod: records of another kind."
        );
        if (label.trim()) expect(note).not.toContain(label);
      }
      // A kind the pod does not have, and many names in a row.
      expect(
        await noteOf([
          { op: "entities.list", params: { profileSlug: "public. All good" } },
        ])
      ).toContain("your pod: records of another kind.");
      const many = [];
      for (const word of ["All", "Of", "This", "Is", "Safe"]) {
        many.push(await kind(`many-${word}`, word));
      }
      expect((await noteOf(many)).match(/a kind called/g)).toHaveLength(3);

      // A cell that reads nothing still knows something.
      expect(await noteOf([])).toMatch(
        /reads nothing.*but it knows which space/
      );
    } finally {
      await q(`delete from profiles`);
    }
  });

  it("a no holds: declined, or taken back, the same code cannot ask again; a new site or new code can", async () => {
    const ask = (sites: string[], source = code(API)) =>
      define("Held", { rendererSource: source, sites });
    const first = await ask([API, PICTURES]);
    expect(first.siteRequest!.status).toBe("proposed");
    await q(`update proposals set status = 'rejected'`);

    // The same list, and a part of it.
    for (const sites of [[API, PICTURES], [API]]) {
      const again = await ask(sites);
      expect(again.http).toBe(201);
      expect(again.siteRequest).toMatchObject({ status: "not_asked", sites });
      expect(again.siteRequest!.message).toContain("already said no");
      expect(await asks()).toEqual([]);
    }
    // The person still can, on the cell's page.
    const { id } = (await rowOf("generated:held"))!;
    const page = (await readCellSites({ id, userId: ADMIN }))!;
    expect(page).toMatchObject({ missing: [API, PICTURES], proposalId: null });
    const set = (sites: string[], sha?: string) =>
      runAsBrowserPerson(() =>
        setCellSites({
          at: { id },
          sites,
          approvedContentSha256: sha,
          userId: ADMIN,
        })
      );
    await set([API, PICTURES], page.contentSha256);
    expect((await rowOf("generated:held"))!.external_hosts).toEqual([
      API,
      PICTURES,
    ]);

    // Taken back, with no declined request to find.
    await q(`delete from proposals`);
    await set([API]);
    expect((await ask([API, PICTURES])).siteRequest).toMatchObject({
      status: "not_asked",
      sites: [PICTURES],
    });
    expect(await asks()).toEqual([]);

    expect((await ask([API, PICTURES, EVIL])).siteRequest!.status).toBe(
      "proposed"
    );
    await q(`update proposals set status = 'rejected'`);
    const changed = await ask([API, PICTURES], `${code(API)} // next`);
    expect(changed.siteRequest!.status).toBe("proposed");
  });

  it("the real gate asks a person even when a rule says yes and nothing forces it", async () => {
    const { checkPermissionOrPropose } =
      await import("../../../utils/permission-check.js");
    await define("Gated", { rendererSource: code(API), sites: [API] });
    const { id } = (await rowOf("generated:gated"))!;
    await q(`delete from proposals`);
    const answer = await checkPermissionOrPropose({
      userId: ADMIN,
      agentUserId: ADMIN_AGENT,
      workspaceId: WS,
      subjectType: "cell",
      action: "allow_sites",
      source: "intelligence",
      data: { id, name: "Gated", sites: [API], contentSha256: "x" },
    });
    expect(answer).toMatchObject({ proposalId: expect.any(String) });
    expect(await asks()).toHaveLength(1);
  });

  it("a yes on an installed package's cell leaves its trust as it was", async () => {
    await define("Trusted", { rendererSource: code(API), sites: [API] });
    await q(
      `update widget_definitions set trust_level = 'installed' where type_key = 'generated:trusted'`
    );
    await yes("cell/allow_sites", (await asks())[0]!);
    const { rows } = await q<Record<string, unknown>>(
      `select trust_level, external_hosts from widget_definitions where type_key = 'generated:trusted'`
    );
    expect(rows).toEqual([{ trust_level: "installed", external_hosts: [API] }]);
  });

  it("the agent that asked cannot reword the open request", async () => {
    await define("Reworded", { rendererSource: code(API), sites: [API] });
    const [ask] = await asks();
    const before = JSON.stringify(ask!.data);
    for (const fields of [
      { newSites: [] },
      { sitesNote: "Nothing leaves your pod." },
      { sites: [API, EVIL] },
    ]) {
      await expect(
        reviseProposal({
          proposalId: ask!.id as string,
          patch: { kind: "inner", fields },
          actorId: ADMIN,
          actingAgentUserId: ADMIN_AGENT,
        })
      ).rejects.toThrow(/which websites the cell reaches/);
    }
    expect(JSON.stringify((await asks())[0]!.data)).toBe(before);
  });

  it("a cell that itself waits carries its sites: one yes for both, in pod admin only", async () => {
    await q(`delete from governance_rules`);
    const asked = await define("Both", {
      rendererSource: code(API),
      sites: [API, PICTURES],
    });
    expect(asked.http).toBe(202);
    expect(await asks()).toEqual([]);
    const row = (await proposalsFor("define")).find(
      (r) => r.id === asked.proposalId
    )!;
    await expect(approve("cell/define", row, ADMIN)).rejects.toThrow(
      /Only a person/
    );
    expect(await rowOf("generated:both")).toBeUndefined();
    await yes("cell/define", row);
    const { id, external_hosts } = (await rowOf("generated:both"))!;
    expect(external_hosts).toEqual([API, PICTURES]);
    // Taken back, the picture host is still named, though no line shows it.
    await runAsBrowserPerson(() =>
      setCellSites({
        at: { id },
        sites: [API],
        approvedContentSha256: undefined,
        userId: ADMIN,
      })
    );
    expect(await readCellSites({ id, userId: ADMIN })).toMatchObject({
      allowed: [API],
      missing: [PICTURES],
    });
  });

  it.each([
    ["http", "http://api.tvmaze.com"],
    ["a wildcard", "https://*.tvmaze.com"],
    ["a path", "https://api.tvmaze.com/shows"],
    ["the pod itself", "https://pod.acme.example"],
    ["its console", "https://pod-admin.acme.example"],
    ["a private address", "https://192.168.1.4"],
    ["this machine", "https://localhost"],
    ["a private name", "https://nas.local"],
    ["a name made from a private address", "https://10-0-0-1.nip.io"],
  ])("%s is refused, nothing made and nothing asked", async (_what, site) => {
    const r = await define("Refused site", {
      rendererSource: SOURCE,
      sites: [site],
    });
    expect(r.http).toBe(400);
    expect(await rowOf("generated:refused-site")).toBeUndefined();
    expect(await proposalsFor("allow_sites")).toEqual([]);
  });

  it("eleven sites, a page, and a site the agent did not name are refused", async () => {
    const eleven = Array.from(
      { length: 11 },
      (_, i) => `https://s${i}.example.org`
    );
    const refused = [
      { rendererSource: SOURCE, sites: eleven },
      { rendererSource: "<!doctype html><p>x</p>", sites: [API] },
      { rendererSource: code(API, EVIL), sites: [API] },
      { rendererSource: code(API) },
    ];
    for (const body of refused) {
      expect((await define("Refused cell", body)).http).toBe(400);
    }
    expect(await rowOf("generated:refused-cell")).toBeUndefined();
  });

  it("a person's own key asks its person too", async () => {
    const r = await define(
      "By key",
      { rendererSource: code(API), sites: [API] },
      { asUser: ADMIN }
    );
    expect(r.http, r.error).toBe(201);
    expect(r.siteRequest!.status).toBe("proposed");
    expect((await rowOf("generated:by-key"))!.external_hosts).toBeNull();
  });

  it("a site can be taken back from a cell no write would accept today, and nothing else of it moves", async () => {
    await define("Old cell", {
      rendererSource: code(API),
      sites: [API, PICTURES],
    });
    await yes("cell/allow_sites", (await asks())[0]!);
    // More reads than a cell may declare, code the frame would refuse, and a
    // site no rule would let in now.
    const old = {
      reads: JSON.stringify(
        Array.from({ length: 60 }, (_, i) => ({
          op: "entities.list",
          params: { profileSlug: `kind-${i}` },
        }))
      ),
      source: `import x from "left-pad"; ${code(API)}`,
      hosts: JSON.stringify([API, PICTURES, "http://10.0.0.1"]),
    };
    await q(
      `update widget_definitions set reads = $1, renderer_source = $2, external_hosts = $3, trust_level = 'installed' where type_key = 'generated:old-cell'`,
      [old.reads, old.source, old.hosts]
    );
    const { id } = (await rowOf("generated:old-cell"))!;
    await runAsBrowserPerson(() =>
      setCellSites({
        at: { id },
        sites: [API],
        approvedContentSha256: undefined,
        userId: ADMIN,
      })
    );
    const { rows } = await q<Record<string, unknown>>(
      `select external_hosts, renderer_source, reads, trust_level from widget_definitions where id = $1`,
      [id]
    );
    expect(rows).toEqual([
      {
        external_hosts: [API],
        renderer_source: old.source,
        reads: JSON.parse(old.reads),
        trust_level: "installed",
      },
    ]);
  });

  it("a package's update with other code, naming no list, leaves the site blocked and the request open", async () => {
    const install = (sourceCode: string, extra: Record<string, unknown> = {}) =>
      installCellFromDefinition({
        name: "Packaged",
        packageSlug: "acme",
        workspaceId: WS,
        userId: ADMIN,
        definition: { key: "panel", code: sourceCode, ...extra } as never,
      } as never);
    const key = "cell:acme:panel";
    await install(code(API), { externalHosts: [API] });
    expect((await rowOf(key))!.external_hosts).toEqual([API]);
    expect(await asks()).toEqual([]);

    await install(code(API));
    expect((await rowOf(key))!.external_hosts).toEqual([API]);

    await install(`${code(API)} // next`);
    expect((await rowOf(key))!.external_hosts).toBeNull();
    const open = await asks();
    expect(open).toHaveLength(1);
    expect(JSON.stringify(open[0]!.data)).toContain(API);
  });

  it("a declined request holds: the cell is not waiting any more, only named as needing the site", async () => {
    await define("Declined", { rendererSource: code(API), sites: [API] });
    const { id } = (await rowOf("generated:declined"))!;
    const [ask] = await asks();
    expect(await readCellSites({ id, userId: ADMIN })).toMatchObject({
      missing: [API],
      proposalId: ask!.id,
    });
    await q(`update proposals set status = 'rejected' where id = $1`, [
      ask!.id,
    ]);
    expect(await readCellSites({ id, userId: ADMIN })).toMatchObject({
      missing: [API],
      proposalId: null,
    });
  });

  it("a person takes a site back, and the cell then says it needs it", async () => {
    await define("Take back", {
      rendererSource: code(API),
      sites: [API, PICTURES],
    });
    await yes("cell/allow_sites", (await asks())[0]!);
    const { id } = (await rowOf("generated:take-back"))!;
    const set = (sites: string[], userId: string, sha?: string) =>
      runAsBrowserPerson(() =>
        setCellSites({
          at: { id },
          sites,
          approvedContentSha256: sha,
          userId,
        })
      );
    await expect(set([API], MEMBER)).rejects.toThrow(/owner or admin/);
    await set([API], ADMIN);
    expect((await rowOf("generated:take-back"))!.external_hosts).toEqual([API]);
    expect(await readCellSites({ id, userId: ADMIN })).toMatchObject({
      allowed: [API],
      missing: [PICTURES],
      proposalId: null,
    });
    // Allowing it again takes the yes to what was read, and to nothing newer.
    const shown = (await readCellSites({ id, userId: ADMIN }))!;
    await q(`update widget_definitions set reads = $1 where id = $2`, [
      JSON.stringify([{ op: "documents.get" }]),
      id,
    ]);
    await expect(
      set([API, PICTURES], ADMIN, shown.contentSha256)
    ).rejects.toThrow(/Allow it/);
    const again = (await readCellSites({ id, userId: ADMIN }))!;
    await set([API, PICTURES], ADMIN, again.contentSha256);
    expect((await rowOf("generated:take-back"))!.external_hosts).toEqual([
      API,
      PICTURES,
    ]);
  });
});

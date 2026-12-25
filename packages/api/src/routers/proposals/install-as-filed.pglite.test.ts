/**
 * A template install an agent asks for, as the request page receives it:
 * filed by the REAL `runMarketInstall` on PGlite from a catalog row, then
 * enriched by the real `enrichProposalsForDisplay`. Pod admin's tests draw
 * exactly this fixture (`install.fixture.json`), so its card is judged on the
 * rows the pod really sends. The network is off: the catalog is the cached
 * row, as on a pod that cannot reach it.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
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
  emitSideEffects: vi.fn(async () => undefined),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { readFileSync } from "node:fs";
import { eq, proposals } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { runMarketInstall } from "../../services/capabilities/marketplace-install.js";
import { enrichProposalsForDisplay } from "./display.js";

/** What pod admin's tests draw. */
const DRAWN = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../apps/pod-admin/app/proposal/[id]/install.fixture.json",
      import.meta.url
    ),
    "utf8"
  )
) as {
  data: { slug: string; name: string; description: string; version: string };
} & Record<string, unknown>;

const OWNER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("no network in this test");
  });
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, user_type) values ($1, 'owner@x.test', 'human')`,
    [OWNER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id, agent_type)
     values ($1, 'agent@x.test', 'agent', $2, 'claude-code')`,
    [AGENT, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Sales', $2)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role)
     values ($1, $2, $3, 'owner'), ($4, $2, $5, 'editor')`,
    [randomUUID(), WS, OWNER, randomUUID(), AGENT]
  );
  await q(
    `insert into cp_catalog_cache (id, source, kind, slug, name, description, version, definition)
     values ($1, $2, 'template', $3, $4, $5, $6, $7::jsonb)`,
    [
      randomUUID(),
      officialCatalogUrl(),
      DRAWN.data.slug,
      DRAWN.data.name,
      DRAWN.data.description,
      DRAWN.data.version,
      JSON.stringify({
        _meta: { slug: DRAWN.data.slug, name: DRAWN.data.name },
        workspaceName: DRAWN.data.name,
      }),
    ]
  );
}, 120_000);

describe("a template install an agent asks for", () => {
  it("reaches the request page with the payload and the rows pod admin draws", async () => {
    const out = (await runMarketInstall({
      slug: DRAWN.data.slug,
      kind: "template",
      userId: OWNER,
      agentUserId: AGENT,
      workspaceId: WS,
    } as never)) as { status: string; proposalId?: string };
    expect(out).toMatchObject({
      status: "proposed",
      proposalId: expect.any(String),
    });
    const db = (await h.init()) as typeof import("@synap/database").db;
    const [filed] = await db
      .select()
      .from(proposals)
      .where(eq(proposals.id, out.proposalId!));
    const [shown] = await enrichProposalsForDisplay([filed as never], OWNER);
    const { proposalType, targetType, targetId, targetName, request, review } =
      shown as unknown as Record<string, unknown> & {
        request: { data: unknown };
        review: { changes: unknown };
      };
    // As the page receives it: JSON drops what is undefined.
    expect(
      JSON.parse(
        JSON.stringify({
          proposalType,
          targetType,
          targetId,
          targetName,
          data: request.data,
          review: { changes: review.changes },
        })
      )
    ).toEqual(DRAWN);
  });
});

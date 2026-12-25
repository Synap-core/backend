/**
 * `preferences.setCodeHostSpace` (Sources, slice BE5) through the real
 * procedure on real Postgres (PGlite), and what `connectors.sources` then
 * reports for the GitHub account:
 *
 *   - the owner of the installation chooses a space they can write in: the
 *     row's `workspaceId` is that space, and a second choice replaces it;
 *   - an installation that is not the caller's is NOT_FOUND, and nothing is
 *     written;
 *   - a space the caller cannot write in (no seat; a viewer's seat) is
 *     FORBIDDEN;
 *   - a key (an agent's included) is refused;
 *   - a landing in a space the person has since left reads as none;
 *   - a disconnect forgets the landing.
 *
 * Stubbed: the CP code-host read and removal (`code-host.js`), the sync door.
 * The fixture's DDL is derived from the schema and carries no composite
 * primary key, so the test adds the `(user_id, installation_id)` key the
 * upsert conflicts on (migration 0574 declares it as the table's PK).
 * NOT COVERED: the pod-admin page, the Hub REST twin (it never reads
 * code_host: a key's door).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    readPodEnrollment: () => null,
  };
});
vi.mock("../services/github/code-host.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readCodeHostConnections: vi.fn(),
  removeCodeHostConnection: vi.fn(),
  startCodeHostConnect: vi.fn(),
}));
vi.mock(
  "../services/event-sync/connection-sync.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getConnectionSyncStatus: vi.fn(async () => []),
  })
);
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { preferencesRouter } from "./preferences.js";
import { connectorsRouter } from "./connectors-trpc.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  readCodeHostConnections,
  removeCodeHostConnection,
  startCodeHostConnect,
} from "../services/github/code-host.js";
import type { Context } from "../types/context.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

const MEMBER = randomUUID();
const OTHER = randomUUID();
const W_OWN = randomUUID(); // MEMBER owns it
const W_OTHER = randomUUID(); // OTHER's; MEMBER has no seat
const W_VIEW = randomUUID(); // OTHER's; MEMBER is a viewer
const W_EDIT = randomUUID(); // OTHER's; MEMBER is an editor
const INSTALL = "4242"; // MEMBER's installation
const FOREIGN = "9999"; // OTHER's installation
const ROW = `code_host:${INSTALL}`;

const ctxOf = (userId: string, extra: Record<string, unknown> = {}) =>
  ({
    authenticated: true,
    userId,
    session: { id: "s" },
    ...extra,
  }) as unknown as Context;
const prefs = (userId: string, extra?: Record<string, unknown>) =>
  preferencesRouter.createCaller(ctxOf(userId, extra));
const githubRow = async (userId: string, workspaceId?: string) =>
  (
    await connectorsRouter
      .createCaller(ctxOf(userId))
      .sources(workspaceId ? { workspaceId } : {})
  ).sources.find((r) => r.store === "code_host");
const landings = async () =>
  (
    await q(
      `select user_id, installation_id, workspace_id from code_host_landings`
    )
  ).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index code_host_landings_key on code_host_landings (user_id, installation_id)`
  );
  for (const u of [MEMBER, OTHER]) {
    await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [u]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1, 'Own', $5, '{}'::jsonb), ($2, 'Other', $6, '{}'::jsonb),
       ($3, 'Viewed', $6, '{}'::jsonb), ($4, 'Edited', $6, '{}'::jsonb)`,
    [W_OWN, W_OTHER, W_VIEW, W_EDIT, MEMBER, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'),
       (gen_random_uuid(), $3, $4, 'owner'),
       (gen_random_uuid(), $5, $2, 'viewer'),
       (gen_random_uuid(), $6, $2, 'editor')`,
    [W_OWN, MEMBER, W_OTHER, OTHER, W_VIEW, W_EDIT]
  );
});

beforeEach(async () => {
  await q(`delete from code_host_landings`);
  vi.mocked(readCodeHostConnections).mockReset();
  vi.mocked(readCodeHostConnections).mockImplementation((async (p: {
    podUserId: string;
  }) => {
    const installationId =
      p.podUserId === MEMBER ? INSTALL : p.podUserId === OTHER ? FOREIGN : null;
    return {
      connected: !!installationId,
      connections: installationId
        ? [
            {
              provider: "github",
              host: "github.com",
              installationId,
              account: { login: "acme", type: "Organization" },
              verifiedAs: "org_admin",
              connectedAs: "acme",
              verifiedAt: "2026-12-20T10:00:00.000Z",
            },
          ]
        : [],
    };
  }) as never);
  vi.mocked(removeCodeHostConnection).mockReset();
  vi.mocked(removeCodeHostConnection).mockResolvedValue({ removed: 1 });
});

describe("preferences.setCodeHostSpace — the owner chooses a space", () => {
  it("lands the installation in a space they can write, and sources reports it", async () => {
    expect((await githubRow(MEMBER))?.workspaceId).toBeNull();
    await expect(
      prefs(MEMBER).setCodeHostSpace({
        installationId: INSTALL,
        workspaceId: W_OWN,
      })
    ).resolves.toEqual({ installationId: INSTALL, workspaceId: W_OWN });
    expect(await githubRow(MEMBER)).toMatchObject({
      id: ROW,
      workspaceId: W_OWN,
      href: `/sources/${encodeURIComponent(ROW)}`,
    });
  });

  it("a second choice replaces the first (one landing per installation)", async () => {
    await prefs(MEMBER).setCodeHostSpace({
      installationId: INSTALL,
      workspaceId: W_OWN,
    });
    await prefs(MEMBER).setCodeHostSpace({
      installationId: INSTALL,
      workspaceId: W_EDIT,
    });
    expect(await landings()).toHaveLength(1);
    expect((await githubRow(MEMBER))?.workspaceId).toBe(W_EDIT);
  });

  it("sources asked for one space lists the account only in its own space", async () => {
    await prefs(MEMBER).setCodeHostSpace({
      installationId: INSTALL,
      workspaceId: W_OWN,
    });
    expect((await githubRow(MEMBER, W_OWN))?.id).toBe(ROW);
    expect(await githubRow(MEMBER, W_EDIT)).toBeUndefined();
  });
});

describe("preferences.setCodeHostSpace — refusals", () => {
  it("an installation that is not the caller's is NOT_FOUND and writes nothing", async () => {
    await expect(
      prefs(MEMBER).setCodeHostSpace({
        installationId: FOREIGN,
        workspaceId: W_OWN,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await landings()).toEqual([]);
  });

  it.each([
    ["a space they have no seat in", W_OTHER],
    ["a space they only view", W_VIEW],
  ])("%s is FORBIDDEN and writes nothing", async (_name, workspaceId) => {
    await expect(
      prefs(MEMBER).setCodeHostSpace({ installationId: INSTALL, workspaceId })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await landings()).toEqual([]);
  });

  it("a key is refused, an agent's included, before any read", async () => {
    await expect(
      prefs(MEMBER, { keyType: "user" }).setCodeHostSpace({
        installationId: INSTALL,
        workspaceId: W_OWN,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(readCodeHostConnections).not.toHaveBeenCalled();
    expect(await landings()).toEqual([]);
  });
});

describe("a landing follows the person", () => {
  it("in a space they have since left, reads as no space chosen", async () => {
    await prefs(MEMBER).setCodeHostSpace({
      installationId: INSTALL,
      workspaceId: W_EDIT,
    });
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [W_EDIT, MEMBER]
    );
    try {
      expect((await githubRow(MEMBER))?.workspaceId).toBeNull();
    } finally {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role)
           values (gen_random_uuid(), $1, $2, 'editor')`,
        [W_EDIT, MEMBER]
      );
    }
  });

  it("a disconnect forgets it", async () => {
    await prefs(MEMBER).setCodeHostSpace({
      installationId: INSTALL,
      workspaceId: W_OWN,
    });
    await prefs(MEMBER).disconnectCodeHost({ installationId: INSTALL });
    expect(removeCodeHostConnection).toHaveBeenCalledWith({
      podUserId: MEMBER,
      installationId: INSTALL,
    });
    expect(await landings()).toEqual([]);
  });
});

describe("preferences.connectCodeHost: where the person comes back to", () => {
  beforeEach(() => {
    vi.mocked(startCodeHostConnect).mockReset();
    vi.mocked(startCodeHostConnect).mockResolvedValue({
      authorizeUrl: "https://github.com/login/oauth/authorize?x=1",
      expiresAt: "2030-01-01T00:00:00Z",
    });
  });

  it("passes an allow-listed page on to the connect call", async () => {
    await prefs(MEMBER).connectCodeHost({
      returnTo: "/marketplace/capability/github",
    });
    expect(startCodeHostConnect).toHaveBeenCalledWith({
      podUserId: MEMBER,
      returnTo: "/marketplace/capability/github",
    });
  });

  it("passes none when none is named (the bounce then lands on Sources)", async () => {
    await prefs(MEMBER).connectCodeHost();
    expect(startCodeHostConnect).toHaveBeenCalledWith({ podUserId: MEMBER });
  });

  it.each(["//evil.example", "https://evil.example", "/nowhere"])(
    "refuses %s and starts nothing",
    async (returnTo) => {
      await expect(
        prefs(MEMBER).connectCodeHost({ returnTo })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(startCodeHostConnect).not.toHaveBeenCalled();
    }
  );
});

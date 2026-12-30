/**
 * `workspaces.setPodVisibility` — opening a space to the pod and closing it
 * write ONE setting and keep the rest; only the space's owner or admin (or a
 * pod admin) may; the pod's own spaces are refused; closing removes no member.
 *
 * Real procedure, real repository, real SQL on PGlite. Stubbed: the permission
 * gate (granted), the event append, the audit log, the pod-admin check.
 * Not seen: production constraints, and the reads that honour the setting
 * (`userVisibleWhere` has its own tests).
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  podAdmin: false,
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
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/permission-check.js")>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/workspace-role.js")>()),
  isPodAdmin: async () => h.podAdmin,
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: () => undefined }));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  dispatchOwed: async () => 0,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  workspaces,
  workspaceMembers,
  apiKeys,
  intelligenceServices,
  syncGeneration,
  eventOutbox,
} from "@synap/database/schema";
import { workspacesRouter } from "./workspaces.js";

const OWNER = "owner-1";
const EDITOR = "editor-1";
const WS = randomUUID();
const SYSTEM = randomUUID();
const PRIVATE = randomUUID();
const LINKED = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const settingsOf = async (id = WS) =>
  (
    await h.client!.query<{ settings: Record<string, unknown> }>(
      `select settings from workspaces where id = $1`,
      [id]
    )
  ).rows[0]?.settings;
const memberCount = async () =>
  (
    await h.client!.query<{ n: number }>(
      `select count(*)::int as n from workspace_members where workspace_id = $1`,
      [WS]
    )
  ).rows[0]?.n;

const as = (userId: string) =>
  workspacesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: WS,
    workspaceRole: "owner",
  } as never);

beforeAll(async () => {
  for (const t of [
    workspaces,
    workspaceMembers,
    apiKeys,
    intelligenceServices,
    syncGeneration,
    eventOutbox,
  ])
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  await h.client!.query(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
     values ($1, 'Studio', $2, '{"agentPersonality":"terse"}'::jsonb, now(), now()),
            ($3, 'Pod Admin', $2, '{"systemSlug":"pod-admin"}'::jsonb, now(), now()),
            ($4, 'Diary', $2, '{"workspaceVisibility":"private"}'::jsonb, now(), now()),
            ($5, 'Press kit', $2, '{"workspaceVisibility":"public_link"}'::jsonb, now(), now())`,
    [WS, OWNER, SYSTEM, PRIVATE, LINKED]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [EDITOR, "editor"],
  ])
    await h.client!.query(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values ($1, $2, $3, $4)`,
      [randomUUID(), WS, user, role]
    );
});

describe("workspaces.setPodVisibility", () => {
  it("opens the space with one key, keeping the other settings", async () => {
    const res = await as(OWNER).setPodVisibility({
      workspaceId: WS,
      open: true,
    });
    expect(res.status).toBe("updated");
    expect(await settingsOf()).toEqual({
      agentPersonality: "terse",
      workspaceVisibility: "pod_visible",
    });
  });

  it("closing it returns to members and removes nobody", async () => {
    await as(OWNER).setPodVisibility({ workspaceId: WS, open: false });
    expect((await settingsOf())?.workspaceVisibility).toBe("members");
    expect(await settingsOf()).toHaveProperty("agentPersonality", "terse");
    expect(await memberCount()).toBe(2);
  });

  it("a plain editor may not open it; a pod admin may", async () => {
    await expect(
      as(EDITOR).setPodVisibility({ workspaceId: WS, open: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await settingsOf())?.workspaceVisibility).toBe("members");
    h.podAdmin = true;
    await as("someone-else").setPodVisibility({ workspaceId: WS, open: true });
    h.podAdmin = false;
    expect((await settingsOf())?.workspaceVisibility).toBe("pod_visible");
  });

  it("the pod's own space is refused and left as it was", async () => {
    await expect(
      as(OWNER).setPodVisibility({ workspaceId: SYSTEM, open: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await settingsOf(SYSTEM)).toEqual({ systemSlug: "pod-admin" });
  });

  it("a private or link-shared space is refused, open or close, and keeps its value", async () => {
    for (const [id, value] of [
      [PRIVATE, "private"],
      [LINKED, "public_link"],
    ] as const)
      for (const open of [true, false]) {
        await expect(
          as(OWNER).setPodVisibility({ workspaceId: id, open })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect((await settingsOf(id))?.workspaceVisibility).toBe(value);
      }
  });
});

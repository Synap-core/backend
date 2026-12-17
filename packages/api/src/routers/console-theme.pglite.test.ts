/**
 * Console theme, on PGlite through the REAL router: a pod admin stores the
 * theme file and clears it; anyone (signed in or not) reads it, because the
 * sign-in page is themed; a member who is not a pod admin cannot write; the
 * size bound holds; and the other pod settings survive every write.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => userId === "pod-admin-1"),
}));

vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  consoleThemeRouter,
  CONSOLE_THEME_MAX_CHARS,
} from "./console-theme.js";

const ADMIN = "pod-admin-1";
const MEMBER = "member-1";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = unknown>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
});

const as = (userId: string | null) =>
  consoleThemeRouter.createCaller({
    authenticated: userId !== null,
    userId,
    workspaceId: null,
  } as never);

const THEME = ":root { --pa-radius-large: 24px; }";
const settingsRow = async () =>
  (
    await q<{ settings: Record<string, unknown> }>(
      "select settings from pod_settings"
    )
  ).rows;

describe("console theme", () => {
  it("reads empty before anything is set, with nobody signed in", async () => {
    expect(await as(null).get()).toEqual({ css: null, updatedAt: null });
  });

  it("a member cannot set or clear it", async () => {
    await expect(as(MEMBER).set({ css: THEME })).rejects.toThrow();
    await expect(as(MEMBER).clear()).rejects.toThrow();
    expect(await as(null).get()).toEqual({ css: null, updatedAt: null });
  });

  it("a pod admin stores it, and anyone reads it back as written", async () => {
    const { updatedAt } = await as(ADMIN).set({ css: `  ${THEME}\n` });
    const read = await as(null).get();
    expect(read.css).toBe(THEME);
    expect(read.updatedAt).toBe(updatedAt);
  });

  it("keeps the other pod settings when it writes and when it clears", async () => {
    await q(
      `update pod_settings set settings = settings || '{"presence":"on"}'::jsonb`
    );
    await as(ADMIN).set({ css: ":root { --pa-ease: ease; }" });
    expect((await settingsRow())[0].settings.presence).toBe("on");
    await as(ADMIN).clear();
    const rows = await settingsRow();
    expect(rows).toHaveLength(1);
    expect(rows[0].settings.presence).toBe("on");
    expect("consoleTheme" in rows[0].settings).toBe(false);
    expect((await as(null).get()).css).toBeNull();
  });

  it("refuses an empty file and one over the bound", async () => {
    await expect(as(ADMIN).set({ css: "   " })).rejects.toThrow();
    await expect(
      as(ADMIN).set({ css: "a".repeat(CONSOLE_THEME_MAX_CHARS + 1) })
    ).rejects.toThrow();
    expect((await as(null).get()).css).toBeNull();
  });
});

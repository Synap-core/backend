/**
 * Which service account a connection is, by name, stored on its registry row
 * (`secrets.account_label`): on real Postgres (PGlite), through the real
 * writer; only the verb door (`readVerbPage`) is stubbed.
 *
 * The claims, each read back from `secrets`:
 *   - the declared verb runs PINNED to the connection and `output[field]`,
 *     trimmed and capped, is stored; `account_hint` is untouched;
 *   - a failed read, and an answer with no usable field, leave an existing
 *     label (and its read time);
 *   - a tool with no `metadata.account` never runs a verb and writes nothing;
 *   - the refetch reads a connection with no label, skips one read within a
 *     day, re-reads a day-old one, and does not retry a failure at once.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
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
  return { ...actual, db: await h.init() };
});
vi.mock("../event-sync/sync-kind-registry.js", () => ({
  readVerbPage: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { readVerbPage } from "../event-sync/sync-kind-registry.js";
import {
  ACCOUNT_LABEL_MAX_CHARS,
  ACCOUNT_LABEL_REREAD_AFTER_MS,
  refreshConnectionAccountLabel,
  refreshStaleAccountLabels,
  resetAccountLabelRetryState,
} from "./connection-account-label.js";

const USER = "user-1";
const q = (text: string, params?: unknown[]) => h.client!.query(text, params);
const read = vi.mocked(readVerbPage);

async function seed(p: {
  account?: { verb: string; field: string } | null;
  label?: string | null;
  readAt?: Date | null;
}): Promise<{ id: string; toolId: string }> {
  const capId = randomUUID();
  const toolId = randomUUID();
  const id = randomUUID();
  await q(
    `insert into tools (id, name, created_by, status, metadata) values ($1, 'google', $2, 'active', $3::jsonb)`,
    [toolId, USER, JSON.stringify(p.account ? { account: p.account } : {})]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type) values (gen_random_uuid(), 'tool', $1, 'capability', $2, 'member_of')`,
    [toolId, capId]
  );
  await q(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, capability_id, account_hint, account_label, account_label_read_at)
     values ($1, $2, 'conn', 'api_key', '', '', '', $3, 'nango-conn-id', $4, $5)`,
    [id, USER, capId, p.label ?? null, p.readAt ?? null]
  );
  return { id, toolId };
}

async function stored(id: string) {
  const { rows } = await q(
    `select account_hint, account_label, account_label_read_at from secrets where id = $1`,
    [id]
  );
  return rows[0] as {
    account_hint: string;
    account_label: string | null;
    account_label_read_at: Date | null;
  };
}

const GOOGLE = { verb: "gmail_get_profile", field: "email" };

beforeEach(async () => {
  await h.init();
  await h.client!.exec(`drop schema public cascade; create schema public;`);
  await h.client!.exec(pgliteAllTablesDdl());
  read.mockReset();
  resetAccountLabelRetryState();
});

describe("refreshConnectionAccountLabel", () => {
  it("runs the declared verb pinned to the connection and stores the trimmed name", async () => {
    const { id, toolId } = await seed({ account: GOOGLE });
    read.mockResolvedValue({ email: "  me@example.com \n" });
    const out = await refreshConnectionAccountLabel({
      registryConnectionId: id,
      userId: USER,
    });
    expect(out).toEqual({ status: "stored", label: "me@example.com" });
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: id,
        toolId,
        owner: USER,
      }),
      "gmail_get_profile",
      {}
    );
    const row = await stored(id);
    expect(row.account_label).toBe("me@example.com");
    expect(row.account_label_read_at).toBeInstanceOf(Date);
    expect(row.account_hint).toBe("nango-conn-id");
  });

  it("caps a long name", async () => {
    const { id } = await seed({ account: GOOGLE });
    read.mockResolvedValue({ email: "x".repeat(500) });
    await refreshConnectionAccountLabel({
      registryConnectionId: id,
      userId: USER,
    });
    expect((await stored(id)).account_label).toHaveLength(
      ACCOUNT_LABEL_MAX_CHARS
    );
  });

  it("a failed read leaves the existing label", async () => {
    const { id } = await seed({ account: GOOGLE, label: "old@example.com" });
    read.mockRejectedValue(new Error("provider down"));
    const out = await refreshConnectionAccountLabel({
      registryConnectionId: id,
      userId: USER,
    });
    expect(out).toEqual({ status: "failed", reason: "provider down" });
    const row = await stored(id);
    expect(row.account_label).toBe("old@example.com");
    expect(row.account_label_read_at).toBeNull();
  });

  it("an answer without the field, or a blank one, writes nothing", async () => {
    const { id } = await seed({ account: GOOGLE, label: "old@example.com" });
    for (const page of [{}, { email: "   " }, { email: 42 }]) {
      read.mockResolvedValue(page);
      const out = await refreshConnectionAccountLabel({
        registryConnectionId: id,
        userId: USER,
      });
      expect(out.status).toBe("empty");
    }
    expect((await stored(id)).account_label).toBe("old@example.com");
  });

  it("a tool that declares no account runs no verb and writes nothing", async () => {
    const { id } = await seed({ account: null });
    read.mockResolvedValue({ email: "me@example.com" });
    const out = await refreshConnectionAccountLabel({
      registryConnectionId: id,
      userId: USER,
    });
    expect(out).toEqual({ status: "not_declared" });
    expect(read).not.toHaveBeenCalled();
    expect((await stored(id)).account_label).toBeNull();
  });

  it("another user's connection is not read", async () => {
    const { id } = await seed({ account: GOOGLE });
    read.mockResolvedValue({ email: "me@example.com" });
    await refreshConnectionAccountLabel({
      registryConnectionId: id,
      userId: "someone-else",
    });
    expect(read).not.toHaveBeenCalled();
    expect((await stored(id)).account_label).toBeNull();
  });
});

describe("refreshStaleAccountLabels", () => {
  it("reads a connection with no label, with no reconnect", async () => {
    const { id } = await seed({ account: GOOGLE });
    read.mockResolvedValue({ email: "me@example.com" });
    await refreshStaleAccountLabels(USER);
    expect((await stored(id)).account_label).toBe("me@example.com");
  });

  it("skips a label read within a day, re-reads a day-old one", async () => {
    const now = new Date();
    const fresh = await seed({
      account: GOOGLE,
      label: "fresh@example.com",
      readAt: new Date(now.getTime() - 60_000),
    });
    const old = await seed({
      account: GOOGLE,
      label: "old@example.com",
      readAt: new Date(now.getTime() - ACCOUNT_LABEL_REREAD_AFTER_MS - 1000),
    });
    read.mockResolvedValue({ email: "new@example.com" });
    await refreshStaleAccountLabels(USER, now);
    expect(read).toHaveBeenCalledTimes(1);
    expect((await stored(fresh.id)).account_label).toBe("fresh@example.com");
    expect((await stored(old.id)).account_label).toBe("new@example.com");
  });

  it("does not read a tool that declares no account, nor retry a failure at once", async () => {
    await seed({ account: null });
    const failing = await seed({ account: GOOGLE });
    read.mockRejectedValue(new Error("down"));
    await refreshStaleAccountLabels(USER);
    await refreshStaleAccountLabels(USER);
    expect(read).toHaveBeenCalledTimes(1);
    expect((await stored(failing.id)).account_label).toBeNull();
  });
});

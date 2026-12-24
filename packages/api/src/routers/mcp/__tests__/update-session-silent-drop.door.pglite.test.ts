/**
 * `synap_update_session` says what it did not file (finding 45163b76), through
 * the REAL handler (`sessionHandlers.synap_update_session`), the real
 * `resolveOutcomesUpdate` and the real `updateFocusSession` on PGlite: the
 * wiring in `handlers/session.ts` is what these cases prove.
 *
 * Stubbed, and why: the governance membrane (granted; its own suite),
 * side-effect events and the nudge read (their own suites).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: { focusSessions: actual.focusSessions as never },
    }),
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    checkPermissionOrPropose: async () => ({ granted: true }),
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, emitSideEffects: async () => undefined };
});
vi.mock("../../../lib/event-helpers.js", () => ({
  logEvent: async () => undefined,
}));
vi.mock("../../../services/focus-sessions/session-nudges.js", () => ({
  loadSessionNudges: async () => undefined,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { focusSessions } from "@synap/database";

// `update-session` FIRST (see session-update-outcomes-no-session-id.pglite.test.ts).
await import("../../../services/focus-sessions/update-session.js");
const { sessionHandlers } = await import("../handlers/session.js");

const USER = "user-1";
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = t.endsWith("[]") && !base.endsWith("[]") ? `${base}[]` : base;
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function session(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, expected_outputs, criteria, agent_ids, metadata, origin, created_at, updated_at, started_at)
     values ($1, $2, 'Q', 'Q', 'active', '[]'::jsonb, '[]'::jsonb, '{}', '{}'::jsonb, 'agent', now(), now(), now())`,
    [id, USER]
  );
  return id;
}
type Slot = Record<string, unknown>;
const slots = async (id: string): Promise<Slot[]> =>
  (
    await q<{ expected_outputs: Slot[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [id]
    )
  ).rows[0]!.expected_outputs;
const slot = async (id: string, key: string) =>
  (await slots(id)).find((s) => s.key === key);

const outcome = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  kind: "access",
  label: `Rotate ${key}`,
  owner: "human",
  blockedReason: "physical",
  why: "Only the person holds the token",
  unblocks: "The import",
  subjectKey: "dogfood:door",
  ask: { mode: "act", steps: ["Rotate it"] },
  ...over,
});

const call = async (args: Record<string, unknown>) => {
  const res = (await sessionHandlers.synap_update_session!({
    toolName: "synap_update_session",
    args,
    userId: USER,
    apiKeyScopes: ["mcp.write", "mcp.read"],
    workspaceAccessible: false,
    caller: {} as never,
    lensCaller: {} as never,
  } as never)) as { content: Array<{ text: string }> };
  return JSON.parse(res.content[0]!.text) as Record<string, unknown> & {
    warnings?: string[];
  };
};

beforeAll(async () => {
  await h.client!.exec(ddlFor(focusSessions as unknown as PgTable));
}, 120_000);

/** A session with "Rotate a" filed, then withdrawn. */
async function withWithdrawn(): Promise<string> {
  const id = await session();
  expect((await call({ sessionId: id, outcomes: [outcome("a")] })).status).toBe(
    "updated"
  );
  const gone = await call({ sessionId: id, retireOutput: "a" });
  expect(gone.status).toBe("updated");
  expect((await slot(id, "a"))?.retiredAt).toBeTruthy();
  return id;
}

describe("synap_update_session: an outcome is filed, or the reply says why not", () => {
  it("a new key under a withdrawn slot's label is filed as its own live slot, with nothing to warn of", async () => {
    const id = await withWithdrawn();
    const res = await call({
      sessionId: id,
      outcomes: [outcome("a2", { label: "Rotate a" })],
    });
    expect(res.status).toBe("updated");
    const filed = await slot(id, "a2");
    expect(filed).toBeDefined();
    expect(filed?.retiredAt).toBeUndefined();
    expect(res.warnings).toBeUndefined();
  });

  it("the withdrawn slot's own key again: said, exactly, and nothing is revived", async () => {
    const id = await withWithdrawn();
    const res = await call({ sessionId: id, outcomes: [outcome("a")] });
    expect(res.status).toBe("updated");
    expect((await slot(id, "a"))?.retiredAt).toBeTruthy();
    expect(res.warnings).toEqual([
      `"Rotate a": not filed — key "a" names a slot this session withdrew (withdrawn), and a withdrawn slot stays withdrawn. Declare it again under a NEW key and label.`,
    ]);
  });

  it("updating a LIVE slot by label under another key, with a withdrawn namesake beside it, is no false 'not filed'", async () => {
    const id = await withWithdrawn();
    await call({
      sessionId: id,
      outcomes: [outcome("a2", { label: "Rotate a" })],
    });
    const before = (await slots(id)).length;
    const res = await call({
      sessionId: id,
      outcomes: [outcome("a3", { label: "Rotate a", why: "New reason" })],
    });
    expect(res.status).toBe("updated");
    expect(res.warnings).toBeUndefined();
    expect((await slots(id)).length).toBe(before);
    expect((await slot(id, "a2"))?.why).toBe("New reason");
  });

  it("a subjectKey inside the ask is named exactly (the wire parse strips it); the outcome is still filed", async () => {
    const id = await session();
    const res = await call({
      sessionId: id,
      outcomes: [
        outcome("b", {
          subjectKey: undefined,
          ask: { mode: "act", steps: ["Rotate it"], subjectKey: "dogfood:x" },
        }),
      ],
    });
    expect(res.status).toBe("updated");
    expect(await slot(id, "b")).toBeDefined();
    expect(res.warnings).toEqual([
      '"Rotate b": ask.subjectKey is not an ask field and was not read (`subjectKey`). `subjectKey` belongs on the outcome itself, beside `ask`.',
    ]);
  });

  it("a clean ask says nothing", async () => {
    const id = await session();
    const res = await call({ sessionId: id, outcomes: [outcome("c")] });
    expect(res.status).toBe("updated");
    expect(res.warnings).toBeUndefined();
  });
});

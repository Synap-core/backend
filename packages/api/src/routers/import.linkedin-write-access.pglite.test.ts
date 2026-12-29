/**
 * `import.linkedInContacts` needs write access in the space, through the REAL
 * procedure on PGlite: a viewer is refused and nothing is queued; an editor
 * succeeds.
 *
 * Stubbed: `db`/`getDb` -> PGlite; the pg-boss queue (`getBoss`), to count sends.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  send: vi.fn(),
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
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/jobs", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getBoss: () => ({ send: h.send }) };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { importRouter } from "./import.js";

const OWNER = randomUUID();
const VIEWER = randomUUID();
const EDITOR = randomUUID();
const WA = randomUUID();

const caller = (userId: string) =>
  importRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WA,
  } as never);

const contacts = [{ externalId: "c1", name: "Ada Lovelace" }];

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into workspaces (id, name, owner_id) values ($1,'A',$2)`,
    [WA, OWNER]
  );
  for (const [user, role] of [
    [OWNER, "owner"],
    [VIEWER, "viewer"],
    [EDITOR, "editor"],
  ]) {
    await h.client!.query(
      `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,$3)`,
      [WA, user, role]
    );
  }
});
beforeEach(() => {
  h.send.mockReset();
  h.send.mockResolvedValue("job-1");
});

describe("import.linkedInContacts needs write access in the space", () => {
  it("a viewer is refused and nothing is queued", async () => {
    await expect(
      caller(VIEWER).linkedInContacts({ contacts })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.send).not.toHaveBeenCalled();
  });

  it("an editor queues the import", async () => {
    const res = await caller(EDITOR).linkedInContacts({ contacts });
    expect(res).toMatchObject({ status: "queued", total: 1 });
    expect(h.send).toHaveBeenCalledTimes(1);
  });
});

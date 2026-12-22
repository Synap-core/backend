/**
 * The door Add a source's "Connect {service}" step saves a key through
 * (`addCredential`, tRPC `capabilities.credentials.add`), on real Postgres
 * (PGlite) with the REAL server-side encryption:
 *
 *   - the key is stored encrypted in the vault, tied to the package
 *     (`capability_id`), with no account hint (nothing derived from it);
 *   - the answer carries no key, and neither does any column in clear;
 *   - a pod whose vault has no server key refuses, typed and naming the fix,
 *     and stores nothing.
 *
 * Stubbed: the modules this door imports for its OTHER doors (the
 * connectors barrel, the Nango registry sync, the provider-key resolver,
 * the reader cache), so the test does not load every connector and worker.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => {
  process.env.VAULT_SERVER_KEY = "ef".repeat(32);
  return { db: undefined as unknown };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("../capability-nango-sync.js", () => ({
  detachNangoConnectionRegistry: vi.fn(),
  syncNangoConnectionsToRegistry: vi.fn(),
}));
vi.mock("../capability-provider-resolution.js", () => ({
  resolveCapabilityNangoProviderKeys: vi.fn(async () => []),
}));
vi.mock("../url-reader-cache.js", () => ({
  invalidateUrlReaderCache: vi.fn(),
}));
vi.mock("../../../connectors/index.js", () => ({
  resolveBroker: vi.fn(async () => ({
    ok: false,
    reason: "not-configured",
    error: "none",
  })),
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { decryptServerSide } from "@synap/database";
import { addCredential } from "../capability-connections.js";
import { NO_VAULT_KEY_MESSAGE } from "../../../utils/vault-refusal.js";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";

const KEY = "re_live_PLAIN-KEY-9876543210";
let client: PGlite;

beforeAll(async () => {
  client = new PGlite();
  holder.db = drizzle(client, { schema });
  for (const t of [
    schema.secrets,
    schema.secretAuditLog,
    schema.secretUsages,
  ]) {
    await client.exec(pgliteTableDdl(t as unknown as PgTable));
  }
}, 120_000);

afterAll(async () => {
  await client?.close();
});

describe("addCredential, the vault-key connect door", () => {
  it("keeps the key in the vault, tied to the package, and never answers it", async () => {
    const capabilityId = randomUUID();
    const actorUserId = randomUUID();

    const view = await addCredential({
      capabilityId,
      actorUserId,
      label: "Resend",
      value: KEY,
    });

    expect(JSON.stringify(view)).not.toContain(KEY);
    expect(view.accountHint).toBeNull();

    const { rows } = await client.query<Record<string, unknown>>(
      `select * from secrets where id = $1`,
      [view.id]
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.capability_id).toBe(capabilityId);
    expect(row.user_id).toBe(actorUserId);
    expect(row.account_hint).toBeNull();
    expect(JSON.stringify(row)).not.toContain(KEY);
    // It is the key, sealed: the vault opens it back.
    expect(
      decryptServerSide(
        {
          encryptedData: row.encrypted_data as string,
          iv: row.iv as string,
          authTag: row.auth_tag as string,
        },
        { column: "secrets.encrypted_data", rowId: view.id }
      )
    ).toBe(KEY);
  });

  it("refuses a key when the vault has no server key, and stores nothing", async () => {
    const saved = process.env.VAULT_SERVER_KEY;
    delete process.env.VAULT_SERVER_KEY;
    const capabilityId = randomUUID();
    try {
      await expect(
        addCredential({
          capabilityId,
          actorUserId: randomUUID(),
          label: "Resend",
          value: KEY,
        })
      ).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: NO_VAULT_KEY_MESSAGE,
      });
    } finally {
      process.env.VAULT_SERVER_KEY = saved;
    }
    const { rows } = await client.query(
      `select id from secrets where capability_id = $1`,
      [capabilityId]
    );
    expect(rows).toHaveLength(0);
  });
});

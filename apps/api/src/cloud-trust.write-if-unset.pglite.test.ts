/**
 * Contract b64cc9f4, Pod item 3: the bootstrap's `cloudTrust` is written ONLY
 * when the pod has none stored, never over the owner's own choice. The guard
 * is SQL (`writeCloudTrustIfUnset`), so it runs on real Postgres (PGlite).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  return databaseMock(importOriginal, { getDb: async () => h.db });
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readCloudTrust, writeCloudTrustIfUnset } from "./cloud-trust.js";

let client: PGlite;

async function settings(): Promise<Record<string, unknown>> {
  const r = await client.query<{ settings: Record<string, unknown> }>(
    `select settings from pod_settings order by created_at limit 1`
  );
  return r.rows[0]!.settings;
}

beforeEach(async () => {
  client = new PGlite();
  await client.exec(`create table pod_settings (
    id uuid primary key default gen_random_uuid(),
    settings jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );`);
  h.db = drizzle(client);
});

describe("writeCloudTrustIfUnset", () => {
  it("a pod with no settings row gets the bootstrap's choice", async () => {
    await expect(writeCloudTrustIfUnset("sign_in_recovery")).resolves.toBe(
      true
    );
    await expect(readCloudTrust()).resolves.toBe("sign_in_recovery");
  });

  it("a settings row with no Cloud trust gets it, other settings kept", async () => {
    await client.query(
      `insert into pod_settings (settings) values ($1::jsonb)`,
      [
        JSON.stringify({
          federationOidcClient: { issuer: "https://cp.example.test" },
          accountRecovery: { other: 1 },
        }),
      ]
    );
    await expect(writeCloudTrustIfUnset("sign_in_recovery")).resolves.toBe(
      true
    );
    const s = await settings();
    expect(s.federationOidcClient).toEqual({
      issuer: "https://cp.example.test",
    });
    expect(s.accountRecovery).toMatchObject({
      other: 1,
      cloudTrust: "sign_in_recovery",
    });
  });

  // Catches: a bootstrap (or a retried one) overriding what the owner chose.
  it("never overrides a stored choice", async () => {
    for (const stored of ["off", "sign_in"]) {
      await client.exec(`delete from pod_settings`);
      await client.query(
        `insert into pod_settings (settings) values ($1::jsonb)`,
        [JSON.stringify({ accountRecovery: { cloudTrust: stored } })]
      );
      await expect(writeCloudTrustIfUnset("sign_in_recovery")).resolves.toBe(
        false
      );
      await expect(readCloudTrust()).resolves.toBe(stored);
    }
  });
});

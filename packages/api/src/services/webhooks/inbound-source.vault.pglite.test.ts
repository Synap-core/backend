/**
 * An inbound webhook source keeps its signing secret in its owner's VAULT
 * (0562, design 2168f4cf §3), on PGlite with the migrations' own CHECK and
 * unique index, through the REAL inbound door (`/api/webhooks/inbound/:id`):
 *   - create: `secret` is NULL, `secret_ref` is a `vault://<id>` into the
 *     creator's vault, and that vault row decrypts to the secret returned
 *     ONCE;
 *   - a delivery signed with the returned secret is accepted, a wrong
 *     signature is the uniform 401, and a secret that cannot be read is the
 *     SAME 401 body as an unknown source, logged `secret_unresolvable` with
 *     the source id and never the secret;
 *   - rotate rewrites the same vault row; the old signature then fails;
 *   - a source made before 0562 (plain `secret`, no ref) still verifies, and
 *     its next rotation moves the secret into the vault;
 *   - a pod with no vault key refuses create and rotate, nothing written;
 *   - deleting a source soft-deletes its vault row, and so does deleting its
 *     space (`WorkspaceRepository.delete`, every hard-delete door's end).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { createHmac } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => {
  // The vault encrypts with the pod's server key (read when first used).
  process.env.VAULT_SERVER_KEY = "cd".repeat(32);
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    logs: [] as string[],
  };
});

vi.mock("@synap-core/core", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const rec: Record<string, unknown> = {};
  for (const level of ["trace", "debug", "info", "warn", "error", "fatal"]) {
    rec[level] = (...args: unknown[]) => {
      h.logs.push(JSON.stringify(args));
    };
  }
  rec.child = () => rec;
  return { ...actual, createLogger: () => rec };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { pgliteResolveVaultSecret } =
    await import("../../__tests__/pglite-vault.js");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema }),
    resolveVaultSecret: pgliteResolveVaultSecret(
      () => h.client!,
      actual.decryptServerSide as never
    ),
  };
});

import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db, resolveVaultSecret, WorkspaceRepository } from "@synap/database";
import * as schema from "@synap/database/schema";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import { webhooksInboundRouter } from "../../routers/webhooks-inbound.js";
import {
  createInboundWebhookSource,
  rotateInboundWebhookSecret,
} from "./inbound-source.js";
import { deleteWebhookSubscriptions } from "./webhook-secret-vault.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (file: string) =>
  readFileSync(resolve(HERE, "../../../../database/migrations", file), "utf8");

const WS = "00000000-0000-4000-8000-0000000000c1";
const OWNER = "person-owner";
const UNKNOWN = "00000000-0000-4000-8000-00000000dead";

beforeAll(async () => {
  process.env.PUBLIC_URL = "https://pod.example.test";
  await h.client!.exec(
    pgliteSchemaDdl([
      schema.webhookSubscriptions,
      schema.secrets,
      schema.automations,
      schema.workspaces,
      schema.profiles,
      schema.links,
      // A source binds its creator's automations (`ownedByPersonSql` reads users).
      schema.users,
    ])
  );
  // The CHECKs and the one-source-per-name index, as the migrations write them.
  await h.client!.exec(migration("0362_webhook_subscriptions_direction.sql"));
  await h.client!.exec(migration("0562_webhook_subscriptions_secret_ref.sql"));
});

const q = <T>(sql: string, params: unknown[] = []) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const sourceRow = async (id: string) =>
  (
    await q<{ secret: string | null; secret_ref: string | null }>(
      `select secret, secret_ref from webhook_subscriptions where id = $1`,
      [id]
    )
  )[0]!;

const vaultRow = async (ref: string) =>
  (
    await q<{
      id: string;
      user_id: string;
      service_id: string;
      encrypted_data: string;
      deleted_at: Date | null;
    }>(
      `select id, user_id, service_id, encrypted_data, deleted_at from secrets where id = $1`,
      [ref.replace(/^vault:\/\//, "")]
    )
  )[0];

/** What the vault gives the owner for a source's reference (the door's read). */
const redeem = (ref: string, userId = OWNER) =>
  resolveVaultSecret(ref.replace(/^vault:\/\//, ""), userId);

const inbound = new Hono().route("/api/webhooks", webhooksInboundRouter);
/** A signed ping to the real door. */
async function deliver(id: string, secret: string) {
  const body = JSON.stringify({ zen: "ping" });
  const res = await inbound.request(`/api/webhooks/inbound/${id}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-synap-event": "ping",
      "x-synap-signature": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    },
    body,
  });
  return { status: res.status, body: await res.json() };
}

async function create(name: string) {
  return createInboundWebhookSource({ userId: OWNER, workspaceId: WS, name });
}

describe("an inbound source's secret lives in its owner's vault", () => {
  it("after create, secret IS NULL, secret_ref is set, and the vault row decrypts to the returned secret", async () => {
    const { source, secret } = await create("GitHub");
    const row = await sourceRow(source.id);
    expect(row.secret).toBeNull();
    expect(row.secret_ref).toMatch(/^vault:\/\/[0-9a-f-]{36}$/);
    const vault = await vaultRow(row.secret_ref!);
    expect(vault).toMatchObject({
      user_id: OWNER,
      service_id: `webhook:inbound:${source.id}`,
      deleted_at: null,
    });
    expect(vault!.encrypted_data).not.toContain(secret);
    expect(await redeem(row.secret_ref!)).toBe(secret);
    // Bound to the owner: another person's redemption reads nothing.
    expect(await redeem(row.secret_ref!, "someone-else")).toBeNull();
  });

  it("a delivery signed with the returned secret is 200; a wrong signature is 401", async () => {
    const { source, secret } = await create("Forms");
    expect((await deliver(source.id, secret)).status).toBe(200);
    expect(await deliver(source.id, "not-the-secret")).toEqual({
      status: 401,
      body: { error: "Unauthorized" },
    });
  });

  it("an unreadable secret is the SAME 401 as an unknown source, logged secret_unresolvable with the id and never the secret", async () => {
    const { source, secret } = await create("CI");
    const { secret_ref } = await sourceRow(source.id);
    await q(`update secrets set deleted_at = now() where id = $1`, [
      secret_ref!.replace(/^vault:\/\//, ""),
    ]);
    h.logs.length = 0;
    const unreadable = await deliver(source.id, secret);
    const unknown = await deliver(UNKNOWN, secret);
    expect(unreadable).toEqual({
      status: 401,
      body: { error: "Unauthorized" },
    });
    expect(unreadable).toEqual(unknown);
    const flagged = h.logs.filter((l) => l.includes("secret_unresolvable"));
    expect(flagged).toHaveLength(1);
    expect(flagged[0]).toContain(source.id);
    expect(h.logs.join("\n")).not.toContain(secret);
  });

  it("rotate rewrites the same vault row with a new value; the old signature then fails", async () => {
    const { source, secret: first } = await create("Deploys");
    const before = await sourceRow(source.id);
    const { secret: second } = await rotateInboundWebhookSecret({
      id: source.id,
      workspaceId: WS,
    });
    expect(second).not.toBe(first);
    const after = await sourceRow(source.id);
    expect(after).toEqual({ secret: null, secret_ref: before.secret_ref });
    expect(await redeem(after.secret_ref!)).toBe(second);
    expect((await deliver(source.id, first)).status).toBe(401);
    expect((await deliver(source.id, second)).status).toBe(200);
  });

  it("a source made before 0562 (plain secret, no ref) still verifies; rotating it moves the secret into the vault", async () => {
    const [{ id }] = await q<{ id: string }>(
      `insert into webhook_subscriptions (user_id, workspace_id, direction, name, event_types, secret, active)
       values ($1, $2, 'inbound', 'Legacy', '{}', 'legacy-plain-secret', true) returning id`,
      [OWNER, WS]
    );
    expect((await deliver(id, "legacy-plain-secret")).status).toBe(200);
    expect((await deliver(id, "wrong")).status).toBe(401);
    const { secret } = await rotateInboundWebhookSecret({
      id,
      workspaceId: WS,
    });
    const row = await sourceRow(id);
    expect(row.secret).toBeNull();
    expect(await redeem(row.secret_ref!)).toBe(secret);
    expect((await deliver(id, "legacy-plain-secret")).status).toBe(401);
    expect((await deliver(id, secret)).status).toBe(200);
  });

  it("a pod with no vault key refuses create and rotate with the vault refusal; nothing is written", async () => {
    const { source } = await create("Existing");
    const kept = await sourceRow(source.id);
    const counts = async () =>
      (
        await q<{ subs: number; vault: number }>(
          `select (select count(*)::int from webhook_subscriptions) as subs,
                  (select count(*)::int from secrets) as vault`
        )
      )[0]!;
    const before = await counts();
    const key = process.env.VAULT_SERVER_KEY;
    const ring = process.env.SYNAP_FIELD_KEYS;
    delete process.env.VAULT_SERVER_KEY;
    delete process.env.SYNAP_FIELD_KEYS;
    try {
      const refusal = {
        code: "PRECONDITION_FAILED",
        message:
          "This pod's vault has no server key, so it cannot keep a signing secret. Set VAULT_SERVER_KEY and try again.",
      };
      await expect(create("No vault")).rejects.toMatchObject(refusal);
      await expect(
        rotateInboundWebhookSecret({ id: source.id, workspaceId: WS })
      ).rejects.toMatchObject(refusal);
    } finally {
      process.env.VAULT_SERVER_KEY = key;
      if (ring !== undefined) process.env.SYNAP_FIELD_KEYS = ring;
    }
    expect(await counts()).toEqual(before);
    expect(await sourceRow(source.id)).toEqual(kept);
  });

  it("deleting a source soft-deletes its vault row", async () => {
    const { source } = await create("Short-lived");
    const { secret_ref } = await sourceRow(source.id);
    expect(
      await deleteWebhookSubscriptions(
        eq(schema.webhookSubscriptions.id, source.id)
      )
    ).toBe(1);
    expect(
      await q(`select id from webhook_subscriptions where id = $1`, [source.id])
    ).toEqual([]);
    expect((await vaultRow(secret_ref!))!.deleted_at).not.toBeNull();
    expect(await redeem(secret_ref!)).toBeNull();
  });

  it("deleting the space soft-deletes its sources' vault rows, and no other space's", async () => {
    const SPACE = "00000000-0000-4000-8000-0000000000c2";
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Doomed', $2)`,
      [SPACE, OWNER]
    );
    const doomed = await createInboundWebhookSource({
      userId: OWNER,
      workspaceId: SPACE,
      name: "Doomed source",
    });
    const kept = await create("Kept source");
    const doomedRef = (await sourceRow(doomed.source.id)).secret_ref!;
    const keptRef = (await sourceRow(kept.source.id)).secret_ref!;
    const repo = new WorkspaceRepository(db, {
      append: async () => undefined,
    } as never);
    await repo.delete(SPACE, OWNER);
    expect(
      await q(`select id from webhook_subscriptions where workspace_id = $1`, [
        SPACE,
      ])
    ).toEqual([]);
    expect((await vaultRow(doomedRef))!.deleted_at).not.toBeNull();
    expect(await redeem(doomedRef)).toBeNull();
    expect(await redeem(keptRef)).toBe(kept.secret);
  });
});

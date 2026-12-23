/**
 * The boot move of legacy inbound secrets into the vault (0561, design
 * 2168f4cf §3), on PGlite, verified through the REAL inbound door: the value
 * is unchanged, a second run is a no-op, outbound rows are untouched, one
 * failing row leaves the others moved, and a pod with no vault key moves
 * nothing and raises ONE pod health alert.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { createHmac, randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const KEY = "cd".repeat(32);

const h = vi.hoisted(() => {
  process.env.VAULT_SERVER_KEY = "cd".repeat(32);
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
  };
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
import { resolveVaultSecret } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { webhooksInboundRouter } from "../../routers/webhooks-inbound.js";
import {
  countLegacyInboundSecrets,
  moveLegacyInboundSecrets,
} from "./move-legacy-inbound-secrets.js";
import {
  evaluateResources,
  planNotifications,
  parseAlertState,
  type PodOwnReadings,
} from "../pod-health/evaluate.js";
import { noticeConditionsOf } from "../pod-care/notices.js";
import { resolveResourceAlertThresholds } from "../pod-health/thresholds.js";

const WS = "00000000-0000-4000-8000-0000000000c1";
const OWNER = "person-owner";

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
});

beforeEach(async () => {
  process.env.VAULT_SERVER_KEY = KEY;
  await h.client!.exec(
    "delete from webhook_subscriptions; delete from secrets;"
  );
});

const q = <T>(sql: string, params: unknown[] = []) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** A row as made before 0561: plain secret, no reference. */
async function legacy(
  secret: string,
  direction: "inbound" | "outbound" = "inbound"
) {
  const id = randomUUID();
  await q(
    `insert into webhook_subscriptions
       (id, user_id, workspace_id, name, direction, url, event_types, secret, active)
     values ($1, $2, $3, $4, $5, $6, '{}', $7, true)`,
    [
      id,
      OWNER,
      WS,
      `source-${id}`,
      direction,
      direction === "outbound" ? "https://example.test/hook" : null,
      secret,
    ]
  );
  return id;
}

const row = async (id: string) =>
  (
    await q<{ secret: string | null; secret_ref: string | null }>(
      `select secret, secret_ref from webhook_subscriptions where id = $1`,
      [id]
    )
  )[0]!;

const vaultCount = async () =>
  (await q<{ n: number }>(`select count(*)::int as n from secrets`))[0]!.n;

const inbound = new Hono().route("/api/webhooks", webhooksInboundRouter);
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
  return res.status;
}

describe("legacy inbound secrets move into the vault", () => {
  it("moves the row, and a delivery signed with its OLD secret still verifies", async () => {
    const id = await legacy("old-shared-secret");
    expect(await deliver(id, "old-shared-secret")).toBe(200);
    expect(await moveLegacyInboundSecrets()).toEqual({
      moved: 1,
      failed: 0,
      vaultKey: true,
    });
    const after = await row(id);
    expect(after.secret).toBeNull();
    expect(after.secret_ref).toMatch(/^vault:\/\/[0-9a-f-]{36}$/);
    expect(
      await resolveVaultSecret(
        after.secret_ref!.replace(/^vault:\/\//, ""),
        OWNER
      )
    ).toBe("old-shared-secret");
    expect(await deliver(id, "old-shared-secret")).toBe(200);
    expect(await deliver(id, "another")).toBe(401);
  });

  it("running twice, even at once, moves each row once", async () => {
    const id = await legacy("s1");
    const both = await Promise.all([
      moveLegacyInboundSecrets(),
      moveLegacyInboundSecrets(),
    ]);
    expect(both[0]!.moved + both[1]!.moved).toBe(1);
    const first = await row(id);
    expect((await moveLegacyInboundSecrets()).moved).toBe(0);
    expect(await row(id)).toEqual(first);
    expect(await vaultCount()).toBe(1);
  });

  it("leaves outbound rows untouched", async () => {
    const id = await legacy("out-secret", "outbound");
    expect((await moveLegacyInboundSecrets()).moved).toBe(0);
    expect(await row(id)).toEqual({ secret: "out-secret", secret_ref: null });
    expect(await vaultCount()).toBe(0);
  });

  it("moves at most `limit` rows per run", async () => {
    await legacy("a");
    await legacy("b");
    expect((await moveLegacyInboundSecrets(1)).moved).toBe(1);
    expect(await countLegacyInboundSecrets()).toBe(1);
  });

  it("a failing row stays legacy (no vault orphan); the others move", async () => {
    const good1 = await legacy("g1");
    const bad = await legacy("bad-secret");
    const good2 = await legacy("g2");
    // The row update fails AFTER the vault insert, so the rollback is real.
    await h.client!.exec(`
      create or replace function refuse_bad() returns trigger language plpgsql as $$
      begin
        if old.secret = 'bad-secret' then raise exception 'boom'; end if;
        return new;
      end $$;
      create trigger refuse_bad before update on webhook_subscriptions
        for each row execute function refuse_bad();
    `);
    try {
      expect(await moveLegacyInboundSecrets()).toEqual({
        moved: 2,
        failed: 1,
        vaultKey: true,
      });
    } finally {
      await h.client!.exec(
        "drop trigger refuse_bad on webhook_subscriptions; drop function refuse_bad();"
      );
    }
    expect(await row(bad)).toEqual({ secret: "bad-secret", secret_ref: null });
    expect((await row(good1)).secret).toBeNull();
    expect((await row(good2)).secret).toBeNull();
    expect(await vaultCount()).toBe(2);
  });

  it("with no vault key moves nothing, and pod health raises ONE alert, once", async () => {
    const a = await legacy("k1");
    const b = await legacy("k2");
    delete process.env.VAULT_SERVER_KEY;
    expect(await moveLegacyInboundSecrets()).toEqual({
      moved: 0,
      failed: 0,
      vaultKey: false,
    });
    expect(await row(a)).toEqual({ secret: "k1", secret_ref: null });
    expect(await row(b)).toEqual({ secret: "k2", secret_ref: null });
    expect(await vaultCount()).toBe(0);
    expect(await deliver(a, "k1")).toBe(200);

    const { readPodOwnReadings } =
      await import("../pod-health/pod-readings.js");
    const pod: PodOwnReadings = await readPodOwnReadings();
    expect(pod.webhookSecrets).toEqual({ vaultKey: false, plain: 2 });

    const tick = (previous: unknown, p: PodOwnReadings) =>
      evaluateResources({
        now: new Date(),
        host: { read: "absent" },
        pod: p,
        thresholds: resolveResourceAlertThresholds(undefined),
        previous: parseAlertState(previous),
      });
    const first = tick(undefined, pod);
    const plan = planNotifications(first.state);
    const vault = (m: { metric: string }) => m.metric.startsWith("vaultKey:");
    expect(plan.raise.filter(vault)).toHaveLength(1);
    const cards = noticeConditionsOf(first, new Date()).filter(vault);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.card!.steps.join(" ")).toContain("VAULT_SERVER_KEY");

    // Next tick (or boot), from the persisted state: nothing new.
    const again = tick(plan.state, pod);
    expect(planNotifications(again.state).raise.filter(vault)).toEqual([]);
    // Key back and rows moved: the alert clears.
    const fixed = tick(plan.state, {
      ...pod,
      webhookSecrets: { vaultKey: true, plain: 0 },
    });
    expect(planNotifications(fixed.state).clear).toContain(
      "vaultKey:webhookSecrets"
    );
  });
});

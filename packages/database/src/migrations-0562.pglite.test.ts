/**
 * REAL-POSTGRES (PGlite) test for migration 0562 — an inbound source keeps its
 * signing secret in its owner's vault (`secret_ref`), so `secret` may be NULL.
 *
 * A booted pod (0362, then 0562, twice) and a fresh install (the baseline's
 * own webhook block) get the same rule: an OUTBOUND row always has its plain
 * `secret` (the delivery worker signs with it); an INBOUND row has its plain
 * `secret` (made before 0562) or a `secret_ref`, never neither.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { webhookSubscriptions } from "./schema/webhook_subscriptions.js";
import { workspaces } from "./schema/workspaces.js";
import { apiKeys } from "./schema/api-keys.js";
import { ddlFor } from "./services/lifecycle/__tests__/lifecycle-pglite.js";
import { REQUIRED_COLUMNS } from "./utils/schema-coherence.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (file: string) =>
  readFileSync(resolve(HERE, "../migrations", file), "utf8");
const M0362 = read("0362_webhook_subscriptions_direction.sql");
const M0562 = read("0562_webhook_subscriptions_secret_ref.sql");
const BASELINE = read("0000_baseline_schema.sql");
/** The baseline's own webhook block (CREATE + its guards). */
const BASELINE_HOOKS = BASELINE.slice(
  BASELINE.indexOf("-- ─── 51. webhook_subscriptions"),
  BASELINE.indexOf("-- Reactions projection: webhook delivery fan-out")
);
/** The table as 0335 left it (secret NOT NULL, no direction, no ref). */
const PRE_0362 = `
  CREATE TABLE "webhook_subscriptions" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "user_id" text NOT NULL,
    "name" text NOT NULL,
    "url" text NOT NULL,
    "event_types" text[] NOT NULL,
    "secret" text NOT NULL,
    "active" boolean NOT NULL DEFAULT true,
    "retry_config" jsonb DEFAULT '{"maxRetries":3}',
    "created_at" timestamp with time zone NOT NULL DEFAULT now(),
    "last_triggered_at" timestamp with time zone,
    "workspace_id" uuid REFERENCES workspaces(id) ON DELETE CASCADE,
    "api_key_id" uuid REFERENCES "api_keys"("id") ON DELETE CASCADE
  );`;
/** The tables its foreign keys point at, derived from the schema. */
const REFERENCED = ddlFor(workspaces) + ddlFor(apiKeys);
const REF = "vault://00000000-0000-4000-8000-0000000000b1";

const insert = (
  pg: PGlite,
  row: { direction: string; secret: string | null; ref: string | null }
) =>
  pg.query(
    `INSERT INTO webhook_subscriptions (user_id, name, url, event_types, direction, secret, secret_ref)
     VALUES ('u-1', $1, $2, '{}', $3, $4, $5)`,
    [
      `s-${Math.random()}`,
      row.direction === "outbound" ? "https://hook.example/x" : null,
      row.direction,
      row.secret,
      row.ref,
    ]
  );

describe(
  "migration 0562 — webhook_subscriptions.secret_ref",
  { timeout: 60_000 },
  () => {
    it("non-vacuity: the schema and the coherence list declare it", () => {
      expect(
        getTableConfig(webhookSubscriptions).columns.map((c) => c.name)
      ).toContain("secret_ref");
      expect(
        REQUIRED_COLUMNS.some(
          (c) =>
            c.table === "webhook_subscriptions" && c.column === "secret_ref"
        )
      ).toBe(true);
    });

    for (const [label, sql] of [
      [
        "a booted pod (pre-0362 + 0362 + 0562, twice)",
        [PRE_0362, M0362, M0562, M0562],
      ],
      ["a fresh install (the baseline's webhook block)", [BASELINE_HOOKS]],
    ] as const) {
      it(`${label}: outbound keeps its secret; inbound has a secret or a vault reference`, async () => {
        const pg = new PGlite();
        await pg.exec(REFERENCED);
        for (const s of sql) await pg.exec(s);
        // A row made before 0562 stays valid either way.
        await insert(pg, { direction: "outbound", secret: "s", ref: null });
        await insert(pg, { direction: "inbound", secret: "s", ref: null });
        // A source made since: secret NULL, its reference set.
        await insert(pg, { direction: "inbound", secret: null, ref: REF });
        await expect(
          insert(pg, { direction: "inbound", secret: null, ref: null })
        ).rejects.toThrow(/webhook_subscriptions_secret_check/);
        await expect(
          insert(pg, { direction: "outbound", secret: null, ref: REF })
        ).rejects.toThrow(/webhook_subscriptions_secret_check/);
      });
    }
  }
);

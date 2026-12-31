/**
 * The morning digest lists the recipient's OWN unread conversations, on PGlite
 * through the real read: theirs and nobody else's, on the tools they still have
 * connected.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
  return { ...actual, db: drizzle(client, { schema }) };
});

import { channels, messagingAccounts } from "@synap/database/schema";
import * as schema from "@synap/database/schema";
import {
  drizzleSql,
  getRequestPersonGrant,
  registerGrantReadProvider,
} from "@synap/database";
import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import {
  getOverdueFollowUpsForUser,
  getUnreadThreadsForUser,
} from "./crm-daily-digest.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = "digest-owner";
const MATE = "digest-mate";

beforeAll(async () => {
  for (const t of [channels, messagingAccounts])
    await h.client!.exec(pgliteTableDdl(t));
  for (const [user, provider, status] of [
    [OWNER, "linkedin", "connected"],
    [OWNER, "whatsapp", "disconnected"],
    [MATE, "linkedin", "connected"],
  ] as const)
    await q(
      `insert into messaging_accounts (id, user_id, provider, external_id, status) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), user, provider, `acc-${user}-${provider}`, status]
    );
  for (const [user, provider, name] of [
    [OWNER, "linkedin", "Lea Lead"],
    [OWNER, "whatsapp", "Will Gone"],
    [MATE, "linkedin", "Max Mate"],
  ] as const)
    await q(
      `insert into channels (id, user_id, channel_type, status, context_object_type, context_object_id, external_source, metadata)
       values ($1,$2,'external','active','entity',$3,$4,$5::jsonb)`,
      [
        randomUUID(),
        user,
        randomUUID(),
        provider,
        JSON.stringify({
          participantName: name,
          lastMessagePreview: `a word from ${name}`,
          unread: true,
        }),
      ]
    );
});

describe("the digest's unread conversations", () => {
  it.each([
    [OWNER, "Lea Lead"],
    [MATE, "Max Mate"],
  ])("%s gets their own, on a tool they have connected", async (who, name) => {
    expect(await getUnreadThreadsForUser(who)).toEqual([
      {
        participantName: name,
        provider: "linkedin",
        preview: `a word from ${name}`,
      },
    ]);
  });
});

describe("the digest's overdue follow-ups", () => {
  it("names no contact to a person whose team role does not read contacts", async () => {
    const tables = (Object.values(schema) as unknown[]).filter(
      (v): v is PgTable =>
        !!v &&
        typeof v === "object" &&
        Symbol.for("drizzle:IsDrizzleTable") in v
    );
    for (const t of new Map(tables.map((t) => [getTableName(t), t])).values()) {
      if (t === (channels as unknown) || t === (messagingAccounts as unknown))
        continue;
      await h.client!.exec(pgliteTableDdl(t));
    }
    const role = randomUUID();
    const space = randomUUID();
    await q(
      `insert into grant_roles (id, scope, name, permissions, for_people, base, acts, came_from)
       values ($1,'pod','Field worker','{entity.engagement.read}'::text[],true,'editor','{}'::jsonb,'person')`,
      [role]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,'editor',$4),($5,$2,$6,'editor',null)`,
      [randomUUID(), space, OWNER, role, randomUUID(), MATE]
    );
    for (const user of [OWNER, MATE])
      await q(
        `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1,$2,$3,'person',$4,'{"nextFollowUpDate":"2026-12-01"}'::jsonb)`,
        [randomUUID(), user, space, `Contact of ${user}`]
      );
    // The API registers its clause builder at load; here, one that reads what
    // the person grant in force would refuse.
    registerGrantReadProvider(() =>
      getRequestPersonGrant() ? drizzleSql`false` : undefined
    );
    const now = new Date("2026-12-20T09:00:00Z");
    expect(await getOverdueFollowUpsForUser(OWNER, "UTC", now)).toEqual([]);
    expect(await getOverdueFollowUpsForUser(MATE, "UTC", now)).toEqual([
      { title: `Contact of ${MATE}`, daysOverdue: 19 },
    ]);
  });
});

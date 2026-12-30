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
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { getUnreadThreadsForUser } from "./crm-daily-digest.js";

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

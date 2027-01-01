/**
 * The owner hears a key for the pod: made, or replaced. The built-in rule
 * `builtin:pod-key-told` listens to the `apiKey.create` and `apiKey.rotate`
 * facts each door owes with the key, and its notice is read again from the
 * key's row (`notifications/pod-key-created-notice.ts`).
 *
 * Through the REAL doors (`apiKeys.createSystemKey`, `apiKeys.rotate`,
 * `createKeyOwingFact`), the event outbox, the real reactions reactor and the
 * real job (`handleReactions`), on one PGlite. pg-boss is faked (the sends are
 * collected and run here). Stubbed: the pod role, the proof of presence and
 * the owner lookup.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a made pod key tells the owner once, however often the job is delivered
 *    (rules out "no rule", and "told again on a retry");
 *  - a rotated pod key tells the owner once more (rules out "creation only");
 *  - two keys, or a key and its replacement, the same day are each told: the
 *    notice keys on the fact and the key it is about, never on the type or the day;
 *  - another kind of key tells nobody (rules out "every key");
 *  - what the owner reads is the key's name: nothing of the key is in it.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 180_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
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
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: {
          unsafe: async (text: string, params: unknown[]) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

const OWNER = "pod-owner";
const ADMIN = "other-admin";

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async () => true),
}));
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../presence/gate.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  passPresenceForAction: vi.fn(async () => ({
    verdict: { ok: true },
    pass: null,
  })),
}));
vi.mock("../../capabilities/pod-owner.js", () => ({
  resolvePodOwnerUserId: async () => OWNER,
  resolvePodAdminUserIds: async () => [OWNER, ADMIN],
}));

import { registerReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import {
  handleReactions,
  registerReactionsReactor,
  REACTIONS_QUEUE,
  type ReactionsJobData,
} from "@synap/jobs/workers/reactions.js";
import {
  REACTION_AREA_EFFECTS,
  REACTION_AREA_NOTICES,
} from "../areas/index.js";
import { registerReactionNotice } from "../notify-effect.js";
import { dispatchOwed } from "@synap/events";
import { apiKeysRouter } from "../../../routers/api-keys.js";
import { createKeyOwingFact } from "../../owing-key-create.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(
    resolve(HERE, "../../../../../database/migrations", name),
    "utf8"
  );

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** Every reactions job sent to the faked pg-boss. */
const jobs: ReactionsJobData[] = [];
const sentIds = new Set<string>();

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(migration("0502_event_outbox.sql"));
  await h.client!.exec(
    `alter table notifications alter column status set default 'unread';`
  );
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (
      queue: string,
      data: unknown,
      opts?: { id?: string; startAfter?: number }
    ) => {
      if (opts?.id && sentIds.has(opts.id)) return null;
      if (opts?.id) sentIds.add(opts.id);
      if (queue === REACTIONS_QUEUE) jobs.push(data as ReactionsJobData);
      return "job";
    },
  };
  // As apps/api registers them at boot.
  for (const effect of REACTION_AREA_EFFECTS) registerReactionEffect(effect);
  for (const notice of REACTION_AREA_NOTICES)
    registerReactionNotice(notice.type, notice.build);
  registerReactionsReactor();
  await q(
    `insert into users (id, email, name, user_type) values
      ($1, 'o@pk.test', 'Owner', 'human'), ($2, 'a@pk.test', 'Admin', 'human')`,
    [OWNER, ADMIN]
  );
}, 180_000);

const api = () =>
  apiKeysRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: ADMIN,
  } as never);

/** The one queued job of the fact this key owes (`apiKey.<action>.completed`). */
async function jobOf(
  action: "create" | "rotate",
  keyId: string
): Promise<ReactionsJobData> {
  const rows = (
    await q<{ id: string }>(
      `select id from event_outbox where type = $1 and subject_key = $2`,
      [`apiKey.${action}.completed`, `apiKey:${keyId}`]
    )
  ).rows;
  expect(rows, `one owed apiKey.${action} fact`).toHaveLength(1);
  const job = jobs.find((j) => j.eventId === rows[0]!.id);
  expect(job, `a reactions job for apiKey.${action}`).toBeTruthy();
  return job!;
}

const toldAbout = async (keyId: string) =>
  (
    await q<{ user_id: string; title: string; body: string }>(
      `select user_id, title, body from notifications
        where type = 'security.pod_key_created' and source_id = $1`,
      [keyId]
    )
  ).rows;

describe("the owner hears a key for the pod", () => {
  it("made: the owner is told once, however often the job is delivered", async () => {
    const made = await api().createSystemKey({
      keyName: "Nightly export",
      scope: ["hub-protocol.read"],
    } as never);
    const job = await jobOf("create", made.id);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    const told = await toldAbout(made.id);
    expect(told).toEqual([
      {
        user_id: OWNER,
        title: "A key for this pod was created",
        body: expect.stringContaining("Nightly export"),
      },
    ]);
    // Nothing of the key is in the words.
    expect(told[0]!.body).not.toContain(made.key);
    expect(told[0]!.body).not.toContain(made.keyPrefix);
  });

  it("replaced: the owner is told once more, for the new key", async () => {
    const made = await api().createSystemKey({
      keyName: "Sync job",
      scope: ["hub-protocol.read"],
    } as never);
    const next = await api().rotate({ keyId: made.id } as never);
    expect(next.id).not.toBe(made.id);
    const job = await jobOf("rotate", next.id);
    expect((await handleReactions(job)).applied).toBe(1);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await toldAbout(next.id)).toEqual([
      {
        user_id: OWNER,
        title: "A key for this pod was created",
        body: expect.stringContaining("Sync job"),
      },
    ]);
  });

  it("two keys made the same day, or a key made and then replaced, are each told; only a fact delivered twice is told once", async () => {
    const first = await api().createSystemKey({
      keyName: "Backup one",
      scope: ["hub-protocol.read"],
    } as never);
    const second = await api().createSystemKey({
      keyName: "Backup two",
      scope: ["hub-protocol.read"],
    } as never);
    const replaced = await api().rotate({ keyId: first.id } as never);
    const jobsOf = [
      await jobOf("create", first.id),
      await jobOf("create", second.id),
      await jobOf("rotate", replaced.id),
    ];
    for (const job of jobsOf) {
      expect((await handleReactions(job)).applied).toBe(1);
      expect((await handleReactions(job)).applied).toBe(0);
    }
    // One notice per fact: the first key's making and its replacement are two.
    for (const id of [first.id, second.id, replaced.id])
      expect(await toldAbout(id)).toHaveLength(1);
  });

  it("control: another kind of key tells nobody", async () => {
    const key = `synap_hub_test_${randomUUID()}`;
    const { apiKey, owed } = await createKeyOwingFact({
      data: {
        keyName: "A connector",
        keyPrefix: "synap_hub_test_",
        key,
        scope: ["hub-protocol.read"],
        userId: ADMIN,
        keyType: "hub_inbound",
      },
      actingUserId: ADMIN,
    });
    await dispatchOwed(owed);
    const job = await jobOf("create", apiKey.id);
    expect((await handleReactions(job)).applied).toBe(0);
    expect(await toldAbout(apiKey.id)).toEqual([]);
  });
});

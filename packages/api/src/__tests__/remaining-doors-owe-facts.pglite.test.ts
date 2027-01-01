/**
 * The doors #2032 left owe their fact in the write's own transaction
 * (durable events W-d, E-β2), each through its REAL door on PGlite with every
 * @synap/database table and the REAL event outbox (0502):
 *
 *   - a space's hard purge (`purgeWorkspaceOwingFacts`, the one body of
 *     `workspaces.adminDelete` and the Hub purge): `entity.delete` and
 *     `document.delete` per removed row and `workspace.delete`, in one batch;
 *   - an automation joining or leaving a project
 *     (`projects.setAutomationMembership`): `project.update`;
 *   - a space's Home change (`workspaces.setPrimarySurface`): `workspace.update`;
 *   - a notification (`NotificationService.create`): `notification.created`;
 *   - a person's key (`mintPersonKey`): `apiKey.create`, with NO key material
 *     in the fact or in the repository's echo.
 *
 * For each: a successful call leaves exactly ONE owed row of the door's type
 * per changed subject, and the door's audit row (when it writes one) is the
 * fact's ONE events row (`auditLog` under the owed id); an owe that fails
 * rolls the write back (the state reads as before, nothing is owed).
 * Negative control: owe after the commit (as the older emit did) and the
 * rollback cases go red; drop the owe and the "ONE owed row" cases go red.
 *
 * The proposal review fact (`transitionProposal`) has its own suite:
 * `@synap/database` `proposal-review-fact.pglite.test.ts`.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  /** The fact type whose owe fails now. */
  failOwe: null as string | null,
  /** Every echo a repository appended (its row and push), data included. */
  echoes: [] as Array<{ id: string; type: string; data: unknown }>,
  /** Every audit row written: its type parts and the id it was written under. */
  audits: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  // The repositories' echo append: recorded, never written.
  const append = async (e: { id: string; type: string; data: unknown }) => {
    h.echoes.push({ id: e.id, type: e.type, data: e.data });
  };
  class EventRepository {
    constructor() {
      return new Proxy(this, {
        get: (_t, key) => (key === "append" ? append : async () => undefined),
      });
    }
  }
  return {
    ...actual,
    db: h.db,
    getDb: async () => h.db,
    EventRepository,
    eventRepository: { append },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("./owed-facts.js");
  const oweEvents = actual.oweEvents as (
    tx: unknown,
    facts: Array<Record<string, unknown>>
  ) => Promise<unknown>;
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
    // A batch fails as a whole when one of its facts' type is the failing one.
    oweEvents: async (tx: unknown, facts: Array<Record<string, unknown>>) => {
      for (const f of facts) {
        if (`${f.subjectType}.${f.action}.completed` === h.failOwe) {
          throw new Error(`owe failed (test): ${h.failOwe}`);
        }
      }
      return oweEvents(tx, facts);
    },
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../utils/audit-log.js", () => ({
  auditLog: async (entry: Record<string, unknown>) => {
    h.audits.push(entry);
    return null;
  },
}));
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 0, revoked: 0, failed: 0 }),
}));

import { linksUniqueEdgeDdl, pgliteAllTablesDdl } from "./pglite-ddl.js";
import { workspacesRouter } from "../routers/workspaces.js";
import { projectsRouter } from "../routers/projects.js";
import { NotificationService } from "../notifications/NotificationService.js";
import { mintPersonKey } from "../services/person-key-mint.js";
import { purgeWorkspaceOwingFacts } from "../services/workspace-purge.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "22222222-2222-4222-8222-222222222222";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const ctx = () =>
  ({
    db: h.db,
    authenticated: true,
    userId: USER,
    workspaceId: null,
  }) as never;

const count = async (sql: string, params: unknown[]) =>
  (await q<{ n: number }>(sql, params))[0]!.n;

const owedTypes = async (subjectKey: string) =>
  (
    await q<{ type: string }>(
      `select type from event_outbox where subject_key = $1 order by seq`,
      [subjectKey]
    )
  ).map((r) => r.type);

const owedOfType = (type: string) =>
  count(`select count(*)::int as n from event_outbox where type = $1`, [type]);

async function seedSpace(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
     values ($1, $2, $3, '{}'::jsonb, now(), now())`,
    [id, `Space ${id.slice(0, 8)}`, USER]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [id, USER]
  );
  return id;
}

/** A space holding one entity whose document hangs off it. */
async function seedSpaceWithContent() {
  const workspaceId = await seedSpace();
  const documentId = randomUUID();
  const entityId = randomUUID();
  await q(
    `insert into documents (id, user_id, workspace_id, title, type) values ($1, $2, $3, 'Doc', 'markdown')`,
    [documentId, USER, workspaceId]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, document_id) values ($1, $2, $3, 'note', 'A note', $4)`,
    [entityId, USER, workspaceId, documentId]
  );
  return { workspaceId, documentId, entityId };
}

async function seedProjectAndAutomation() {
  const workspaceId = await seedSpace();
  const projectId = randomUUID();
  const automationId = randomUUID();
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, settings, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Project', 'active', '{}'::jsonb, '{}'::jsonb, now(), now())`,
    [projectId, USER, workspaceId]
  );
  await q(
    `insert into automations (id, created_by, workspace_id, name) values ($1, $2, $3, 'Rule')`,
    [automationId, USER, workspaceId]
  );
  return { workspaceId, projectId, automationId };
}

const memberEdges = (automationId: string, projectId: string) =>
  count(
    `select count(*)::int as n from links
      where from_type = 'automation' and from_id = $1
        and to_type = 'project' and to_id = $2 and link_type = 'member_of'`,
    [automationId, projectId]
  );

const notify = async (workspaceId: string) => {
  const automationId = randomUUID();
  await q(
    `insert into automations (id, created_by, workspace_id, name) values ($1, $2, $3, 'Rule')`,
    [automationId, USER, workspaceId]
  );
  return NotificationService.create({
    type: "automation.notification",
    userId: USER,
    workspaceId,
    sourceType: "automation",
    sourceId: automationId,
    groupKey: randomUUID(),
    data: { title: "Digest", body: "b" },
  } as never);
};

const personKey = (keyName: string) =>
  mintPersonKey({
    personUserId: USER,
    keyName,
    scope: ["hub-protocol.read"],
    grant: { permissions: ["entity.read"] },
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  // The partial unique edge (0535): the membership door's insert names it in
  // its ON CONFLICT, so the fixture carries it.
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type, timezone) values ($1, 'b@x.test', 'Bea', 'human', 'UTC')`,
    [USER]
  );
}, 120_000);

beforeEach(() => {
  h.failOwe = null;
  h.echoes = [];
  h.audits = [];
});

describe("a space's hard purge owes what it removed, with the purge", () => {
  it("one fact per removed entity and document, and the space's own delete", async () => {
    const s = await seedSpaceWithContent();
    const { owed } = await purgeWorkspaceOwingFacts({
      workspaceId: s.workspaceId,
      userId: USER,
    });
    expect(owed).toHaveLength(3);
    expect(await owedTypes(`entity:${s.entityId}`)).toEqual([
      "entity.delete.completed",
    ]);
    // The entity fact carries the catalog's filter key: its kind.
    const [entityFact] = await q<{ slug: string | null }>(
      `select payload->'data'->>'profileSlug' as slug from event_outbox where subject_key = $1`,
      [`entity:${s.entityId}`]
    );
    expect(entityFact?.slug).toBe("note");
    expect(await owedTypes(`document:${s.documentId}`)).toEqual([
      "document.delete.completed",
    ]);
    expect(await owedTypes(`workspace:${s.workspaceId}`)).toEqual([
      "workspace.delete.completed",
    ]);
    expect(
      await count(`select count(*)::int as n from workspaces where id = $1`, [
        s.workspaceId,
      ])
    ).toBe(0);
  });

  it("names the page pictures among the objects to delete", async () => {
    const s = await seedSpaceWithContent();
    await q(`update documents set metadata = $2::jsonb where id = $1`, [
      s.documentId,
      JSON.stringify({
        pagePreviews: { "sha256:a": { key: "preview-obj" } },
      }),
    ]);
    const { purged } = await purgeWorkspaceOwingFacts({
      workspaceId: s.workspaceId,
      userId: USER,
    });
    expect(purged.storageKeys).toContain("preview-obj");
  });

  it("an owe that fails rolls the purge AND the space's delete back", async () => {
    const s = await seedSpaceWithContent();
    const before = await owedOfType("entity.delete.completed");
    h.failOwe = "entity.delete.completed";
    await expect(
      purgeWorkspaceOwingFacts({ workspaceId: s.workspaceId, userId: USER })
    ).rejects.toThrow(/owe failed/);
    expect(
      await count(`select count(*)::int as n from entities where id = $1`, [
        s.entityId,
      ])
    ).toBe(1);
    expect(
      await count(`select count(*)::int as n from workspaces where id = $1`, [
        s.workspaceId,
      ])
    ).toBe(1);
    expect(await owedOfType("entity.delete.completed")).toBe(before);
    // The repository's echo waits for the commit: a rollback appends none.
    expect(h.echoes).toEqual([]);
  });
});

describe("projects.setAutomationMembership owes project.update with the edge", () => {
  it.each([true, false])(
    "member %s: the edge and ONE owed fact; the audit row is that fact's row",
    async (member) => {
      const s = await seedProjectAndAutomation();
      if (!member) {
        await q(
          `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, state)
           values ($1, $2, 'automation', $3, 'project', $4, 'member_of', '{}'::jsonb, 'active')`,
          [randomUUID(), s.workspaceId, s.automationId, s.projectId]
        );
      }
      await projectsRouter.createCaller(ctx()).setAutomationMembership({
        projectId: s.projectId,
        automationId: s.automationId,
        member,
      });
      expect(await memberEdges(s.automationId, s.projectId)).toBe(
        member ? 1 : 0
      );
      const [owed] = await q<{ id: string; type: string }>(
        `select id, type from event_outbox where subject_key = $1`,
        [`project:${s.projectId}`]
      );
      expect(owed?.type).toBe("project.update.completed");
      expect(h.audits).toEqual([
        expect.objectContaining({
          subjectType: "project",
          action: "update",
          phase: "completed",
          id: owed!.id,
        }),
      ]);
    }
  );

  it("an owe that fails rolls the edge back", async () => {
    const s = await seedProjectAndAutomation();
    h.failOwe = "project.update.completed";
    await expect(
      projectsRouter.createCaller(ctx()).setAutomationMembership({
        projectId: s.projectId,
        automationId: s.automationId,
        member: true,
      })
    ).rejects.toThrow(/owe failed/);
    expect(await memberEdges(s.automationId, s.projectId)).toBe(0);
    expect(await owedTypes(`project:${s.projectId}`)).toEqual([]);
  });
});

describe("workspaces.setPrimarySurface owes workspace.update with the Home change", () => {
  it("clearing the Home owes ONE workspace.update", async () => {
    const workspaceId = await seedSpace();
    await workspacesRouter
      .createCaller(ctx())
      .setPrimarySurface({ workspaceId, primarySurface: null });
    expect(await owedTypes(`workspace:${workspaceId}`)).toEqual([
      "workspace.update.completed",
    ]);
  });

  it("an owe that fails rolls the Home change back", async () => {
    const workspaceId = await seedSpace();
    const viewId = randomUUID();
    await q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, state)
       values ($1, $2, 'workspace', $3, 'view', $4, 'attaches', '{"slot":"detail"}'::jsonb, 'active')`,
      [randomUUID(), workspaceId, workspaceId, viewId]
    );
    const homeEdges = () =>
      count(
        `select count(*)::int as n from links
          where from_type = 'workspace' and from_id = $1 and metadata->>'slot' = 'detail'`,
        [workspaceId]
      );
    const before = await homeEdges();
    h.failOwe = "workspace.update.completed";
    await expect(
      workspacesRouter
        .createCaller(ctx())
        .setPrimarySurface({ workspaceId, primarySurface: null })
    ).rejects.toThrow(/owe failed/);
    expect(await homeEdges()).toBe(before);
    expect(await owedTypes(`workspace:${workspaceId}`)).toEqual([]);
  });
});

describe("NotificationService.create owes notification.created with the row", () => {
  it("the row and ONE owed fact", async () => {
    const workspaceId = await seedSpace();
    const id = await notify(workspaceId);
    expect(id).toBeTruthy();
    expect(await owedTypes(`notification:${id}`)).toEqual([
      "notification.created.completed",
    ]);
  });

  it("an owe that fails writes no notification", async () => {
    const workspaceId = await seedSpace();
    const rowsBefore = await count(
      `select count(*)::int as n from notifications where workspace_id = $1`,
      [workspaceId]
    );
    const owedBefore = await owedOfType("notification.created.completed");
    h.failOwe = "notification.created.completed";
    // The service never throws (a notification must not break its caller's
    // flow): the failed owe reads as no notification, and nothing is owed.
    await expect(notify(workspaceId)).resolves.toBeUndefined();
    expect(await owedOfType("notification.created.completed")).toBe(owedBefore);
    expect(
      await count(
        `select count(*)::int as n from notifications where workspace_id = $1`,
        [workspaceId]
      )
    ).toBe(rowsBefore);
  });
});

describe("mintPersonKey owes apiKey.create with the key, and no key material", () => {
  it("the key and ONE owed fact; its audit row is that fact's row", async () => {
    const minted = await personKey(`Key ${randomUUID().slice(0, 8)}`);
    const [owed] = await q<{ id: string; type: string; payload: unknown }>(
      `select id, type, payload from event_outbox where subject_key = $1`,
      [`apiKey:${minted.id}`]
    );
    expect(owed?.type).toBe("apiKey.create.completed");
    expect(h.audits).toEqual([
      expect.objectContaining({ subjectType: "apiKey", id: owed!.id }),
    ]);
    // No key material anywhere the fact or the echo goes.
    const [row] = await q<{ key_hash: string; key_lookup_hash: string }>(
      `select key_hash, key_lookup_hash from api_keys where id = $1`,
      [minted.id]
    );
    const carried = JSON.stringify([owed!.payload, h.echoes, h.audits]);
    expect(carried).not.toContain(row!.key_hash);
    expect(carried).not.toContain(row!.key_lookup_hash);
    expect(carried).not.toContain(minted.key);
    expect(h.echoes.length).toBeGreaterThan(0);
  });

  it("an owe that fails writes no key", async () => {
    const keyName = `Key ${randomUUID().slice(0, 8)}`;
    h.failOwe = "apiKey.create.completed";
    await expect(personKey(keyName)).rejects.toThrow(/owe failed/);
    expect(
      await count(
        `select count(*)::int as n from api_keys where key_name = $1`,
        [keyName]
      )
    ).toBe(0);
    expect(h.echoes).toEqual([]);
  });
});

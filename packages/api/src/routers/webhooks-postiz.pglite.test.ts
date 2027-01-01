/**
 * `POST /api/webhooks/postiz/:token` on a real Postgres (PGlite), driven
 * through the real Hono route, the real token resolver, the real owner floor
 * (`entityWriteVisibleWhere`) and the real status door (`moveStatus` →
 * `applyStatusMove`). Only the event delivery is a recorder.
 *
 *  - an unknown token is 404 and touches nothing;
 *  - a published post lands its URL, time and outcome, and moves to Published
 *    ONCE — a re-delivery writes nothing and emits no second transition;
 *  - a Postiz post id no Synap post carries is a no-op;
 *  - another person's post carrying the same Postiz id is never touched;
 *  - a delivery that could not be stored is not a 2xx; one whose act failed is
 *    finished by the retry, and each fact it owes exists once.
 *
 * NEGATIVE CONTROL: in record-postiz-published.ts drop the `oweEvent` (the
 * owed updates); in webhooks-inbound.ts `storeThenAct` answer 200 in its catch.
 *
 * The payload is the one upstream Postiz sends (an ARRAY of the published
 * post — see services/postiz/record-postiz-published.ts for the source lines).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  dispatched: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchLifecycleTransition: vi.fn(async (id: string) => {
    holder.dispatched.push(id);
  }),
  // Delivered after commit on a pod; here the owed facts stay on their rows.
  dispatchOwed: async () => 0,
}));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import * as schema from "@synap/database/schema";
import { declareLifecycle, buildStoredConstraints } from "@synap/database";
import { dispatchInboundDelivery } from "@synap/events";
import {
  registerInboundWebhookHandlers,
  webhooksInboundRouter,
} from "./webhooks-inbound.js";

const OWNER = "owner-1";
const OTHER = "other-1";
const TOKEN = "pz-token-0123456789abcdef";
const POSTIZ_ID = "cm6tcts4f0005qcwit25cis26";

/** CREATE TABLE from the drizzle definition (same shape as lifecycle-pglite.ts). */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${columns.join(", ")});`;
}

/** Literal paths: CI reads them to know which change runs this file. */
const migration = (path: string) =>
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), path), "utf8");
const MIGRATION_0319 = migration(
  "../../../database/migrations/0319_lifecycle_columns.sql"
);

let pg: PGlite;
let db: any;
let postProfileId: string;

const app = new Hono();
app.route("/api/webhooks", webhooksInboundRouter);

function deliver(token: string, body: unknown) {
  return app.request(`/api/webhooks/postiz/${token}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Exactly what Postiz's orchestrator POSTs after a publish. */
function published(id: string) {
  return [
    {
      id,
      content: "The first post",
      publishDate: "2026-10-19T09:00:00.000Z",
      releaseURL: "https://www.linkedin.com/feed/update/urn:li:share:1",
      state: "PUBLISHED",
      integration: {
        id: "cm6s4uyou0001i2r47pxix6z1",
        name: "Antoine",
        providerIdentifier: "linkedin",
        picture: "https://uploads.example/p.jpeg",
        type: "social",
      },
    },
  ];
}

async function insertPost(userId: string, postizId: string | null) {
  const [e] = await db
    .insert(schema.entities)
    .values({
      userId,
      profileId: postProfileId,
      type: "post",
      title: "A post",
      status: "Scheduled",
      statusCategory: "active",
      properties: {
        "post-status": "Scheduled",
        ...(postizId ? { "postiz-post-id": postizId } : {}),
      },
    })
    .returning();
  return e.id as string;
}

/** What became of the last delivery stored. */
async function lastDelivery() {
  const r = await pg.query<{
    id: string;
    done: boolean;
    last_error: string | null;
  }>(
    `select id, dispatched_at is not null as done, last_error
       from inbound_deliveries order by received_at desc limit 1`
  );
  return r.rows[0]!;
}

/** The `entity.update` facts owed for a post. */
async function updatesOwed(id: string) {
  const r = await pg.query<{ data: Record<string, unknown> }>(
    `select payload->'data' as data from event_outbox
      where type = 'entity.update.completed' and subject_key like '%' || $1`,
    [id]
  );
  return r.rows.map((x) => x.data);
}

async function row(id: string) {
  const r = await pg.query<{
    status: string | null;
    properties: Record<string, unknown>;
    updated_at: Date;
  }>(`select status, properties, updated_at from entities where id = $1`, [id]);
  return r.rows[0]!;
}

beforeAll(async () => {
  pg = new PGlite();
  for (const t of [
    schema.profiles,
    schema.propertyDefs,
    schema.profileProperties,
    schema.entities,
    schema.entityFacets,
    schema.lifecycleTransitionOutbox,
    schema.proposals,
    schema.tools,
    schema.relations,
    schema.links,
    schema.projects,
    schema.workspaces,
    schema.workspaceMembers,
    schema.apiKeys,
    schema.projectMembers,
    schema.podMembers,
    schema.users,
    schema.inboundDeliveries,
  ]) {
    await pg.exec(ddlFor(t as unknown as PgTable));
  }
  await pg.exec(MIGRATION_0319);
  await pg.exec(
    migration("../../../database/migrations/0502_event_outbox.sql")
  );
  const index = migration(
    "../../../database/migrations/0500_inbound_deliveries_source.sql"
  ).match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_source_delivery_uq"[\s\S]*?;/
  );
  await pg.exec(index![0]);
  registerInboundWebhookHandlers();
  await pg.exec(
    `insert into users (id, email) values ('${OWNER}', 'o@example.test'), ('${OTHER}', 'x@example.test')`
  );
  // The person who connected the pod-wide tool is in the pod.
  await pg.exec(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), '${OWNER}', 'member')`
  );
  db = drizzle(pg, { schema });
  holder.db = db;

  // The Content OS `post` kind with its declared lifecycle (content-os.yaml).
  const [p] = await db
    .insert(schema.profiles)
    .values({ slug: "post", displayName: "Post", profileKind: "kind" })
    .returning();
  postProfileId = p.id;
  const [d] = await db
    .insert(schema.propertyDefs)
    .values({
      slug: "post-status",
      valueType: "string",
      profileId: p.id,
      constraints: buildStoredConstraints({
        enumOptions: [
          { key: "Idea", category: "open" },
          { key: "Scheduled", category: "active" },
          { key: "Published", category: "done" },
          { key: "Archived", category: "lost", humanOnly: true },
        ],
      }),
    })
    .returning();
  await db
    .insert(schema.profileProperties)
    .values({ profileId: p.id, propertyDefId: d.id });
  await declareLifecycle(db, { profileId: p.id, propertySlug: "post-status" });

  await db.insert(schema.tools).values({
    createdBy: OWNER,
    workspaceId: null,
    name: "postiz",
    kind: "api",
    metadata: { postiz: { webhook: { token: TOKEN } } },
  });
}, 120_000);
afterAll(async () => pg?.close());

describe("POST /api/webhooks/postiz/:token", () => {
  it("an unknown token is 404 and touches nothing", async () => {
    const id = await insertPost(OWNER, "pz-unknown-token-case");
    const before = await row(id);
    const res = await deliver(
      "not-the-token",
      published("pz-unknown-token-case")
    );
    expect(res.status).toBe(404);
    expect(await row(id)).toEqual(before);
  });

  it("a payload that is not Postiz's array is 400", async () => {
    const res = await deliver(TOKEN, { id: POSTIZ_ID });
    expect(res.status).toBe(400);
  });

  it("moves the matching post to Published once, with its URL and time", async () => {
    const mine = await insertPost(OWNER, POSTIZ_ID);
    const theirs = await insertPost(OTHER, POSTIZ_ID);
    const theirsBefore = await row(theirs);
    holder.dispatched.length = 0;

    const res = await deliver(TOKEN, published(POSTIZ_ID));
    expect(res.status).toBe(200);
    expect(await lastDelivery()).toMatchObject({
      done: true,
      last_error: null,
    });

    const after = await row(mine);
    expect(after.status).toBe("Published");
    expect(after.properties).toMatchObject({
      "post-status": "Published",
      "post-url": "https://www.linkedin.com/feed/update/urn:li:share:1",
      "published-at": "2026-10-19T09:00:00.000Z",
      "publish-outcome": "succeeded",
      "postiz-post-id": POSTIZ_ID,
    });
    expect(holder.dispatched).toHaveLength(1);
    // The facts it wrote are owed once, as any update of a record.
    expect(await updatesOwed(mine)).toEqual([
      expect.objectContaining({
        profileSlug: "post",
        "changed.post-url": true,
        "publish-outcome": "succeeded",
      }),
    ]);

    // Another person's post carrying the same Postiz id: untouched.
    expect(await row(theirs)).toEqual(theirsBefore);

    // Re-delivery: nothing written, no second transition.
    const res2 = await deliver(TOKEN, published(POSTIZ_ID));
    expect(await res2.json()).toEqual({ received: true, deduped: true });
    expect(await updatesOwed(mine)).toHaveLength(1);
    expect(await row(mine)).toEqual(after);
    expect(holder.dispatched).toHaveLength(1);
  });

  it("a Postiz post no Synap post carries is a no-op", async () => {
    const bystander = await insertPost(OWNER, "pz-someone-else");
    const before = await row(bystander);
    const res = await deliver(TOKEN, published("pz-never-scheduled"));
    expect(res.status).toBe(200);
    expect(await lastDelivery()).toMatchObject({
      done: true,
      last_error: "1 published post(s) match no post in the pod",
    });
    expect(await row(bystander)).toEqual(before);
  });

  it("a delivery that could not be stored is not a 2xx and moves nothing", async () => {
    const id = await insertPost(OWNER, "pz-store-down");
    const before = await row(id);
    await pg.exec(`alter table inbound_deliveries rename to down`);
    const res = await deliver(TOKEN, published("pz-store-down"));
    await pg.exec(`alter table down rename to inbound_deliveries`);
    expect(res.status).toBe(500);
    expect(await row(id)).toEqual(before);
  });

  it("a try that failed after storing is finished by the retry, each fact once", async () => {
    const id = await insertPost(OWNER, "pz-crash");
    // The status move cannot commit: its outbox is gone for this try.
    await pg.exec(`alter table lifecycle_transition_outbox rename to down`);
    const res = await deliver(TOKEN, published("pz-crash"));
    await pg.exec(`alter table down rename to lifecycle_transition_outbox`);
    expect(res.status).toBe(200);
    expect((await row(id)).status).toBe("Scheduled");
    const owed = await lastDelivery();
    expect(owed.done).toBe(false);

    await pg.query(
      `update inbound_deliveries set claimed_until = null where id = $1`,
      [owed.id]
    );
    expect(await dispatchInboundDelivery(owed.id)).toBe(true);
    expect((await row(id)).status).toBe("Published");
    expect(await updatesOwed(id)).toHaveLength(1);
  });
});

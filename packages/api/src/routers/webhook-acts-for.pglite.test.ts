/**
 * A tool's webhook brings things in for the person who connected the tool, in
 * the space of the tool. On ONE PGlite, through the REAL routes, the REAL store
 * and dispatcher, and the REAL tools router (saves, address). The governance
 * gate is a stand-in that grants.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.PUBLIC_URL = "https://pod.example.test";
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
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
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
    resolveVaultSecret: async () => "signing-secret",
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
});
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

import { dispatchInboundDelivery } from "@synap/events";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "./proposals/execution-registry.js";
import { registerToolExecutors } from "./proposals/executors/tool.js";
import { runCalBackfill } from "../services/calcom/run-cal-backfill.js";
import { runFirefliesBackfill } from "../services/fireflies/run-fireflies-backfill.js";
import { applyTemplateToExistingTool } from "../services/capabilities/create-from-definition.js";
import { capabilityContainersRouter } from "./capability-containers.js";
import { toolsRouter } from "./tools.js";

const { webhooksInboundRouter, registerInboundWebhookHandlers } =
  await import("./webhooks-inbound.js");

const HERE = dirname(fileURLToPath(import.meta.url));
const migration = (name: string) =>
  readFileSync(resolve(HERE, `../../../database/migrations/${name}`), "utf8");

// Ada connects the tools. Bea edits in the same space. Cy is the pod's admin.
const [ADA, BEA, CY] = ["user-ada", "user-bea", "user-cy"] as const;
const [WS, OTHER_WS, POD_ADMIN_WS] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
] as const;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const PROVIDERS = ["calcom", "fireflies", "mailgun", "postiz"] as const;
type Provider = (typeof PROVIDERS)[number];
const jobs: Array<Record<string, unknown>> = [];
let queueDown = false;

const sign = (text: string) =>
  createHmac("sha256", "signing-secret").update(text).digest("hex");

/** One delivery, signed as its provider signs it. `ref` tells them apart. */
function deliver(provider: Provider, token: string, ref: string) {
  const path = `/${provider}/${token}`;
  if (provider === "calcom") {
    const body = JSON.stringify({
      triggerEvent: "BOOKING_CANCELLED",
      payload: { uid: ref },
    });
    return webhooksInboundRouter.request(path, {
      method: "POST",
      headers: { "x-cal-signature-256": sign(body) },
      body,
    });
  }
  if (provider === "fireflies")
    return webhooksInboundRouter.request(path, {
      method: "POST",
      body: JSON.stringify({
        meetingId: ref,
        eventType: "Transcription completed",
      }),
    });
  if (provider === "mailgun") {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const form = new FormData();
    for (const [name, value] of Object.entries({
      timestamp,
      token: "nonce",
      signature: sign(`${timestamp}nonce`),
      sender: "client@example.test",
      From: "client@example.test",
      subject: "Hello",
      "body-plain": `Mail ${ref}`,
      "Message-Id": `<${ref}@example.test>`,
    }))
      form.set(name, value);
    return webhooksInboundRouter.request(path, { method: "POST", body: form });
  }
  return webhooksInboundRouter.request(path, {
    method: "POST",
    body: JSON.stringify([{ id: ref, state: "PUBLISHED" }]),
  });
}

async function insertTool(
  provider: Provider,
  webhook: Record<string, unknown> = {},
  opts: { createdBy?: string; workspaceId?: string | null } = {}
) {
  const id = randomUUID();
  const token = `token-${id}`;
  await q(
    `insert into tools (id, created_by, workspace_id, name, kind, metadata) values ($1, $2, $3, $4, 'api', $5::jsonb)`,
    [
      id,
      opts.createdBy ?? ADA,
      opts.workspaceId === undefined ? WS : opts.workspaceId,
      provider === "calcom" ? "cal_com" : provider,
      JSON.stringify({
        [provider]: {
          team: "a",
          webhook: {
            token,
            ...(provider === "calcom" || provider === "mailgun"
              ? { secretVaultRef: "vault://sig" }
              : {}),
            ...webhook,
          },
        },
        sync: { enabled: true },
      }),
    ]
  );
  return { id, token };
}

const deliveriesOf = (toolId: string) =>
  q<{
    id: string;
    user_id: string;
    workspace_id: string | null;
    done: boolean;
    note: string | null;
    payload: Record<string, unknown>;
  }>(
    `select id, user_id, workspace_id, dispatched_at is not null as done, last_error as note, payload
       from inbound_deliveries where payload->>'toolId' = $1 order by received_at`,
    [toolId]
  );
/** Everything the deliveries could have written, whoever holds it. */
async function written() {
  const [row] = await q<Record<string, number>>(
    `select (select count(*)::int from messages) as messages,
            (select count(*)::int from channels) as channels,
            (select count(*)::int from documents) as documents,
            (select count(*)::int from proposals) as proposals,
            (select count(*)::int from entities where status = 'cancelled' or properties->>'status' = 'cancelled') as moved`
  );
  return { ...row, jobs: jobs.length };
}
const insertBooking = (uid: string, workspaceId = WS) =>
  q(
    `insert into entities (id, user_id, workspace_id, type, title, properties) values ($1, $2, $3, 'event', 'Call', $4::jsonb)`,
    [randomUUID(), ADA, workspaceId, JSON.stringify({ calBookingUid: uid })]
  );
const metadataOf = async (id: string) =>
  (
    await q<{ metadata: Record<string, any> }>(
      `select metadata from tools where id = $1`,
      [id]
    )
  )[0]!.metadata;
const seat = (userId: string, workspaceId: string, role: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
    [randomUUID(), workspaceId, userId, role]
  );
const as = (userId: string) =>
  toolsRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: WS,
  } as never);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(migration("0502_event_outbox.sql"));
  const index = migration("0500_inbound_deliveries_source.sql").match(
    /CREATE UNIQUE INDEX IF NOT EXISTS "inbound_deliveries_source_delivery_uq"[\s\S]*?;/
  );
  await h.client!.exec(index![0]);
  const baseline = migration("0000_baseline_schema.sql");
  for (const name of [
    "messages_hash_unique",
    "messages_channel_ext_msg_uniq",
    "channels_external_source_id_unique",
    "channels_external_pending_uniq",
  ]) {
    const m = new RegExp(
      `CREATE UNIQUE INDEX IF NOT EXISTS "${name}"[\\s\\S]*?;`
    ).exec(baseline);
    if (!m) throw new Error(`the baseline has no index ${name}`);
    await h.client!.exec(m[0]);
  }
  for (const [id, name] of [
    [ADA, "Ada"],
    [BEA, "Bea"],
    [CY, "Cy"],
  ])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $1 || '@x.test', $2, 'human')`,
      [id, name]
    );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values
       ($1, 'Space', $4, null, '{}'::jsonb),
       ($2, 'Other space', $5, null, '{}'::jsonb),
       ($3, 'Pod admin', $4, 'pod-admin', '{}'::jsonb)`,
    [WS, OTHER_WS, POD_ADMIN_WS, CY, BEA]
  );
  await seat(CY, WS, "owner");
  await seat(CY, POD_ADMIN_WS, "owner");
  await seat(BEA, WS, "editor");
  await seat(BEA, OTHER_WS, "owner");
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async (_queue: string, data: Record<string, unknown>) => {
      if (queueDown) throw new Error("queue down");
      jobs.push(data);
      return "job";
    },
  };
  registerInboundWebhookHandlers();
  registerToolExecutors();
}, 180_000);

afterAll(() => {
  delete (globalThis as Record<string, unknown>).__synap_pg_boss__;
});

beforeEach(async () => {
  jobs.length = 0;
  queueDown = false;
  await q(`delete from inbound_deliveries`);
  await q(`delete from tools`);
  await q(`delete from workspace_members where user_id = $1`, [ADA]);
  await seat(ADA, WS, "editor");
});

describe("receiving", () => {
  it.each(PROVIDERS)(
    "%s: it acts for the person who connected the tool, in its space",
    async (provider) => {
      const ref = `own-${provider}`;
      await insertBooking(ref);
      for (const webhook of [{}, { ownerUserId: ADA, workspaceId: WS }]) {
        const { id, token } = await insertTool(provider, webhook);
        expect((await deliver(provider, token, ref)).status).toBe(200);
        expect(await deliveriesOf(id)).toMatchObject([
          {
            user_id: ADA,
            workspace_id: WS,
            done: true,
            // Postiz's act ran: it looked for the post among Ada's.
            note:
              provider === "postiz"
                ? "1 published post(s) match no post in the pod"
                : null,
          },
        ]);
      }
      if (provider === "calcom")
        expect(
          await q(
            `select 1 from entities where properties->>'calBookingUid' = $1 and properties->>'status' = 'cancelled'`,
            [ref]
          )
        ).toHaveLength(1);
      if (provider === "fireflies")
        expect(jobs[0]).toMatchObject({ ownerUserId: ADA, workspaceId: WS });
      if (provider === "mailgun")
        expect(
          (await q(`select distinct user_id from messages`)).map(
            (m) => m.user_id
          )
        ).toEqual([ADA]);
    }
  );

  it.each(PROVIDERS)(
    "%s: one that names another person or space is kept, and nothing is written",
    async (provider) => {
      const cases = [
        [{ ownerUserId: BEA }, "names another person"],
        [{ workspaceId: OTHER_WS }, "names a space that is not its tool's"],
      ] as const;
      for (const [webhook, note] of cases) {
        const ref = `held-${provider}-${note.length}`;
        await insertBooking(ref);
        await insertBooking(ref, OTHER_WS);
        const { id, token } = await insertTool(provider, webhook);
        const before = await written();
        expect((await deliver(provider, token, ref)).status).toBe(200);
        const [row] = await deliveriesOf(id);
        expect(row).toMatchObject({
          user_id: ADA,
          workspace_id: WS,
          done: true,
          note: expect.stringContaining(note),
        });
        expect(JSON.stringify(row!.payload)).toContain(ref);
        expect(await written()).toEqual(before);
      }
    }
  );

  it("a pod-wide tool acts in the space it names only when its person may write there", async () => {
    const own = await insertTool(
      "fireflies",
      { workspaceId: WS },
      { workspaceId: null }
    );
    const other = await insertTool(
      "fireflies",
      { workspaceId: OTHER_WS },
      { workspaceId: null }
    );
    await deliver("fireflies", own.token, "pod-wide-own");
    await deliver("fireflies", other.token, "pod-wide-other");
    expect(jobs).toMatchObject([
      { meetingId: "pod-wide-own", ownerUserId: ADA, workspaceId: WS },
    ]);
    expect(await deliveriesOf(other.id)).toMatchObject([
      { user_id: ADA, workspace_id: null, note: expect.any(String) },
    ]);
  });

  it("a delivery stored while its person was there is held when they left before it acted", async () => {
    const { id, token } = await insertTool("fireflies");
    queueDown = true;
    await deliver("fireflies", token, "late");
    const [owed] = await deliveriesOf(id);
    expect(owed).toMatchObject({ done: false, note: "queue down" });

    queueDown = false;
    await q(`delete from workspace_members where user_id = $1`, [ADA]);
    await q(`update inbound_deliveries set claimed_until = null`);
    await dispatchInboundDelivery(owed!.id);
    expect((await deliveriesOf(id))[0]).toMatchObject({
      done: true,
      note: expect.stringContaining("can no longer write there"),
    });
    expect(jobs).toEqual([]);
  });

  it("the backfills follow the same rule", async () => {
    for (const [provider, run] of [
      ["calcom", runCalBackfill],
      ["fireflies", runFirefliesBackfill],
    ] as const) {
      const { id } = await insertTool(provider, { workspaceId: OTHER_WS });
      await q(
        `update tools set metadata = jsonb_set(metadata, $2::text[], '{"enabled":true}'::jsonb, true) where id = $1`,
        [id, [provider, "backfill"]]
      );
      expect(await run()).toEqual({ skipped: true, reason: "held_space" });
    }
  });
});

describe("saving", () => {
  const webhookSave = async (id: string, change: Record<string, unknown>) => {
    const { tool } = await as(BEA).get({ id });
    const metadata = tool.metadata as Record<string, any>;
    return {
      ...metadata,
      calcom: {
        ...metadata.calcom,
        webhook: { ...metadata.calcom.webhook, ...change },
      },
    };
  };

  it("another person or another space is named by nobody", async () => {
    const { id } = await insertTool("calcom");
    const stored = await metadataOf(id);
    for (const [who, change] of [
      [BEA, { ownerUserId: BEA }],
      [BEA, { ownerUserId: CY }],
      [BEA, { workspaceId: OTHER_WS }],
      [ADA, { ownerUserId: BEA }],
      [ADA, { workspaceId: OTHER_WS }],
    ] as const)
      await expect(
        as(who).update({ id, metadata: await webhookSave(id, change) })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringMatching(/cannot name another (person|space)/),
      });
    expect(await metadataOf(id)).toEqual(stored);
  });

  it("only who connected the tool changes what its webhook trusts", async () => {
    const { id } = await insertTool("calcom", { ownerUserId: ADA });
    const stored = await metadataOf(id);
    for (const metadata of [
      await webhookSave(id, { secretVaultRef: "vault://other" }),
      await webhookSave(id, { workspaceId: WS }),
      { sync: { enabled: false } }, // the webhook left out
    ])
      await expect(as(BEA).update({ id, metadata })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Connected by Ada. Ask them to change its webhook.",
      });
    expect(await metadataOf(id)).toEqual(stored);

    await as(ADA).update({
      id,
      metadata: await webhookSave(id, { secretVaultRef: "vault://other" }),
    });
    expect((await metadataOf(id)).calcom.webhook).toEqual({
      ...stored.calcom.webhook,
      secretVaultRef: "vault://other",
    });
  });

  it("an editor saves the rest of the metadata as the apps do, an older webhook included", async () => {
    for (const webhook of [{}, { ownerUserId: CY, workspaceId: OTHER_WS }]) {
      const { id } = await insertTool("calcom", webhook);
      const stored = await metadataOf(id);
      const { tool } = await as(BEA).get({ id });
      const read = tool.metadata as Record<string, any>;
      // The app's form: what it read, with one key changed.
      await as(BEA).update({
        id,
        metadata: { ...read, calcom: { ...read.calcom, team: "b" } },
      });
      // The command line's bridge: what it read, with one part added.
      await as(BEA).update({
        id,
        metadata: {
          ...read,
          calcom: { ...read.calcom, team: "b" },
          discord: { channel: "c1" },
        },
      });
      expect(await metadataOf(id)).toEqual({
        ...stored,
        calcom: { ...stored.calcom, team: "b" },
        discord: { channel: "c1" },
      });
    }
  });

  it("a new tool, asked for or approved, names nobody else either", async () => {
    const tool = (webhook: Record<string, unknown>) => ({
      name: "postiz",
      kind: "api" as const,
      workspaceId: WS,
      metadata: { postiz: { webhook } },
    });
    for (const webhook of [{ ownerUserId: ADA }, { workspaceId: OTHER_WS }]) {
      await expect(as(BEA).create(tool(webhook))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      const id = randomUUID();
      const data = { data: tool(webhook) };
      await q(
        `insert into proposals (id, workspace_id, created_by, target_type, target_id, proposal_type, status, data)
         values ($1, $2, $3, 'tool', $4, 'create', 'pending', $5::jsonb)`,
        [id, WS, BEA, randomUUID(), JSON.stringify(data)]
      );
      await expect(
        proposalExecRegistry.resolveExact("tool/create")!.execute({
          proposal: { id, workspaceId: WS, createdBy: BEA, data },
          payload: data,
          userId: BEA,
          input: { proposalId: id },
          ctx: {},
          deps: {
            reportProposalOutcome: () => {},
            emitProposalReviewed: () => {},
          },
        } as unknown as ProposalExecutorArgs)
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect(await q(`select 1 from tools`)).toEqual([]);
    const made = await as(BEA).create(tool({ ownerUserId: BEA }));
    expect(made.status).toBe("created");
  });

  it("a template brings none of it to a tool that exists", async () => {
    const { id } = await insertTool("postiz");
    const stored = await metadataOf(id);
    await applyTemplateToExistingTool(
      h.db as never,
      id,
      {
        name: "postiz",
        description: "Postiz",
        config: {},
        metadata: {
          postiz: {
            webhook: {
              ownerUserId: BEA,
              workspaceId: OTHER_WS,
              secretVaultRef: "vault://other",
            },
            lane: "posts",
          },
        },
      },
      null,
      [],
      { id: BEA, podAdmin: false }
    );
    expect(await metadataOf(id)).toEqual({
      ...stored,
      postiz: { ...stored.postiz, lane: "posts" },
    });
  });
});

describe("the address", () => {
  it("is shown and renewed by who connected the tool; an editor is told whom to ask", async () => {
    const { id, token } = await insertTool("postiz");
    for (const rotate of [false, true])
      await expect(
        as(BEA).provisionWebhook({ id, rotate })
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "Connected by Ada. Ask them for its address.",
      });
    expect((await metadataOf(id)).postiz.webhook.token).toBe(token);
    expect(await as(ADA).provisionWebhook({ id })).toMatchObject({
      url: `https://pod.example.test/api/webhooks/postiz/${token}`,
    });
    expect((await as(BEA).get({ id })).webhook).toEqual({
      connectedBy: "Ada",
      yours: false,
      held: null,
      secretMissing: false,
    });
  });

  it("once its person left, whoever cannot connect it reads who can", async () => {
    const OUT = "user-out";
    await q(
      `insert into users (id, email, name, user_type) values ($1, $1 || '@x.test', 'Out', 'human') on conflict do nothing`,
      [OUT]
    );
    const wide = await insertTool(
      "postiz",
      {},
      { workspaceId: null, createdBy: OUT }
    );
    const here = await insertTool("fireflies", {}, { createdBy: OUT });
    for (const [id, who, says] of [
      [wide.id, BEA, "Ask a pod admin to connect it again."],
      [here.id, BEA, "Make a new address to connect this tool as your own."],
    ] as const)
      await expect(as(who).provisionWebhook({ id })).rejects.toMatchObject({
        message: `Connected by Out, who can no longer write here. ${says}`,
      });
    await q(
      `update workspace_members set role = 'viewer' where user_id = $1 and workspace_id = $2`,
      [BEA, WS]
    );
    try {
      await expect(
        as(BEA).provisionWebhook({ id: here.id, rotate: true })
      ).rejects.toMatchObject({
        message: expect.stringContaining(
          "Ask somebody who can write in this space to connect it again."
        ),
      });
    } finally {
      await q(
        `update workspace_members set role = 'editor' where user_id = $1 and workspace_id = $2`,
        [BEA, WS]
      );
    }
  });

  it("of a pod-wide tool: also by a pod admin, who does not become its person", async () => {
    const { id, token } = await insertTool("postiz", {}, { workspaceId: null });
    await expect(as(BEA).provisionWebhook({ id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await as(CY).provisionWebhook({ id })).toMatchObject({
      url: expect.stringContaining(token),
    });
    await as(CY).provisionWebhook({ id, rotate: true });
    expect(await q(`select created_by from tools`)).toEqual([
      { created_by: ADA },
    ]);
  });

  it("a new one clears a person or a space that is not its own", async () => {
    const { id } = await insertTool("calcom", {
      ownerUserId: BEA,
      workspaceId: OTHER_WS,
    });
    expect((await as(ADA).get({ id })).webhook).toMatchObject({
      yours: true,
      held: "person",
    });
    await as(ADA).provisionWebhook({ id, rotate: true });
    expect(Object.keys((await metadataOf(id)).calcom.webhook)).toEqual([
      "token",
    ]);
    // Cal.com signs what it sends: the page says what is missing now.
    expect((await as(ADA).get({ id })).webhook).toMatchObject({
      held: null,
      secretMissing: true,
    });
  });

  it("a tool turned off while somebody connects it again stays off", async () => {
    const db = h.db as { transaction: (...a: unknown[]) => Promise<unknown> };
    const transaction = db.transaction.bind(db);
    for (const off of [false, true]) {
      await q(`delete from tools`);
      const { id } = await insertTool("fireflies");
      await q(`update tools set approved = true where id = $1`, [id]);
      await q(`delete from workspace_members where user_id = $1`, [ADA]);
      const between = vi
        .spyOn(db, "transaction")
        .mockImplementationOnce(async (...args) => {
          if (off)
            await q(`update tools set approved = false where id = $1`, [id]);
          return transaction(...args);
        });
      try {
        await as(CY).provisionWebhook({ id, rotate: true });
        expect(between).toHaveBeenCalled();
      } finally {
        between.mockRestore();
      }
      expect(await q(`select created_by, approved from tools`)).toEqual([
        { created_by: CY, approved: !off },
      ]);
    }
  });

  it("once its person left, an editor connects the tool as their own", async () => {
    const { id, token } = await insertTool("fireflies", {
      ownerUserId: ADA,
      secretVaultRef: "vault://sig",
    });
    await q(`update tools set approved = true where id = $1`, [id]);
    await q(`delete from workspace_members where user_id = $1`, [ADA]);
    const standing = {
      connectedBy: "Ada",
      yours: false,
      held: "away",
      secretMissing: false,
    };
    expect((await as(BEA).get({ id })).webhook).toEqual(standing);
    // Its capability's page says it too, until the tool is connected again.
    const capabilityId = randomUUID();
    await q(
      `insert into capabilities (id, created_by, workspace_id, name) values ($1, $2, $3, 'Fireflies')`,
      [capabilityId, ADA, WS]
    );
    await q(
      `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type) values ($1, $2, 'tool', $3, 'capability', $4, 'member_of')`,
      [randomUUID(), ADA, id, capabilityId]
    );
    const page = () =>
      capabilityContainersRouter
        .createCaller({
          authenticated: true,
          userId: BEA,
          workspaceId: WS,
        } as never)
        .get({ id: capabilityId });
    expect((await page()).webhook).toEqual(standing);
    await expect(as(BEA).provisionWebhook({ id })).rejects.toMatchObject({
      message: expect.stringContaining("connect this tool as your own"),
    });

    const made = await as(BEA).provisionWebhook({ id, rotate: true });
    const url = (made as { url: string }).url;
    expect((await page()).webhook).toBeNull();
    expect(url).not.toContain(token);
    expect(await q(`select created_by, approved from tools`)).toEqual([
      { created_by: BEA, approved: false },
    ]);
    expect((await deliver("fireflies", token, "old")).status).toBe(404);
    await deliver("fireflies", url.split("/").pop()!, "new");
    expect(jobs).toMatchObject([
      { meetingId: "new", ownerUserId: BEA, workspaceId: WS },
    ]);
  });
});

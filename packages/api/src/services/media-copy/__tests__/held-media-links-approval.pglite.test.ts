/**
 * A file the one media door holds THROUGH the approval gate gets its links
 * after approval (`held-media-links.ts`).
 *
 * MEASURED DEFECT (read on main, Dec 2026): when the file create was
 * PROPOSED, `holdExternalMedia` answered its links `pending` and nothing ever
 * made them: `create-governed-file-entity` returned only the proposal id and
 * no executor wrote the edge or the channel row, so an approved file stayed
 * unlinked from the post it was made for.
 *
 * Driven on PGlite end to end, nothing hand-built in between: the REAL door
 * (`holdExternalMedia`, bytes in hand) → the REAL governed file create
 * (`createGovernedFileEntityForStoredDocument` → `entities.create`, whose
 * gate files the agent's create as a proposal: the gate's verdict is stubbed,
 * the record it is handed is the one stored) → the REAL `entity/create`
 * approval executor → the REAL governed relations door, as the approver.
 * Stubbed: the gate's verdict, object storage, the event spine.
 *
 * Rows rule out:
 *  - a proposed file approved with no edge and no channel row (the defect);
 *  - a link that cannot be made at approval failing the file's approval, or
 *    vanishing without a word (it is logged, the file lands, the edge that
 *    can be made is made).
 *
 * Negative control: revert the `entity/create` executor's call to
 * `applyHeldMediaLinksOnApproval` and the first row goes red (no edge).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  logs: [] as Array<{ level: string; args: unknown[] }>,
  /** The records the gate filed as proposals (its `data`). */
  filed: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: {
      append: async () => ({ id: crypto.randomUUID() }),
      emitCompleted: async () => undefined,
    },
  };
});
vi.mock("@synap/storage", () => ({
  storage: { delete: async () => undefined },
}));
// The gate's VERDICT only: an agent's entity create is proposed (its record
// kept as the proposal's data, as `createPendingProposal` stores it); every
// other write (the approver's replay, the approver's edge) is allowed.
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (args: {
    subjectType: string;
    action: string;
    agentUserId?: string;
    data?: Record<string, unknown>;
  }) => {
    if (
      args.subjectType === "entity" &&
      args.action === "create" &&
      args.agentUserId
    ) {
      h.filed.push(args.data ?? {});
      return {
        proposalId: crypto.randomUUID(),
        proposalType: "create",
        reviewUrl: "https://pod.test/review",
      };
    }
    return { allowed: true };
  },
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Not about events: the fact an entity door owes in its write's
  // transaction is stubbed (durable events E-gamma).
  ...(await import("../../../__tests__/owed-facts.js")).stubOwedFacts(),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap-core/core", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const capture =
    (level: string) =>
    (...args: unknown[]) =>
      void h.logs.push({ level, args });
  const logger = {
    info: capture("info"),
    warn: capture("warn"),
    error: capture("error"),
    debug: capture("debug"),
    child: () => logger,
  };
  return { ...actual, createLogger: () => logger };
});

import * as schema from "@synap/database/schema";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import "../../../access/grant-read.js";
import {
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "../../../routers/proposals/execution-registry.js";
import { registerEntityExecutors } from "../../../routers/proposals/executors/entity.js";
import {
  holdExternalMedia,
  type HoldExternalMediaDeps,
} from "../hold-external-media.js";
import { png } from "./fixtures.js";

const OWNER = randomUUID();
const AGENT = randomUUID();
const STRANGER = randomUUID();
const WS = randomUUID();
const POST = randomUUID();
const CHANNEL = randomUUID();
const THEIR_CHANNEL = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  for (const [id, email, type] of [
    [OWNER, "owner@example.test", "human"],
    [AGENT, "agent@example.test", "agent"],
    [STRANGER, "stranger@example.test", "human"],
  ] as const) {
    await q(`insert into users (id, email, user_type) values ($1,$2,$3)`, [
      id,
      email,
      type,
    ]);
  }
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Studio',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
  // `file` is a POD-scope kind in production (a held file has no
  // workspace_id and names its space as its home).
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, workspace_id)
     values ($1,'file','File','kind','system','pod',true,'{}'::jsonb,null)`,
    [randomUUID()]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
     values ($1,$2,$3,'post','A post','{}'::jsonb,'{}'::jsonb)`,
    [POST, OWNER, WS]
  );
  await q(
    `insert into relation_defs (id, slug, display_name, workspace_id, user_id, ui_hints, is_directional)
     values ($1,'media_for','Media for',null,$2,'{}'::jsonb,true)`,
    [randomUUID(), OWNER]
  );
  // The owner's channel, and one the owner cannot read.
  for (const [id, userId] of [
    [CHANNEL, OWNER],
    [THEIR_CHANNEL, STRANGER],
  ] as const) {
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, title)
       values ($1,$2,null,'personal','active','Chat')`,
      [id, userId]
    );
  }
  registerEntityExecutors();
}, 120_000);

beforeEach(() => {
  h.logs.length = 0;
  h.filed.length = 0;
});

function deps(): HoldExternalMediaDeps {
  return {
    database: h.db as never,
    sleep: async () => undefined,
    rateLimit: () => undefined,
    store: {
      storeBuffer: async (p) => {
        const id = randomUUID();
        await q(
          `insert into documents (id, user_id, workspace_id, title, type, storage_url, storage_key, size, mime_type, metadata)
           values ($1,$2,$3,$4,'file','',$5,$6,$7,$8::jsonb)`,
          [
            id,
            p.userId,
            p.workspaceId,
            p.filename,
            `files/${id}`,
            p.buffer.length,
            p.mimeType,
            JSON.stringify(p.metadata ?? {}),
          ]
        );
        return {
          documentId: id,
          storageKey: `files/${id}`,
          storageUrl: "",
          size: p.buffer.length,
          document: { id, storageKey: `files/${id}` },
        };
      },
    },
  };
}

const executorDeps = {
  reportProposalOutcome: vi.fn(),
  emitProposalReviewed: vi.fn(),
  stampProjectMembership: vi.fn(async () => {}),
} as unknown as ProposalExecutorArgs["deps"];

/** Hold one image as the agent, under the gate that proposes its file. */
async function proposeHeldFile(channelId: string, width: number) {
  const report = await holdExternalMedia(
    {
      sources: [
        {
          bytes: Buffer.from(png(width, 30)),
          mime: "image/png",
          // One name per call: two files named alike in a space are refused by
          // the duplicate-name guard (ENTITY_WEAK_DEDUP) before approval runs.
          name: `a-${width}.png`,
        },
      ],
      actor: { userId: OWNER, workspaceId: WS, agentUserId: AGENT },
      origin: { kind: "capability", verb: "fal_generate_image" },
      policy: { kinds: ["image"] },
      links: {
        entities: [{ entityId: POST, relation: "media_for" }],
        channel: { channelId, messageId: randomUUID() },
      },
    },
    deps()
  );
  const item = report.items[0]!;
  expect(item.status).toBe("proposed");
  expect(item.links.map((l) => l.state)).toEqual(["pending", "pending"]);
  expect(h.filed).toHaveLength(1);
  return { item, record: h.filed[0]! };
}

/** Approve the filed record through the REAL entity/create executor. */
async function approve(proposalId: string, record: Record<string, unknown>) {
  const exec = proposalExecRegistry.resolveExact("entity/create");
  if (!exec) throw new Error("entity/create executor is not registered");
  const data = {
    requestId: `r-${proposalId}`,
    source: "agent",
    targetType: "entity",
    targetId: record.id,
    changeType: "create",
    data: record,
  };
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, created_by, agent_user_id, subject_user_id)
     values ($1, null, 'entity', $2, 'create', ('{"actsWithAccountOf":null}'::jsonb || $3::jsonb), 'pending', $4, $5, $4)`,
    [proposalId, record.id, JSON.stringify(data), OWNER, AGENT]
  );
  return exec.execute({
    proposal: {
      id: proposalId,
      targetType: "entity",
      targetId: record.id,
      proposalType: "create",
      workspaceId: null,
      sessionId: null,
      projectId: null,
      agentUserId: AGENT,
      subjectUserId: OWNER,
      sourceMessageId: null,
      data,
    },
    payload: data as never,
    userId: OWNER,
    input: { proposalId },
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps: executorDeps,
  } as unknown as ProposalExecutorArgs);
}

const edges = async (fileId: string) =>
  (
    await q<{ type: string; target_entity_id: string; user_id: string }>(
      `select type, target_entity_id, user_id from relations where source_entity_id = $1`,
      [fileId]
    )
  ).rows;
const channelRows = async (fileId: string) =>
  (
    await q<{ channel_id: string; user_id: string }>(
      `select channel_id, user_id from channel_context_items where object_id = $1`,
      [fileId]
    )
  ).rows;

describe("a file held through the approval gate gets its links after approval", () => {
  it("approved: the edge to the post and the channel row exist", async () => {
    const { item, record } = await proposeHeldFile(CHANNEL, 80);
    // The asked links ride the proposal's record.
    expect(record.heldMediaLinks).toMatchObject({
      workspaceId: WS,
      entities: [{ entityId: POST, relation: "media_for" }],
      channel: { channelId: CHANNEL },
      metadata: { origin: "capability", verb: "fal_generate_image" },
    });
    await approve(item.proposalId!, record);

    const [file] = (
      await q<{ id: string }>(
        `select id from entities where type = 'file' and document_id = $1`,
        [item.documentId]
      )
    ).rows;
    expect(file).toBeTruthy();
    expect(await edges(file!.id)).toEqual([
      { type: "media_for", target_entity_id: POST, user_id: OWNER },
    ]);
    expect(await channelRows(file!.id)).toEqual([
      { channel_id: CHANNEL, user_id: OWNER },
    ]);
  });

  it("approved: a file of a private conversation is linked to it, in no space", async () => {
    const chat = randomUUID();
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, title, external_source, external_id)
       values ($1, $2, $3, 'external', 'active', 'Dana', 'telegram', $4)`,
      [chat, OWNER, WS, `chat-${chat}`]
    );
    const { item, record } = await proposeHeldFile(chat, 82);
    await approve(item.proposalId!, record);
    const [file] = (
      await q<{ id: string; space: string | null }>(
        `select id, coalesce(workspace_id, home_workspace_id) as space from entities where type = 'file' and document_id = $1`,
        [item.documentId]
      )
    ).rows;
    expect(file!.space).toBeNull();
    expect(await channelRows(file!.id)).toEqual([
      { channel_id: chat, user_id: OWNER },
    ]);
  });

  it("a link the approver cannot make is logged, the file still lands, the other link is made", async () => {
    const { item, record } = await proposeHeldFile(THEIR_CHANNEL, 81);
    await expect(approve(item.proposalId!, record)).resolves.toMatchObject({
      success: true,
    });
    const [file] = (
      await q<{ id: string }>(
        `select id from entities where type = 'file' and document_id = $1`,
        [item.documentId]
      )
    ).rows;
    expect(file).toBeTruthy();
    expect(await edges(file!.id)).toHaveLength(1);
    expect(await channelRows(file!.id)).toEqual([]);
    const said = h.logs.filter(
      (l) =>
        l.level === "warn" &&
        l.args[1] ===
          "media-intake: a proposed file's link was not made on approval"
    );
    expect(said).toEqual([
      expect.objectContaining({
        args: [
          expect.objectContaining({
            proposalId: item.proposalId,
            fileEntityId: file!.id,
            target: THEIR_CHANNEL,
            relation: "channel",
          }),
          expect.any(String),
        ],
      }),
    ]);
  });
});

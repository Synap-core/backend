/**
 * A document's history on the timeline: ONE item per version, naming who wrote
 * it. An agent creates a page, edits it (the patch door behind MCP
 * `synap_update_document`, the Hub patch and PATCH), has a second edit
 * approved (the proposal executor's apply), and a person restores a version
 * (the `document-restore` job). Read through `events.window`, the read behind
 * `synap_get_timeline` with `subjectIds`.
 *
 * Real: the doors, `claimDocumentRevision`, the owe, the delivery
 * (`dispatchOwed`, with its `events` append through the real
 * `EventRepository` SQL), the events floor and the window.
 * Stubbed: storage (a blob map), governance (`h.propose` decides), the queue,
 * the realtime posts.
 *
 * NEGATIVE CONTROLS: drop the patch door's `oweEvent` and the update items are
 * missing; make the window name an agent only when `is_agent` is set and the
 * agent's items read as the person's.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
  /** The gate files a proposal instead of granting. */
  propose: false,
  proposalData: null as Record<string, unknown> | null,
  failOwe: null as string | null,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const Repo = actual.EventRepository as new (sql: unknown) => unknown;
  const repo = new Repo({
    unsafe: async (sql: string, params: unknown[]) =>
      (await client.query(sql, params)).rows,
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: repo,
    getEventRepository: () => repo,
    emitDocumentContentReplaced: async () => ({ ok: true }),
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      return { url: key, path: key, size: text.length, checksum };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined, {
      failType: () => h.failOwe,
    }),
  };
});
vi.mock("@synap/jobs/utils/realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  broadcastSuccess: vi.fn(async () => ({ success: true })),
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async (opts: { data: Record<string, unknown> }) => {
    if (!h.propose) return { granted: true };
    h.proposalData = opts.data;
    return {
      granted: false,
      proposalId: "prop-1",
      proposalType: "document.update",
      summary: "s",
      reasoning: "r",
      reviewPath: "/open/prop-1",
      reviewUrl: "https://pod/open/prop-1",
    };
  },
}));

import {
  createDocumentWithContent,
  getEventRepository,
  runWithActingAgent,
  db,
} from "@synap/database";
import { handleDocumentRestore } from "@synap/jobs/workers/snapshot-worker.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import "../access/grant-read.js";
import {
  applyDocumentPatch,
  applyApprovedDocumentPatch,
} from "../services/document-patch/apply-document-patch.js";
import { eventsRouter } from "./events.js";

const M0502 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0502_event_outbox.sql"
  ),
  "utf8"
);

const USER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();
const PROPOSAL = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** The document's timeline, oldest first: `[type, actor kind, actor id]`. */
async function timeline(documentId: string) {
  const answer = await eventsRouter
    .createCaller({ authenticated: true, userId: USER } as never)
    .window({
      from: new Date(Date.now() - 3_600_000),
      to: new Date(Date.now() + 3_600_000),
      subjectIds: [documentId],
      subjectTypes: ["document"],
    } as never);
  return [...answer.items]
    .reverse()
    .map((i) => [i.type, i.actor?.kind, i.actor?.id]);
}

const AS_AGENT = ["agent", AGENT];
const UPDATE = "document.update.completed";

/**
 * A logged fact whose fan-out did not finish (a reactor this fixture cannot
 * serve) holds its document's next one back until the sweeper's retry: settle
 * what is logged, as that retry would.
 */
const settle = () =>
  q(
    `update event_outbox set emitted_at = now() where emitted_at is null and event_id is not null`
  );

async function agentCreates(): Promise<string> {
  const doc = await runWithActingAgent(AGENT, () =>
    createDocumentWithContent(db, getEventRepository(), {
      ownerUserId: USER,
      workspaceId: WS,
      title: "Page",
      type: "markdown",
      content: "First line.\n",
      mimeType: "text/markdown",
      provenance: { createdByKind: "ai_agent", agentUserId: AGENT },
    })
  );
  return doc.id;
}

async function agentEdits(documentId: string, find: string, replace: string) {
  await settle();
  return runWithActingAgent(AGENT, () =>
    applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId,
      ops: [{ op: "replace_text", old: find, new: replace }],
    })
  );
}

beforeAll(async () => {
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = {
    send: async () => "job",
  };
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
    USER,
    "owner@x.test",
  ]);
  await q(
    `insert into users (id, email, user_type, name, created_by_user_id) values ($1,$2,'agent','Claude Code',$3)`,
    [AGENT, "agent@x.test", USER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [WS, USER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, USER]
  );
}, 120_000);

describe("a document's versions on the timeline", () => {
  it("one item per version, the agent as actor; a person's restore is the person's", async () => {
    const id = await agentCreates();
    await agentEdits(id, "First", "Second");

    h.propose = true;
    const filed = await agentEdits(id, "Second", "Third");
    expect(filed.status).toBe("proposed");
    h.propose = false;
    // Filing writes no version, so it adds no item.
    expect(await timeline(id)).toHaveLength(2);
    await settle();
    await applyApprovedDocumentPatch(
      {
        id: PROPOSAL,
        targetId: id,
        agentUserId: AGENT,
        data: h.proposalData,
      },
      USER
    );

    const [first] = await q<{ id: string }>(
      `select id from document_versions where document_id = $1 and version = 1`,
      [id]
    );
    await settle();
    await handleDocumentRestore({
      data: { documentId: id, versionId: first!.id, userId: USER },
    } as never);

    expect(await timeline(id)).toEqual([
      ["document.create.completed", ...AS_AGENT],
      [UPDATE, ...AS_AGENT],
      [UPDATE, ...AS_AGENT],
      [UPDATE, "person", USER],
    ]);

    // The person stays the owner of the agent's facts; the approval names who
    // decided it.
    const rows = await q<{ user_id: string; data: Record<string, unknown> }>(
      `select user_id, data from events where subject_id = $1 and type = $2 order by timestamp`,
      [id, UPDATE]
    );
    expect(rows.map((r) => r.user_id)).toEqual([USER, USER, USER]);
    expect(rows[1]!.data).toMatchObject({
      proposalId: PROPOSAL,
      reviewedBy: USER,
    });
  });

  it("the patch door owes IN its write's transaction: a failed owe writes nothing", async () => {
    const id = await agentCreates();
    h.failOwe = UPDATE;
    await expect(agentEdits(id, "First", "Never")).rejects.toThrow();
    h.failOwe = null;
    const [row] = await q<{ content_revision: number; storage_key: string }>(
      `select content_revision, storage_key from documents where id = $1`,
      [id]
    );
    expect(row!.content_revision).toBe(1);
    expect(h.blobs.get(row!.storage_key)).toBe("First line.\n");
    expect(await timeline(id)).toHaveLength(1);
  });
});

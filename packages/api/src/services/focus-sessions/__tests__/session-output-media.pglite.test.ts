/**
 * WHAT A SESSION MADE, with what a preview needs (decision 79eb0b7b, L3).
 *
 *  1. `listSessionOutputs` carries `media` ({mimeType, documentId}) on each
 *     output, read in the SAME title reads: a file entity's own document and
 *     `mimeType` property, a document's own id, `mime_type` and `type`.
 *  2. A file an agent attached to ANOTHER thing, PROPOSED and then approved,
 *     is recorded as the session's output too (the immediate attach already
 *     was, `agent-upload.ts`): before, the approval recorded only the thing
 *     the file was attached to, and the session's "Made" never showed the file.
 *
 * REACHABILITY, on PGlite: the REAL `applyProposalApproval` with the REAL
 * `entity/update` executor (and its `attachSourceBlob`), the REAL
 * `recordSessionArtifact` and the REAL `listSessionOutputs`. Stubbed at the
 * same seams as `session-output-track-title.pglite.test.ts`.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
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
  const db = drizzle(client, { schema: schema as never });
  return {
    ...actual,
    db,
    getDb: async () => db,
    EventRepository: class {
      async append() {}
    },
    // The entity update the approval replays appends its events here; this
    // suite has no event store (the real one dials Postgres).
    eventRepository: { append: async () => undefined },
  };
});

vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

vi.mock("../../links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLinks: async () => [],
}));

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => {},
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { applyProposalApproval } from "../../../routers/proposals/apply-approval.js";
import { listSessionOutputs } from "../session-outputs.js";

const USER = "user-1";
const AGENT = "agent-1";
const PROJECT = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    // `id` and the timestamps keep their defaults: the approval's artifact
    // insert leaves `created_at` to the table, and the join sorts by it.
    const def = !c.hasDefault
      ? ""
      : c.name === "id"
        ? " default gen_random_uuid()"
        : type.startsWith("timestamp")
          ? " default now()"
          : "";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  // The REAL track table shape (defaults matter: the service inserts without
  // them) — the same DDL `tracks.pglite.test.ts` uses.
  await h.client!.exec(`
    create table project_tracks (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null,
      user_id text not null,
      playbook_id uuid,
      name text not null,
      definition_snapshot jsonb not null default '{}'::jsonb,
      method_version text not null default '1',
      current_stage text,
      status text not null default 'active',
      params jsonb not null default '{}'::jsonb,
      stage_history jsonb not null default '[]'::jsonb,
      direction text,
      kpi jsonb,
      verdict text,
      verdict_reason text,
      verdict_by text,
      verdict_at timestamptz,
      -- 0345 — what a goal holds.
      end_state text,
      criteria jsonb,
      drop_conditions jsonb,
      work_kind text,
      uncertainty text,
      kind_confirmed_by text,
      kind_confirmed_at timestamptz,
      -- 0350 — the goal's loop (W4).
      loop jsonb,
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create schema pgboss;
    create table pgboss.job (id uuid primary key default gen_random_uuid(), name text, state text, data jsonb);
  `);
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  await q(`insert into users (id, email) values ($1, $2)`, [
    USER,
    `${USER}@example.test`,
  ]);
  // A pod-personal project the human owns.
  await q(
    `insert into projects (id, user_id, name, created_at, updated_at) values ($1, $2, 'Synap', now(), now())`,
    [PROJECT, USER]
  );
});

async function seedSession(): Promise<string> {
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, title, status, expected_outputs, created_at, updated_at)
     values ($1, $2, 'Minerve in 2D', 'active', '[]'::jsonb, now(), now())`,
    [sessionId, USER]
  );
  return sessionId;
}

async function seedDocument(
  type: string,
  mime: string,
  title: string
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into documents (id, user_id, title, type, storage_key, storage_url, mime_type, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, now(), now())`,
    [id, USER, title, type, `k/${id}`, `https://store.test/k/${id}`, mime]
  );
  return id;
}

async function seedEntity(
  title: string,
  props: Record<string, unknown>,
  documentId: string | null
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, type, title, properties, document_id, created_at, updated_at)
     values ($1, $2, 'file', $3, $4::jsonb, $5, now(), now())`,
    [id, USER, title, JSON.stringify(props), documentId]
  );
  return id;
}

async function outputsOf(sessionId: string) {
  const { db } = await import("@synap/database");
  const res = await listSessionOutputs({
    db: db as never,
    userId: USER,
    sessionId,
  });
  expect(res).not.toBeNull();
  return res!.outputs;
}

describe("a session's outputs carry what a preview needs", () => {
  it("a file entity: its own document and media type; a document: itself, its type and media type", async () => {
    const sessionId = await seedSession();
    const imageDoc = await seedDocument("file", "image/png", "sheet.png");
    const sheet = await seedEntity(
      "Contact sheet",
      { mimeType: "image/png", fileSize: 1200 },
      imageDoc
    );
    const page = await seedDocument("html", "text/html", "Test page");
    for (const [kind, refId] of [
      ["entity", sheet],
      ["document", page],
    ]) {
      await q(
        `insert into artifacts (id, user_id, kind, ref_id, title, origin_kind, session_id, state, created_at, updated_at)
         values (gen_random_uuid(), $1, $2, $3, 'x', 'agent', $4, 'working', now(), now())`,
        [USER, kind, refId, sessionId]
      );
    }
    const outputs = await outputsOf(sessionId);
    expect(outputs.find((o) => o.refId === sheet)?.media).toEqual({
      mimeType: "image/png",
      documentId: imageDoc,
    });
    expect(outputs.find((o) => o.refId === page)?.media).toEqual({
      mimeType: "text/html",
      documentId: page,
      documentType: "html",
    });
  });
});

describe("a file attached to another thing, proposed then approved", () => {
  it("is recorded as the session's output too, with its preview facts", async () => {
    const sessionId = await seedSession();
    const asset = await seedEntity("Owl · master SVG", {}, null);
    const fileDoc = await seedDocument("file", "image/png", "states-34px.png");
    const staged = {
      documentId: fileDoc,
      storageKey: `k/${fileDoc}`,
      storageUrl: `https://store.test/k/${fileDoc}`,
      size: 1200,
      mimeType: "image/png",
      filename: "states-34px.png",
    };
    // The STORED envelope `gateAndAttachStagedSourceBlob` files: the patch
    // under `data`, the staged reference beside the provenance properties.
    const proposalId = randomUUID();
    const data = {
      targetType: "entity",
      targetId: asset,
      changeType: "update",
      data: {
        id: asset,
        properties: {
          sourceFileDocumentId: fileDoc,
          sourceFileUrl: staged.storageUrl,
          sourceFileSize: staged.size,
          sourceFileMimeType: staged.mimeType,
          sourceFileName: staged.filename,
        },
        sourceFile: staged,
      },
    };
    await q(
      `insert into proposals (id, status, proposal_type, target_type, target_id, session_id, agent_user_id, data, comments, revision_history, created_at, updated_at)
       values ($1, 'pending', 'update', 'entity', $2, $3, $4, $5::jsonb, '[]'::jsonb, '[]'::jsonb, now(), now())`,
      [proposalId, asset, sessionId, AGENT, JSON.stringify(data)]
    );
    const { db } = await import("@synap/database");
    const { eq } = await import("drizzle-orm");
    const proposal = await (
      db as unknown as {
        query: { proposals: { findFirst: (a: unknown) => Promise<unknown> } };
      }
    ).query.proposals.findFirst({ where: eq(schema.proposals.id, proposalId) });
    const result = await applyProposalApproval({
      proposal: proposal as never,
      userId: USER,
      input: { proposalId },
      ctx: { authenticated: true, userId: USER } as never,
    });
    expect(result.success, JSON.stringify(result)).toBe(true);

    const outputs = await outputsOf(sessionId);
    expect(outputs.find((o) => o.refId === fileDoc)).toMatchObject({
      kind: "document",
      title: "states-34px.png",
      media: { mimeType: "image/png", documentId: fileDoc },
    });
  });
});

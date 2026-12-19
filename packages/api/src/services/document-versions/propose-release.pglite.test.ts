/**
 * AN AGENT PROPOSES A RELEASE, A PERSON APPROVES IT (versions plan b24e4f1a:
 * "an agent may PROPOSE a release for the person to approve; only a person
 * promotes"). Through the REAL filing service (`proposeDocumentRelease`), the
 * REAL insert door (`insertPendingProposal`: its dedup and supersede), the
 * REAL `document/release` executor and the REAL promote core it calls, on
 * PGlite WITH migration 0533 (the release CHECKs, the unique release number,
 * the trigger that freezes a release) and the real membership read.
 *
 * Doubles: the edit floor is a plain row read (its own suites:
 * documents.owner.pglite.test.ts); the API's pending door
 * (`createPendingProposal`) is the insert door alone, with its owner floor
 * (its receipt session and notifications have their own suites); the event
 * log is captured.
 *
 * Rows rule out:
 *  - an ask filed anywhere but on the document (target, type, payload), or
 *    one that marks a row before anyone approves it;
 *  - the same ask filed twice; the agent's newer ask leaving the older one
 *    waiting beside it;
 *  - an ask for a version already released, another document's version, or
 *    a document with no saved version;
 *  - an approval by an AGENT, or by a person who does not manage the space,
 *    that releases anything; a space owner's approval that does not release
 *    exactly the version asked, under its label, through the person's core.
 *
 * Negative control (the positive job's NEG_REF): without the executor
 * (`document/release` unregistered) the approval cases go red; without the
 * core's agent check passed through (`agentUserId` dropped from the
 * executor's call) the agent case releases and goes red.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  events: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("@synap/storage", () => ({
  storage: { delete: async () => undefined },
}));
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { stubOwedFacts } = await import("../../__tests__/owed-facts.js");
  const stub = stubOwedFacts();
  return {
    ...actual,
    ...stub,
    oweEvent: async (tx: unknown, fact: Record<string, unknown>) => {
      const owed = await stub.oweEvent(tx, fact);
      h.events.push(fact);
      return owed;
    },
  };
});
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: async () => null,
}));
// The edit floor has its own suites; here it is the row, or NOT_FOUND.
vi.mock("../../utils/document-edit-access.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const loadRow = async (_userId: string, id: string) => {
    const { documents, documentReadColumns, eq } =
      await import("@synap/database");
    const { TRPCError } = await import("@trpc/server");
    const db = h.db as {
      select: (c: unknown) => {
        from: (t: unknown) => { where: (w: unknown) => Promise<unknown[]> };
      };
    };
    const [row] = await db
      .select(documentReadColumns)
      .from(documents)
      .where(eq(documents.id, id));
    if (!row) throw new TRPCError({ code: "NOT_FOUND" });
    return row;
  };
  return {
    ...actual,
    loadReadableDocument: vi.fn(loadRow),
    loadEditableDocument: vi.fn(loadRow),
  };
});
// The API's pending door, reduced to the insert door it files through.
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async (input: Record<string, unknown>) => {
    const { insertPendingProposal } = await import("@synap/database");
    const { proposal } = await insertPendingProposal(
      {
        ...(input as never),
        createdBy:
          (input.agentUserId as string | null) ?? (input.userId as string),
        subjectUserId: input.userId as string,
      },
      h.db as never
    );
    return proposal;
  },
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerDocumentExecutors } from "../../routers/proposals/executors/document.js";
import { proposeDocumentRelease } from "./propose-release.js";

registerDocumentExecutors();

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATION_0533 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0533_document_releases.sql"),
  "utf8"
);

const OWNER = randomUUID(); // owner of SPACE
const EDITOR = randomUUID(); // editor of SPACE: may ask, may not approve
const AGENT = randomUUID();
const OTHER_AGENT = randomUUID();
const SPACE = randomUUID();
const SESSION = randomUUID();
const DOC = randomUUID();
const OTHER = randomUUID();
const EMPTY = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function insertDoc(id: string) {
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, current_version,
       last_saved_version, content_revision, size, metadata, created_at, updated_at)
     values ($1,$2,$3,'Pricing plan','markdown',2,2,5,0,'{}'::jsonb,
             '2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')`,
    [id, OWNER, SPACE]
  );
}
async function insertVersion(
  id: string,
  documentId: string,
  version: number,
  minute: number,
  content = `v${version}`
) {
  await q(
    `insert into document_versions (id, document_id, version, content, size, author, author_id, created_at)
     values ($1,$2,$3,$4,0,'ai',$5,$6)`,
    [
      id,
      documentId,
      version,
      content,
      AGENT,
      new Date(Date.UTC(2026, 11, 1, 10, minute)),
    ]
  );
}

const ask = (over: Partial<Parameters<typeof proposeDocumentRelease>[0]>) =>
  proposeDocumentRelease({
    userId: OWNER,
    agentUserId: AGENT,
    documentId: DOC,
    sessionId: SESSION,
    ...over,
  });

async function proposalRow(id: string) {
  const { rows } = await q<{
    status: string;
    target_type: string;
    target_id: string;
    proposal_type: string;
    agent_user_id: string | null;
    subject_user_id: string | null;
    data: Record<string, unknown>;
  }>(
    `select status, target_type, target_id, proposal_type, agent_user_id, subject_user_id, data
       from proposals where id = $1`,
    [id]
  );
  return rows[0]!;
}
async function versionRow(id: string) {
  const { rows } = await q<{
    kind: string | null;
    release_number: number | null;
    label: string | null;
    released_by: string | null;
  }>(
    `select kind, release_number, label, released_by from document_versions where id = $1`,
    [id]
  );
  return rows[0]!;
}
async function releasedPointer(id: string) {
  const { rows } = await q<{ released_version_id: string | null }>(
    `select released_version_id from documents where id = $1`,
    [id]
  );
  return rows[0]!.released_version_id;
}

const deps = {
  emitProposalReviewed: vi.fn(),
  reportProposalOutcome: vi.fn(),
};
/** The approval as the shared dispatch runs it: the stored row, the approver. */
async function approve(
  proposalId: string,
  approver: string,
  ctx: Record<string, unknown> = {}
) {
  const { rows } = await q<Record<string, unknown>>(
    `select id, target_type as "targetType", target_id as "targetId",
            proposal_type as "proposalType", workspace_id as "workspaceId",
            session_id as "sessionId", project_id as "projectId",
            agent_user_id as "agentUserId", source_message_id as "sourceMessageId",
            data
       from proposals where id = $1`,
    [proposalId]
  );
  const executor = proposalExecRegistry.resolveExact("document/release");
  expect(executor, "document/release has an approval half").toBeDefined();
  return executor!.execute({
    proposal: rows[0],
    payload: null,
    userId: approver,
    input: { proposalId },
    ctx: { userId: approver, ...ctx },
    deps,
  } as never);
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  await h.client!.exec(MIGRATION_0533);
  await q(
    `insert into workspaces (id, owner_id, name) values ($1,$2,'Space')`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, joined_at)
     values (gen_random_uuid(),$1,$2,'owner',now()), (gen_random_uuid(),$1,$3,'editor',now())`,
    [SPACE, OWNER, EDITOR]
  );
}, 120_000);

let V: Record<"v1" | "v2" | "yjs" | "other", string>;
beforeEach(async () => {
  h.events = [];
  await h.client!.exec(
    `drop trigger if exists "document_versions_release_is_permanent" on "document_versions";
     delete from document_versions; delete from documents; delete from proposals;`
  );
  await h.client!.exec(MIGRATION_0533);
  V = {
    v1: randomUUID(),
    v2: randomUUID(),
    yjs: randomUUID(),
    other: randomUUID(),
  };
  await insertDoc(DOC);
  await insertVersion(V.v1, DOC, 1, 1);
  await insertVersion(V.v2, DOC, 2, 2);
  await insertVersion(V.yjs, DOC, 1, 3, "yjs:AAECAw==");
  await insertDoc(OTHER);
  await insertVersion(V.other, OTHER, 1, 1);
  await insertDoc(EMPTY);
});

describe("an agent's release ask is filed on the document, never applied", () => {
  it("files ONE document/release proposal naming the version and label; nothing is marked", async () => {
    const out = await ask({
      versionId: V.v1,
      label: "  Pricing agreed  ",
      reasoning: "Pricing is agreed with the client.",
    });
    expect(out).toMatchObject({
      status: "proposed",
      documentId: DOC,
      versionId: V.v1,
      label: "Pricing agreed",
    });
    const row = await proposalRow(out.proposalId);
    expect(row).toMatchObject({
      status: "pending",
      target_type: "document",
      target_id: DOC,
      proposal_type: "release",
      agent_user_id: AGENT,
      subject_user_id: OWNER,
    });
    expect(row.data).toMatchObject({
      changeType: "release",
      release: {
        versionId: V.v1,
        savedAt: "2026-12-01T10:01:00.000Z",
        label: "Pricing agreed",
      },
      reasoning: "Pricing is agreed with the client.",
    });
    expect((await versionRow(V.v1)).kind).not.toBe("release");
    expect(await releasedPointer(DOC)).toBeNull();
    expect(h.events).toHaveLength(0);
  });

  it("without a version, asks for the LAST saved one (version desc, saved desc)", async () => {
    // V.yjs (version 1, saved last) is not the last row: version 2 is.
    const out = await ask({});
    expect(out.versionId).toBe(V.v2);
    expect(out.label).toBeNull();
  });

  it("the same ask twice is ONE proposal; a newer ask replaces the older one", async () => {
    const first = await ask({ versionId: V.v1 });
    const again = await ask({ versionId: V.v1, reasoning: "still ready" });
    expect(again.proposalId).toBe(first.proposalId);
    const newer = await ask({ versionId: V.v2, label: "Final" });
    expect(newer.proposalId).not.toBe(first.proposalId);
    expect((await proposalRow(first.proposalId)).status).toBe("withdrawn");
    expect((await proposalRow(newer.proposalId)).status).toBe("pending");
    // Another agent's ask is not this agent's revision: both wait.
    const theirs = await ask({ agentUserId: OTHER_AGENT, versionId: V.v1 });
    expect((await proposalRow(theirs.proposalId)).status).toBe("pending");
    expect((await proposalRow(newer.proposalId)).status).toBe("pending");
  });

  it("refuses what could never be released, and files nothing", async () => {
    await expect(ask({ versionId: V.other })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(ask({ documentId: EMPTY })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(ask({ versionId: V.yjs })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(ask({ label: "x".repeat(201) })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    const { rows } = await q<{ n: number }>(
      `select count(*)::int as n from proposals`
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("refuses a version that is already a release", async () => {
    const filed = await ask({ versionId: V.v1 });
    await approve(filed.proposalId, OWNER);
    await expect(ask({ versionId: V.v1 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});

describe("the document/release approval is the person's promote, as the approver", () => {
  it("a space owner approves: that version becomes release 1 under its label, by them", async () => {
    const filed = await ask({ versionId: V.v1, label: "Pricing agreed" });
    const out = await approve(filed.proposalId, OWNER);
    expect(out).toMatchObject({
      success: true,
      primaryId: DOC,
      effect: { applied: "verified", rows: 1, ids: [V.v1] },
    });
    expect(await versionRow(V.v1)).toEqual({
      kind: "release",
      release_number: 1,
      label: "Pricing agreed",
      released_by: OWNER,
    });
    expect(await releasedPointer(DOC)).toBe(V.v1);
    expect((await proposalRow(filed.proposalId)).status).toBe("approved");
    // The person's core owed the one fact, for the approver.
    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({
      subjectType: "document",
      action: "release",
      subjectId: DOC,
      userId: OWNER,
      data: { versionId: V.v1, releaseNumber: 1, newRelease: true },
    });
    // Approving again writes nothing more.
    await expect(approve(filed.proposalId, OWNER)).resolves.toMatchObject({
      alreadyApproved: true,
    });
    expect(h.events).toHaveLength(1);
  });

  it("an AGENT approving is refused: nothing is released, the ask still waits", async () => {
    const filed = await ask({ versionId: V.v1 });
    await expect(
      approve(filed.proposalId, OWNER, { agentUserId: OTHER_AGENT })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await versionRow(V.v1)).kind).not.toBe("release");
    expect(await releasedPointer(DOC)).toBeNull();
    expect((await proposalRow(filed.proposalId)).status).toBe("pending");
  });

  it("the asking agent approving its own ask is refused the same way", async () => {
    const filed = await ask({ versionId: V.v1 });
    await expect(
      approve(filed.proposalId, OWNER, { agentUserId: AGENT })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await releasedPointer(DOC)).toBeNull();
  });

  it("a space EDITOR (not owner or admin) approving is refused: nothing is released", async () => {
    const filed = await ask({ userId: EDITOR, versionId: V.v1 });
    await expect(approve(filed.proposalId, EDITOR)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await versionRow(V.v1)).kind).not.toBe("release");
    expect((await proposalRow(filed.proposalId)).status).toBe("pending");
  });
});

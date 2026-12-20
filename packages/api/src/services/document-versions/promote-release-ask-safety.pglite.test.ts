/**
 * A RELEASE ASK NEVER ROLLS THE DOCUMENT BACK, AND A PERSON'S RELEASE SETTLES
 * THE ASKS IT MAKES MOOT (review c5e78ba8, M1 and M2). Through the REAL promote
 * core and the REAL `document/release` executor on PGlite with migration 0533
 * (same harness as propose-release.pglite.test.ts).
 *
 *  M1: approving an ask for a version that became a release since (and is no
 *      longer current) is refused (CONFLICT) and the pointer stays; the
 *      person's own promote of that release is still a rollback.
 *  M2: the person's promote withdraws the pending asks it made moot (same
 *      transaction), and leaves every other ask (a newer version, another
 *      document) pending.
 *
 * Negative control: without `intent: 'new'` in the executor the stale-ask case
 * rolls back and goes red; without `settleStaleReleaseAsks` the settle cases
 * go red.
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
        ...input,
        createdBy:
          (input.agentUserId as string | null) ?? (input.userId as string),
        subjectUserId: input.userId as string,
      } as never,
      h.db as never
    );
    return proposal;
  },
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../routers/proposals/execution-registry.js";
import { registerDocumentExecutors } from "../../routers/proposals/executors/document.js";
import { proposeDocumentRelease } from "./propose-release.js";
import { promoteDocumentVersion } from "./promote-release.js";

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
  // Every schema table, derived (`pglite-ddl.ts`), then 0533's constraints.
  await h.client!.exec(pgliteAllTablesDdl());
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

let V: Record<"v1" | "v2" | "v3", string>;
let DOC2: string;
beforeEach(async () => {
  h.events = [];
  await h.client!.exec(
    `drop trigger if exists "document_versions_release_is_permanent" on "document_versions";
     delete from document_versions; delete from documents; delete from proposals;`
  );
  await h.client!.exec(MIGRATION_0533);
  V = { v1: randomUUID(), v2: randomUUID(), v3: randomUUID() };
  DOC2 = randomUUID();
  await insertDoc(DOC);
  await insertVersion(V.v1, DOC, 1, 1);
  await insertVersion(V.v2, DOC, 2, 2);
  await insertVersion(V.v3, DOC, 3, 3);
  await insertDoc(DOC2);
});

const promote = (versionId: string, over: Record<string, unknown> = {}) =>
  promoteDocumentVersion({
    documentId: DOC,
    versionId,
    userId: OWNER,
    ...over,
  });

describe("M1: an approval never rolls the document back", () => {
  it("a stale ask (its version became a release, no longer current) is refused; the pointer stays", async () => {
    const stale = await ask({ versionId: V.v1 });
    await promote(V.v1); // release 1 by the person, while the ask waits
    await promote(V.v2); // release 2 is current now
    // The promote settled the ask; put it back to pending, as an approval
    // racing the settle would find it.
    await q(`update proposals set status = 'pending' where id = $1`, [
      stale.proposalId,
    ]);
    await expect(approve(stale.proposalId, OWNER)).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already release 1.*out of date/),
    });
    expect(await releasedPointer(DOC)).toBe(V.v2);
    expect((await proposalRow(stale.proposalId)).status).not.toBe("approved");
  });

  it("the person's own promote of an older release is still a rollback", async () => {
    await promote(V.v1);
    await promote(V.v2);
    const back = await promote(V.v1);
    expect(back).toMatchObject({
      newRelease: false,
      pointerMoved: true,
      releaseNumber: 1,
    });
    expect(await releasedPointer(DOC)).toBe(V.v1);
  });

  it("a fresh ask still releases through the executor", async () => {
    const filed = await ask({ versionId: V.v1 });
    await approve(filed.proposalId, OWNER);
    expect(await releasedPointer(DOC)).toBe(V.v1);
    expect((await proposalRow(filed.proposalId)).status).toBe("approved");
  });
});

describe("M2: the person's release settles the asks it makes moot", () => {
  it("withdraws a pending ask for the promoted version and for an older one", async () => {
    const forV1 = await ask({ versionId: V.v1 });
    const forV2 = await ask({ agentUserId: OTHER_AGENT, versionId: V.v2 });
    await promote(V.v2);
    expect((await proposalRow(forV2.proposalId)).status).toBe("withdrawn");
    expect((await proposalRow(forV1.proposalId)).status).toBe("withdrawn");
  });

  it("leaves a newer version's ask, and another document's ask, pending", async () => {
    const newer = await ask({ versionId: V.v3 });
    const v2 = randomUUID();
    await insertVersion(v2, DOC2, 1, 1);
    const elsewhere = await ask({ documentId: DOC2, versionId: v2 });
    await promote(V.v2);
    expect((await proposalRow(newer.proposalId)).status).toBe("pending");
    expect((await proposalRow(elsewhere.proposalId)).status).toBe("pending");
  });

  it("an approved ask's own approval is not withdrawn by its own promote", async () => {
    const filed = await ask({ versionId: V.v2 });
    await approve(filed.proposalId, OWNER);
    expect((await proposalRow(filed.proposalId)).status).toBe("approved");
  });
});

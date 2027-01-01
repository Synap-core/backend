/**
 * A document edit's TEXT reaches only people who may read the document
 * (finding 9b7d81e1, 2026-12-03).
 *
 * A person suggests an edit of their own document that belongs to no space,
 * through the REAL door (`suggestDocumentPatch` → `createEventBackedProposal`
 * → `createPendingProposal`, on PGlite with every @synap/database table). The
 * proposal is filed with no space and carries the edit text (`ops`, the
 * before/after `preview`). A row in no space is listed to its own people only
 * (`unplacedRequestVisibleWhere`); the same edit filed in a space is listed to
 * that space's viewers, who may not read the document. The REAL `proposals.list` (the display enrichment that
 * `proposals.get` and Hub `GET /proposals/:id` share) and the shared
 * redaction the Hub `listProposals` and MCP `synap_list_proposals` doors call
 * on raw rows are driven here.
 *
 * Rows rule out:
 *  - MEMBER (editor of the space, cannot read the document): the row in no
 *    space is not listed to them.
 *  - VIEWER of the space an edit is filed in (an edit filed in a session takes
 *    the session's space, whatever the document's): text withheld too. The
 *    row is built by hand from the real one, with only its space changed.
 *  - OWNER (the author, who reads the document): text kept.
 *  - ADMIN (pod admin: may review a pod-wide proposal, cannot read the
 *    document): the row without the text.
 *
 * Only the event append and side effects are stubbed, and storage is an
 * in-memory map. Cannot see: production Postgres (no FKs, NOT NULL, enums).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    blobs: new Map<string, string>(),
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle.
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  // `enrichProposalsForDisplay` builds its own `new EventRepository(sql)` and
  // reads the proposal's correlated events through the raw postgres client
  // (`.unsafe`), which PGlite does not have. The text under test never comes
  // from those events, so the class answers "no events".
  class NoEventsRepository {
    async getCorrelatedEventsBatch() {
      return [];
    }
    async getCorrelatedEvents() {
      return [];
    }
  }
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository,
    EventRepository: NoEventsRepository,
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({
  storage: {
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
    upload: async (key: string, body: string | Buffer) => {
      const text = Buffer.isBuffer(body) ? body.toString("utf-8") : body;
      h.blobs.set(key, text);
      return { url: key, path: key, size: text.length, checksum: "sha256:x" };
    },
    downloadBuffer: async (key: string) =>
      Buffer.from(h.blobs.get(key) ?? "", "utf-8"),
  },
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: globalThis.crypto.randomUUID() })),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db } from "@synap/database";
import { proposalsRouter } from "../proposals.js";
import { completeProposalApproval } from "./apply-approval.js";
import { suggestDocumentPatch } from "../../services/document-patch/apply-document-patch.js";
import { redactUnreadableSessionTargets } from "../../services/proposals/session-content-redaction.js";

const OWNER = randomUUID(); // owns the document, suggests the edit
const MEMBER = randomUUID(); // editor of the team space: a pod reader
const VIEWER = randomUUID(); // viewer of the team space
const ADMIN = randomUUID(); // pod admin
const TEAM = randomUUID();
const POD_ADMIN_WS = randomUUID();
const DOC = randomUUID();

const BEFORE = "We launch on March 3.";
const SECRET = "SECRET-NEW-LAUNCH-DATE";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const isArray = t.endsWith("[]");
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = isArray && !base.endsWith("[]") ? `${base}[]` : base;
    const pk = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    let def = "";
    if (c.name === "created_at" || c.name === "updated_at")
      def = " default now()";
    else if (
      c.hasDefault &&
      c.default !== undefined &&
      typeof c.default !== "object"
    ) {
      const d = c.default as unknown;
      def =
        typeof d === "string"
          ? ` default '${d.replace(/'/g, "''")}'`
          : ` default ${String(d)}`;
    } else if (c.hasDefault && type === "jsonb") def = ` default '{}'::jsonb`;
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

type ListedRow = { id: string; targetType: string; status: string };
const list = async (userId: string) =>
  (
    (await proposalsRouter
      .createCaller({ db, authenticated: true, userId } as never)
      .list({ status: "pending", limit: 50 } as never)) as {
      items: ListedRow[];
    }
  ).items;

let proposalId = "";
/** The same edit, filed in the team space (as an edit made in a session there). */
const IN_TEAM = randomUUID();

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));

  for (const [id, email] of [
    [OWNER, "owner@test"],
    [MEMBER, "member@test"],
    [VIEWER, "viewer@test"],
    [ADMIN, "admin@test"],
  ] as const) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, email]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Team', $2, '{}'::jsonb)`,
    [TEAM, OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN_WS, ADMIN]
  );
  for (const [ws, user, role] of [
    [TEAM, OWNER, "owner"],
    [TEAM, MEMBER, "editor"],
    [TEAM, VIEWER, "viewer"],
    [POD_ADMIN_WS, ADMIN, "admin"],
  ] as const) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  }
  // The owner's document, in no space.
  const key = `docs/${DOC}.md`;
  h.blobs.set(key, `# Plan\n\n${BEFORE}\n`);
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, size, mime_type, current_version, last_saved_version, content_revision)
     values ($1, $2, null, 'Plan', 'markdown', $3, 30, 'text/markdown', 1, 0, 1)`,
    [DOC, OWNER, key]
  );

  const filed = await suggestDocumentPatch({
    userId: OWNER,
    documentId: DOC,
    ops: [{ op: "replace_text", old: "March 3", new: SECRET }] as never,
  });
  proposalId = filed.proposalId;

  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by, subject_user_id, created_at, updated_at)
     select $1, $2, target_type, target_id, proposal_type, status, data - 'actsWithAccountOf', created_by, subject_user_id, now(), now()
       from proposals where id = $3`,
    // Filed in the space, a document edit carries no reading: the document's
    // floors judge it there.
    [IN_TEAM, TEAM, proposalId]
  );
}, 120_000);

describe("a document edit's text, through the proposal list doors", () => {
  it("PRECONDITION: the real door filed it with no space, text in its payload", async () => {
    const [row] = (
      await q<{ workspace_id: string | null; data: unknown }>(
        `select workspace_id, data from proposals where id = $1`,
        [proposalId]
      )
    ).rows;
    expect(row!.workspace_id).toBeNull();
    expect(JSON.stringify(row!.data)).toContain(SECRET);
    expect(JSON.stringify(row!.data)).toContain(BEFORE);
  });

  it("the row in no space is listed to its own people only (tRPC list)", async () => {
    for (const other of [MEMBER, VIEWER]) {
      const items = await list(other);
      expect(items.map((r) => r.id)).toEqual([IN_TEAM]);
    }
  });

  it("the shared redaction the Hub and MCP list doors call withholds it from raw rows", async () => {
    const raw = await db.query.proposals.findMany();
    expect(JSON.stringify(raw)).toContain(SECRET);
    const shown = await redactUnreadableSessionTargets(raw, {
      userId: MEMBER,
    });
    const row = shown.find((r) => r.id === proposalId)!;
    expect(JSON.stringify(row.data)).not.toContain(SECRET);
    expect(JSON.stringify(row.data)).not.toContain(BEFORE);
    expect(row.targetId).toBe(DOC);
  });

  it("an edit filed in a space: a viewer of that space gets the row, not the text", async () => {
    const items = await list(VIEWER);
    const row = items.find((r) => r.id === IN_TEAM);
    expect(row, "listed through the space lens").toBeDefined();
    expect(row!.targetType).toBe("document");
    expect(row!.status).toBe("pending");
    expect(JSON.stringify(row)).not.toContain(SECRET);
    expect(JSON.stringify(row)).not.toContain(BEFORE);
  });

  it("the author, who reads the document, keeps the text", async () => {
    const row = (await list(OWNER)).find((r) => r.id === proposalId);
    expect(JSON.stringify(row)).toContain(SECRET);
  });

  it("a pod admin, who may not read the document, gets neither the row in no space nor its text", async () => {
    // An edit of one person's own document, in no space, is theirs alone
    // (`personal-proposal-targets.ts`): a pod admin is no exception.
    const items = await list(ADMIN);
    expect(items.find((r) => r.id === proposalId)).toBeUndefined();
    expect(JSON.stringify(items)).not.toContain(SECRET);
    expect(JSON.stringify(items)).not.toContain(BEFORE);
  });
});

// Filing and applying an edit both ask the document's own edit floor, and the
// text follows the reader's read of the document as it is now. MEMBER edits a
// team document, then loses their seat.
describe("a person without a seat in the document's space", () => {
  const TEAM_DOC = randomUUID();
  const TEAM_BEFORE = "The payroll run is on the 28th.";
  const TEAM_AFTER = "TEAM-EDIT-MARKER";
  const key = `docs/${TEAM_DOC}.md`;
  const STRANGER = randomUUID();
  let filedId = "";
  const caller = (userId: string) =>
    proposalsRouter.createCaller({
      db,
      authenticated: true,
      userId,
    } as never);

  beforeAll(async () => {
    await q(
      `insert into users (id, email, user_type) values ($1, 'stranger@test', 'human')`,
      [STRANGER]
    );
    h.blobs.set(key, `# Pay\n\n${TEAM_BEFORE}\n`);
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_key, size, mime_type, current_version, last_saved_version, content_revision)
       values ($1, $2, $3, 'Pay', 'markdown', $4, 40, 'text/markdown', 1, 0, 1)`,
      [TEAM_DOC, OWNER, TEAM, key]
    );
    const filed = await suggestDocumentPatch({
      userId: MEMBER,
      documentId: TEAM_DOC,
      ops: [{ op: "replace_text", old: "the 28th", new: TEAM_AFTER }] as never,
    });
    filedId = filed.proposalId;
    await q(
      `delete from workspace_members where workspace_id = $1 and user_id = $2`,
      [TEAM, MEMBER]
    );
  });

  it("cannot file a change to a document there", async () => {
    await expect(
      caller(STRANGER).submit({
        targetType: "document",
        targetId: TEAM_DOC,
        changeType: "update",
        data: {
          workspaceId: TEAM,
          ops: [{ op: "replace_all", content: "harmless" }],
          baseRevision: 1,
        },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Naming no space does not get round the document's own floor.
    await expect(
      caller(STRANGER).submit({
        targetType: "document",
        targetId: TEAM_DOC,
        changeType: "update",
        data: { ops: [], baseRevision: 1 },
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const { rows } = await q(`select id from proposals where created_by = $1`, [
      STRANGER,
    ]);
    expect(rows).toHaveLength(0);
  });

  it("still sees the request they filed, without the document's text", async () => {
    const row = (await list(MEMBER)).find((r) => r.id === filedId);
    expect(row, "the maker still lists their request").toBeDefined();
    expect(JSON.stringify(row)).not.toContain(TEAM_AFTER);
    expect(JSON.stringify(row)).not.toContain(TEAM_BEFORE);
  });

  it("cannot apply it: the approver's own edit right is asked", async () => {
    await expect(
      caller(MEMBER).approve({ proposalId: filedId })
    ).rejects.toThrow();
    expect(h.blobs.get(key)).toContain(TEAM_BEFORE);
    expect(h.blobs.get(key)).not.toContain(TEAM_AFTER);
  });

  it("cannot apply a whole-content edit either, a pod admin included", async () => {
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by, subject_user_id, created_at, updated_at)
       values ($1, null, 'document', $2, 'update', 'pending', $3::jsonb, $4, $4, now(), now())`,
      [
        id,
        TEAM_DOC,
        JSON.stringify({
          actsWithAccountOf: null,
          targetType: "document",
          changeType: "update",
          proposedContent: TEAM_AFTER,
        }),
        ADMIN,
      ]
    );
    await expect(caller(ADMIN).approve({ proposalId: id })).rejects.toThrow();
    expect(h.blobs.get(key)).toContain(TEAM_BEFORE);
    expect(h.blobs.get(key)).not.toContain(TEAM_AFTER);
  });

  it("applies an edit the document's owner approved, run without a request as the apply job does", async () => {
    const filed = await suggestDocumentPatch({
      userId: OWNER,
      documentId: TEAM_DOC,
      ops: [{ op: "replace_text", old: "the 28th", new: "the 27th" }] as never,
    });
    const proposal = await db.query.proposals.findFirst({
      where: (p, { eq: is }) => is(p.id, filed.proposalId),
    });
    const result = await completeProposalApproval(
      {
        proposal: proposal as never,
        userId: OWNER,
        input: { proposalId: filed.proposalId },
        ctx: { db, authenticated: true, userId: OWNER } as never,
      },
      null
    );
    expect(result.success).toBe(true);
    expect(h.blobs.get(key)).toContain("the 27th");
  });
});

// An edit of one person's own document, filed in a space, is the space's to
// decide: its owner decides it only with the space's right to, and without a
// seat there nothing of it is theirs to apply.
describe("an edit of a person's own document, filed in the team space", () => {
  const caller = (userId: string) =>
    proposalsRouter.createCaller({ db, authenticated: true, userId } as never);
  const fileOwnInTeam = async (
    owner: string,
    before: string,
    after: string
  ) => {
    const doc = randomUUID();
    const blob = `docs/${doc}.md`;
    h.blobs.set(blob, `# Own\n\n${before}\n`);
    await q(
      `insert into documents (id, user_id, workspace_id, title, type, storage_key, size, mime_type, current_version, last_saved_version, content_revision)
       values ($1, $2, null, 'Own', 'markdown', $3, 30, 'text/markdown', 1, 0, 1)`,
      [doc, owner, blob]
    );
    const filed = await suggestDocumentPatch({
      userId: owner,
      documentId: doc,
      ops: [{ op: "replace_text", old: before, new: after }] as never,
    });
    const id = randomUUID();
    await q(
      `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, data, created_by, subject_user_id, created_at, updated_at)
       select $1, $2, target_type, target_id, proposal_type, status, data - 'actsWithAccountOf', created_by, subject_user_id, now(), now()
         from proposals where id = $3`,
      [id, TEAM, filed.proposalId]
    );
    return { id, blob };
  };
  const statusOf = async (id: string) =>
    (
      await q<{ status: string }>(
        `select status from proposals where id = $1`,
        [id]
      )
    ).rows[0]!.status;

  it("its owner, a writer in the space, approves it and the edit is applied", async () => {
    const { id, blob } = await fileOwnInTeam(
      OWNER,
      "On the 4th.",
      "On the 5th."
    );
    await expect(
      caller(OWNER).approve({ proposalId: id })
    ).resolves.toBeTruthy();
    expect(await statusOf(id)).toBe("approved");
    expect(h.blobs.get(blob)).toContain("On the 5th.");
  });

  const seatless = async () => {
    const KEEPER = randomUUID();
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [KEEPER, `${KEEPER}@test`]
    );
    return KEEPER;
  };

  it("the space's owner, who cannot open it, sees the row, not its text, and may not approve it", async () => {
    const KEEPER = await seatless();
    const { id, blob } = await fileOwnInTeam(
      KEEPER,
      "On the 6th.",
      "On the 7th."
    );
    const row = (await list(OWNER)).find((r) => r.id === id);
    expect(row, "the row is listed in the space").toBeDefined();
    expect(JSON.stringify(row)).not.toContain("On the 6th.");
    expect(JSON.stringify(row)).not.toContain("On the 7th.");
    await expect(caller(OWNER).approve({ proposalId: id })).rejects.toThrow();
    // The approval is recorded as failed (the shared dispatch), nothing written.
    expect(await statusOf(id)).toBe("approval_failed");
    expect(h.blobs.get(blob)).toContain("On the 6th.");
  });

  it("its owner with no seat in the space refuses it, and the refusal counts", async () => {
    const KEEPER = await seatless();
    const { id, blob } = await fileOwnInTeam(
      KEEPER,
      "On the 8th.",
      "On the 9th."
    );
    await caller(KEEPER).reject({ proposalId: id });
    expect(await statusOf(id)).toBe("rejected");
    expect(h.blobs.get(blob)).toContain("On the 8th.");
  });

  it("its owner with no seat in the space approves an edit that leaves it where it is", async () => {
    const KEEPER = await seatless();
    const { id, blob } = await fileOwnInTeam(
      KEEPER,
      "On the 10th.",
      "On the 11th."
    );
    await expect(
      caller(KEEPER).approve({ proposalId: id })
    ).resolves.toBeTruthy();
    expect(await statusOf(id)).toBe("approved");
    expect(h.blobs.get(blob)).toContain("On the 11th.");
    const [doc] = (
      await q<{ workspace_id: string | null }>(
        `select workspace_id from documents where id = (select target_id::uuid from proposals where id = $1)`,
        [id]
      )
    ).rows;
    expect(doc!.workspace_id).toBeNull();
  });
});

// Documents are hard-deleted. The proposal row keeps the text it copied, so a
// rule that only withheld an EXISTING document's edit would hand it back to
// every reader of the row the moment the document is gone. This describe runs last:
// it deletes the document the cases above read.
describe("after the document is hard-deleted", () => {
  it("a viewer of the space still gets the row there, never the old edit text", async () => {
    await q(`delete from documents where id = $1`, [DOC]);
    const row = (await list(VIEWER)).find((r) => r.id === IN_TEAM);
    expect(row, "the row stays listed").toBeDefined();
    expect(JSON.stringify(row)).not.toContain(SECRET);
    expect(JSON.stringify(row)).not.toContain(BEFORE);
  });

  it("nobody gets the old edit text back, the proposer included", async () => {
    const row = (await list(OWNER)).find((r) => r.id === proposalId);
    expect(row).toBeDefined();
    expect(JSON.stringify(row)).not.toContain(SECRET);
  });
});

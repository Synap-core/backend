/**
 * A document edit's TEXT reaches only people who may read the document
 * (finding 9b7d81e1, 2026-12-03).
 *
 * A person suggests an edit of their own document that belongs to no space,
 * through the REAL door (`suggestDocumentPatch` → `createEventBackedProposal`
 * → `createPendingProposal`, on PGlite with every @synap/database table). The
 * proposal is filed with no space and carries the edit text (`ops`, the
 * before/after `preview`). The list floor (`proposalUserFloor`) admits a
 * no-space row to every pod reader, so a member of any space listed it,
 * text included. The REAL `proposals.list` (the display enrichment that
 * `proposals.get` and Hub `GET /proposals/:id` share) and the shared
 * redaction the Hub `listProposals` and MCP `synap_list_proposals` doors call
 * on raw rows are driven here.
 *
 * Rows rule out:
 *  - MEMBER (editor of another space, a pod reader who cannot read the
 *    document): the row is listed (counts and cards still work), its text is
 *    not. Red before the fix.
 *  - VIEWER of the space an edit is filed in (an edit filed in a session takes
 *    the session's space, whatever the document's): text withheld too. The
 *    row is built by hand from the real one, with only its space changed.
 *  - OWNER (the author, who reads the document): text kept.
 *  - ADMIN (pod admin: may review a pod-wide proposal, cannot read the
 *    document): text kept, so a reviewer never approves blind.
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
  emitSideEffects: vi.fn(async () => undefined),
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
vi.mock("../../utils/domain-mutation.js", () => ({
  recordDomainMutation: vi.fn(async () => undefined),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db } from "@synap/database";
import { proposalsRouter } from "../proposals.js";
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
     select $1, $2, target_type, target_id, proposal_type, status, data, created_by, subject_user_id, now(), now()
       from proposals where id = $3`,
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

  it("a pod reader who cannot read the document lists the row, never its text (tRPC list)", async () => {
    const items = await list(MEMBER);
    const row = items.find((r) => r.id === proposalId);
    expect(row, "the row stays listed").toBeDefined();
    expect(row!.targetType).toBe("document");
    expect(row!.status).toBe("pending");
    expect(JSON.stringify(row)).not.toContain(SECRET);
    expect(JSON.stringify(row)).not.toContain(BEFORE);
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
    expect(JSON.stringify(row)).not.toContain(SECRET);
    expect(JSON.stringify(row)).not.toContain(BEFORE);
  });

  it("the author, who reads the document, keeps the text", async () => {
    const row = (await list(OWNER)).find((r) => r.id === proposalId);
    expect(JSON.stringify(row)).toContain(SECRET);
  });

  it("a pod admin, who may review a pod-wide proposal, keeps the text", async () => {
    const row = (await list(ADMIN)).find((r) => r.id === proposalId);
    expect(row).toBeDefined();
    expect(JSON.stringify(row)).toContain(SECRET);
  });
});

// Documents are hard-deleted. The proposal row keeps the text it copied, so a
// rule that only withheld an EXISTING document's edit would hand it back to
// every pod reader the moment the document is gone. This describe runs last:
// it deletes the document the cases above read.
describe("after the document is hard-deleted", () => {
  it("a pod reader still gets the row, never the old edit text", async () => {
    await q(`delete from documents where id = $1`, [DOC]);
    const row = (await list(MEMBER)).find((r) => r.id === proposalId);
    expect(row, "the row stays listed").toBeDefined();
    expect(JSON.stringify(row)).not.toContain(SECRET);
    expect(JSON.stringify(row)).not.toContain(BEFORE);
  });

  it("the proposer, whom the by-id gate admits, keeps the text", async () => {
    const row = (await list(OWNER)).find((r) => r.id === proposalId);
    expect(JSON.stringify(row)).toContain(SECRET);
  });
});

/**
 * THE document patch door, driven for real on PGlite: `applyDocumentPatch`
 * (edit floor → base check → render + floors → diagnostics → governance →
 * the write through the REAL `claimDocumentRevision`), its approval half
 * `applyApprovedDocumentPatch`, and a person's `suggestDocumentPatch`.
 *
 * Stubbed, and why:
 *  - `checkPermissionOrPropose` — records the (action, forcePropose, data) the
 *    door chose; an agent is proposed unless `h.agentAutoApply`. The policy
 *    engine and the rules have their own suites; the seam here is WHICH key
 *    and WHICH payload the door files.
 *  - `loadEditableDocument` — the access layer's edit floor has its own
 *    PGlite suite (`document-edit-access.pglite.test.ts`); here it admits the
 *    ids in `h.editable` and answers NOT_FOUND otherwise.
 *  - `@synap/storage` — an in-memory blob map with the real checksum shape.
 *  - `emitDocumentContentReplaced` — recorded (it would POST to the realtime
 *    bridge).
 *  - `listRenderables` / the access layer's `scopedDb` — diagnostics lookups;
 *    `h.catalogFails` makes the catalog read throw.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID, createHash } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
  gate: [] as Array<{
    action: string;
    forcePropose?: boolean;
    reason?: string;
    data: Record<string, unknown>;
  }>,
  agentAutoApply: false,
  editable: new Set<string>(),
  replaced: [] as Array<{ documentId: string; revision: number }>,
  catalogFails: false,
  filed: [] as Array<Record<string, unknown>>,
  /** Ids the scope floor lets the writer read (spaces, projects, automations…). */
  readable: new Set<string>(),
  /** The auto-approved receipt the gate mints, when set. */
  receiptId: null as string | null,
  /** What was stamped on a receipt (`stampAutoApprovedCreate`). */
  stamped: [] as Array<{ receiptId?: string; record: unknown }>,
  /** The slot port the ask materializer files through (a fake: the REAL door has its own suites). */
  askSlots: [] as Array<Record<string, unknown>>,
  askSession: "active" as string | null,
  askMode: "updated" as "updated" | "proposed",
  /** Governance denies the write (preview and gate alike). */
  deny: false,
  /** The real gate denies although the dry run did not (state moved in between). */
  denyGateOnly: false,
  /** The agent is at its pending-proposal cap. */
  atCap: false,
  previews: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        documents: schema.documents,
        documentVersions: schema.documentVersions,
      } as never,
    }),
    uploadDocumentVersionSnapshot: async (i: {
      versionId: string;
      content: string | Buffer;
      mimeType?: string | null;
    }) => {
      const key = `versions/${i.versionId}`;
      h.blobs.set(key, String(i.content));
      return {
        storageUrl: key,
        storageKey: key,
        size: String(i.content).length,
        mimeType: i.mimeType ?? "text/markdown",
        checksum: `sha256:${createHash("sha256").update(String(i.content)).digest("hex")}`,
        contentPreview: String(i.content).slice(0, 100),
      };
    },
    emitDocumentContentReplaced: async (t: {
      documentId: string;
      revision: number;
    }) => {
      h.replaced.push({ documentId: t.documentId, revision: t.revision });
      return { ok: true };
    },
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

// The write owes its `document.update` fact in its transaction; this PGlite
// has no `event_outbox` (`documents.doors-owe-facts` reads the real rows).
vi.mock("@synap/events", () => ({
  oweEvent: async () => ({
    id: "owed-1",
    at: new Date(),
    type: "document.update.completed",
    duplicate: false,
  }),
  dispatchOwed: async () => 0,
}));

vi.mock("../../utils/permission-check.js", () => ({
  previewPermissionDecision: async (opts: { agentUserId?: string }) => {
    h.previews += 1;
    if (h.deny) return { decision: "deny", reason: "denied by rule" };
    return opts.agentUserId && !h.agentAutoApply
      ? { decision: "propose" }
      : { decision: "execute" };
  },
  refuseAtAgentPendingCap: async () =>
    h.atCap ? { denied: true, reason: "proposal cap reached" } : null,
  checkPermissionOrPropose: async (opts: {
    agentUserId?: string;
    action: string;
    forcePropose?: boolean;
    forcedForMemberReason?: string;
    data: Record<string, unknown>;
  }) => {
    h.gate.push({
      action: opts.action,
      forcePropose: opts.forcePropose,
      reason: opts.forcedForMemberReason,
      data: opts.data,
    });
    if (h.deny || h.denyGateOnly)
      return { denied: true, reason: "denied by rule" };
    if (!opts.agentUserId || (h.agentAutoApply && !opts.forcePropose))
      return h.receiptId && opts.agentUserId
        ? { granted: true, autoApprovedProposalId: h.receiptId }
        : { granted: true };
    return {
      granted: false,
      proposalId: "prop-1",
      proposalType: `document.${opts.action}`,
      summary: "s",
      reasoning: "r",
      reviewPath: "/open/prop-1",
      reviewUrl: "https://pod/open/prop-1",
    };
  },
}));

// The receipt stamp's writer has its own suites; the seam here is WHAT the
// door hands it.
vi.mock("../proposals/stamp-materialized.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  stampAutoApprovedCreate: async (a: {
    receiptId?: string;
    record: unknown;
  }) => {
    h.stamped.push({ receiptId: a.receiptId, record: a.record });
  },
}));

// The ask materializer runs REAL (parse, validate, rewrite, refusals); only the
// session side is a fake, so the test sees what the door filed and where. The
// real slot door has its own suite (`materialize-asks.pglite.test.ts`).
vi.mock("./ask-slots.js", () => ({
  readAskSession: async () =>
    h.askSession === null
      ? null
      : { status: h.askSession, expectedOutputs: h.askSlots },
  buildAskSlot: async (spec: Record<string, unknown>) => ({
    kind: "ask",
    owner: "human",
    ...spec,
  }),
  fileAskSlots: async (a: { slots: Array<Record<string, unknown>> }) => {
    if (h.askMode === "proposed")
      return { status: "proposed", proposalId: "slot-prop" };
    h.askSlots.push(...a.slots);
    return { status: "updated" };
  },
}));

vi.mock("../../utils/event-backed-proposal.js", () => ({
  createEventBackedProposal: async (input: Record<string, unknown>) => {
    h.filed.push(input);
    return { proposal: { id: "suggestion-1" } };
  },
}));

vi.mock("../../utils/document-edit-access.js", () => ({
  loadEditableDocument: async (_userId: string, documentId: string) => {
    if (!h.editable.has(documentId)) {
      const { TRPCError } = await import("@trpc/server");
      throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
    }
    return { id: documentId };
  },
}));

vi.mock("../cells/renderables.js", () => ({
  listRenderables: async () => {
    if (h.catalogFails) throw new Error("catalog read failed");
    return [];
  },
}));

// The scope floor: which ids the writer can read (its own predicate is the
// access layer's suite, and `document-scope.test.ts` drives the reading).
vi.mock("../document-scope/document-scope.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const can = async (ids: readonly string[]) =>
    new Set(ids.filter((id) => h.readable.has(id)));
  return {
    ...actual,
    podDocumentScopeFloor: () => ({
      workspaces: can,
      visible: (_kind: string, ids: readonly string[]) => can(ids),
    }),
  };
});

vi.mock("../../access/index.js", () => ({
  AccessContext: {
    operator: () => ({ withLens: () => ({}) }),
  },
  scopedDb: () => ({ findMany: async () => [] }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  automationRuns,
  documents,
  documentVersions,
  focusSessions,
  users,
} from "@synap/database/schema";
import {
  applyDocumentPatch,
  applyApprovedDocumentPatch,
  suggestDocumentPatch,
} from "./apply-document-patch.js";
import { undoDocumentEdit } from "./undo-document-edit.js";
import { claimDocumentRevision, db, runWithGrant } from "@synap/database";

const USER = "user-1";
const AGENT = "agent-1";
const WS = "11111111-1111-4111-8111-111111111111";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
type ColumnLike = {
  name: string;
  primary: boolean;
  hasDefault: boolean;
  default: unknown;
  getSQLType(): string;
};
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = (cfg.columns as unknown as ColumnLike[]).map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    let def = "";
    if (c.hasDefault) {
      if (typeof c.default === "number" || typeof c.default === "boolean")
        def = ` default ${c.default}`;
      else if (typeof c.default === "string")
        def = ` default '${c.default.replace(/'/g, "''")}'`;
      else if (type === "uuid") def = " default gen_random_uuid()";
      else if (type.startsWith("timestamp")) def = " default now()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const human = (id: string, body: string) =>
  [
    `::::synap-section{id="${id}" owner="human"}`,
    `## ${id}`,
    "",
    body,
    "::::",
  ].join("\n");
const BODY = [
  "# Plan",
  "",
  "We ship on Friday.",
  "",
  human("notes", "My own notes."),
  "",
].join("\n");

async function newDocument(
  content = BODY,
  type: "markdown" | "html" = "markdown"
): Promise<string> {
  const id = randomUUID();
  const key = `u/document/${id}.md`;
  h.blobs.set(key, content);
  const checksum = `sha256:${createHash("sha256").update(content).digest("hex")}`;
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, mime_type, current_version, last_saved_version, content_revision)
     values ($1, $2, $3, 'Plan', $5, $4, $6, 1, 1, 1)`,
    [id, USER, WS, key, type, type === "html" ? "text/html" : "text/markdown"]
  );
  await q(
    `insert into document_versions (document_id, version, content, author, author_id, checksum)
     values ($1, 1, $2, 'user', $3, $4)`,
    [id, content, USER, checksum]
  );
  h.editable.add(id);
  return id;
}

async function row(id: string) {
  const { rows } = await q<{
    content_revision: number;
    storage_key: string;
    metadata: unknown;
  }>(
    `select content_revision, storage_key, metadata from documents where id = $1`,
    [id]
  );
  return { ...rows[0]!, content: h.blobs.get(rows[0]!.storage_key) ?? "" };
}

beforeAll(async () => {
  for (const t of [
    documents,
    documentVersions,
    focusSessions,
    automationRuns,
    // Who an agent writes for (`documentWriteActor`).
    users,
  ])
    await h.client!.exec(ddlFor(t as PgTable));
});

beforeEach(() => {
  h.gate = [];
  h.agentAutoApply = false;
  h.replaced = [];
  h.catalogFails = false;
  h.filed = [];
  h.readable = new Set();
  h.receiptId = null;
  h.stamped = [];
  h.askSlots = [];
  h.askSession = "active";
  h.askMode = "updated";
  h.deny = false;
  h.denyGateOnly = false;
  h.atCap = false;
  h.previews = 0;
});

describe("applyDocumentPatch — a person's patch applies", () => {
  it("writes through the revision door, tells open editors, stamps diagnostics for the NEW revision", async () => {
    const id = await newDocument();
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      baseRevision: 1,
      ops: [{ op: "replace_text", old: "on Friday", new: "on Monday" }],
    });
    expect(res.status).toBe("applied");
    const after = await row(id);
    expect(after.content).toContain("We ship on Monday.");
    expect(after.content_revision).toBe(2);
    expect(res).toMatchObject({
      status: "applied",
      revision: 2,
      diagnostics: [],
    });
    expect(h.replaced).toEqual([{ documentId: id, revision: 2 }]);
    expect(
      (after.metadata as { diagnostics: { revision: number } }).diagnostics
        .revision
    ).toBe(2);
    // A text patch files under document.update.
    expect(h.gate.map((g) => g.action)).toEqual(["update"]);
  });

  it("a stale base is a CONFLICT and writes nothing", async () => {
    const id = await newDocument();
    await expect(
      applyDocumentPatch({
        userId: USER,
        documentId: id,
        baseRevision: 0,
        ops: [{ op: "append", body: "more" }],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await row(id)).content).toBe(BODY);
    expect(h.gate).toEqual([]);
  });

  it("a document the caller may not edit is NOT_FOUND before anything runs", async () => {
    const id = await newDocument();
    h.editable.delete(id);
    await expect(
      applyDocumentPatch({
        userId: USER,
        documentId: id,
        ops: [{ op: "append", body: "x" }],
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.gate).toEqual([]);
  });

  it("replace_all without the revision you read is refused", async () => {
    const id = await newDocument();
    await expect(
      applyDocumentPatch({
        userId: USER,
        documentId: id,
        ops: [{ op: "replace_all", content: "x" }],
      })
    ).rejects.toThrow(/needs the revision you read/);
  });

  it("diagnostics that cannot run never block the write — and are not reported as clean", async () => {
    const id = await newDocument();
    h.catalogFails = true;
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      ops: [{ op: "append", body: ':::synap-cell{cellKey="chart-bar"}\n:::' }],
    });
    expect(res.status).toBe("applied");
    expect(res.diagnostics).toBeNull();
    expect(res.diagnosticsError).toMatch(/catalog read failed/);
    expect((await row(id)).metadata).toBeNull();
  });
});

describe("applyDocumentPatch — an agent's patch is a proposal", () => {
  it("files {ops, baseRevision, preview, diagnostics} and writes nothing", async () => {
    const id = await newDocument();
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: [{ op: "replace_text", old: "on Friday", new: "on Monday" }],
    });
    expect(res.status).toBe("proposed");
    expect((await row(id)).content).toBe(BODY);
    const filed = h.gate[0]!;
    expect(filed.action).toBe("update");
    expect(filed.data).toMatchObject({
      documentId: id,
      ops: [{ op: "replace_text", old: "on Friday", new: "on Monday" }],
      baseRevision: 1,
      diagnostics: [],
      author: AGENT,
    });
    expect(filed.data.preview).toEqual([
      {
        sectionId: null,
        title: null,
        before: "We ship on Friday.",
        after: "We ship on Monday.",
      },
    ]);
  });

  it("a section-only patch files under document.section_update", async () => {
    const id = await newDocument();
    await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: [
        { op: "upsert_section", id: "risks", title: "Risks", body: "None." },
      ],
    });
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
  });

  it("an agent replace_all is FORCED to a proposal, even where a rule would apply it", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      baseRevision: 1,
      ops: [{ op: "replace_all", content: BODY.replace("Friday", "Sunday") }],
    });
    expect(h.gate[0]!.forcePropose).toBe(true);
    expect(res.status).toBe("proposed");
  });

  it("…while a rule MAY apply an agent's text patch (auto-approval only through governance)", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: [{ op: "replace_text", old: "on Friday", new: "on Monday" }],
    });
    expect(h.gate[0]!.forcePropose).toBeUndefined();
    expect(res.status).toBe("applied");
    const { rows } = await q<{ author: string; author_id: string }>(
      `select author, author_id from document_versions where document_id = $1 order by version desc limit 1`,
      [id]
    );
    expect(rows[0]).toEqual({ author: "ai", author_id: AGENT });
  });

  // Ten-character words, so a share of the body is a count of them.
  const word = (tag: string, i: number) =>
    `${tag}${String(i).padStart(9, "0")}`;
  const words = (tag: string, from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => word(tag, from + i)).join(" ");
  const HUNDRED = words("a", 0, 100);
  const swap = (from: number, to: number) => ({
    op: "replace_text" as const,
    old: words("a", from, to),
    new: words("b", from, to),
  });
  const agentPatch = async (
    body: string,
    ops: Parameters<typeof applyDocumentPatch>[0]["ops"],
    type: "markdown" | "html" = "markdown"
  ) => {
    const id = await newDocument(body, type);
    h.agentAutoApply = true;
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops,
    });
    return { res, after: (await row(id)).content };
  };

  it.each([
    ["one op over 49% of the body", HUNDRED, [swap(0, 49)]],
    ["two ops over 49% together", HUNDRED, [swap(0, 25), swap(60, 84)]],
    [
      "text only added, many times the body",
      HUNDRED,
      [{ op: "append" as const, body: words("c", 0, 3000) }],
    ],
    [
      "a new section on a short document",
      "Short.\n",
      [
        {
          op: "upsert_section" as const,
          id: "now",
          title: "Now",
          body: HUNDRED,
        },
      ],
    ],
    [
      // The heading form replaces only a `## ` block: under a `# ` title it
      // appends a new block and the person's text stays, so nothing is rewritten.
      "a heading block added beside a `# ` title",
      `# Status\n\n${HUNDRED}\n`,
      [
        {
          op: "upsert_section" as const,
          form: "heading" as const,
          id: "status",
          title: "Status",
          body: words("b", 0, 100),
        },
      ],
    ],
  ])("an agent's edit applies at once: %s", async (_name, body, ops) => {
    const { res } = await agentPatch(body, ops);
    expect(res.status).toBe("applied");
    expect(res).not.toHaveProperty("hint");
  });

  // Each of these is a rewrite under another op name.
  it.each([
    ["one op over 51% of the body", HUNDRED, [swap(0, 51)]],
    ["two ops over 51% together", HUNDRED, [swap(0, 26), swap(60, 85)]],
    [
      "the only line of a one-line document",
      "Status: green\n",
      [{ op: "replace_text" as const, old: "Status: green", new: "All red." }],
    ],
    ["all but the last word", HUNDRED, [swap(0, 99)]],
    [
      "the body under a one-heading document",
      `## Status\n\n${HUNDRED}\n`,
      [
        {
          op: "upsert_section" as const,
          form: "heading" as const,
          id: "status",
          title: "Status",
          body: words("b", 0, 100),
        },
      ],
    ],
    [
      "the only AI section of a report",
      `::::synap-section{id="now" owner="ai"}\n## Now\n\n${HUNDRED}\n::::\n`,
      [
        {
          op: "upsert_section" as const,
          id: "now",
          title: "Now",
          body: words("b", 0, 100),
        },
      ],
    ],
  ])(
    "an agent's edit is FORCED to a proposal: %s",
    async (_name, body, ops) => {
      const { res, after } = await agentPatch(body, ops);
      expect(res.status).toBe("proposed");
      expect(h.gate[0]).toMatchObject({
        forcePropose: true,
        reason: "WHOLE_REWRITE",
      });
      expect(res).toMatchObject({
        hint: expect.stringContaining("upsert_section"),
      });
      expect(after).toBe(body);
    }
  );

  it("an HTML block wrapping the whole page is reviewed, one block of two is not", async () => {
    const block = (id: string, text: string) =>
      `<section data-block-id="${id}"><p>${text}</p></section>`;
    const page = (inner: string) =>
      `<!doctype html><html><body>${inner}</body></html>`;
    const wrapped = await agentPatch(
      page(`<main data-block-id="page"><p>${HUNDRED}</p></main>`),
      [
        {
          op: "replace_block",
          blockId: "page",
          html: `<main data-block-id="page"><p>${words("b", 0, 100)}</p></main>`,
        },
      ],
      "html"
    );
    expect(wrapped.res.status).toBe("proposed");
    const one = await agentPatch(
      page(block("a", words("a", 0, 30)) + block("b", words("a", 30, 100))),
      [
        {
          op: "replace_block",
          blockId: "a",
          html: block("a", words("b", 0, 30)),
        },
      ],
      "html"
    );
    expect(one.res.status).toBe("applied");
  });

  it("a script-changing replace_block on an HTML page is FORCED to review, even when it is a few words", async () => {
    const page = (script: string) =>
      `<!doctype html><html><body>` +
      `<section data-block-id="a"><p>${HUNDRED}</p>${script}</section>` +
      `<section data-block-id="b"><p>${HUNDRED}</p></section></body></html>`;
    const changed = await agentPatch(
      page("<script>run(1)</script>"),
      [
        {
          op: "replace_block",
          blockId: "a",
          html: `<section data-block-id="a"><p>${HUNDRED}</p><script>run(2)</script></section>`,
        },
      ],
      "html"
    );
    expect(changed.res.status).toBe("proposed");
    expect(h.gate[h.gate.length - 1]).toMatchObject({
      forcePropose: true,
      reason: "PAGE_CODE_CHANGE",
    });
    // The same block with a text-only change, scripts untouched, applies at once.
    const text = await agentPatch(
      page("<script>run(1)</script>"),
      [
        {
          op: "replace_block",
          blockId: "a",
          html: `<section data-block-id="a"><p>${words("b", 0, 3)} ${words("a", 3, 100)}</p><script>run(1)</script></section>`,
        },
      ],
      "html"
    );
    expect(text.res.status).toBe("applied");
    // Markdown has no page code: the same words in a markdown body apply at once.
    const md = await agentPatch(`${HUNDRED} <script>run(1)</script>\n`, [
      { op: "replace_text", old: "run(1)", new: "run(2)" },
    ]);
    expect(md.res.status).toBe("applied");
  });

  it("the floors refuse BEFORE governance: a person's section is never proposed over", async () => {
    const id = await newDocument();
    await expect(
      applyDocumentPatch({
        userId: USER,
        agentUserId: AGENT,
        documentId: id,
        ops: [{ op: "replace_text", old: "My own notes.", new: "AI notes." }],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.gate).toEqual([]);
  });
});

describe("applyApprovedDocumentPatch — the approval half", () => {
  async function proposalFor(id: string, ops: unknown[]) {
    await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: ops as never,
    });
    return {
      targetId: id,
      agentUserId: AGENT,
      data: h.gate[h.gate.length - 1]!.data,
    };
  }

  it("re-applies the ops at approval, authored by the agent", async () => {
    const id = await newDocument();
    const proposal = await proposalFor(id, [
      { op: "replace_text", old: "on Friday", new: "on Monday" },
    ]);
    const applied = await applyApprovedDocumentPatch(proposal, USER);
    expect(applied.revision).toBe(2);
    expect((await row(id)).content).toContain("on Monday");
    expect(h.replaced).toEqual([{ documentId: id, revision: 2 }]);
  });

  it("a person's save elsewhere after filing no longer fails it: both land, merged line by line", async () => {
    const id = await newDocument();
    const proposal = await proposalFor(id, [
      { op: "replace_text", old: "on Friday", new: "on Monday" },
    ]);
    await applyDocumentPatch({
      userId: USER,
      documentId: id,
      ops: [{ op: "append", body: "A person's line." }],
    });
    const applied = await applyApprovedDocumentPatch(proposal, USER);
    const { content } = await row(id);
    expect(content).toContain("We ship on Monday.");
    expect(content).toContain("A person's line.");
    expect(content).toContain(human("notes", "My own notes."));
    expect(applied.revision).toBe(3);
  });

  // A proposal filed before the patch door filed question definitions (step
  // 5b) may still carry one raw: refused at approval with the fix, nothing
  // written (`ask-definition-guard.ts`). Built from a real proposal whose ops
  // are swapped, as such a stored row looks.
  it("an agent's proposal still holding an unfiled question definition is refused, nothing written", async () => {
    const id = await newDocument();
    const proposal = await proposalFor(id, [
      { op: "replace_text", old: "on Friday", new: "on Monday" },
    ]);
    const definition = [
      ":::synap-ask",
      "```json",
      '{"key":"ship","ask":{"mode":"confirm"}}',
      "```",
      "",
      "Ship on Monday?",
      ":::",
    ].join("\n");
    const legacy = {
      ...proposal.data,
      ops: [{ op: "append", body: definition }],
    };
    const before = await row(id);
    await expect(
      applyApprovedDocumentPatch({ ...proposal, data: legacy }, USER)
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringMatching(
        /never filed as a question.*synap_create_document/
      ),
    });
    const after = await row(id);
    expect(after.content).toBe(before.content);
    expect(after.content_revision).toBe(before.content_revision);
  });

  it("the pod's own words (a system author) are kept at approval, inside a key's request too", async () => {
    const id = await newDocument();
    const proposal = await proposalFor(id, [
      { op: "replace_text", old: "on Friday", new: "on Monday" },
    ]);
    const block = ':::synap-ask\n{"mode":"confirm","prompt":"Go?"}\n:::';
    const pods = {
      targetId: id,
      agentUserId: null,
      data: {
        ...proposal.data,
        systemAuthor: "pod",
        ops: [{ op: "append", body: block }],
      },
    };
    const KEY = { scopes: [{ permissions: ["*"] }], clientId: null } as never;
    await runWithGrant(KEY, () =>
      applyApprovedDocumentPatch(pods as never, USER)
    );
    expect((await row(id)).content).toContain(block);
  });
});

// DRAFT MERGE (founder, 6 Dec 2026, decision c52814f3): an edit approved after
// the document moved merges with what was written since, like git, instead
// of failing on the first keystroke; the same lines changed on both sides is a
// CONFLICT that writes nothing; a page and a proposal with no recorded base
// keep the strict rule.
describe("applyApprovedDocumentPatch — merging a draft with what was written since", () => {
  const PLAIN = [
    "Step one.",
    "",
    "Step two.",
    "",
    "Step three.",
    "",
    "Step four.",
    "",
    "Step five.",
    "",
  ].join("\n");

  async function agentProposal(
    id: string,
    ops: unknown[],
    baseRevision?: number
  ) {
    await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ...(baseRevision !== undefined ? { baseRevision } : {}),
      ops: ops as never,
    });
    return {
      targetId: id,
      agentUserId: AGENT,
      data: h.gate[h.gate.length - 1]!.data,
    };
  }
  const personEdits = (id: string, ops: unknown[]) =>
    applyDocumentPatch({ userId: USER, documentId: id, ops: ops as never });
  const versionRows = async (id: string) =>
    (
      await q<{ id: string; content: string; message: string | null }>(
        `select id, content, message from document_versions where document_id = $1 order by version`,
        [id]
      )
    ).rows;

  it("files the base it was drafted on: the checkpoint row holding the document as read", async () => {
    const id = await newDocument(PLAIN);
    const untouched = await agentProposal(id, [
      { op: "replace_text", old: "Step two.", new: "Step 2." },
    ]);
    // Nothing drifted from v1: the base IS v1, and no row is added.
    expect(untouched.data.baseContentVersionId).toBe(
      (await versionRows(id))[0]!.id
    );
    expect(await versionRows(id)).toHaveLength(1);

    // A person's patch cuts its own checkpoint: the base is that row, matched.
    await personEdits(id, [{ op: "append", body: "Step six." }]);
    const afterPatch = await agentProposal(id, [
      { op: "replace_text", old: "Step two.", new: "Step 2." },
    ]);
    const patched = await versionRows(id);
    expect(patched).toHaveLength(2);
    expect(afterPatch.data.baseContentVersionId).toBe(patched[1]!.id);
    expect(patched[1]!.content).toContain("Step six.");

    // A same-author save cuts no row (an autosave, the room's write-back):
    // the content drifted from every checkpoint, so filing cuts the base.
    await db.transaction((tx) =>
      claimDocumentRevision(
        tx,
        id,
        undefined,
        { authorKind: "user", authorId: USER },
        { content: `${PLAIN}Step six.\n\nStep seven.\n` }
      )
    );
    expect(await versionRows(id)).toHaveLength(2);
    const drifted = await agentProposal(id, [
      { op: "replace_text", old: "Step two.", new: "Step 2." },
    ]);
    const rows = await versionRows(id);
    expect(rows).toHaveLength(3);
    expect(drifted.data.baseContentVersionId).toBe(rows[2]!.id);
    expect(rows[2]!.content).toContain("Step seven.");
    expect(rows[2]!.message).toBe("Checkpoint before a suggested change");
  });

  it("two whole drafts made separately merge: the agent's replace_all and the person's edit both land", async () => {
    const id = await newDocument(PLAIN);
    const agentDraft = PLAIN.replace("Step two.", "Step two, done by Friday.");
    const proposal = await agentProposal(
      id,
      [{ op: "replace_all", content: agentDraft }],
      1
    );
    await personEdits(id, [
      { op: "replace_text", old: "Step five.", new: "Step five, with Ana." },
    ]);
    await applyApprovedDocumentPatch(proposal, USER);
    const { content } = await row(id);
    expect(content).toContain("Step two, done by Friday.");
    expect(content).toContain("Step five, with Ana.");
    expect(content).not.toContain("Step five.\n");
  });

  it("the same lines changed on both sides is a CONFLICT naming the place, and nothing is written", async () => {
    const id = await newDocument();
    const proposal = await agentProposal(id, [
      { op: "replace_text", old: "on Friday", new: "on Monday" },
    ]);
    await personEdits(id, [
      { op: "replace_text", old: "on Friday", new: "on Saturday" },
    ]);
    const before = await row(id);
    await expect(
      applyApprovedDocumentPatch(proposal, USER)
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/same lines as the edit at line 3\b/),
    });
    const after = await row(id);
    expect(after.content).toBe(before.content);
    expect(after.content).toContain("on Saturday");
    expect(after.content_revision).toBe(before.content_revision);
  });

  it("an edit merged into a section the person took over since is refused: it is theirs now", async () => {
    const aiSection = [
      `::::synap-section{id="draft" owner="ai"}`,
      "## draft",
      "",
      "Line one.",
      "",
      "Line two.",
      "",
      "Line three.",
      "::::",
      "",
    ].join("\n");
    const id = await newDocument(aiSection);
    const proposal = await agentProposal(id, [
      { op: "replace_text", old: "Line three.", new: "Line three, revised." },
    ]);
    await personEdits(id, [
      {
        op: "replace_text",
        old: `{id="draft" owner="ai"}`,
        new: `{id="draft" owner="human"}`,
      },
    ]);
    const before = await row(id);
    await expect(
      applyApprovedDocumentPatch(proposal, USER)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await row(id)).content).toBe(before.content);
  });

  it("a proposal filed before bases were recorded keeps the strict rule", async () => {
    const id = await newDocument(PLAIN);
    const proposal = await agentProposal(id, [
      { op: "replace_text", old: "Step two.", new: "Step 2." },
    ]);
    const { baseContentVersionId: _base, ...legacy } = proposal.data;
    await personEdits(id, [{ op: "append", body: "Step six." }]);
    await expect(
      applyApprovedDocumentPatch({ ...proposal, data: legacy }, USER)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await row(id)).content).not.toContain("Step 2.");
  });

  it("an HTML page is never merged: it records no base and keeps the strict rule", async () => {
    const page = [
      "<!DOCTYPE html>",
      "<html><head><title>Plan</title></head>",
      "<body>",
      "<p>One.</p>",
      "",
      "<p>Two.</p>",
      "",
      "<p>Three.</p>",
      "</body></html>",
      "",
    ].join("\n");
    const id = await newDocument(page, "html");
    const proposal = await agentProposal(id, [
      { op: "replace_text", old: "<p>One.</p>", new: "<p>One!</p>" },
    ]);
    expect(proposal.data.baseContentVersionId).toBeUndefined();
    await personEdits(id, [
      { op: "replace_text", old: "<p>Three.</p>", new: "<p>Three!</p>" },
    ]);
    await expect(
      applyApprovedDocumentPatch(proposal, USER)
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await row(id)).content).not.toContain("<p>One!</p>");
  });
});

describe("suggestDocumentPatch — a person's suggestion", () => {
  // Reverting line: `|| isBoardDocument(doc.type)` in `loadPatchDocument`.
  it("a board's file is not text to edit: refused, nothing of it quoted in a proposal", async () => {
    const id = await newDocument('{"store":{"note":"secret"}}');
    await q(`update documents set type = 'whiteboard' where id = $1`, [id]);
    const filed = h.filed.length;
    await expect(
      suggestDocumentPatch({
        userId: USER,
        documentId: id,
        ops: [{ op: "replace_text", old: "secret", new: "x" }],
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.filed).toHaveLength(filed);
  });

  it("files a user_edit proposal carrying ops + the revision it was drafted on; approval credits the suggester", async () => {
    const id = await newDocument();
    const res = await suggestDocumentPatch({
      userId: USER,
      documentId: id,
      ops: [{ op: "replace_text", old: "on Friday", new: "on Tuesday" }],
    });
    expect(res.proposalId).toBe("suggestion-1");
    expect(h.filed[0]).toMatchObject({
      proposalType: "user_edit",
      targetType: "document",
      targetId: id,
      data: { baseRevision: 1, ops: [{ op: "replace_text" }] },
    });
    // Nothing written until someone accepts it.
    expect((await row(id)).content).toBe(BODY);

    await applyApprovedDocumentPatch(
      {
        targetId: id,
        agentUserId: null,
        createdBy: USER,
        data: h.filed[0]!.data,
      },
      "user-2"
    );
    const { rows } = await q<{ author: string; author_id: string }>(
      `select author, author_id from document_versions where document_id = $1 order by version desc limit 1`,
      [id]
    );
    expect(rows[0]).toEqual({ author: "user", author_id: USER });
  });
});

// ONE TITLE (founder 2026-10-19): the document's name is its one title. A
// whole-body replace that opens with a heading equal to it lands without that
// heading — in what a person reviews (the proposal's ops + preview) and in
// what is stored on approval. A heading that differs is content.
describe("applyDocumentPatch — one title on a whole-body replace", () => {
  it("a person's replace_all opening with `# <name>` is stored without it", async () => {
    const id = await newDocument();
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      baseRevision: 1,
      ops: [{ op: "replace_all", content: "# Plan\n\nWe ship on Monday.\n" }],
    });
    expect(res.status).toBe("applied");
    expect((await row(id)).content).toBe("We ship on Monday.\n");
  });

  it("an agent's proposal carries the body without the name — what is reviewed is what lands", async () => {
    // No person's section: an agent may rewrite the whole of this one.
    const id = await newDocument("# Plan\n\nWe ship on Friday.\n");
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      baseRevision: 1,
      ops: [
        { op: "replace_all", content: "## plan\n\nRewritten by the agent.\n" },
      ],
    });
    expect(res.status).toBe("proposed");
    expect(h.gate[0]!.data.ops).toEqual([
      { op: "replace_all", content: "Rewritten by the agent.\n" },
    ]);
    await applyApprovedDocumentPatch(
      {
        targetId: id,
        agentUserId: AGENT,
        createdBy: AGENT,
        data: h.gate[0]!.data,
      },
      USER
    );
    expect((await row(id)).content).toBe("Rewritten by the agent.\n");
  });

  it("a leading heading that DIFFERS from the name is kept", async () => {
    const id = await newDocument();
    await applyDocumentPatch({
      userId: USER,
      documentId: id,
      baseRevision: 1,
      ops: [{ op: "replace_all", content: "# Plan B\n\nAnother plan.\n" }],
    });
    expect((await row(id)).content).toBe("# Plan B\n\nAnother plan.\n");
  });
});

// RENAME (set_title): no governed agent door could rename a document — pod
// document deb1a133 stayed "Untitled". `set_title` is one more op of THE patch
// door: the same apply-or-propose gate, the same base guard, the same approval
// half. The assertion is on the stored `documents.title`.
async function named(id: string) {
  const { rows } = await q<{
    title: string;
    content_revision: number;
    current_version: number;
  }>(
    `select title, content_revision, current_version from documents where id = $1`,
    [id]
  );
  const versions = await q<{ n: number }>(
    `select count(*)::int as n from document_versions where document_id = $1`,
    [id]
  );
  return { ...rows[0]!, versions: versions.rows[0]!.n };
}

describe("applyDocumentPatch — set_title renames the document", () => {
  it("an agent's rename is PROPOSED under document.update; the approval renames, content untouched", async () => {
    const id = await newDocument();
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: [{ op: "set_title", title: "Launch plan" }],
    });
    expect(res.status).toBe("proposed");
    expect(res.rename).toEqual({ before: "Plan", after: "Launch plan" });
    expect(h.gate.map((g) => g.action)).toEqual(["update"]);
    expect(h.gate[0]!.data.rename).toEqual({
      before: "Plan",
      after: "Launch plan",
    });
    // Proposed: nothing moved yet.
    expect((await named(id)).title).toBe("Plan");

    const applied = await applyApprovedDocumentPatch(
      {
        targetId: id,
        agentUserId: AGENT,
        createdBy: AGENT,
        data: h.gate[0]!.data,
      },
      USER
    );
    const after = await named(id);
    expect(after.title).toBe("Launch plan");
    // A rename is not a content write: no revision claimed, no version cut.
    expect(after.content_revision).toBe(1);
    expect(after.versions).toBe(1);
    expect(applied.versionId).toBeNull();
    expect((await row(id)).content).toBe(BODY);
    expect(h.replaced).toEqual([]);
  });

  it("a person's rename applies directly", async () => {
    const id = await newDocument();
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      ops: [{ op: "set_title", title: "  Launch plan  " }],
    });
    expect(res).toMatchObject({
      status: "applied",
      revision: 1,
      rename: { before: "Plan", after: "Launch plan" },
    });
    expect(res.status === "applied" && res.undo).toBeFalsy();
    expect((await named(id)).title).toBe("Launch plan");
  });

  it("an agent's rename a governance rule auto-approves applies directly", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      baseRevision: 1,
      ops: [{ op: "set_title", title: "Launch plan" }],
    });
    expect(res.status).toBe("applied");
    expect(h.gate[0]!.forcePropose).toBeUndefined();
    expect((await named(id)).title).toBe("Launch plan");
  });

  it("a rename with a rewrite: one write, and the one-title rule strips the NEW name's heading", async () => {
    const id = await newDocument("Old body.\n");
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      baseRevision: 1,
      ops: [
        { op: "replace_all", content: "# Launch plan\n\nNew body.\n" },
        { op: "set_title", title: "Launch plan" },
      ],
    });
    expect(res.status).toBe("applied");
    const after = await named(id);
    expect(after.title).toBe("Launch plan");
    expect(after.content_revision).toBe(2);
    expect((await row(id)).content).toBe("New body.\n");
  });

  it("a stale base is a CONFLICT and renames nothing", async () => {
    const id = await newDocument();
    await expect(
      applyDocumentPatch({
        userId: USER,
        documentId: id,
        baseRevision: 0,
        ops: [{ op: "set_title", title: "Launch plan" }],
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await named(id)).title).toBe("Plan");
  });

  it("an approval over a name a person changed since is a CONFLICT — never overwritten", async () => {
    const id = await newDocument();
    await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: [{ op: "set_title", title: "Launch plan" }],
    });
    await q(`update documents set title = 'Q3 plan' where id = $1`, [id]);
    await expect(
      applyApprovedDocumentPatch(
        {
          targetId: id,
          agentUserId: AGENT,
          createdBy: AGENT,
          data: h.gate[0]!.data,
        },
        USER
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await named(id)).title).toBe("Q3 plan");
  });

  it("a machine label is refused before the gate (titles are derived, never machine labels)", async () => {
    const id = await newDocument();
    for (const title of [randomUUID(), "local-b88d021b7d74", "Document"]) {
      await expect(
        applyDocumentPatch({
          userId: USER,
          agentUserId: AGENT,
          documentId: id,
          ops: [{ op: "set_title", title }],
        })
      ).rejects.toThrow(/not a name a person would read/);
    }
    expect(h.gate).toEqual([]);
    expect((await named(id)).title).toBe("Plan");
  });

  it("renaming to the name it already has files nothing", async () => {
    const id = await newDocument();
    await expect(
      applyDocumentPatch({
        userId: USER,
        agentUserId: AGENT,
        documentId: id,
        ops: [{ op: "set_title", title: "Plan" }],
      })
    ).rejects.toThrow(/already named "Plan"/);
    expect(h.gate).toEqual([]);
  });
});

// ─── Living documents: insert_embed, scope, refresher (0387) ────────────────

async function fields(id: string) {
  const { rows } = await q<{
    scope: unknown;
    refresh_automation_id: string | null;
    content_revision: number;
  }>(
    `select scope, refresh_automation_id, content_revision from documents where id = $1`,
    [id]
  );
  return rows[0]!;
}

describe("applyDocumentPatch — insert_embed writes the directive for the writer", () => {
  it("serializes a cell embed through serializeEmbed and files it under document.update", async () => {
    const id = await newDocument();
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      baseRevision: 1,
      ops: [
        {
          op: "insert_embed",
          directive: "synap-cell",
          ref: { cellKey: "lens-section" },
          props: { section: "blocking", limit: 5 },
          fallback: "What needs you in this project.",
          after: "We ship on Friday.",
        },
      ],
    });
    expect(res.status).toBe("applied");
    const { content } = await row(id);
    expect(content).toContain(
      [
        "We ship on Friday.",
        "",
        ':::synap-cell{cellKey="lens-section"}',
        "```json",
        '{"section":"blocking","limit":5}',
        "```",
        "",
        "What needs you in this project.",
        ":::",
      ].join("\n")
    );
    // The person's section is still byte-for-byte there.
    expect(content).toContain(human("notes", "My own notes."));
    expect(h.gate.map((g) => g.action)).toEqual(["update"]);
  });

  it("an embed an agent drops into a person's section is refused by the floor", async () => {
    const id = await newDocument();
    await expect(
      applyDocumentPatch({
        userId: USER,
        agentUserId: AGENT,
        documentId: id,
        ops: [
          {
            op: "insert_embed",
            directive: "synap-entity",
            ref: { id: randomUUID() },
            sectionId: "notes",
          },
        ],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.gate).toEqual([]);
  });
});

describe("applyDocumentPatch — set_scope / set_refresher", () => {
  const P = "22222222-2222-4222-8222-222222222222";
  const A = "55555555-5555-4555-8555-555555555555";

  it("a person's scope + refresher apply as fields only: no content revision is cut", async () => {
    const id = await newDocument();
    h.readable = new Set([P, A]);
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      ops: [
        { op: "set_scope", scope: { kind: "project", projectId: P } },
        { op: "set_refresher", automationId: A },
      ],
    });
    expect(res.status).toBe("applied");
    expect(await fields(id)).toEqual({
      scope: { kind: "project", projectId: P },
      refresh_automation_id: A,
      content_revision: 1,
    });
    expect((await row(id)).content).toBe(BODY);
    // Never a section key: binding a refresher is a document.update.
    expect(h.gate.map((g) => g.action)).toEqual(["update"]);
  });

  it("a scope naming a project the writer cannot read is refused BEFORE the gate", async () => {
    const id = await newDocument();
    await expect(
      applyDocumentPatch({
        userId: USER,
        documentId: id,
        ops: [{ op: "set_scope", scope: { kind: "project", projectId: P } }],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.gate).toEqual([]);
    expect((await fields(id)).scope).toBeNull();
  });

  it("an agent binding a refresher is PROPOSED; the approval binds it", async () => {
    const id = await newDocument();
    h.readable = new Set([A]);
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: [{ op: "set_refresher", automationId: A }],
    });
    expect(res.status).toBe("proposed");
    expect((await fields(id)).refresh_automation_id).toBeNull();
    const filed = h.gate[0]!;
    await applyApprovedDocumentPatch(
      { targetId: id, agentUserId: AGENT, data: filed.data },
      USER
    );
    expect((await fields(id)).refresh_automation_id).toBe(A);
  });
});

describe("applyDocumentPatch — the bound refresher (decision D4)", () => {
  const AUTOMATION = "66666666-6666-4666-8666-666666666666";
  const OTHER_AUTOMATION = "77777777-7777-4777-8777-777777777777";
  /** Another agent key of the same person (USER). */
  const OTHER_AGENT = "agent-2";
  /**
   * An AI section; `refresher` = the automation whose run wrote it (the D4
   * stamp the patch door writes), null = an AI section no refresher wrote.
   */
  const aiSection = (
    id: string,
    body: string,
    refresher: string | null = AUTOMATION
  ) =>
    [
      `::::synap-section{id="${id}" owner="ai"${refresher ? ` refresher="${refresher}"` : ""}}`,
      `## ${id}`,
      "",
      body,
      "::::",
    ].join("\n");
  const LIVING = [BODY, aiSection("status", "Two PRs in review."), ""].join(
    "\n"
  );

  async function livingDocument(
    bound: string | null = AUTOMATION,
    content: string = LIVING
  ) {
    const id = await newDocument(content);
    await q(`update documents set refresh_automation_id = $1 where id = $2`, [
      bound,
      id,
    ]);
    return id;
  }
  /**
   * A run session of the refresher, as `openRunSession` writes it: the
   * automation on the metadata and the agent the run writes as
   * (`startedByAgentId`); `agent: null` = a run with no agent of its own.
   */
  async function runSession(
    opts: {
      automationId?: string;
      closed?: boolean;
      userId?: string;
      agent?: string | null;
    } = {}
  ) {
    const id = randomUUID();
    const agent = opts.agent === undefined ? AGENT : opts.agent;
    await q(
      `insert into focus_sessions (id, user_id, status, metadata, closed_at) values ($1, $2, 'active', $3, $4)`,
      [
        id,
        opts.userId ?? USER,
        JSON.stringify({
          automationId: opts.automationId ?? AUTOMATION,
          ...(agent ? { startedByAgentId: agent } : {}),
        }),
        opts.closed ? new Date().toISOString() : null,
      ]
    );
    return id;
  }
  const refresh = (
    documentId: string,
    sessionId: string | null,
    ops: unknown[] = [
      {
        op: "upsert_section",
        id: "status",
        title: "status",
        body: "One PR left.",
      },
    ],
    agentUserId: string = AGENT
  ) =>
    applyDocumentPatch({
      userId: USER,
      agentUserId,
      documentId,
      provenanceSessionId: sessionId,
      ops: ops as never,
    });
  /** The `refresher` stamp on section `id` as stored, or null. */
  async function stampOf(documentId: string, id: string) {
    const { content } = await row(documentId);
    const open = content
      .split("\n")
      .find(
        (l) => l.startsWith("::::synap-section{") && l.includes(`id="${id}"`)
      );
    return open?.match(/refresher="([^"]*)"/)?.[1] ?? null;
  }

  it("its run rewriting an existing AI section files under refresher_section_update", async () => {
    const id = await livingDocument();
    await refresh(id, await runSession());
    expect(h.gate.map((g) => g.action)).toEqual(["refresher_section_update"]);
  });

  it("…and where the stored rule applies it, the section is rewritten and the person's is untouched", async () => {
    const id = await livingDocument();
    h.agentAutoApply = true;
    const res = await refresh(id, await runSession());
    expect(res.status).toBe("applied");
    const { content } = await row(id);
    expect(content).toContain("One PR left.");
    expect(content).toContain(human("notes", "My own notes."));
  });

  it("a NEW section from the same run is a section_update (D4 rewrites, never adds)", async () => {
    const id = await livingDocument();
    await refresh(id, await runSession(), [
      { op: "upsert_section", id: "fresh", title: "fresh", body: "New." },
    ]);
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
  });

  it("a NEW section written twice in one patch is still a section_update (judged against the document as read)", async () => {
    // Ops apply in order: the first upsert appends "fresh", so the second
    // REPLACES it in the in-progress text. D4 must judge each op against the
    // sections that existed before the patch, or this pair creates an AI
    // section without review.
    const id = await livingDocument();
    const fresh = {
      op: "upsert_section",
      id: "fresh",
      title: "fresh",
      body: "New.",
    };
    await refresh(id, await runSession(), [fresh, { ...fresh, body: "New!" }]);
    await refresh(id, await runSession(), [
      { op: "upsert_section", id: "status", title: "status", body: "x" },
      fresh,
      { ...fresh, body: "New!" },
    ]);
    expect(h.gate.map((g) => g.action)).toEqual([
      "section_update",
      "section_update",
    ]);
  });

  it("a run of ANOTHER automation, a closed run, someone else's run or no session: section_update", async () => {
    const id = await livingDocument();
    await refresh(id, await runSession({ automationId: OTHER_AUTOMATION }));
    await refresh(id, await runSession({ closed: true }));
    await refresh(id, await runSession({ userId: "someone-else" }));
    await refresh(id, null);
    expect(h.gate.map((g) => g.action)).toEqual([
      "section_update",
      "section_update",
      "section_update",
      "section_update",
    ]);
  });

  it("a document with no bound refresher: section_update", async () => {
    const id = await livingDocument(null);
    await refresh(id, await runSession());
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
  });

  it("any op beside the section rewrite makes it a document.update", async () => {
    const id = await livingDocument();
    await refresh(id, await runSession(), [
      { op: "upsert_section", id: "status", title: "status", body: "x" },
      { op: "append", body: "More." },
    ]);
    expect(h.gate.map((g) => g.action)).toEqual(["update"]);
  });

  it("the person's section is refused to the refresher like to any agent (the floor runs first)", async () => {
    const id = await livingDocument();
    await expect(
      refresh(id, await runSession(), [
        {
          op: "upsert_section",
          id: "notes",
          title: "notes",
          body: "Mine now.",
        },
      ])
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.gate).toEqual([]);
  });

  it("a session matched only through the run ledger counts (sessionAutomationWhere)", async () => {
    const id = await livingDocument();
    const runId = randomUUID();
    await q(`insert into automation_runs (id, automation_id) values ($1, $2)`, [
      runId,
      AUTOMATION,
    ]);
    const sessionId = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, status, metadata) values ($1, $2, 'active', $3)`,
      [
        sessionId,
        USER,
        JSON.stringify({ automationRunId: runId, startedByAgentId: AGENT }),
      ]
    );
    await refresh(id, sessionId);
    expect(h.gate.map((g) => g.action)).toEqual(["refresher_section_update"]);
  });

  // ── The run's own agent, and only the refresher's own sections (founder, 2 Nov) ──

  it("another agent key of the same person sending the run's session id: section_update", async () => {
    const id = await livingDocument();
    const run = await runSession();
    await refresh(id, run, undefined, OTHER_AGENT);
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
    // …and it stamps nothing: its section_update carries no refresher stamp.
    h.agentAutoApply = true;
    await refresh(id, run, undefined, OTHER_AGENT);
    expect(await stampOf(id, "status")).toBeNull();
  });

  it("a run with no agent of its own (a person's automation) qualifies no agent: section_update", async () => {
    const id = await livingDocument();
    await refresh(id, await runSession({ agent: null }));
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
  });

  it("an AI section another agent wrote (no refresher stamp): section_update", async () => {
    const id = await livingDocument(
      AUTOMATION,
      [BODY, aiSection("status", "Two PRs in review.", null), ""].join("\n")
    );
    await refresh(id, await runSession());
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
  });

  it("an AI section ANOTHER refresher wrote: section_update", async () => {
    const id = await livingDocument(
      AUTOMATION,
      [
        BODY,
        aiSection("status", "Two PRs in review.", OTHER_AUTOMATION),
        "",
      ].join("\n")
    );
    await refresh(id, await runSession());
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
  });

  it("a new section is reviewed ONCE: the approval writes the stamp, and the next run rewrites it under refresher_section_update", async () => {
    const id = await livingDocument();
    const run = await runSession();
    const res = await refresh(id, run, [
      { op: "upsert_section", id: "fresh", title: "fresh", body: "New." },
    ]);
    expect(res.status).toBe("proposed");
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
    // What the reviewer is shown is what lands: the stamped section.
    if (res.status !== "proposed") throw new Error("expected a proposal");
    expect(res.preview.find((p) => p.sectionId === "fresh")?.after).toContain(
      `refresher="${AUTOMATION}"`
    );
    // A person approves it (the proposal row names the run session it was
    // filed in); the run has closed by then.
    await q(`update focus_sessions set closed_at = now() where id = $1`, [run]);
    await applyApprovedDocumentPatch(
      {
        targetId: id,
        agentUserId: AGENT,
        sessionId: run,
        data: h.gate[0]!.data,
      },
      USER
    );
    expect(await stampOf(id, "fresh")).toBe(AUTOMATION);
    // The next run of the same refresher rewrites it without a proposal key.
    await refresh(id, await runSession(), [
      { op: "upsert_section", id: "fresh", title: "fresh", body: "Newer." },
    ]);
    expect(h.gate.map((g) => g.action)).toEqual([
      "section_update",
      "refresher_section_update",
    ]);
  });

  it("an approval of a proposal NOT filed in the refresher's run never stamps", async () => {
    const id = await livingDocument();
    // Another agent proposes a section in its own (non-run) session.
    const notARun = randomUUID();
    await q(
      `insert into focus_sessions (id, user_id, status, metadata) values ($1, $2, 'active', $3)`,
      [notARun, USER, JSON.stringify({ startedByAgentId: OTHER_AGENT })]
    );
    await refresh(
      id,
      notARun,
      [{ op: "upsert_section", id: "theirs", title: "theirs", body: "Mine." }],
      OTHER_AGENT
    );
    // Even an approval row that claims the refresher's run for ANOTHER agent.
    const run = await runSession();
    await applyApprovedDocumentPatch(
      {
        targetId: id,
        agentUserId: OTHER_AGENT,
        sessionId: run,
        data: h.gate[0]!.data,
      },
      USER
    );
    expect(await stampOf(id, "theirs")).toBeNull();
    await refresh(id, await runSession(), [
      { op: "upsert_section", id: "theirs", title: "theirs", body: "Ours." },
    ]);
    expect(h.gate.map((g) => g.action)).toEqual([
      "section_update",
      "section_update",
    ]);
  });

  it("another agent's rewrite of a refresher section drops the stamp: the refresher must be reviewed again", async () => {
    const id = await livingDocument();
    h.agentAutoApply = true;
    await refresh(
      id,
      null,
      [{ op: "upsert_section", id: "status", title: "status", body: "Mine." }],
      OTHER_AGENT
    );
    expect(await stampOf(id, "status")).toBeNull();
    h.gate = [];
    await refresh(id, await runSession());
    expect(h.gate.map((g) => g.action)).toEqual(["section_update"]);
  });
});

describe("document edit Undo (decision 6c5e9642): put back only what still holds the edit's text", () => {
  const aiSection = (id: string, body: string) =>
    [
      `::::synap-section{id="${id}" owner="ai"}`,
      `## ${id}`,
      "",
      body,
      "::::",
    ].join("\n");
  const SECTIONED = [
    "# Plan",
    "",
    "We ship on Friday.",
    "",
    aiSection("a", "Alpha."),
    "",
    aiSection("b", "Beta."),
    "",
  ].join("\n");

  async function approvedEdit(id: string, ops: unknown[]) {
    await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: ops as never,
    });
    return applyApprovedDocumentPatch(
      {
        targetId: id,
        agentUserId: AGENT,
        data: h.gate[h.gate.length - 1]!.data,
      },
      USER
    );
  }

  async function latestVersion(id: string) {
    const { rows } = await q<{ author: string; author_id: string }>(
      `select author, author_id from document_versions where document_id = $1 order by version desc limit 1`,
      [id]
    );
    return rows[0]!;
  }

  it("an approved edit nobody touched since is undone byte for byte, as a new revision by the person", async () => {
    const id = await newDocument(SECTIONED);
    const { edit } = await approvedEdit(id, [
      { op: "upsert_section", id: "a", title: "a", body: "Alpha, rewritten." },
      { op: "upsert_section", id: "c", title: "c", body: "Gamma." },
    ]);
    expect(edit).toMatchObject({ documentId: id, granularity: "sections" });
    const before = await row(id);

    const undone = await undoDocumentEdit({ edit, userId: USER });

    expect(undone).toEqual({ restored: 2, skipped: [] });
    const after = await row(id);
    expect(after.content).toBe(SECTIONED);
    expect(after.content_revision).toBe(before.content_revision + 1);
    expect(await latestVersion(id)).toEqual({
      author: "user",
      author_id: USER,
    });
  });

  it("a section the person edited since is KEPT and named; the others are put back", async () => {
    const id = await newDocument(SECTIONED);
    const { edit } = await approvedEdit(id, [
      { op: "upsert_section", id: "a", title: "a", body: "Alpha, rewritten." },
      { op: "upsert_section", id: "b", title: "b", body: "Beta, rewritten." },
      { op: "upsert_section", id: "c", title: "c", body: "Gamma." },
    ]);
    await applyDocumentPatch({
      userId: USER,
      documentId: id,
      ops: [
        { op: "replace_text", old: "Beta, rewritten.", new: "Beta, mine." },
      ],
    });

    const undone = await undoDocumentEdit({ edit, userId: USER });

    expect(undone.restored).toBe(2);
    expect(undone.skipped).toEqual([
      {
        target: {
          kind: "document_section",
          documentId: id,
          sectionId: "b",
          title: "b",
        },
        reason: "edited_since",
        detail: 'section "b" was edited since',
      },
    ]);
    const content = (await row(id)).content;
    expect(content).toContain(aiSection("a", "Alpha."));
    expect(content).toContain("Beta, mine.");
    expect(content).not.toContain("Gamma.");
  });

  it("a whole-body edit is not undone once the document changed anywhere — nothing is written", async () => {
    const id = await newDocument(SECTIONED);
    const { edit } = await approvedEdit(id, [
      { op: "replace_text", old: "on Friday", new: "on Monday" },
    ]);
    expect(edit.granularity).toBe("body");
    await applyDocumentPatch({
      userId: USER,
      documentId: id,
      ops: [{ op: "append", body: "A person's line." }],
    });
    const before = await row(id);

    const undone = await undoDocumentEdit({ edit, userId: USER });

    expect(undone.restored).toBe(0);
    expect(undone.skipped[0]).toMatchObject({
      reason: "edited_since",
      detail: "the document was edited since",
    });
    const after = await row(id);
    expect(after.content).toBe(before.content);
    expect(after.content_revision).toBe(before.content_revision);
  });

  it("an approved rename is put back while the name is still the one it set", async () => {
    const id = await newDocument(SECTIONED);
    const { edit } = await approvedEdit(id, [
      { op: "set_title", title: "Launch plan" },
    ]);
    expect(edit.rename).toEqual({ before: "Plan", after: "Launch plan" });

    expect(await undoDocumentEdit({ edit, userId: USER })).toEqual({
      restored: 1,
      skipped: [],
    });
    const { rows } = await q<{ title: string }>(
      `select title from documents where id = $1`,
      [id]
    );
    expect(rows[0]!.title).toBe("Plan");
  });

  it("an auto-applied agent edit stamps what it changed on its receipt", async () => {
    const id = await newDocument(SECTIONED);
    h.agentAutoApply = true;
    h.receiptId = "receipt-1";
    const res = await applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      documentId: id,
      ops: [{ op: "upsert_section", id: "c", title: "c", body: "Gamma." }],
    });
    expect(res.status).toBe("applied");
    expect(h.stamped).toHaveLength(1);
    expect(h.stamped[0]).toMatchObject({
      receiptId: "receipt-1",
      record: {
        documentEdit: {
          documentId: id,
          granularity: "sections",
          changes: [{ sectionId: "c", before: "" }],
        },
      },
    });
    // …and that record undoes the write.
    const { documentEdit } = h.stamped[0]!.record as {
      documentEdit: Parameters<typeof undoDocumentEdit>[0]["edit"];
    };
    await undoDocumentEdit({ edit: documentEdit, userId: USER });
    expect((await row(id)).content).toBe(SECTIONED);
  });
});

describe("applyDocumentPatch — an agent's question DEFINITION is materialized", () => {
  const SESSION = "6f1c2b0e-0a52-4c4e-9d33-2d6c0f6d9a11";
  const OTHER_SESSION = "0a0a0a0a-0a52-4c4e-9d33-2d6c0f6d9a11";
  const ASK = JSON.stringify({
    key: "which-database",
    label: "Which database?",
    ask: {
      mode: "choose",
      options: [{ label: "PostgreSQL" }, { label: "SQLite" }],
    },
  });
  const DEFINITION = [
    ":::synap-ask",
    "```json",
    ASK,
    "```",
    "",
    "Which database?",
    ":::",
  ].join("\n");
  const op = { op: "append", body: DEFINITION } as const;
  const asAgent = (documentId: string, extra: Record<string, unknown> = {}) =>
    applyDocumentPatch({
      userId: USER,
      agentUserId: AGENT,
      ambientSessionId: SESSION,
      provenanceSessionId: SESSION,
      documentId,
      ops: [op],
      ...extra,
    });

  it("an applied write stores the REFERENCE form and files the slot on the author's session", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    const res = await asAgent(id);
    expect(res.status).toBe("applied");
    const { content } = await row(id);
    expect(content).toContain(`sessionId="${SESSION}"`);
    expect(content).toContain(`slot="which-database"`);
    expect(content).not.toContain("```json");
    expect(h.askSlots).toHaveLength(1);
    expect(h.askSlots[0]).toMatchObject({
      key: "which-database",
      owner: "human",
    });
  });

  it("the filed slot is anchored on this document, under the heading above the block", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    await q(
      `insert into focus_sessions (id, user_id, status, metadata, expected_outputs)
       values ($1, $2, 'active', '{}'::jsonb, $3::jsonb)
       on conflict (id) do update set expected_outputs = excluded.expected_outputs`,
      [
        SESSION,
        USER,
        JSON.stringify([
          {
            key: "which-database",
            kind: "ask",
            label: "Which database?",
            owner: "human",
          },
        ]),
      ]
    );
    await asAgent(id, {
      ops: [{ op: "append", body: `## Database\n\n${DEFINITION}` }],
    });
    const { rows } = await q<{ expected_outputs: unknown }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [SESSION]
    );
    expect(rows[0]!.expected_outputs).toMatchObject([
      {
        anchor: {
          kind: "document",
          documentId: id,
          blockRef: { kind: "heading", text: "Database", occurrence: 0 },
        },
        ref: { kind: "document", id },
      },
    ]);
  });

  it("a proposal carries the REWRITTEN ops and exactly one slot; the approval adds none", async () => {
    const id = await newDocument();
    const res = await asAgent(id);
    expect(res.status).toBe("proposed");
    expect(h.askSlots).toHaveLength(1);
    const data = h.gate[h.gate.length - 1]!.data as {
      ops: Array<{ body: string }>;
    };
    expect(data.ops[0]!.body).toContain(`slot="which-database"`);
    expect(data.ops[0]!.body).not.toContain("```json");
    const applied = await applyApprovedDocumentPatch(
      { targetId: id, agentUserId: AGENT, data } as never,
      USER
    );
    expect(applied).toBeTruthy();
    expect(h.askSlots).toHaveLength(1);
    const { content } = await row(id);
    expect(content).toContain(`slot="which-database"`);
    expect(content).not.toContain("```json");
  });

  it("DENIED by governance: no slot is filed and nothing is stored", async () => {
    const id = await newDocument();
    h.deny = true;
    await expect(asAgent(id)).rejects.toThrow(/denied by rule/);
    expect(h.askSlots).toEqual([]);
    expect((await row(id)).content).toBe(BODY);
    expect(h.previews).toBe(1);
  });

  it("an agent AT its proposal cap: refused before filing (the dry run skips the cap), no slot", async () => {
    const id = await newDocument();
    h.atCap = true;
    await expect(asAgent(id)).rejects.toThrow(/proposal cap reached/);
    expect(h.askSlots).toEqual([]);
    expect(h.gate).toEqual([]);
  });

  it("an auto-applied write is not subject to the cap check", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    h.atCap = true;
    expect((await asAgent(id)).status).toBe("applied");
  });

  it("the real gate denying after a clean dry run leaves the question owed; the retry reuses it", async () => {
    const id = await newDocument();
    h.denyGateOnly = true;
    await expect(asAgent(id)).rejects.toThrow(/denied by rule/);
    expect(h.askSlots).toHaveLength(1);
    expect((await row(id)).content).toBe(BODY);
    h.denyGateOnly = false;
    h.agentAutoApply = true;
    expect((await asAgent(id)).status).toBe("applied");
    expect(h.askSlots).toHaveLength(1);
  });

  it("a stale base (409) files no slot", async () => {
    const id = await newDocument();
    await expect(asAgent(id, { baseRevision: 0 })).rejects.toThrow();
    expect(h.askSlots).toEqual([]);
    expect(h.previews).toBe(0);
  });

  it("a rejected proposal leaves the question owed; the same write sent again reuses it", async () => {
    const id = await newDocument();
    await asAgent(id);
    await asAgent(id);
    expect(h.askSlots).toHaveLength(1);
  });

  it("no verified session: refused with the fix, nothing written, no slot", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    await expect(
      applyDocumentPatch({
        userId: USER,
        agentUserId: AGENT,
        // A REST body may name a session, but it is provenance, not verified.
        provenanceSessionId: SESSION,
        documentId: id,
        ops: [op],
      })
    ).rejects.toThrow(/synap_start_session/);
    expect((await row(id)).content).toBe(BODY);
    expect(h.askSlots).toEqual([]);
  });

  it("an explicit session that differs from the verified one is refused; the matching one passes", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    await expect(
      asAgent(id, { provenanceSessionId: OTHER_SESSION })
    ).rejects.toThrow(/names session 0a0a0a0a/);
    expect(h.askSlots).toEqual([]);
    expect((await asAgent(id)).status).toBe("applied");
  });

  it("the session door pointed at ANOTHER session than the ambient one is refused", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    await expect(
      applyDocumentPatch({
        userId: USER,
        agentUserId: AGENT,
        documentId: id,
        session: {
          sessionId: OTHER_SESSION,
          workspaceId: null,
          sessionState: "active",
          ambientSessionId: SESSION,
        },
        ops: [{ op: "upsert_section", id: "q", title: "Q", body: DEFINITION }],
      })
    ).rejects.toThrow(/names session 0a0a0a0a/);
    expect(h.askSlots).toEqual([]);
  });

  it("a person's write holding a definition is stored as written (the reader flags it)", async () => {
    const id = await newDocument();
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      baseRevision: 1,
      ops: [op],
    });
    expect(res.status).toBe("applied");
    expect((await row(id)).content).toContain("```json");
    expect(h.askSlots).toEqual([]);
    expect(h.previews).toBe(0);
  });

  it("the pod's own system write is never materialized", async () => {
    const id = await newDocument();
    await applyDocumentPatch({
      userId: USER,
      systemAuthor: "pod",
      ambientSessionId: SESSION,
      documentId: id,
      ops: [op],
    } as never);
    expect(h.askSlots).toEqual([]);
    expect(h.previews).toBe(0);
  });

  // Document 7684aee5 (15 Dec 2026): an agent wrote eleven asks with their
  // JSON BARE (no ```json fence, the ask's fields at the top). The scanner
  // saw no definition, so the door neither filed nor refused them.
  const BARE = [
    ":::synap-ask",
    '{"mode":"choose","prompt":"A1: where?","options":[{"label":"Nowhere","value":"none","recommended":true}]}',
    ":::",
  ].join("\n");

  it("an agent's ask with its JSON written bare is refused with the fix, nothing written, no slot", async () => {
    const id = await newDocument();
    h.agentAutoApply = true;
    await expect(
      asAgent(id, { ops: [{ op: "append", body: BARE }] })
    ).rejects.toThrow(/not in a ```json block/);
    expect((await row(id)).content).toBe(BODY);
    expect(h.askSlots).toEqual([]);
  });

  it("an agent's edit that does not touch the bare asks already stored still applies", async () => {
    const id = await newDocument(`${BODY}\n${BARE}\n`);
    h.agentAutoApply = true;
    const res = await asAgent(id, {
      ops: [{ op: "replace_text", old: "on Friday", new: "on Monday" }],
    });
    expect(res.status).toBe("applied");
    const { content } = await row(id);
    expect(content).toContain("on Monday");
    expect(content).toContain(BARE);
    expect(h.askSlots).toEqual([]);
  });

  it("a whole-text resend that leaves the stored bare asks byte-identical goes through (filed, then approved); one that adds or changes one is refused", async () => {
    const stored = `${BODY}\n${BARE}\n`;
    const id = await newDocument(stored);
    const resend = stored.replace("on Friday", "on Monday");
    const whole = async (content: string) =>
      asAgent(id, {
        baseRevision: (await row(id)).content_revision,
        ops: [{ op: "replace_all", content }],
      });
    // An agent's replace_all is always a proposal: filed, not refused.
    const res = await whole(resend);
    expect(res.status).toBe("proposed");
    const data = h.gate[h.gate.length - 1]!.data;
    // …and its approval writes it, the unchanged block kept (the approval guard).
    await applyApprovedDocumentPatch(
      { targetId: id, agentUserId: AGENT, data } as never,
      USER
    );
    const written = (await row(id)).content;
    expect(written).toContain("on Monday");
    expect(written).toContain(BARE);
    // Adds a second copy: refused before anything is filed.
    await expect(whole(`${written}\n${BARE}\n`)).rejects.toThrow(
      /not in a ```json block/
    );
    // Changes the stored one: refused.
    await expect(whole(written.replace("A1: where?", "A1?"))).rejects.toThrow(
      /not in a ```json block/
    );
    expect(h.askSlots).toEqual([]);
  });

  it("an unattributed key (no agent, not an app sign-in): its bare op and its definition are refused before the gate; an app sign-in keeps its bytes", async () => {
    const FULL = [{ permissions: ["*"] }];
    const asKey = (clientId: string | null, body: string, id: string) =>
      runWithGrant({ scopes: FULL, clientId } as never, () =>
        applyDocumentPatch({
          userId: USER,
          documentId: id,
          baseRevision: 1,
          ops: [{ op: "append", body }],
        })
      );
    const id = await newDocument();
    const gateCalls = h.gate.length;
    await expect(asKey(null, BARE, id)).rejects.toThrow(
      /acts as no agent.*not in a ```json block/
    );
    await expect(asKey(null, DEFINITION, id)).rejects.toThrow(
      /only an agent key/
    );
    expect(h.gate.length).toBe(gateCalls);
    expect((await row(id)).content).toBe(BODY);
    const res = await asKey("app_test", BARE, id);
    expect(res.status).toBe("applied");
    expect((await row(id)).content).toContain(BARE);
    expect(h.askSlots).toEqual([]);
  });

  it("an unclosed stored ask does not strand the document: a whole-text edit below it goes through", async () => {
    const open = BARE.replace(/\n:::$/, "");
    const id = await newDocument(`${BODY}\n${open}\n\nWe ship it.`);
    const content = (await row(id)).content;
    const res = await asAgent(id, {
      baseRevision: 1,
      ops: [{ op: "replace_all", content: content.replace("ship it", "ship") }],
    });
    expect(res.status).toBe("proposed");
    expect(h.askSlots).toEqual([]);
  });

  it("an edit that uncovers a stored definition (removes the comment around it) is judged: refused", async () => {
    const id = await newDocument(`${BODY}\n<!--\n${DEFINITION}\n-->\n`);
    h.agentAutoApply = true;
    await expect(
      asAgent(id, {
        ops: [
          { op: "replace_text", old: "<!--\n", new: "" },
          { op: "replace_text", old: "\n-->", new: "" },
        ],
      })
    ).rejects.toThrow(/makes a question block visible/);
    expect((await row(id)).content).toContain("<!--");
    expect(h.askSlots).toEqual([]);
  });

  it("a person's write of the same bare ask is stored as written", async () => {
    const id = await newDocument();
    const res = await applyDocumentPatch({
      userId: USER,
      documentId: id,
      baseRevision: 1,
      ops: [{ op: "append", body: BARE }],
    });
    expect(res.status).toBe("applied");
    expect((await row(id)).content).toContain(BARE);
  });
});

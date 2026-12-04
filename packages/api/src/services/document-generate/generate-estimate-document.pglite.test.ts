/**
 * `document.generate` on PGlite: the REAL builtin verb handler over the REAL
 * access floor (no mocked `scopedDb`, the `snippet.render` pattern). Only the
 * byte store and the write door are stubbed: the template's bytes come from a
 * map, and `applyDocumentPatch` (the governed patch door, held to its own
 * tests) records what it was asked to write.
 *
 * Negative controls (devbox, riding the positive job at the PR's head; the
 * refs and runs are listed in the PR): each protection removed on its own
 * branch, each red on the test that names it: the draft-only refusal; the
 * caller's floor on the estimate read, on the template read and on the
 * references read; the references' kinds; the failed-render path writing
 * nothing; the missing-template refusals; the guarded currency comparison;
 * the patch door's FORBIDDEN as a named refusal.
 *
 * Not covered here: the floor of a SPACE (every fixture is pod-personal), and
 * the patch door's own governance (stubbed; held by its own tests).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
  writes: [] as Array<Record<string, unknown>>,
  patchError: null as null | Error,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client, {
    schema: {
      entities: actual.entities as never,
      entityFacets: actual.entityFacets as never,
      profiles: actual.profiles as never,
      workspaces: actual.workspaces as never,
      workspaceMembers: actual.workspaceMembers as never,
      users: actual.users as never,
      documents: actual.documents as never,
      views: actual.views as never,
    },
  });
  return { ...actual, db: pg, getDb: async () => pg };
});

vi.mock("@synap/storage", () => ({
  storage: {
    downloadBuffer: async (key: string) => {
      const text = h.blobs.get(key);
      if (text === undefined) throw new Error(`no blob ${key}`);
      return Buffer.from(text, "utf-8");
    },
  },
}));

vi.mock("../document-patch/apply-document-patch.js", () => ({
  loadPatchDocument: async (id: string) => ({ id, contentRevision: 7 }),
  applyDocumentPatch: async (input: Record<string, unknown>) => {
    if (h.patchError) throw h.patchError;
    h.writes.push(input);
    return {
      status: "proposed",
      documentId: input.documentId,
      proposalId: "proposal-1",
    };
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { BUILTIN_VERBS } from "../capabilities/builtin-verbs.js";
import { allSchemaTables } from "../../__tests__/pglite-ddl.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const A = randomUUID();
const B = randomUUID();
const AGENT = randomUUID();

const TEMPLATE = [
  "# Estimate {number} (v{version})",
  "",
  "Client: {client.name}",
  "",
  "Deal: {deal.name}",
  "",
  "Issued: {issued_on}",
  "",
  ':::rows{from="lines"}',
  "| Item | Qty | Unit | Amount |",
  "|---|---|---|---|",
  "| {row.label} | {row.quantity} | {row.unit_price} | {row.amount} |",
  ":::",
  "",
  ':::totals{from="lines" vat_bp="vat_bp"}',
  "Total: {totals.total}",
  ":::",
  "",
  "Notes: {notes}",
].join("\n");

const SCHEMA = {
  currency: { code: "EUR", minorDigits: 2 },
  fields: [
    { name: "number", type: "string", required: true },
    { name: "version", type: "number" },
    { name: "client.name", type: "string", required: true },
    { name: "deal.name", type: "string" },
    { name: "issued_on", type: "date", required: true },
    { name: "vat_bp", type: "number", required: true },
    { name: "notes", type: "string" },
    {
      name: "lines",
      type: "rows",
      required: true,
      columns: [
        { name: "label", type: "string" },
        { name: "quantity", type: "number" },
        { name: "unit_price", type: "money" },
      ],
    },
  ],
};

async function insertEntity(opts: {
  id?: string;
  user: string;
  type: string;
  title: string;
  status?: string | null;
  documentId?: string | null;
  properties?: Record<string, unknown>;
}): Promise<string> {
  const id = opts.id ?? randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, status, document_id, properties, created_at, updated_at)
     values ($1, $2, null, $3, $4, $5, $6, $7::jsonb, now(), now())`,
    [
      id,
      opts.user,
      opts.type,
      opts.title,
      opts.status ?? null,
      opts.documentId ?? null,
      JSON.stringify(opts.properties ?? {}),
    ]
  );
  return id;
}

async function insertDocument(user: string, text: string | null) {
  const id = randomUUID();
  const key = `blob-${id}`;
  if (text !== null) h.blobs.set(key, text);
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, storage_key, created_at, updated_at)
     values ($1, $2, null, 'doc', 'markdown', $3, now(), now())`,
    [id, user, key]
  );
  return id;
}

async function insertTemplate(user: string, text: string, config: unknown) {
  return insertEntity({
    user,
    type: "brand-template",
    title: "Estimate template",
    documentId: await insertDocument(user, text),
    properties: { "template-config": config },
  });
}

let CLIENT_ROLE = "";

/** A company wearing the `client` role (the kind a client reference needs). */
async function insertClient(user: string, title: string): Promise<string> {
  const id = await insertEntity({ user, type: "company", title });
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values ($1, $2, $3, $4, null)`,
    [randomUUID(), id, CLIENT_ROLE, user]
  );
  return id;
}

let A_TEMPLATE = "";
let A_CLIENT = "";
let A_DEAL = "";

/** A draft estimate of user A with every field the template reads. */
async function estimate(
  overrides: {
    user?: string;
    status?: string | null;
    documentId?: string | null;
    properties?: Record<string, unknown>;
  } = {}
) {
  const user = overrides.user ?? A;
  return insertEntity({
    user,
    type: "estimate",
    title: "Website estimate",
    status: overrides.status === undefined ? "draft" : overrides.status,
    documentId:
      overrides.documentId === undefined
        ? await insertDocument(user, "old body")
        : overrides.documentId,
    properties: {
      "estimate-number": "E-2026-014",
      "estimate-version": 2,
      "issued-date": "2026-12-03",
      "estimate-currency": "EUR",
      "estimate-vat-bp": 2000,
      "estimate-lines": [
        { label: "Design", quantity: 2, unit_price: 150000 },
        { label: "Build", quantity: 1, unit_price: 600000 },
      ],
      "estimate-client": A_CLIENT,
      "estimate-deal": A_DEAL,
      "estimate-template": A_TEMPLATE,
      ...(overrides.properties ?? {}),
    },
  });
}

beforeAll(async () => {
  for (const t of allSchemaTables()) await h.client!.exec(ddlFor(t));
  await q(
    `insert into users (id, email, name) values ($1, 'a@x', 'Ann'), ($2, 'b@x', 'Bob')`,
    [A, B]
  );
  for (const slug of ["estimate", "brand-template", "company", "deal"]) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind) values ($1, $2, $2, 'kind')`,
      [randomUUID(), slug]
    );
  }
  CLIENT_ROLE = randomUUID();
  await q(
    `insert into profiles (id, slug, display_name, profile_kind) values ($1, 'client', 'client', 'role')`,
    [CLIENT_ROLE]
  );
  A_TEMPLATE = await insertTemplate(A, TEMPLATE, SCHEMA);
  A_CLIENT = await insertClient(A, "Acme");
  A_DEAL = await insertEntity({ user: A, type: "deal", title: "New website" });
});

beforeEach(() => {
  h.writes.length = 0;
  h.patchError = null;
});

type Out = {
  status: string;
  documentId?: string;
  misses?: Array<{ kind: string; path: string }>;
  write?: { status: string };
  missing?: string[];
  invalid?: Array<{ path: string; expected: string }>;
  problems?: Array<{ code: string }>;
};

const generate = (
  user: string,
  entityId: string,
  extra: Record<string, unknown> = {}
) =>
  BUILTIN_VERBS["document.generate"]!(
    { entityId },
    { userId: user, workspaceId: null, ...extra }
  ) as Promise<Out>;

describe("document.generate through the real access floor", () => {
  it("renders a draft estimate into its body through the patch door, as the agent", async () => {
    const id = await estimate();
    const out = await generate(A, id, { agentUserId: AGENT });

    expect(out.status).toBe("rendered");
    expect(out.write?.status).toBe("proposed");
    expect(h.writes).toHaveLength(1);
    const write = h.writes[0]!;
    expect(write.documentId).toBe(out.documentId);
    expect(write.agentUserId).toBe(AGENT);
    expect(write.baseRevision).toBe(7);
    const ops = write.ops as Array<{ op: string; content: string }>;
    expect(ops).toHaveLength(1);
    expect(ops[0]!.op).toBe("replace_all");
    const md = ops[0]!.content;
    expect(md).toContain("# Estimate E-2026-014 (v2)");
    expect(md).toContain("Client: Acme");
    expect(md).toContain("Deal: New website");
    expect(md).toContain("Issued: 2026-12-03");
    // 2 x 1500.00 + 1 x 6000.00 = 9000.00, + 20 % VAT = 10800.00
    expect(md).toContain("3000.00");
    expect(md).toContain("Total: 10800.00");
    // The optional `notes` has no value: a miss, returned.
    expect(out.misses).toContainEqual(
      expect.objectContaining({ kind: "optional-empty", path: "notes" })
    );
  });

  it("a person's run writes as the verb's machine author, not as an agent", async () => {
    const id = await estimate();
    await generate(A, id);
    expect(h.writes[0]!.agentUserId).toBeNull();
    expect(h.writes[0]!.systemAuthor).toBe("verb:document.generate");
  });

  it("an issued date stored as a UTC-midnight instant is that day", async () => {
    const id = await estimate({
      properties: { "issued-date": "2026-12-03T00:00:00.000Z" },
    });
    await generate(A, id);
    expect(
      (h.writes[0]!.ops as Array<{ content: string }>)[0]!.content
    ).toContain("Issued: 2026-12-03");
  });

  // Negative control: the draft-only refusal.
  it("refuses an estimate that is not a draft, and writes nothing", async () => {
    for (const status of ["sent", "accepted", null]) {
      const id = await estimate({ status });
      await expect(generate(A, id)).rejects.toMatchObject({
        name: "VerbRefusal",
        code: "estimate_not_draft",
        errorClass: "conflict",
      });
    }
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the caller's floor on the estimate.
  it("another user cannot generate a private estimate by id", async () => {
    const id = await estimate();
    await expect(generate(B, id)).rejects.toMatchObject({
      name: "VerbRefusal",
      code: "estimate_not_found",
    });
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the caller's floor on the template read.
  it("a template the caller cannot read is refused", async () => {
    const bClient = await insertClient(B, "B Co");
    // B's own estimate, pinning A's private template.
    const pinsForeign = await estimate({
      user: B,
      properties: {
        "estimate-template": A_TEMPLATE,
        "estimate-client": bClient,
        "estimate-deal": null,
      },
    });
    await expect(generate(B, pinsForeign)).rejects.toMatchObject({
      code: "template_not_found",
    });
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the caller's floor on the references read. A deal is
  // a kind (no role facet whose own visibility would hide it), so the floor
  // is the only thing between B and A's private deal.
  it("a referenced record the caller cannot read is refused", async () => {
    const bClient = await insertClient(B, "B Co");
    const bTemplate = await insertTemplate(B, TEMPLATE, SCHEMA);
    const namesForeign = await estimate({
      user: B,
      properties: {
        "estimate-template": bTemplate,
        "estimate-client": bClient,
        "estimate-deal": A_DEAL,
      },
    });
    await expect(generate(B, namesForeign)).rejects.toMatchObject({
      code: "reference_unreadable",
    });
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the references' kinds.
  it("a reference to a readable record of another kind is refused", async () => {
    const plain = await insertEntity({
      user: A,
      type: "company",
      title: "Not a client",
    });
    const cases: Array<Record<string, unknown>> = [
      // A deal named as the client; a client named as the deal.
      { "estimate-client": A_DEAL, "estimate-deal": null },
      { "estimate-client": null, "estimate-deal": A_CLIENT },
      // A company that wears no client role.
      { "estimate-client": plain, "estimate-deal": null },
    ];
    for (const properties of cases) {
      const id = await estimate({ properties });
      await expect(generate(A, id)).rejects.toMatchObject({
        code: "reference_unreadable",
      });
    }
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the failed-render path writes nothing.
  it("a render the template refuses is returned with its reasons, and writes nothing", async () => {
    const missing = await estimate({ properties: { "estimate-number": null } });
    const out = await generate(A, missing);
    expect(out).toEqual({
      status: "not_rendered",
      missing: ["number"],
      invalid: [],
      problems: [],
    });

    const wrongShape = await estimate({
      properties: {
        "estimate-lines": [
          { label: "Design", quantity: 1, unit_price: "1500" },
        ],
      },
    });
    const out2 = await generate(A, wrongShape);
    expect(out2.status).toBe("not_rendered");
    expect(out2.invalid).toContainEqual({
      path: "lines[0].unit_price",
      expected: "money",
    });
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the missing-template refusal.
  it("an estimate with no pinned template is refused, never an empty document", async () => {
    const none = await estimate({ properties: { "estimate-template": null } });
    await expect(generate(A, none)).rejects.toMatchObject({
      code: "template_not_pinned",
    });
    const gone = await estimate({
      properties: { "estimate-template": randomUUID() },
    });
    await expect(generate(A, gone)).rejects.toMatchObject({
      code: "template_not_found",
    });
    expect(h.writes).toHaveLength(0);
  });

  it("an empty template, a broken schema or another currency is refused", async () => {
    const empty = await insertTemplate(A, "  \n", SCHEMA);
    const broken = await insertTemplate(A, TEMPLATE, "{not json");
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ "estimate-template": empty }, "template_empty"],
      [{ "estimate-template": broken }, "template_config_invalid"],
      [{ "estimate-currency": "USD" }, "currency_mismatch"],
    ];
    for (const [properties, code] of cases) {
      const id = await estimate({ properties });
      await expect(generate(A, id)).rejects.toMatchObject({ code });
    }
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the currency comparison reads only a code stated as text.
  it("a malformed template currency is the core's bad-currency, not a crash", async () => {
    for (const currency of ["EUR", {}]) {
      const t = await insertTemplate(A, TEMPLATE, { ...SCHEMA, currency });
      const id = await estimate({ properties: { "estimate-template": t } });
      const out = await generate(A, id);
      expect(out.status).toBe("not_rendered");
      expect(out.problems).toContainEqual(
        expect.objectContaining({ code: "bad-currency" })
      );
    }
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the patch door's FORBIDDEN is a named refusal.
  it("a body the door will not let it replace is a named refusal", async () => {
    h.patchError = Object.assign(
      new Error(
        'This edit changes or removes section "terms", which belongs to a person.'
      ),
      { code: "FORBIDDEN" }
    );
    const id = await estimate();
    await expect(generate(A, id, { agentUserId: AGENT })).rejects.toMatchObject(
      {
        name: "VerbRefusal",
        code: "body_write_refused",
        errorClass: "permission",
        message: expect.stringContaining('section "terms"'),
      }
    );
  });

  it("an estimate with no body document is refused", async () => {
    const id = await estimate({ documentId: null });
    await expect(generate(A, id)).rejects.toMatchObject({
      code: "estimate_no_body",
    });
    expect(h.writes).toHaveLength(0);
  });
});

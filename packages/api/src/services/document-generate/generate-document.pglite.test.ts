/**
 * `document.generate` on PGlite: the REAL builtin verb handler over the REAL
 * access floor (no mocked `scopedDb`, the `snippet.render` pattern). Only the
 * byte store and the write door are stubbed: the template's bytes come from a
 * map, and `applyDocumentPatch` (the governed patch door, held to its own
 * tests) records what it was asked to write, or throws a FORBIDDEN.
 *
 * The verb is domain-blind; the fixtures are an estimate (the first kind
 * that pins a template), and every estimate word lives in the template's
 * `template-config` bindings and the record's data, as on a real pod.
 *
 * Negative controls (devbox, riding the positive job at the PR's head; refs
 * and runs listed in the PR): each protection removed on its own branch, each
 * red on the test that names it: the open-category freeze; the caller's floor
 * on the record read; the floor on the read of the records it names (the
 * template and the references); the references' kinds; the failed-render path
 * writing nothing; the no-template refusal; the guarded currency comparison;
 * the patch door's FORBIDDEN as a named refusal.
 *
 * Not covered here: the floor of a SPACE (every fixture is pod-personal); the
 * kind-check read's own floor (behind the named-records read, which refuses
 * an unreadable reference first: defense in depth, not separately testable);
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

/** The template's config, as a real estimate template would carry it. */
const CONFIG = {
  currency: { code: "EUR", minorDigits: 2 },
  fields: [
    { name: "number", type: "string", required: true },
    { name: "version", type: "number" },
    { name: "currency", type: "string" },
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
  bindings: {
    number: { from: "property", property: "estimate-number" },
    version: { from: "property", property: "estimate-version" },
    currency: { from: "property", property: "estimate-currency" },
    "client.name": {
      from: "reference",
      property: "estimate-client",
      kind: "client",
    },
    // No kind on purpose: the read's floor is then the only protection of
    // this reference (the floor test below).
    "deal.name": { from: "reference", property: "estimate-deal" },
    issued_on: { from: "property", property: "issued-date" },
    vat_bp: { from: "property", property: "estimate-vat-bp" },
    lines: { from: "property", property: "estimate-lines" },
  },
};

async function insertEntity(opts: {
  id?: string;
  user: string;
  type: string;
  title: string;
  status?: string | null;
  statusCategory?: string | null;
  documentId?: string | null;
  properties?: Record<string, unknown>;
}): Promise<string> {
  const id = opts.id ?? randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, status, status_category, document_id, properties, created_at, updated_at)
     values ($1, $2, null, $3, $4, $5, $6, $7, $8::jsonb, now(), now())`,
    [
      id,
      opts.user,
      opts.type,
      opts.title,
      opts.status ?? null,
      opts.statusCategory ?? null,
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

/** A company wearing the `client` role. */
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

const CATEGORY: Record<string, string> = {
  draft: "open",
  sent: "active",
  accepted: "done",
  declined: "lost",
};

/** An estimate of user A, in `draft` (category open), every field set. */
async function estimate(
  overrides: {
    user?: string;
    status?: string | null;
    documentId?: string | null;
    properties?: Record<string, unknown>;
  } = {}
) {
  const user = overrides.user ?? A;
  const status = overrides.status === undefined ? "draft" : overrides.status;
  return insertEntity({
    user,
    type: "estimate",
    title: "Website estimate",
    status,
    statusCategory: status ? (CATEGORY[status] ?? null) : null,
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
  A_TEMPLATE = await insertTemplate(A, TEMPLATE, CONFIG);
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

const content = () =>
  (h.writes[0]!.ops as Array<{ content: string }>)[0]!.content;

describe("document.generate through the real access floor", () => {
  it("renders an open record into its body through the patch door, as the agent", async () => {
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
    // The optional `notes` has no binding: a miss, returned.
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

  it("a date stored as a UTC-midnight instant is that day", async () => {
    const id = await estimate({
      properties: { "issued-date": "2026-12-03T00:00:00.000Z" },
    });
    await generate(A, id);
    expect(content()).toContain("Issued: 2026-12-03");
  });

  // Negative control: the open-category freeze.
  it("refuses a record whose status is not in the open category, and writes nothing", async () => {
    for (const status of ["sent", "accepted", null]) {
      const id = await estimate({ status });
      await expect(generate(A, id)).rejects.toMatchObject({
        name: "VerbRefusal",
        code: "not_open",
        errorClass: "conflict",
      });
    }
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the caller's floor on the record.
  it("another user cannot generate a private record by id", async () => {
    const id = await estimate();
    await expect(generate(B, id)).rejects.toMatchObject({
      name: "VerbRefusal",
      code: "record_not_found",
    });
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the floor on the read of the records it names.
  it("a template the caller cannot read is no template", async () => {
    const bClient = await insertClient(B, "B Co");
    const pinsForeign = await estimate({
      user: B,
      properties: {
        "estimate-template": A_TEMPLATE,
        "estimate-client": bClient,
        "estimate-deal": null,
      },
    });
    await expect(generate(B, pinsForeign)).rejects.toMatchObject({
      code: "template_not_pinned",
    });
    expect(h.writes).toHaveLength(0);
  });

  // Negative control: the same read's floor, for a reference bound without a
  // kind (nothing else stands between B and A's private deal).
  it("a referenced record the caller cannot read is refused", async () => {
    const bClient = await insertClient(B, "B Co");
    const bTemplate = await insertTemplate(B, TEMPLATE, CONFIG);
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

  // Negative control: the kind a binding names.
  it("a reference to a readable record of another kind is refused", async () => {
    const plain = await insertEntity({
      user: A,
      type: "company",
      title: "Not a client",
    });
    // A deal named as the client; a company that wears no client role.
    for (const client of [A_DEAL, plain]) {
      const id = await estimate({ properties: { "estimate-client": client } });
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

  // Negative control: the no-template refusal.
  it("a record that names no template is refused, never an empty document", async () => {
    const none = await estimate({ properties: { "estimate-template": null } });
    await expect(generate(A, none)).rejects.toMatchObject({
      code: "template_not_pinned",
    });
    const gone = await estimate({
      properties: { "estimate-template": randomUUID() },
    });
    await expect(generate(A, gone)).rejects.toMatchObject({
      code: "template_not_pinned",
    });
    expect(h.writes).toHaveLength(0);
  });

  it("a template shared with a person who reads releases only: refused until released, then its release fills the document", async () => {
    const project = randomUUID();
    const guest = randomUUID();
    await q(`insert into users (id, email, name) values ($1, 'g@x', 'Gil')`, [
      guest,
    ]);
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, 'guest')`,
      [randomUUID(), project, guest]
    );
    // A seat in a space of their own: the record they generate is theirs.
    const own = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Own', $2, '{}')`,
      [own, guest]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), own, guest]
    );
    const template = await insertTemplate(A, "NEWER DRAFT", CONFIG);
    await q(
      `insert into relations (id, user_id, source_entity_id, target_entity_id, type, state)
       values ($1, $2, $3, $4, 'visible_to', 'active')`,
      [randomUUID(), A, template, project]
    );
    const id = await estimate({
      user: guest,
      properties: {
        "estimate-template": template,
        "estimate-client": await insertClient(guest, "Acme"),
        "estimate-deal": await insertEntity({
          user: guest,
          type: "deal",
          title: "New website",
        }),
      },
    });
    await expect(generate(guest, id)).rejects.toMatchObject({
      code: "template_not_released",
      message: expect.stringContaining("no released version yet"),
    });
    expect(h.writes).toHaveLength(0);

    const { rows } = await q<{ document_id: string }>(
      `select document_id from entities where id = $1`,
      [template]
    );
    const release = randomUUID();
    await q(
      `insert into document_versions (id, document_id, version, content, mime_type, kind, release_number, released_by, released_at, created_at)
       values ($1, $2, 1, $3, 'text/markdown', 'release', 1, $4, now(), now())`,
      [release, rows[0]!.document_id, TEMPLATE, A]
    );
    await q(`update documents set released_version_id = $2 where id = $1`, [
      rows[0]!.document_id,
      release,
    ]);
    expect((await generate(guest, id)).status).toBe("rendered");
    expect(content()).toContain("Acme");
    expect(content()).not.toContain("NEWER DRAFT");
  });

  it("a record that names two templates is refused", async () => {
    const second = await insertTemplate(A, TEMPLATE, CONFIG);
    const id = await estimate({ properties: { "other-template": second } });
    await expect(generate(A, id)).rejects.toMatchObject({
      code: "template_ambiguous",
    });
    expect(h.writes).toHaveLength(0);
  });

  it("an empty template, a broken config or another currency is refused", async () => {
    const empty = await insertTemplate(A, "  \n", CONFIG);
    const notJson = await insertTemplate(A, TEMPLATE, "{not json");
    const undeclared = await insertTemplate(A, TEMPLATE, {
      ...CONFIG,
      bindings: { ...CONFIG.bindings, nope: { from: "title" } },
    });
    const badFrom = await insertTemplate(A, TEMPLATE, {
      ...CONFIG,
      bindings: { ...CONFIG.bindings, notes: { from: "code" } },
    });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ "estimate-template": empty }, "template_empty"],
      [{ "estimate-template": notJson }, "template_config_invalid"],
      [{ "estimate-template": undeclared }, "template_config_invalid"],
      [{ "estimate-template": badFrom }, "template_config_invalid"],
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
      const t = await insertTemplate(A, TEMPLATE, { ...CONFIG, currency });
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

  it("a record with no body document is refused", async () => {
    const id = await estimate({ documentId: null });
    await expect(generate(A, id)).rejects.toMatchObject({ code: "no_body" });
    expect(h.writes).toHaveLength(0);
  });
});

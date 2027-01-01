/**
 * Share › Public copy, end to end on PGlite: what the Share popover reads
 * (`shares.publicCopy`), the acts it makes (`shares.getPolicy` →
 * `setPolicy`, `publish`, `revokePublication`) and what a stranger then reads
 * (`GET /public/shares/:token`, the one read pod admin's `/d/<token>` page
 * makes). Driven through the REAL `shares` router, the REAL publish core, the
 * REAL 0276/0336 constraints and the REAL public route; nothing between the
 * popover's press and the served bytes is hand-built.
 *
 * Each row rules something out:
 *   - availability tells the POLICY's refusal apart from every other refusal
 *     (`policy_denies` for the owner and an editor of the space, `refused`
 *     for a stranger), and only the owner, signed in, may allow public
 *     copies: an editor and the owner's own AGENT read `canAllowInSpace:
 *     false` (a rule keyed on "is the owner" alone passes the agent row);
 *   - the popover's policy edit (document cell opened, `title` added, every
 *     other cell sent back as read) is accepted by `setPolicy` and turns the
 *     answer to `allowed`;
 *   - publishing a DOCUMENT hands back the page link on pod admin's `/d/`
 *     (no showcase site set), and the status then reads live with its day;
 *     the status never carries the token, its hash or the share's id;
 *   - the stranger's read serves the document's READABLE form (an embed's
 *     author fallback, never the directive) with no internal id anywhere;
 *   - a policy tightened later keeps the live copy live (`policy_denies`
 *     with the publication still live: "it stays readable, can't be updated");
 *   - revoked, expired and never-minted tokens answer the SAME 404, byte for
 *     byte, and a revoked copy is no longer the record's publication;
 *   - `refused` says why (missing, no owning entity, pod-wide, not allowed),
 *     and a key the share doors refuse reads `refused` as its publish is
 *     refused (the status runs publish's attribution floor);
 *   - a body pod admin's page does not draw (a file) gets no console link,
 *     and the listing's `publicPage` follows the body;
 *   - a body too long to parse is served as written, its ids still redacted.
 *
 * What this cannot see: the console's rendering (pod admin's own tests), the
 * production gate's proposal insert, object-storage checkpoints.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
  };
});
// A person is granted (the production gate's non-agent path).
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
  previewPermissionDecision: vi.fn(),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { OpenAPIHono } from "@hono/zod-openapi";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { sharesRouter } from "../../../routers/shares.js";
import { registerPublicSharesRoutes } from "../../../routers/hub-protocol/rest/public-shares.js";

const A = randomUUID(); // owner of W, human
const E = randomUUID(); // an editor of W, human
const R = randomUUID(); // a stranger to W
const AG = randomUUID(); // A's agent
const W = randomUUID();
const ENT = randomUUID(); // the record whose body is D
const D = randomUUID(); // the document shared from its Share button
const V = randomUUID(); // D's checkpoint
const MENTIONED = randomUUID(); // a record the body embeds
const ENT_PDF = randomUUID(); // a record whose body is a file
const D_PDF = randomUUID();
const ORPHAN = randomUUID(); // a text document no entity owns
const POD_WIDE = randomUUID(); // a record in no space
const ENT_BIG = randomUUID(); // a record whose body is too long to parse
const D_BIG = randomUUID();
const BIG_BODY = [
  `:::synap-entity{id="${MENTIONED}"}`,
  "The figures we agreed on.",
  ":::",
  "",
  "x".repeat(1_000_001),
].join("\n");

const BODY = [
  "# Offer",
  "",
  "Hello Ana.",
  "",
  `:::synap-entity{id="${MENTIONED}"}`,
  "The figures we agreed on.",
  ":::",
  "",
  `See also ${MENTIONED}.`,
  "",
].join("\n");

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
      !c.primary && c.hasDefault
        ? type.startsWith("timestamp")
          ? " default now()"
          : type === "uuid"
            ? " default gen_random_uuid()"
            : ""
        : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const person = (userId: string) =>
  sharesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
  } as never);
const ownersAgent = sharesRouter.createCaller({
  authenticated: true,
  userId: A,
  agentUserId: AG,
  keyType: "agent",
  workspaceId: null,
} as never);

const DOC = { resourceType: "document" as const, resourceId: D };

const publicApp = new OpenAPIHono();
registerPublicSharesRoutes(publicApp as never);
/** The stranger's read, as raw bytes (a miss must be byte-identical). */
async function readPublic(token: string) {
  const res = await publicApp.request(
    `/public/shares/${encodeURIComponent(token)}`
  );
  return { status: res.status, text: await res.text() };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const ENV = ["PUBLIC_URL", "SYNAP_SHARE_PAGE_URL", "POD_ADMIN_URL"] as const;
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

beforeAll(async () => {
  for (const k of ENV) delete process.env[k];
  process.env.PUBLIC_URL = "https://alice.pod.synap.live";
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(ddlFor(t));
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const m of [
    "0276_exposure_substrate.sql",
    "0336_site_collections.sql",
  ]) {
    await h.client!.exec(
      readFileSync(
        path.resolve(here, `../../../../../database/migrations/${m}`),
        "utf8"
      )
    );
  }
  for (const u of [A, E, R]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@example.test`,
    ]);
  }
  await q(
    `insert into users (id, email, user_type, agent_metadata) values ($1,$2,'agent','{}'::jsonb)`,
    [AG, `${AG}@agents.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       ($1,$2,$3,'owner'),($4,$2,$5,'editor'),($6,$2,$7,'editor')`,
    [randomUUID(), W, A, randomUUID(), E, randomUUID(), AG]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'owner')`,
    [randomUUID(), A]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, mime_type, current_version, content_revision) values ($1,$2,$3,'Offer','markdown','text/markdown',1,1)`,
    [D, A, W]
  );
  await q(
    `insert into document_versions (id, document_id, version, content, author, author_id) values ($1,$2,1,$3,'human',$4)`,
    [V, D, BODY, A]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title, document_id, properties) values ($1,$2,$3,'Offer for Ana',$4,'{}'::jsonb)`,
    [ENT, A, W, D]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title, properties) values ($1,$2,$3,'Private figures','{}'::jsonb)`,
    [MENTIONED, A, W]
  );
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, mime_type, current_version, content_revision) values
       ($1,$4,$5,'Scan','pdf','application/pdf',1,1),
       ($2,$4,$5,'Loose note','markdown','text/markdown',1,1),
       ($3,$4,$5,'Long notes','markdown','text/markdown',1,1)`,
    [D_PDF, ORPHAN, D_BIG, A, W]
  );
  await q(
    `insert into document_versions (id, document_id, version, content, author, author_id) values ($1,$2,1,$3,'human',$4)`,
    [randomUUID(), D_BIG, BIG_BODY, A]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title, document_id, properties) values
       ($1,$3,$4,'Scan',$2,'{}'::jsonb),
       ($5,$3,$4,'Long notes',$6,'{}'::jsonb),
       ($7,$3,null,'Pod-wide note',null,'{}'::jsonb)`,
    [ENT_PDF, D_PDF, A, W, ENT_BIG, D_BIG, POD_WIDE]
  );
}, 120_000);

afterAll(() => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

/** The popover's policy edit (`allowPublicDocumentCopies` in pod admin). */
async function allowDocumentCopiesAs(userId: string) {
  const policy = await person(userId).getPolicy({ workspaceId: W });
  const cell = policy.document.public;
  return person(userId).setPolicy({
    workspaceId: W,
    policy: {
      version: 1,
      kinds: {
        ...policy,
        document: {
          ...policy.document,
          public: {
            ...cell,
            read: "direct",
            fields: cell.fields.includes("title")
              ? cell.fields
              : ["title", ...cell.fields],
          },
        },
      },
    },
  });
}

let token = "";

describe("Share › Public copy, from the popover to the stranger's page", () => {
  it("the default policy: the owner and an editor read `policy_denies`; only the owner, signed in, may allow", async () => {
    const owner = await person(A).publicCopy(DOC);
    expect(owner).toEqual({
      availability: "policy_denies",
      refusal: null,
      workspaceId: W,
      canAllowInSpace: true,
      canTurnOffInSpace: false,
      askWho: null,
      publicPagesOn: true,
      publication: null,
    });
    expect(await person(E).publicCopy(DOC)).toMatchObject({
      availability: "policy_denies",
      canAllowInSpace: false,
    });
    // The owner's own agent stands for the owner, but the policy is a
    // signed-in person's door: it may not allow.
    expect(await ownersAgent.publicCopy(DOC)).toMatchObject({
      availability: "policy_denies",
      canAllowInSpace: false,
    });
  });

  it("a stranger to the space is refused, and learns nothing about a copy", async () => {
    expect(await person(R).publicCopy(DOC)).toEqual({
      availability: "refused",
      refusal: "not_allowed",
      workspaceId: null,
      canAllowInSpace: false,
      canTurnOffInSpace: false,
      askWho: null,
      publicPagesOn: null,
      publication: null,
    });
  });

  it("the owner allows public copies (the popover's edit): the answer turns to `allowed`", async () => {
    const stored = await allowDocumentCopiesAs(A);
    expect(stored.document.public).toMatchObject({
      read: "direct",
      fields: ["title"],
    });
    // Every other cell came back as it was read (the default).
    expect(stored.entity.public.read).toBe("denied");
    expect(stored.document.link.read).toBe("direct");
    expect(await person(A).publicCopy(DOC)).toMatchObject({
      availability: "allowed",
      canAllowInSpace: false,
      publication: null,
    });
  });

  it("publish: the link is pod admin's /d/<token>, and the status reads live with its day, never a secret", async () => {
    const out = await person(A).publish(DOC);
    if (out.status === "proposed") throw new Error("unreachable");
    expect(out.status).toBe("published");
    token = out.token!;
    expect(token).toEqual(expect.any(String));
    expect(out.pageUrl).toBe(
      `https://admin.alice.pod.synap.live/d/${encodeURIComponent(token)}`
    );
    const status = await person(A).publicCopy(DOC);
    expect(status).toMatchObject({
      availability: "allowed",
      publication: { live: true, hasToken: true },
    });
    expect(status.publication!.publishedAt).toBeInstanceOf(Date);
    const [row] = (
      await q<{ id: string; token_hash: string }>(
        `select id, token_hash from resource_shares where resource_id=$1 and audience='public'`,
        [ENT]
      )
    ).rows;
    const wire = JSON.stringify(status);
    expect(wire).not.toContain(token);
    expect(wire).not.toContain(row!.token_hash);
    expect(wire).not.toContain(row!.id);
  });

  it("the stranger's read: the readable text (an embed's fallback, never its directive), with no internal id", async () => {
    const read = await readPublic(token);
    expect(read.status).toBe(200);
    const body = JSON.parse(read.text);
    expect(body.title).toBe("Offer for Ana");
    expect(body.body.format).toBe("markdown");
    expect(body.body.content).toContain("The figures we agreed on.");
    expect(body.body.content).not.toContain(":::synap");
    expect(body.body.content).toContain("Hello Ana.");
    for (const id of [ENT, D, W, A, V, MENTIONED]) {
      expect(read.text).not.toContain(id);
    }
    expect(read.text).not.toMatch(UUID);
  });

  it("a policy tightened later keeps the live copy live, and says it can't be updated", async () => {
    const policy = await person(A).getPolicy({ workspaceId: W });
    await person(A).setPolicy({
      workspaceId: W,
      policy: {
        version: 1,
        kinds: {
          ...policy,
          document: {
            ...policy.document,
            public: { ...policy.document.public, read: "denied" },
          },
        },
      },
    });
    expect(await person(A).publicCopy(DOC)).toMatchObject({
      availability: "policy_denies",
      canAllowInSpace: true,
      publication: { live: true },
    });
    expect((await readPublic(token)).status).toBe(200);
    await allowDocumentCopiesAs(A);
  });

  it("revoked, expired and never-minted tokens answer the SAME 404, byte for byte", async () => {
    const never = await readPublic("tok-never-minted-" + "z".repeat(30));
    expect(never.status).toBe(404);

    await person(A).revokePublication(DOC);
    expect(await readPublic(token)).toEqual(never);
    // A revoked copy is no longer the record's publication.
    expect((await person(A).publicCopy(DOC)).publication).toBeNull();

    // Publish again (a NEW link), then let it expire.
    const again = await person(A).publish(DOC);
    if (again.status === "proposed") throw new Error("unreachable");
    expect(again.token).not.toBe(token);
    expect((await readPublic(again.token!)).status).toBe(200);
    await q(
      `update resource_shares set expires_at = now() - interval '1 minute' where resource_id=$1 and revoked_at is null and audience='public'`,
      [ENT]
    );
    expect(await readPublic(again.token!)).toEqual(never);
    expect((await person(A).publicCopy(DOC)).publication).toMatchObject({
      live: false,
    });
  });

  it("`refused` says why: a missing record, a document no entity owns, a pod-wide record", async () => {
    const ask = (resourceType: "entity" | "document", resourceId: string) =>
      person(A).publicCopy({ resourceType, resourceId });
    expect(await ask("entity", randomUUID())).toMatchObject({
      availability: "refused",
      refusal: "not_found",
      publication: null,
    });
    expect((await ask("document", ORPHAN)).refusal).toBe("no_owner");
    expect((await ask("entity", POD_WIDE)).refusal).toBe("pod_wide");
    expect((await ask("document", D)).refusal).toBeNull();
  });

  it("a key the share doors refuse reads `refused`, as its publish is refused (one floor)", async () => {
    const bareKey = sharesRouter.createCaller({
      authenticated: true,
      userId: A,
      keyType: "user_pat",
      workspaceId: null,
    } as never);
    expect(await bareKey.publicCopy(DOC)).toMatchObject({
      availability: "refused",
      refusal: "not_allowed",
      publication: null,
    });
    await expect(bareKey.publish(DOC)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("a body the console's page does not draw (a file) gets no console link; a text body does; the listing says the same", async () => {
    const pdf = await person(A).publish({
      resourceType: "document",
      resourceId: D_PDF,
    });
    if (pdf.status === "proposed") throw new Error("unreachable");
    expect(pdf.token).toEqual(expect.any(String));
    expect(pdf).not.toHaveProperty("pageUrl");
    expect(
      (
        await person(A).listShares({
          resourceType: "entity",
          resourceId: ENT_PDF,
        })
      ).publicPage
    ).toBe(false);
    expect(
      (await person(A).listShares({ resourceType: "entity", resourceId: ENT }))
        .publicPage
    ).toBe(true);
  });

  it("a body too long to read as markdown is served as written (its embed directive raw), every id still redacted", async () => {
    const big = await person(A).publish({
      resourceType: "document",
      resourceId: D_BIG,
    });
    if (big.status === "proposed") throw new Error("unreachable");
    const read = await readPublic(big.token!);
    expect(read.status).toBe(200);
    const body = JSON.parse(read.text);
    expect(body.body.format).toBe("markdown");
    expect(body.body.content.length).toBeGreaterThan(1_000_000);
    expect(body.body.content).toContain(":::synap-entity");
    expect(read.text).not.toContain(MENTIONED);
    expect(read.text).not.toMatch(UUID);
  });
});

// Run beside the rules taken out; not kept.

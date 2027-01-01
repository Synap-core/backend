/**
 * WHOEVER PUBLISHES A LINK CAN OPEN THE TEXT IT SHOWS.
 *
 * Publishing an item, its approval, updating, copying the link again and the
 * status ask the document's own read floor. Stopping a link asks only to write
 * the item, so it can always be taken down. The item's stored file follows the
 * same floor for a written text; an uploaded file is the item itself.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  asked: [] as Record<string, unknown>[],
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
    eventRepository: new Proxy(
      {},
      { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
    ),
  };
});
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async (asked: Record<string, unknown>) => {
    if (!asked.agentUserId) return { granted: true };
    h.asked.push(asked.data as Record<string, unknown>);
    return { proposalId: "p1" };
  }),
  previewPermissionDecision: vi.fn(),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../../routers/proposals/execution-registry.js";
import { sharesRouter } from "../../../routers/shares.js";
import { SESSION_DOCUMENT_LABEL } from "../../session-document/label.js";
import { loadSignableFileEntity } from "../../../utils/stored-file-access.js";
import { readPublishedShare } from "../public-read.js";

const A = randomUUID(); // owns the spaces and writes the documents
const ED = randomUUID(); // an editor of W
const AG = randomUUID(); // ED's agent
const W = randomUUID(); // public links are on
const ELSEWHERE = randomUUID(); // a space of A's alone

const caller = (userId: string, over: Record<string, unknown> = {}) =>
  sharesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
    ...over,
  } as never);
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);
const ref = (resourceId: string) => ({
  resourceType: "document" as const,
  resourceId,
});
const itemRef = (resourceId: string) => ({
  resourceType: "entity" as const,
  resourceId,
});

const ENV = [
  "PUBLIC_URL",
  "SYNAP_SHARE_PAGE_URL",
  "POD_ADMIN_URL",
  "SYNAP_FIELD_KEYS",
  "SYNAP_SERVICE_ENCRYPTION_KEY",
] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const addVersion = (id: string, n: number, text: string) =>
  q(
    `insert into document_versions (id, document_id, version, content, mime_type, author, author_id) values ($1,$2,$3,$4,'text/markdown','human',$5)`,
    [randomUUID(), id, n, text, A]
  );

/** A document of A's. */
async function text(space = W): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, mime_type, current_version, content_revision, metadata)
     values ($1,$2,$3,'Offer','markdown','text/markdown',1,1,'{}'::jsonb)`,
    [id, A, space]
  );
  await addVersion(id, 1, "The first text.");
  return id;
}

/** An item of W, A's, whose text the document is. */
async function itemWith(documentId: string | null) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, title, document_id, properties) values ($1,$2,$3,'The item',$4,'{}'::jsonb)`,
    [id, A, W, documentId]
  );
  return id;
}

/** The document becomes the report of a session of A's. */
async function makeReport(documentId: string) {
  const sessionId = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal) values ($1,$2,$3,'g')`,
    [sessionId, A, W]
  );
  await q(
    `insert into artifacts (id, session_id, user_id, kind, ref_id, props) values ($1,$2,$3,'document',$4,$5::jsonb)`,
    [
      randomUUID(),
      sessionId,
      A,
      documentId,
      JSON.stringify({ expectedLabel: SESSION_DOCUMENT_LABEL }),
    ]
  );
}

async function setPublicCell(
  space: string,
  read: "direct" | "denied",
  fields: string[],
  kind: "document" | "entity" = "document"
) {
  const policy = await caller(A).getPolicy({ workspaceId: space });
  await caller(A).setPolicy({
    workspaceId: space,
    policy: {
      version: 1,
      kinds: {
        ...policy,
        [kind]: {
          ...policy[kind],
          public: { ...policy[kind].public, read, fields },
        },
      },
    },
  });
}

async function publishAs(userId: string, documentId: string) {
  const out = await caller(userId).publish(ref(documentId));
  if (out.status === "proposed") throw new Error("a person publishes directly");
  return out;
}
/** What the link shows a stranger, or null. */
async function shown(token: string) {
  const read = await readPublishedShare(token);
  return read && "view" in read ? read.view : null;
}
const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "done",
    (err: { code?: string }) => err.code
  );
const publicRows = () =>
  q<{ id: string; revoked_at: Date | null }>(
    `select id, revoked_at from resource_shares where audience = 'public'`
  );
const agent = () => caller(ED, { agentUserId: AG, keyType: "agent" });
const ask = async (id: string) => {
  expect((await agent().publish(ref(id))).status).toBe("proposed");
  expect(await publicRows()).toEqual([]);
  return h.asked.at(-1)!;
};
const approve = async (payload: unknown) => {
  const proposalId = randomUUID();
  return proposalExecRegistry.resolve("share/create", "create")!.execute({
    proposal: {
      id: proposalId,
      targetType: "share",
      proposalType: "create",
      data: { data: payload },
      subjectUserId: ED,
      agentUserId: AG,
      workspaceId: W,
    },
    userId: ED,
    input: { proposalId },
    deps: { emitProposalReviewed: vi.fn(), reportProposalOutcome: vi.fn() },
  } as never);
};

beforeAll(async () => {
  for (const k of ENV) delete process.env[k];
  process.env.PUBLIC_URL = "https://alice.pod.synap.live";
  process.env.SYNAP_FIELD_KEYS = `t1:${randomBytes(32).toString("base64")}`;
  await h.client!.exec(pgliteAllTablesDdl());
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const m of [
    "0276_exposure_substrate.sql",
    "0336_site_collections.sql",
    "0588_person_page_shares.sql",
    "0613_share_link_kept.sql",
  ]) {
    await h.client!.exec(
      readFileSync(
        path.resolve(here, `../../../../../database/migrations/${m}`),
        "utf8"
      )
    );
  }
  for (const u of [A, ED])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@example.test`,
    ]);
  await q(
    `insert into users (id, email, user_type, agent_metadata) values ($1,$2,'agent','{}'::jsonb)`,
    [AG, `${AG}@agents.test`]
  );
  for (const space of [W]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
      [space, A]
    );
    for (const [user, role] of [
      [A, "owner"],
      [ED, "editor"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), space, user, role]
      );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [ELSEWHERE, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), ELSEWHERE, A]
  );
  await setPublicCell(W, "direct", ["title", "price"]);
  await setPublicCell(W, "direct", ["title"], "entity");
}, 120_000);

beforeEach(async () => {
  await q(`delete from resource_shares`);
  h.asked.length = 0;
});

afterAll(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

/** Texts an item of W holds, that A can open and ED can't. */
const OF_A = Object.entries({
  "a text of a space of A's alone": () => text(ELSEWHERE),
  "the report of a session of A's": async () => {
    const id = await text();
    await makeReport(id);
    return id;
  },
});

describe("whoever publishes a link can open the text it shows", () => {
  it.each(OF_A)(
    "%s: published by who can open it, from the item or its text",
    async (_, make) => {
      const id = await make();
      const item = await itemWith(id);
      for (const from of [ref(id), itemRef(item)]) {
        expect(await caller(ED).publicCopy(from)).toMatchObject({
          availability: "refused",
          refusal: "not_allowed",
          publication: null,
        });
        expect(await codeOf(caller(ED).publish(from))).toBe("FORBIDDEN");
      }
      expect(await publicRows()).toEqual([]);
    }
  );

  it.each(OF_A)(
    "%s: updated and copied by who can open it, stopped by who may write the item",
    async (_, make) => {
      const id = await make();
      const item = await itemWith(id);
      const { token, pageUrl } = await publishAs(A, id);
      expect((await caller(A).publicLink(ref(id))).link).toBe(pageUrl);
      await addVersion(id, 2, "Written since.");
      for (const from of [ref(id), itemRef(item)]) {
        expect(await codeOf(caller(ED).publicLink(from))).toBe("FORBIDDEN");
        expect(await codeOf(caller(ED).publish(from))).toBe("FORBIDDEN");
      }
      expect((await shown(token!))?.body?.content).toContain("The first text.");
      expect((await caller(ED).revokePublication(itemRef(item))).status).toBe(
        "revoked"
      );
      expect(await shown(token!)).toBeNull();
    }
  );

  it("an approval asks it again, for the person the link is for", async () => {
    const id = await text();
    await itemWith(id);
    const kept = await ask(id);
    await q(`update documents set workspace_id = $2 where id = $1`, [
      id,
      ELSEWHERE,
    ]);
    expect(await codeOf(approve(kept))).toBe("FORBIDDEN");
    expect(await publicRows()).toEqual([]);
    await q(`update documents set workspace_id = $2 where id = $1`, [id, W]);
    expect(await codeOf(approve(kept))).toBe("done");
    expect(await publicRows()).toHaveLength(1);
  });

  it("an item whose text they open, and one with no text, are published", async () => {
    for (const item of [await itemWith(await text()), await itemWith(null)])
      expect((await caller(ED).publish(itemRef(item))).status).toBe(
        "published"
      );
  });
});

describe("the stored file of an item", () => {
  const keyFor = async (userId: string, item: string) =>
    (await loadSignableFileEntity(userId, item))?.storageKey;
  const store = (id: string, metadata: Record<string, unknown> = {}) =>
    q(
      `update documents set storage_key = $2, metadata = $3::jsonb where id = $1`,
      [id, `docs/${id}`, JSON.stringify(metadata)]
    );

  it.each(OF_A)(
    "%s: a written text is for who can open it",
    async (_, make) => {
      const id = await make();
      await store(id);
      const item = await itemWith(id);
      expect(await keyFor(A, item)).toBe(`docs/${id}`);
      expect(await loadSignableFileEntity(ED, item)).toMatchObject({
        id: item,
        storageKey: undefined,
        size: null,
      });
    }
  );

  it("a text of the item's space, and an uploaded file, are for whoever reads the item", async () => {
    const written = await text();
    await store(written);
    const uploaded = await text(ELSEWHERE);
    await store(uploaded, { uploadKind: "file-upload" });
    for (const id of [written, uploaded])
      expect(await keyFor(ED, await itemWith(id))).toBe(`docs/${id}`);
  });
});

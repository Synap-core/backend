/**
 * A TEXT DOCUMENT PUBLISHED AS ITSELF (`publish-record.ts`), end to end on
 * PGlite: the REAL `shares` router, publish core, approval executor and public
 * read, over the REAL 0276/0336/0588/0613 constraints.
 *
 * Each row rules something out:
 *   - an editor of a filed document makes its link, updates it under the same
 *     address, copies it again and stops it; each answer about it agrees;
 *   - the link holds the title and the text the space allows, nothing else;
 *   - who may publish: a person who may change THAT document, not merely
 *     somebody who writes in its space; a reader may not;
 *   - what may be published: a document somebody filed. A session's report, a
 *     capture, a Library item, the text of an item in the trash and a skill's
 *     text each say what they are; a code document still follows an item;
 *   - the space's policy decides, and an approved request asks all of it again;
 *   - given to an item afterwards, a document keeps its ONE link: found,
 *     updated and stopped from either side, and never shown from the trash.
 *
 * NOT covered: a stored body's save before a publish (`published-text`), and
 * the screen (`public-section-model`, `share-document`).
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
import { entitiesRouter } from "../../../routers/entities.js";
import { sharesRouter } from "../../../routers/shares.js";
import { purgeEntityForGood } from "../../entities/purge-entity.js";
import { SESSION_DOCUMENT_LABEL } from "../../session-document/label.js";
import { readPublishedShare } from "../public-read.js";

const A = randomUUID(); // owns both spaces and writes the documents
const ED = randomUUID(); // an editor of both spaces
const VI = randomUUID(); // a viewer of both spaces
const AG = randomUUID(); // ED's agent
const W = randomUUID(); // public links are on for documents
const CLOSED = randomUUID(); // and off here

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

/** A document of A's that no item holds. */
async function text({
  space = W as string | null,
  type = "markdown",
  metadata = {} as Record<string, unknown>,
  body = "# Offer\n\nThe first text.",
} = {}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, mime_type, current_version, content_revision, metadata)
     values ($1,$2,$3,'Offer',$4,'text/markdown',1,1,$5::jsonb)`,
    [id, A, space, type, JSON.stringify(metadata)]
  );
  await addVersion(id, 1, body);
  return id;
}

/** An item of A's whose text the document is. */
async function giveToItem(documentId: string, trashed = false) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, title, document_id, properties, deleted_at) values ($1,$2,$3,'The item',$4,'{}'::jsonb,$5)`,
    [id, A, W, documentId, trashed ? new Date() : null]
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
  fields: string[]
) {
  const policy = await caller(A).getPolicy({ workspaceId: space });
  await caller(A).setPolicy({
    workspaceId: space,
    policy: {
      version: 1,
      kinds: {
        ...policy,
        document: {
          ...policy.document,
          public: { ...policy.document.public, read, fields },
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
const refusalFor = async (userId: string, documentId: string) =>
  (await caller(userId).publicCopy(ref(documentId))).refusal;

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
  for (const u of [A, ED, VI])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@example.test`,
    ]);
  await q(
    `insert into users (id, email, user_type, agent_metadata) values ($1,$2,'agent','{}'::jsonb)`,
    [AG, `${AG}@agents.test`]
  );
  // A also runs the pod (the owner seat of its admin space).
  const adminSpace = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, system_slug) values ($1,'Pod Admin',$2,'pod-admin')`,
    [adminSpace, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), adminSpace, A]
  );
  for (const space of [W, CLOSED]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
      [space, A]
    );
    for (const [user, role] of [
      [A, "owner"],
      [ED, "editor"],
      [VI, "viewer"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), space, user, role]
      );
  }
  await setPublicCell(W, "direct", ["title", "price"]);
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

describe("an editor of a filed text document", () => {
  it("makes its link, updates it, copies it again and stops it; every answer agrees", async () => {
    const id = await text();
    expect(await caller(ED).publicCopy(ref(id))).toMatchObject({
      availability: "allowed",
      refusal: null,
      publication: null,
    });
    const out = await publishAs(ED, id);
    expect(out.token).toEqual(expect.any(String));
    expect(out.pageUrl).toBe(
      `https://admin.alice.pod.synap.live/d/${out.token}`
    );
    const token = out.token!;
    expect((await shown(token))?.body?.content).toContain("The first text.");
    expect((await caller(ED).publicCopy(ref(id))).publication).toMatchObject({
      live: true,
      behind: false,
      text: "same",
    });

    await addVersion(id, 2, "# Offer\n\nThe second text.");
    // Frozen until somebody publishes again, and it says so.
    expect((await shown(token))?.body?.content).toContain("The first text.");
    expect((await caller(ED).publicCopy(ref(id))).publication).toMatchObject({
      behind: true,
      text: "changed",
    });
    const again = await publishAs(ED, id);
    expect(again.status).toBe("republished");
    expect(again.shareId).toBe(out.shareId);
    expect((await shown(token))?.body?.content).toContain("The second text.");

    expect(await caller(ED).publicLink(ref(id))).toEqual({
      link: out.pageUrl,
      missing: null,
    });
    expect((await caller(ED).sharedNow({ documentId: id })).publicLink).toBe(
      true
    );
    const listed = await caller(ED).listShares(ref(id));
    expect(listed.publicPage).toBe(true);
    expect(listed.publications).toMatchObject([
      { id: out.shareId, live: true, publishedFields: ["title"] },
    ]);

    await caller(ED).revokePublication(ref(id));
    expect(await shown(token)).toBeNull();
    expect((await caller(ED).publicCopy(ref(id))).publication).toBeNull();
    expect((await caller(ED).sharedNow({ documentId: id })).publicLink).toBe(
      false
    );
    expect((await caller(ED).publicLink(ref(id))).missing).toBe("not_live");
  });

  it("publishes its release when it has one, whatever was written since", async () => {
    const id = await text();
    const release = randomUUID();
    await q(
      `insert into document_versions (id, document_id, version, content, mime_type, author, author_id, kind, release_number) values ($1,$2,2,'The agreed text.','text/markdown','human',$3,'release',1)`,
      [release, id, A]
    );
    await q(`update documents set released_version_id = $2 where id = $1`, [
      id,
      release,
    ]);
    await addVersion(id, 3, "A later draft.");
    const { token } = await publishAs(ED, id);
    expect((await shown(token!))?.body?.content).toBe("The agreed text.");
    expect((await caller(ED).publicCopy(ref(id))).publication?.text).toBe(
      "release"
    );
  });

  it("the link holds the title and the text the space allows, and nothing else", async () => {
    const inside = randomUUID();
    const id = await text({
      type: "text",
      body: `Hello.\n\nSee ${inside}.`,
      metadata: { price: 42 },
    });
    const { token } = await publishAs(ED, id);
    const view = await shown(token!);
    expect(view).toEqual({
      resourceType: "document",
      title: "Offer",
      properties: {},
      body: { format: "markdown", content: "Hello.\n\nSee [redacted]." },
      publishedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
    });
    await setPublicCell(W, "direct", []);
    await publishAs(ED, id);
    expect(await shown(token!)).not.toHaveProperty("title");
    await setPublicCell(W, "direct", ["title", "price"]);
  });
});

describe("who may publish it", () => {
  it("somebody who only reads it may not", async () => {
    const id = await text();
    expect(await codeOf(caller(VI).publish(ref(id)))).toBe("FORBIDDEN");
    expect(await refusalFor(VI, id)).toBe("not_allowed");
    expect(await publicRows()).toEqual([]);
  });

  it("an editor of its space who can't open the document may not: it is not found", async () => {
    const id = await text();
    await makeReport(id);
    expect(await codeOf(caller(ED).publish(ref(id)))).toBe("NOT_FOUND");
    expect(await refusalFor(ED, id)).toBe("not_found");
    expect(await refusalFor(ED, randomUUID())).toBe("not_found");
    expect(await publicRows()).toEqual([]);
  });
});

describe("what may be published as itself: a document somebody filed", () => {
  const refused = async (id: string, why: string) => {
    expect(await refusalFor(A, id)).toBe(why);
    expect(await codeOf(caller(A).publish(ref(id)))).toBe("BAD_REQUEST");
    expect(await publicRows()).toEqual([]);
  };

  it("not a session's report, not even by who the session belongs to", async () => {
    const id = await text();
    await makeReport(id);
    await refused(id, "session_report");
  });

  it("not a raw capture", async () => {
    await refused(
      await text({ metadata: { intakeSource: { door: "capture" } } }),
      "capture"
    );
  });

  it("not a Library item", async () => {
    await refused(
      await text({
        metadata: { intakeSource: {}, importItem: { kind: "url" } },
      }),
      "library_item"
    );
  });

  it("not the text of an item that is in the trash", async () => {
    const id = await text();
    await giveToItem(id, true);
    await refused(id, "item_in_trash");
  });

  it("not a skill's text", async () => {
    const id = await text();
    await q(
      `insert into skills (id, name, body_document_id) values ($1,'S',$2)`,
      [randomUUID(), id]
    );
    await refused(id, "part_of_another");
  });

  it("a code document still follows an item, and a text in no space has no policy", async () => {
    await refused(await text({ type: "code" }), "no_owner");
    await refused(await text({ space: null }), "pod_wide");
  });
});

describe("the space's policy, and a request", () => {
  it("a space that turned public links off refuses it, and says so", async () => {
    const id = await text({ space: CLOSED });
    expect(await caller(ED).publicCopy(ref(id))).toMatchObject({
      availability: "policy_denies",
      refusal: null,
    });
    expect(await codeOf(caller(ED).publish(ref(id)))).toBe("FORBIDDEN");
    expect(await publicRows()).toEqual([]);
  });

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

  it("an agent only asks; approved, it is out with no link handed over", async () => {
    const id = await text();
    const payload = await ask(id);
    expect(payload).toMatchObject({
      op: "publish",
      audience: "public",
      resolvedResourceType: "document",
      resolvedResourceId: id,
    });
    expect(await approve(payload)).toMatchObject({ success: true });
    expect((await caller(ED).publicCopy(ref(id))).publication).toMatchObject({
      hasToken: false,
    });
  });

  it("approved later, the document must still be a filed one", async () => {
    const id = await text();
    const payload = await ask(id);
    await q(
      `update documents set metadata = '{"intakeSource":{}}'::jsonb where id = $1`,
      [id]
    );
    expect(await codeOf(approve(payload))).toBe("BAD_REQUEST");
    expect(await publicRows()).toEqual([]);
  });

  it("approved later, it must still be one the person it is for may change", async () => {
    const id = await text();
    const payload = await ask(id);
    await makeReport(id);
    expect(await codeOf(approve(payload))).toBe("NOT_FOUND");
    expect(await publicRows()).toEqual([]);
  });
});

describe("a document given to an item after it was published", () => {
  it("keeps its one link: seen, listed, updated under the same address, and stopped, from either side", async () => {
    for (const side of ["document", "item"] as const) {
      await q(`delete from resource_shares`);
      const id = await text();
      const { token, pageUrl, shareId } = await publishAs(ED, id);
      const item = await giveToItem(id);
      const from =
        side === "document"
          ? ref(id)
          : { resourceType: "entity" as const, resourceId: item };

      if (side === "document") {
        expect((await caller(ED).publicCopy(from)).publication).toMatchObject({
          live: true,
          text: "same",
        });
        expect(
          (await caller(ED).sharedNow({ documentId: id })).publicLink
        ).toBe(true);
        await addVersion(id, 2, "Written as the item's text.");
        const again = await publishAs(ED, id);
        expect(again).toMatchObject({ status: "republished", shareId });
        expect((await shown(token!))?.body?.content).toBe(
          "Written as the item's text."
        );
      }
      expect((await caller(ED).publicLink(from)).link).toBe(pageUrl);
      expect((await caller(ED).listShares(from)).publications).toMatchObject([
        { id: shareId, live: true },
      ]);
      expect(await publicRows()).toHaveLength(1);

      expect((await caller(ED).revokePublication(from)).status).toBe("revoked");
      expect(await shown(token!)).toBeNull();
      expect((await publicRows())[0]!.revoked_at).not.toBeNull();
    }
  });

  it("with the item in the trash its text is not shown, and the link can still be stopped", async () => {
    const id = await text();
    const { token } = await publishAs(ED, id);
    const item = await giveToItem(id);
    await q(`update entities set deleted_at = now() where id = $1`, [item]);
    expect(await shown(token!)).toBeNull();
    expect(await caller(ED).publicCopy(ref(id))).toMatchObject({
      availability: "refused",
      refusal: "item_in_trash",
      publication: { live: true },
    });
    // Nobody who may not stop it learns of it.
    expect((await caller(VI).publicCopy(ref(id))).publication).toBeNull();
    expect((await caller(ED).revokePublication(ref(id))).status).toBe(
      "revoked"
    );
    expect((await caller(ED).publicCopy(ref(id))).publication).toBeNull();
  });

  it("its item deleted for good, alone or with others: its own link is stopped for good, and it goes", async () => {
    const admin = entitiesRouter.createCaller({
      authenticated: true,
      userId: A,
      workspaceId: null,
    } as never);
    for (const remove of [
      (id: string) => purgeEntityForGood(id),
      (id: string) => admin.adminBatchDelete({ ids: [id] }),
    ]) {
      await q(`delete from resource_shares`);
      const id = await text();
      const { token } = await publishAs(ED, id);
      await remove(await giveToItem(id));
      expect(await shown(token!)).toBeNull();
      expect(await publicRows()).toMatchObject([
        { revoked_at: expect.any(Date) },
      ]);
      expect(await q(`select id from documents where id = $1`, [id])).toEqual(
        []
      );
      // The version the link held can go too.
      await q(`delete from document_versions where document_id = $1`, [id]);
    }
  });
});

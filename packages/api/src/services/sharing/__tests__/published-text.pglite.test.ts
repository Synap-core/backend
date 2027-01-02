/**
 * THE TEXT A PUBLIC LINK SHOWS, end to end on PGlite: the REAL `shares` router,
 * publish core, version door and public read, over stored bodies.
 *
 * Each row rules something out:
 *   - what was typed since the last version is in the copy, for a first link
 *     and for an update, and the history says why in the person's language;
 *     nothing new adds no version;
 *   - the version published is the one that was saved, not whatever is newest;
 *   - a text that moves is read again, and refused after three tries; one that
 *     cannot be saved publishes nothing: a link already out keeps its version;
 *   - a released document publishes its release, saves nothing, and is not said
 *     to have changed; a web page, a file and a record with no document publish
 *     as they did; so does somebody who reads the text and may not edit it;
 *     somebody who can't open it publishes nothing;
 *   - an agent's request saves nothing and names the version there was;
 *   - the state compares the texts: a version cut with nothing changed is no
 *     change, and what could not be read is never "same". The header button's
 *     read never touches a body.
 *
 * Stood in: storage (a map), the gate (a person is granted, an agent files a
 * request), the audit log. `checkpointDraftBase` is the real one, with a
 * moment before and after it for somebody else to write.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobs: new Map<string, string>(),
  /** Bodies that cannot be read. */
  broken: new Set<string>(),
  reads: 0,
  beforeSave: null as null | (() => Promise<void>),
  afterSave: null as null | (() => Promise<void>),
  requests: [] as Record<string, unknown>[],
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
    downloadBuffer: async (key: string) => {
      h.reads += 1;
      if (h.broken.has(key)) throw new Error("storage unavailable");
      return Buffer.from(h.blobs.get(key) ?? "", "utf-8");
    },
  },
}));
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async (asked: Record<string, unknown>) => {
    if (!asked.agentUserId) return { granted: true };
    h.requests.push(asked.data as Record<string, unknown>);
    return { proposalId: "p1" };
  }),
  previewPermissionDecision: vi.fn(),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../surfaces/surface-context.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveSurfaceContext: vi.fn(async () => ({
    ok: true,
    context: { brand: { id: "b", hash: "h", css: ":root{--x:1}" } },
  })),
}));
vi.mock("../../document-patch/draft-merge.js", async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import("../../document-patch/draft-merge.js")
    >();
  return {
    ...real,
    checkpointDraftBase: async (
      ...args: Parameters<typeof real.checkpointDraftBase>
    ) => {
      await h.beforeSave?.();
      const saved = await real.checkpointDraftBase(...args);
      await h.afterSave?.();
      return saved;
    },
  };
});

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { sharesRouter } from "../../../routers/shares.js";
import { readPublishedShare } from "../public-read.js";
import { PUBLISHED_TEXT_MESSAGE } from "../published-text.js";

const A = randomUUID(); // owns the spaces and the texts
const AG = randomUUID(); // A's agent
const ED = randomUUID(); // an editor of W, who only reads READS
const W = randomUUID();
const READS = randomUUID(); // a space ED reads, and may not write in
const ELSEWHERE = randomUUID(); // a space ED is not in

const caller = (userId = A, over: Record<string, unknown> = {}) =>
  sharesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
    ...over,
  } as never);
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

interface Doc {
  id: string;
  key: string;
  ref: { resourceType: "document"; resourceId: string };
}

/** A version holding `text`, newest unless `n` says otherwise. */
async function addVersion(
  doc: Pick<Doc, "id">,
  n: number,
  text: string,
  release?: number
): Promise<string> {
  const id = randomUUID();
  const checksum = `sha256:${createHash("sha256").update(text).digest("hex")}`;
  await q(
    `insert into document_versions (id, document_id, version, content, checksum, author, author_id, kind, release_number)
     values ($1,$2,$3,$4,$5,'human',$6,$7,$8)`,
    [
      id,
      doc.id,
      n,
      text,
      checksum,
      A,
      release ? "release" : null,
      release ?? null,
    ]
  );
  return id;
}

/** A record of W whose stored text has one version. */
async function seed(
  text = "one",
  { type = "markdown", mime = "text/markdown", space = W } = {}
): Promise<Doc> {
  const id = randomUUID();
  const key = `bodies/${id}`;
  h.blobs.set(key, text);
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, mime_type, storage_key, current_version, content_revision)
     values ($1,$2,$3,'Offer',$4,$5,$6,1,1)`,
    [id, A, space, type, mime, key]
  );
  await addVersion({ id }, 1, text);
  if (type !== "html")
    await q(
      `insert into entities (id, user_id, workspace_id, title, document_id, properties) values ($1,$2,$3,'Offer',$4,'{}'::jsonb)`,
      [randomUUID(), A, W, id]
    );
  return { id, key, ref: { resourceType: "document", resourceId: id } };
}

/** What the editor does as somebody types: the text moves, no version is cut. */
async function typed(doc: Doc, text: string) {
  h.blobs.set(doc.key, text);
  await q(
    `update documents set content_revision = content_revision + 1 where id = $1`,
    [doc.id]
  );
}
const versions = (doc: Doc) =>
  q<{ id: string; version: number; message: string | null }>(
    `select id, version, message from document_versions where document_id = $1 order by version`,
    [doc.id]
  );
const pinned = async (doc: Doc) =>
  (
    await q<{ pin: string | null }>(
      `select s.published_document_version_id as pin from resource_shares s
       join entities e on e.id = s.resource_id
       where e.document_id = $1 and s.revoked_at is null`,
      [doc.id]
    )
  )[0]?.pin;

async function publish(doc: Doc, userId = A) {
  const out = await caller(userId).publish(doc.ref);
  if (out.status === "proposed") throw new Error("a person is direct");
  return out;
}
/** What a stranger with the link reads. */
const read = async (token: string) => {
  const answer = (await readPublishedShare(token)) as {
    view?: { body?: { content?: string } | null };
  } | null;
  return answer?.view?.body?.content?.trim();
};
const status = async (doc: Doc, userId = A) => {
  const { publication } = await caller(userId).publicCopy(doc.ref);
  return { text: publication?.text, behind: publication?.behind };
};

beforeAll(async () => {
  process.env.PUBLIC_URL = "https://alice.pod.synap.live";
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
  for (const u of [A, ED]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      u,
      `${u}@example.test`,
    ]);
  }
  await q(
    `insert into users (id, email, user_type, agent_metadata) values ($1,$2,'agent','{}'::jsonb)`,
    [AG, `${AG}@agents.test`]
  );
  for (const [space, members] of [
    [
      W,
      [
        [A, "owner"],
        [ED, "editor"],
      ],
    ],
    [
      READS,
      [
        [A, "owner"],
        [ED, "viewer"],
      ],
    ],
    [ELSEWHERE, [[A, "owner"]]],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
      [space, A]
    );
    for (const [user, role] of members)
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), space, user, role]
      );
  }
  const policy = await caller().getPolicy({ workspaceId: W });
  const open = { read: "direct" as const, fields: ["title"] };
  await caller().setPolicy({
    workspaceId: W,
    policy: {
      version: 1,
      kinds: {
        ...policy,
        entity: {
          ...policy.entity,
          public: { ...policy.entity.public, ...open },
        },
        document: {
          ...policy.document,
          public: { ...policy.document.public, ...open },
        },
      },
    },
  });
}, 120_000);

beforeEach(async () => {
  h.broken.clear();
  h.beforeSave = null;
  h.afterSave = null;
  h.requests.length = 0;
  await q(`update users set locale = 'en'`);
});

describe("a person publishes the text on their screen", () => {
  it("what was typed since the last version is in a new link, and in an updated one", async () => {
    const doc = await seed("one");
    await typed(doc, "one, two");
    const { token } = await publish(doc);
    expect(await read(token!)).toBe("one, two");
    await typed(doc, "one, two, three");
    expect((await publish(doc)).status).toBe("republished");
    expect(await read(token!)).toBe("one, two, three");
    expect((await versions(doc)).map((v) => v.message)).toEqual([
      null,
      PUBLISHED_TEXT_MESSAGE.en,
      PUBLISHED_TEXT_MESSAGE.en,
    ]);
  });

  it("nothing typed since: no version is added", async () => {
    const doc = await seed();
    await publish(doc);
    await publish(doc);
    expect(await versions(doc)).toHaveLength(1);
  });

  it("the history says why in the person's language", async () => {
    await q(`update users set locale = 'fr' where id = $1`, [A]);
    const doc = await seed();
    await typed(doc, "deux");
    await publish(doc);
    expect((await versions(doc)).at(-1)!.message).toBe(
      PUBLISHED_TEXT_MESSAGE.fr
    );
  });

  it("what goes out is the version that was saved, not one written just after", async () => {
    const doc = await seed();
    await typed(doc, "mine");
    h.afterSave = async () => {
      h.afterSave = null;
      await addVersion(doc, 9, "somebody else's");
    };
    const { token } = await publish(doc);
    expect(await read(token!)).toBe("mine");
  });
});

describe("a text that moves, or cannot be saved", () => {
  it("moved once: read again, and the newer text goes out", async () => {
    const doc = await seed();
    h.beforeSave = async () => {
      h.beforeSave = null;
      await typed(doc, "newer");
    };
    const { token } = await publish(doc);
    expect(await read(token!)).toBe("newer");
  });

  it("never rests: refused after three tries, and the link keeps its version", async () => {
    const doc = await seed("one");
    const { token } = await publish(doc);
    const pin = await pinned(doc);
    let tries = 0;
    h.beforeSave = async () => {
      tries += 1;
      await typed(doc, `moving ${tries}`);
    };
    await expect(publish(doc)).rejects.toMatchObject({
      code: "CONFLICT",
      cause: { reasonCode: "TEXT_STILL_CHANGING" },
    });
    expect(tries).toBe(3);
    expect(await pinned(doc)).toBe(pin);
    expect(await read(token!)).toBe("one");
  });

  it("not saved: nothing is published, first link or update", async () => {
    const never = await seed();
    await typed(never, "two");
    h.broken.add(never.key);
    await expect(publish(never)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await pinned(never)).toBeUndefined();

    const out = await seed("one");
    const { token } = await publish(out);
    const pin = await pinned(out);
    await typed(out, "two");
    h.broken.add(out.key);
    await expect(publish(out)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(await pinned(out)).toBe(pin);
    expect(await read(token!)).toBe("one");
  });
});

describe("what is published as it always was", () => {
  it("a released document: its release, no version added, and no change to say", async () => {
    const doc = await seed("draft");
    const release = await addVersion(doc, 2, "released", 1);
    await q(`update documents set released_version_id = $1 where id = $2`, [
      release,
      doc.id,
    ]);
    await typed(doc, "working on the next");
    const { token } = await publish(doc);
    expect(await read(token!)).toBe("released");
    expect(await versions(doc)).toHaveLength(2);
    // An update would show the same release: there is none to offer.
    expect(await status(doc)).toEqual({ text: "release", behind: false });
    const next = await addVersion(doc, 3, "released again", 2);
    await q(`update documents set released_version_id = $1 where id = $2`, [
      next,
      doc.id,
    ]);
    expect(await status(doc)).toEqual({ text: "changed", behind: true });
  });

  it.each([
    ["a web page", { type: "html", mime: "text/html" }],
    ["a file", { type: "pdf", mime: "application/pdf" }],
  ])("%s: with the version it had", async (_, kind) => {
    const doc = await seed("<h1>one</h1>", kind);
    await typed(doc, "<h1>two</h1>");
    const out = await publish(doc);
    expect(out.pinned).toBe(true);
    expect(await versions(doc)).toHaveLength(1);
    expect((await status(doc)).text).toBeNull();
  });

  it("a record with no document", async () => {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, title, properties) values ($1,$2,$3,'Deal','{}'::jsonb)`,
      [id, A, W]
    );
    const out = await caller().publish({
      resourceType: "entity",
      resourceId: id,
    });
    expect(out.status).toBe("published");
  });

  it("by somebody who reads the text and may not edit it: the version there is, and never said to be the text as it is", async () => {
    const doc = await seed("one", { space: READS });
    await typed(doc, "not theirs to save");
    const { token } = await publish(doc, ED);
    expect(await read(token!)).toBe("one");
    expect(await versions(doc)).toHaveLength(1);
    expect(await status(doc, ED)).toEqual({ text: "held", behind: false });
    // Whoever may edit it can bring the link up to the text.
    expect(await status(doc, A)).toEqual({ text: "changed", behind: true });
  });

  it("by somebody who can't open the text: refused, and nothing is published", async () => {
    const doc = await seed("one", { space: ELSEWHERE });
    await expect(publish(doc, ED)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await pinned(doc)).toBeUndefined();
    expect(await versions(doc)).toHaveLength(1);
  });

  it("an agent's request: nothing is saved, and it names the version there was", async () => {
    const doc = await seed();
    await typed(doc, "typed since");
    const [before] = await versions(doc);
    const out = await caller(A, {
      agentUserId: AG,
      keyType: "agent",
    }).publish(doc.ref);
    expect(out.status).toBe("proposed");
    expect(h.requests).toMatchObject([{ versionId: before!.id }]);
    expect(await versions(doc)).toHaveLength(1);
  });
});

describe("how the text behind a link stands", () => {
  it("the same until somebody writes; the same again once it is updated", async () => {
    const doc = await seed();
    await publish(doc);
    expect(await status(doc)).toEqual({ text: "same", behind: false });
    // In no version yet, and seen all the same.
    await typed(doc, "two");
    expect(await status(doc)).toEqual({ text: "changed", behind: true });
    await publish(doc);
    expect(await status(doc)).toEqual({ text: "same", behind: false });
  });

  it("a version cut with nothing changed is no change", async () => {
    const doc = await seed("one");
    await publish(doc);
    await addVersion(doc, 2, "one");
    expect(await status(doc)).toEqual({ text: "same", behind: false });
  });

  it("not read: said to be, and the link is still seen and stopped", async () => {
    const doc = await seed();
    await publish(doc);
    h.broken.add(doc.key);
    expect((await status(doc)).text).toBe("unread");
    await caller().revokePublication(doc.ref);
    expect(await pinned(doc)).toBeUndefined();
  });

  it("no body is read for the header button, nor where there is no link", async () => {
    const doc = await seed();
    h.reads = 0;
    await caller().publicCopy(doc.ref);
    expect(h.reads).toBe(0);
    await publish(doc);
    h.reads = 0;
    expect((await caller().sharedNow({ documentId: doc.id })).publicLink).toBe(
      true
    );
    expect(h.reads).toBe(0);
    await caller().publicCopy(doc.ref);
    expect(h.reads).toBeGreaterThan(0);
  });
});

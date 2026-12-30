/**
 * What sending a web page sends, said before it is sent (`shares.pageSending`),
 * on PGlite: the REAL `shares` router, the real read floor and edit rule, the
 * real release pin and the real rules a copy is frozen with. What it says of a
 * page's data is held against what `buildPublishedPage` then freezes.
 *
 * Stood in: the frame read (answered here), the brand, the approval gate.
 * What this cannot see: a browser running the page.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
  previewPermissionDecision: vi.fn(),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../surfaces/frame-read.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  frameRead: vi.fn(async () => [{ title: "Alpha" }]),
}));
vi.mock("../../surfaces/surface-context.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveSurfaceContext: vi.fn(async () => ({
    ok: true,
    context: { brand: null },
  })),
}));

import { frameNetworkLoads } from "@synap-core/types/cell-bridge";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { sharesRouter } from "../../../routers/shares.js";
import { pdfOfDocumentKeep } from "../../pdf/run-pdf-verb.js";
import { readPinnedBody } from "../public-read.js";
import { buildPublishedPage, composePublishedPage } from "../published-page.js";

const A = randomUUID(); // owns W and every page
const E = randomUUID(); // an editor of W
const V = randomUUID(); // a viewer of W
const R = randomUUID(); // a stranger
const AG = randomUUID(); // an agent whose key the pod cannot find
const W = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const attachLook = (documentId: string) =>
  q(
    `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by) values ($1,$2,'project',$3,'document',$4,'attaches','{"position":0,"slot":"detail"}'::jsonb,$5)`,
    [randomUUID(), W, randomUUID(), documentId, A]
  );
const as = (userId: string, extra: Record<string, unknown> = {}) =>
  sharesRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId,
    workspaceId: null,
    ...extra,
  } as never);

/** A page and its versions, the last one being its text now. */
async function page(
  versions: string[],
  over: {
    metadata?: Record<string, unknown>;
    type?: string;
    agentUserId?: string;
  } = {}
) {
  const id = randomUUID();
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, mime_type, metadata, agent_user_id, current_version, content_revision) values ($1,$2,$3,'A page',$4,$5,$6::jsonb,$7,$8,1)`,
    [
      id,
      A,
      W,
      over.type ?? "html",
      over.type === "markdown" ? "text/markdown" : "text/html",
      JSON.stringify(over.metadata ?? {}),
      over.agentUserId ?? null,
      versions.length,
    ]
  );
  const ids: string[] = [];
  for (const [i, content] of versions.entries()) {
    const v = randomUUID();
    ids.push(v);
    await q(
      `insert into document_versions (id, document_id, version, content, author, author_id) values ($1,$2,$3,$4,'user',$5)`,
      [v, id, i + 1, content, A]
    );
  }
  return { id, versions: ids };
}

/** Public copies on in W; what it answers puts the rule back. */
async function allowPublic() {
  const { rows } = await q<{ settings: unknown }>(
    `select settings from workspaces where id=$1`,
    [W]
  );
  const policy = await as(A).getPolicy({ workspaceId: W });
  await as(A).setPolicy({
    workspaceId: W,
    policy: {
      version: 1,
      kinds: {
        ...policy,
        document: {
          ...policy.document,
          public: { ...policy.document.public, read: "direct" },
        },
      },
    },
  });
  return () =>
    q(`update workspaces set settings=$2::jsonb where id=$1`, [
      W,
      JSON.stringify(rows[0]!.settings),
    ]);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of [
    "0276_exposure_substrate.sql",
    "0336_site_collections.sql",
    "0588_person_page_shares.sql",
  ]) {
    await h.client!.exec(
      readFileSync(
        path.resolve(here, "../../../../../database/migrations", file),
        "utf8"
      )
    );
  }
  for (const [id, name] of [
    [A, "Ada Owner"],
    [E, "Ed Itor"],
    [V, "Vi Ewer"],
    [R, "Ray"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,$3,'human')`,
      [id, `${id}@example.test`, name]
    );
  }
  await q(
    `insert into users (id, email, user_type, agent_metadata) values ($1,$2,'agent','{}'::jsonb)`,
    [AG, `${AG}@agents.test`]
  );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, A]
  );
  for (const [name, ws] of [
    ["Deal", null],
    ["Our deals", W],
    ["Their deals", randomUUID()],
  ]) {
    await q(
      `insert into profiles (id, slug, display_name, workspace_id) values ($1,'deal',$2,$3)`,
      [randomUUID(), name, ws]
    );
  }
  // Somebody's own kind of the same key: its name is theirs.
  await q(
    `insert into profiles (id, slug, display_name, scope, user_id) values ($1,'secret-kind','Private name','user',$2)`,
    [randomUUID(), R]
  );
  for (const [user, role] of [
    [A, "owner"],
    [E, "editor"],
    [V, "viewer"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), W, user, role]
    );
  }
}, 180_000);

describe("which text goes out", () => {
  it("the newest version, which is the page as it is now", async () => {
    const p = await page(["<p>one</p>", "<p>two</p>"]);
    expect((await as(A).pageSending({ documentId: p.id })).versions).toEqual({
      revision: 1,
      newest: {
        id: p.versions[1],
        number: 2,
        createdAt: expect.any(Date),
        isCurrent: true,
      },
      released: null,
    });
  });

  it("a page changed since its newest version says so", async () => {
    const p = await page(["<p>now</p>"]);
    // The checksum the version was stored with is of another text.
    await q(`update document_versions set checksum = $2 where id = $1`, [
      p.versions[0],
      `sha256:${"0".repeat(64)}`,
    ]);
    const { versions } = await as(A).pageSending({ documentId: p.id });
    expect(versions?.newest?.isCurrent).toBe(false);
  });

  it("its release beside the newest, and that it is older", async () => {
    const p = await page(["<p>agreed</p>", "<p>since</p>"]);
    await q(
      `update document_versions set kind='release', release_number=1 where id=$1`,
      [p.versions[0]]
    );
    await q(`update documents set released_version_id=$2 where id=$1`, [
      p.id,
      p.versions[0],
    ]);
    const { versions } = await as(A).pageSending({ documentId: p.id });
    expect(versions?.newest).toMatchObject({ number: 2, isCurrent: true });
    expect(versions?.released).toMatchObject({
      id: p.versions[0],
      releaseNumber: 1,
      isCurrent: false,
    });
  });

  it("is told to who may edit the page; a reader learns no version, a stranger nothing", async () => {
    const p = await page(["<p>x</p>"], {
      metadata: { reads: [{ op: "profiles.list" }] },
    });
    expect(
      (await as(E).pageSending({ documentId: p.id })).versions
    ).not.toBeNull();
    await attachLook(p.id);
    const nothing = {
      partOf: null,
      reads: null,
      versions: null,
      pageFingerprint: null,
    };
    expect(await as(V).pageSending({ documentId: p.id })).toEqual(nothing);
    // Nor to an agent or a key, whoever they stand for.
    for (const caller of [
      { agentUserId: AG, keyType: "agent" },
      { keyType: "service" },
    ]) {
      expect(await as(A, caller).pageSending({ documentId: p.id })).toEqual(
        nothing
      );
    }
    await expect(as(R).pageSending({ documentId: p.id })).rejects.toMatchObject(
      { code: "NOT_FOUND" }
    );
  });
});

describe("which data goes out: what is said is what is frozen", () => {
  const READS = [
    {
      op: "entities.list",
      params: { profileSlug: "deal", facetSlug: "client", limit: "20" },
    },
    // Every kind: never published.
    { op: "entities.list", params: { profileSlug: "*" } },
    // One record by its id: ids never leave.
    { op: "entities.get", params: { id: randomUUID() } },
    { op: "profiles.list" },
  ];
  const frozen = async (id: string) =>
    (
      await buildPublishedPage(h.db as never, {
        publisherUserId: A,
        documentId: id,
      })
    ).reads.map((r) => r.ok);

  it("each read, by whether a copy holds it", async () => {
    const p = await page(["<p>x</p>"], { metadata: { reads: READS } });
    const { reads } = await as(A).pageSending({ documentId: p.id });
    const none = { kind: null, kindName: null, role: null, limit: null };
    expect(reads).toEqual([
      {
        op: "entities.list",
        kind: "deal",
        // As it is called in the page's space, not elsewhere.
        kindName: "Our deals",
        role: "client",
        limit: "20",
        goesOut: true,
      },
      { ...none, op: "entities.list", goesOut: false },
      { ...none, op: "entities.get", goesOut: false },
      { ...none, op: "profiles.list", goesOut: true },
    ]);
    expect(reads!.map((r) => r.goesOut)).toEqual(await frozen(p.id));
  });

  it("a page of an agent whose key is gone: none of it", async () => {
    const p = await page(["<p>x</p>"], {
      metadata: { reads: READS },
      agentUserId: AG,
    });
    const { reads } = await as(A).pageSending({ documentId: p.id });
    expect(reads!.map((r) => r.goesOut)).toEqual([false, false, false, false]);
    expect(await frozen(p.id)).toEqual([false, false, false, false]);
  });

  it("a kind of somebody's own is not named to anybody else", async () => {
    const p = await page(["<p>x</p>"], {
      metadata: {
        reads: [
          { op: "entities.list", params: { profileSlug: "secret-kind" } },
        ],
      },
    });
    const { reads } = await as(A).pageSending({ documentId: p.id });
    expect(reads).toMatchObject([{ kind: "secret-kind", kindName: null }]);
  });

  it("a page that reads nothing, and one that never said", async () => {
    const none = await page(["<p>x</p>"], { metadata: { reads: [] } });
    const unsaid = await page(["<p>x</p>"]);
    expect((await as(A).pageSending({ documentId: none.id })).reads).toEqual(
      []
    );
    expect(
      (await as(A).pageSending({ documentId: unsaid.id })).reads
    ).toBeNull();
  });
});

describe("a press is held to what was shown", () => {
  const changed = { code: "CONFLICT" };
  const shares = async (id: string) =>
    (
      await q<{ n: number }>(
        `select count(*)::int as n from resource_shares where resource_id=$1`,
        [id]
      )
    ).rows[0]!.n;

  it("a person: another name, or other reads, than was shown is refused, and nothing is written", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 503 }))
    );
    try {
      const p = await page(["<p>x</p>"], { metadata: { reads: [] } });
      const shown = await as(A).pageSending({ documentId: p.id });
      await q(`update documents set metadata=$2::jsonb where id=$1`, [
        p.id,
        JSON.stringify({ reads: [{ op: "profiles.list" }] }),
      ]);
      const send = (pageFingerprint: string) =>
        as(A).sharePage({
          documentId: p.id,
          versionId: p.versions[0]!,
          email: "new@example.test",
          pageFingerprint,
        });
      await expect(send(shown.pageFingerprint!)).rejects.toMatchObject(changed);
      expect(await shares(p.id)).toBe(0);
      const now = await as(A).pageSending({ documentId: p.id });
      expect((await send(now.pageFingerprint!)).status).toBe("created");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the public: another version, or other reads, the same", async () => {
    const restore = await allowPublic();
    try {
      const p = await page(["<p>x</p>"], { metadata: { reads: [] } });
      const { pageFingerprint } = await as(A).pageSending({
        documentId: p.id,
      });
      const publish = (shown: { versionId: string; pageFingerprint: string }) =>
        as(A).publish({ resourceType: "document", resourceId: p.id, shown });
      const v2 = randomUUID();
      await q(
        `insert into document_versions (id, document_id, version, content, author, author_id) values ($1,$2,2,'<p>y</p>','user',$3)`,
        [v2, p.id, A]
      );
      await expect(
        publish({
          versionId: p.versions[0]!,
          pageFingerprint: pageFingerprint!,
        })
      ).rejects.toMatchObject(changed);
      await expect(
        publish({ versionId: v2, pageFingerprint: "0".repeat(64) })
      ).rejects.toMatchObject(changed);
      expect(await shares(p.id)).toBe(0);
      expect(
        (await publish({ versionId: v2, pageFingerprint: pageFingerprint! }))
          .status
      ).toBe("published");
    } finally {
      await restore();
    }
  });
});

describe("what is a page to send", () => {
  const attach = (documentId: string, metadata: Record<string, unknown>) =>
    q(
      `insert into links (id, workspace_id, from_type, from_id, to_type, to_id, link_type, metadata, created_by) values ($1,$2,'project',$3,'document',$4,'attaches',$5::jsonb,$6)`,
      [randomUUID(), W, randomUUID(), documentId, JSON.stringify(metadata), A]
    );
  const partOf = async (id: string) =>
    (await as(A).pageSending({ documentId: id })).partOf;

  it("a page of its own, and one merely attached to something", async () => {
    const p = await page(["<p>x</p>"]);
    expect(await partOf(p.id)).toBeNull();
    await attach(p.id, { position: 0 });
    expect(await partOf(p.id)).toBeNull();
  });

  it("not the look something wears", async () => {
    const p = await page(["<p>x</p>"]);
    await attach(p.id, { position: 0, slot: "detail" });
    expect(await partOf(p.id)).toBe("look");
  });

  it("one put on a board, too: a person, a public copy and a PDF are offered", async () => {
    const p = await page(["<p>x</p>"]);
    await q(
      `insert into cell_instances (id, workspace_id, user_id, cell_type, config, source_document_id) values ($1,$2,$3,'html-embed','{}'::jsonb,$4)`,
      [randomUUID(), W, A, p.id]
    );
    expect(await partOf(p.id)).toBeNull();
    // And each door answers for it as for any page.
    expect(await as(A).listPageShares({ documentId: p.id })).toMatchObject({
      allowed: true,
      latestVersion: { id: p.versions[0] },
    });
    expect(
      await as(A).publicCopy({ resourceType: "document", resourceId: p.id })
    ).toMatchObject({ availability: "policy_denies", canAllowInSpace: true });
    expect(await pdfOfDocumentKeep(A, p.id)).toBe("ok");
  });

  it.each(["person", "public"])(
    "one already out (%s) keeps its Share, so it can be stopped; once stopped, no longer",
    async (audience) => {
      const p = await page(["<p>x</p>"]);
      await attach(p.id, { position: 0, slot: "detail" });
      const share = randomUUID();
      await q(
        `insert into resource_shares (id, resource_type, resource_id, workspace_id, audience, state, created_by, grantee_email, published_at, published_document_version_id, published_properties) values ($1,'document',$2,$3,$4,'published',$5,$6,now(),$7,'{}'::jsonb)`,
        [
          share,
          p.id,
          W,
          audience,
          A,
          audience === "person" ? "a@example.test" : null,
          p.versions[0],
        ]
      );
      expect(await partOf(p.id)).toBeNull();
      await q(`update resource_shares set revoked_at=now() where id=$1`, [
        share,
      ]);
      expect(await partOf(p.id)).toBe("look");
    }
  );

  it("not a text document", async () => {
    const p = await page(["# x"], { type: "markdown" });
    await expect(as(A).pageSending({ documentId: p.id })).rejects.toMatchObject(
      { code: "BAD_REQUEST" }
    );
  });
});

describe("a page of its own size, with one script", () => {
  it("leaves whole: its script as written, under a policy that lets it run", async () => {
    const script = `document.querySelectorAll("button").forEach(function(b){b.onclick=function(){document.body.dataset.shown=b.name}})`;
    const html = `<!doctype html><html><body><button name="spring">Spring</button><!--${"x".repeat(1_400_000)}--><script>${script}</script></body></html>`;
    const p = await page([html], { metadata: { reads: [] } });
    const body = await readPinnedBody(p.versions[0]!, p.id);
    if (!body.ok) throw new Error("unreachable");
    expect(body.body?.content).toBe(html);
    const copy = composePublishedPage(
      body.body!.content,
      await buildPublishedPage(h.db as never, {
        publisherUserId: A,
        documentId: p.id,
      })
    );
    expect(copy).toContain(`<script>${script}</script></body></html>`);
    expect(copy).toContain("script-src 'unsafe-inline'");
    expect(frameNetworkLoads(copy)).toEqual({ code: [], assets: [] });
  });
});

describe("where a public copy opens", () => {
  it("a page that runs something, at the pod's own address, which runs it; any other, at the showcase site", async () => {
    const restore = await allowPublic();
    vi.stubEnv("SYNAP_SHARE_PAGE_URL", "https://share.example.com");
    vi.stubEnv("PUBLIC_URL", "https://pod.acme.io");
    vi.stubEnv("POD_ADMIN_URL", "https://console.acme.io");
    try {
      const opensAt = async (html: string) => {
        const p = await page([html], { metadata: { reads: [] } });
        const out = await as(A).publish({
          resourceType: "document",
          resourceId: p.id,
        });
        if (out.status === "proposed") throw new Error("unreachable");
        return out.pageUrl!.replace(out.token!, "TOKEN");
      };
      expect(await opensAt("<p>x</p><script>draw()</script>")).toBe(
        "https://console.acme.io/d/TOKEN"
      );
      expect(await opensAt(`<button onclick="draw()">x</button>`)).toBe(
        "https://console.acme.io/d/TOKEN"
      );
      expect(await opensAt("<p>only text, on = off</p>")).toBe(
        "https://share.example.com/d/TOKEN"
      );
      // A pod with no address of its own keeps the one there is.
      vi.stubEnv("POD_ADMIN_URL", "");
      expect(await opensAt("<script>draw()</script>")).toBe(
        "https://share.example.com/d/TOKEN"
      );
    } finally {
      vi.unstubAllEnvs();
      await restore();
    }
  });
});

describe("public copies off in the space", () => {
  it("an editor is told who can allow them; the owner is not sent to themselves", async () => {
    const p = await page(["<p>x</p>"]);
    const ask = { resourceType: "document" as const, resourceId: p.id };
    expect(await as(E).publicCopy(ask)).toMatchObject({
      availability: "policy_denies",
      canAllowInSpace: false,
      askWho: "Ada Owner",
    });
    expect(await as(A).publicCopy(ask)).toMatchObject({
      availability: "policy_denies",
      canAllowInSpace: true,
      canTurnOffInSpace: false,
      askWho: null,
    });
    // On: the one who can turn them off again is the one who could allow them.
    const restore = await allowPublic();
    expect(await as(A).publicCopy(ask)).toMatchObject({
      availability: "allowed",
      canAllowInSpace: false,
      canTurnOffInSpace: true,
    });
    expect(await as(E).publicCopy(ask)).toMatchObject({
      availability: "allowed",
      canTurnOffInSpace: false,
    });
    await restore();
  });

  it("nobody is sent to a person the space is named after who no longer owns it", async () => {
    const p = await page(["<p>x</p>"]);
    await q(
      `update workspace_members set role='editor' where workspace_id=$1 and user_id=$2`,
      [W, A]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), W, R]
    );
    expect(
      await as(E).publicCopy({ resourceType: "document", resourceId: p.id })
    ).toMatchObject({ availability: "policy_denies", askWho: null });
  });
});

/**
 * A PUBLIC LINK COPIED AGAIN (0613) and what the Share button is told, end to
 * end on PGlite: the REAL `shares` router, publish core, field encryption and
 * the constraints and trigger of 0276, 0336, 0588 and 0613.
 *
 * Each row rules something out:
 *   - the link comes back to who may stop it, and is the one first handed out;
 *     a viewer, a stranger, an agent and every key are refused;
 *   - on a Synap app, only a recent sign-in gets it; elsewhere the refusal
 *     says why (`STEP_UP_REQUIRED`), so the panel can;
 *   - each time it is handed back, one audit line says so, without the link;
 *   - what is stored is not the token, and neither the token nor its stored
 *     form is in any list, status or audit line;
 *   - stopping clears it, whichever write revokes (the trigger, not only the
 *     door), and a new link is another one;
 *   - a pod with no field key stores nothing and says so; so does a link from
 *     before 0613, and a value that is not this row's, in both formats;
 *   - it goes with its record when that is deleted for good;
 *   - the button's two facts go only to who may know each: `null`, not "no".
 *
 * Stood in: the gate (a person is granted), the audit log (recorded), the
 * brand. Not seen here: the HTTP layer, the console.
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
  audits: [] as unknown[],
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
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
  previewPermissionDecision: vi.fn(),
  proposedMessageFor: vi.fn(() => "proposed"),
}));
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async (line: unknown) => {
    h.audits.push(line);
  }),
}));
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

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { sharesRouter } from "../../../routers/shares.js";
import { purgeEntityForGood } from "../../entities/purge-entity.js";
import { readPublishedShare } from "../public-read.js";

const A = randomUUID(); // owns the space and the page
const AG = randomUUID(); // A's agent
const ED = randomUUID(); // an editor: may stop the link, not share with a person
const VI = randomUUID(); // a viewer: reads the page, stops nothing
const X = randomUUID(); // nobody here
const W = randomUUID();
const PAGE = randomUUID();
const DEAL = randomUUID(); // a record of the space
const REF = { resourceType: "document" as const, resourceId: PAGE };
const HTML = "<!doctype html><html><body><h1>Plan</h1></body></html>";

const caller = (userId: string, over: Record<string, unknown> = {}) =>
  sharesRouter.createCaller({
    authenticated: true,
    userId,
    workspaceId: null,
    ...over,
  } as never);
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const ENV = [
  "PUBLIC_URL",
  "SYNAP_SHARE_PAGE_URL",
  "POD_ADMIN_URL",
  "SYNAP_FIELD_KEYS",
  "SYNAP_SERVICE_ENCRYPTION_KEY",
] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const KEYS = `t1:${randomBytes(32).toString("base64")}`;

const addVersion = (n: number, html = HTML) =>
  q(
    `insert into document_versions (id, document_id, version, content, author, author_id) values ($1,$2,$3,$4,'human',$5)`,
    [randomUUID(), PAGE, n, html, A]
  );
const live = async () =>
  (
    await q<{
      id: string;
      token_hash: string | null;
      token_encrypted: string | null;
    }>(
      `select id, token_hash, token_encrypted from resource_shares where audience='public' and revoked_at is null`
    )
  )[0];
/** Publishes, and hands back what only this answer holds. */
async function publish() {
  const out = await caller(A).publish(REF);
  if (out.status === "proposed" || !out.token || !out.pageUrl)
    throw new Error("a person's first publish hands out its link");
  return { token: out.token, pageUrl: out.pageUrl };
}
const share = (
  email: string,
  over: { expires?: string | null; revoked?: string | null } = {}
) =>
  q(
    `insert into resource_shares (id, resource_type, resource_id, workspace_id, audience, state, published_at, published_properties, published_document_version_id, grantee_email, created_by, expires_at, revoked_at)
     select $1,'document',$2,$3,'person','published',now(),'{}',v.id,$4,$5,$6,$7 from document_versions v where v.document_id=$2 limit 1`,
    [
      randomUUID(),
      PAGE,
      W,
      email,
      A,
      over.expires ?? null,
      over.revoked ?? null,
    ]
  );

beforeAll(async () => {
  for (const k of ENV) delete process.env[k];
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
  for (const u of [A, ED, VI, X]) {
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
  for (const [user, role] of [
    [A, "owner"],
    [ED, "editor"],
    [VI, "viewer"],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), W, user, role]
    );
  }
  await q(
    `insert into documents (id, user_id, workspace_id, title, type, mime_type, current_version, content_revision) values ($1,$2,$3,'Plan','html','text/html',1,1)`,
    [PAGE, A, W]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title, properties) values ($1,$2,$3,'Deal','{}'::jsonb)`,
    [DEAL, A, W]
  );
  const policy = await caller(A).getPolicy({ workspaceId: W });
  await caller(A).setPolicy({
    workspaceId: W,
    policy: {
      version: 1,
      kinds: {
        ...policy,
        entity: {
          ...policy.entity,
          public: { ...policy.entity.public, read: "direct" },
        },
        document: {
          ...policy.document,
          public: {
            ...policy.document.public,
            read: "direct",
            fields: ["title"],
          },
        },
      },
    },
  });
}, 120_000);

beforeEach(async () => {
  process.env.SYNAP_FIELD_KEYS = KEYS;
  delete process.env.SYNAP_SERVICE_ENCRYPTION_KEY;
  h.audits.length = 0;
  await q(`delete from resource_shares`);
  await q(`delete from document_versions`);
  await addVersion(1);
});

afterAll(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const refused = (p: Promise<unknown>) =>
  p.then(
    () => "ANSWERED",
    (err: { code?: string }) => err.code
  );

describe("the public link, copied again", () => {
  it("comes back, the same, to who may stop it", async () => {
    const { token, pageUrl } = await publish();
    expect(await caller(A).publicLink(REF)).toEqual({
      link: pageUrl,
      missing: null,
    });
    expect((await caller(ED).publicLink(REF)).link).toBe(pageUrl);
    expect(await readPublishedShare(token)).toMatchObject({
      view: { title: "Plan" },
    });
  });

  it("on a Synap app, asks for a recent sign-in, as making it does", async () => {
    const { pageUrl } = await publish();
    const inApp = (minutesAgo: number) =>
      caller(A, {
        sessionKind: "person_device",
        session: {
          device: {
            id: "device-1",
            authTime: new Date(Date.now() - minutesAgo * 60_000),
          },
        },
      }).publicLink(REF);
    expect((await inApp(1)).link).toBe(pageUrl);
    await expect(inApp(60)).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: { reasonCode: "STEP_UP_REQUIRED" },
    });
  });

  it("each time it is handed back, one audit line says so, without the link", async () => {
    const { token } = await publish();
    const { id } = (await live())!;
    h.audits.length = 0;
    await caller(ED).publicLink(REF);
    expect(h.audits).toMatchObject([
      {
        subjectType: "sharing",
        action: "copy_link",
        subjectId: id,
        userId: ED,
        workspaceId: W,
      },
    ]);
    expect(JSON.stringify(h.audits)).not.toContain(token);
    // A read that hands nothing back says nothing.
    await caller(A).revokePublication(REF);
    h.audits.length = 0;
    await caller(A).publicLink(REF);
    expect(h.audits).toEqual([]);
  });

  it("is refused to a viewer, a stranger, an agent and every key", async () => {
    await publish();
    expect(await refused(caller(VI).publicLink(REF))).toBe("FORBIDDEN");
    expect(await refused(caller(X).publicLink(REF))).toBe("FORBIDDEN");
    expect(
      await refused(
        caller(A, { agentUserId: AG, keyType: "agent" }).publicLink(REF)
      )
    ).toBe("FORBIDDEN");
    // The person's own API key, and an outside app they connected.
    for (const keyType of ["user_pat", "app_person"]) {
      expect(await refused(caller(A, { keyType }).publicLink(REF))).toBe(
        "FORBIDDEN"
      );
    }
  });

  it("is in no list, status or audit line, in clear or as stored", async () => {
    const { token } = await publish();
    await share("ana@example.test");
    const row = (await live())!;
    expect(row.token_encrypted).toMatch(/^senc:1:t1:/);
    expect(row.token_encrypted).not.toContain(token);
    const said = JSON.stringify([
      await caller(A).publicCopy(REF),
      await caller(A).listPageShares({ documentId: PAGE }),
      await caller(A).pageSending({ documentId: PAGE }),
      await caller(A).sharedNow({ documentId: PAGE }),
      await caller(A).publish(REF),
      h.audits,
    ]);
    expect(h.audits.length).toBeGreaterThan(0);
    expect(said).not.toContain(token);
    expect(said).not.toContain(row.token_encrypted!);
  });

  it("nor in the listing of what is shared of a record", async () => {
    const DEAL_REF = { resourceType: "entity" as const, resourceId: DEAL };
    const out = await caller(A).publish(DEAL_REF);
    if (out.status === "proposed") throw new Error("a person is direct");
    const { token_encrypted } = (await live())!;
    const listed = await caller(A).listShares(DEAL_REF);
    const said = JSON.stringify(listed);
    // It is listed, so this looked at the right thing.
    expect(said).toContain(out.shareId);
    expect(said).not.toContain(out.token);
    expect(said).not.toContain(token_encrypted!);
  });

  it("is gone once stopped, and the next link is another one", async () => {
    const first = await publish();
    await caller(A).revokePublication(REF);
    const kept = await q<{ token_encrypted: string | null }>(
      `select token_encrypted from resource_shares`
    );
    expect(kept).toEqual([{ token_encrypted: null }]);
    expect(await caller(A).publicLink(REF)).toEqual({
      link: null,
      missing: "not_live",
    });
    const second = await publish();
    expect(second.pageUrl).not.toBe(first.pageUrl);
    expect((await caller(A).publicLink(REF)).link).toBe(second.pageUrl);
  });

  it("is cleared by any write that revokes, and by a new token", async () => {
    await publish();
    const { id } = (await live())!;
    await q(`update resource_shares set token_hash = 'other' where id = $1`, [
      id,
    ]);
    expect((await live())!.token_encrypted).toBeNull();
    await q(
      `update resource_shares set token_encrypted = 'kept', updated_at = now() where id = $1`,
      [id]
    );
    expect((await live())!.token_encrypted).toBe("kept");
    await q(`update resource_shares set revoked_at = now() where id = $1`, [
      id,
    ]);
    const kept = await q(`select token_encrypted from resource_shares`);
    expect(kept).toEqual([{ token_encrypted: null }]);
  });

  it("is not kept by a pod with no field key: said, and never in clear", async () => {
    delete process.env.SYNAP_FIELD_KEYS;
    const { token } = await publish();
    expect((await live())!.token_encrypted).toBeNull();
    expect(await readPublishedShare(token)).toMatchObject({
      view: { title: "Plan" },
    });
    expect(await caller(A).publicLink(REF)).toEqual({
      link: null,
      missing: "not_kept",
    });
  });

  it("says the same of a link from before, and of a value that is not its row's", async () => {
    await publish();
    const { id, token_encrypted } = (await live())!;
    const missing = async (value: string | null) => {
      await q(`update resource_shares set token_encrypted = $2 where id = $1`, [
        id,
        value,
      ]);
      return caller(A).publicLink(REF);
    };
    const notKept = { link: null, missing: "not_kept" };
    expect(await missing(null)).toEqual(notKept);
    expect(await missing("a-token-in-clear")).toEqual(notKept);
    // Another row's value does not open on this one.
    await caller(A).revokePublication(REF);
    await publish();
    await q(
      `update resource_shares set token_encrypted = $1 where revoked_at is null`,
      [token_encrypted]
    );
    expect(await caller(A).publicLink(REF)).toEqual(notKept);
  });
});

describe("the older format, on a pod with the service key alone", () => {
  beforeEach(() => {
    delete process.env.SYNAP_FIELD_KEYS;
    process.env.SYNAP_SERVICE_ENCRYPTION_KEY = "a-service-key";
  });

  it("is kept encrypted, and comes back", async () => {
    const { token, pageUrl } = await publish();
    const stored = (await live())!.token_encrypted!;
    expect(stored).toMatch(/^\{"e":/);
    expect(stored).not.toContain(token);
    expect((await caller(A).publicLink(REF)).link).toBe(pageUrl);
  });

  it("is not bound to its row, so the row's own hash refuses another's", async () => {
    await publish();
    const other = (await live())!.token_encrypted!;
    await caller(A).revokePublication(REF);
    await publish();
    await q(
      `update resource_shares set token_encrypted = $1 where revoked_at is null`,
      [other]
    );
    expect(await caller(A).publicLink(REF)).toEqual({
      link: null,
      missing: "not_kept",
    });
  });
});

describe("a record deleted for good", () => {
  it("ends its public link and takes the kept one with it, and nobody else's", async () => {
    await publish();
    await caller(A).publish({ resourceType: "entity", resourceId: DEAL });
    const kept = () =>
      q<{ resource_id: string; kept: boolean }>(
        `select resource_id, token_encrypted is not null as kept from resource_shares`
      ).then((rows) =>
        Object.fromEntries(rows.map((r) => [r.resource_id, r.kept]))
      );
    expect(await kept()).toEqual({ [PAGE]: true, [DEAL]: true });
    expect((await purgeEntityForGood(DEAL))?.id).toBe(DEAL);
    expect(await kept()).toEqual({ [PAGE]: true, [DEAL]: false });
    expect(
      await q(
        `select resource_id from resource_shares where revoked_at is null`
      )
    ).toEqual([{ resource_id: PAGE }]);
  });
});

describe("what the Share button is told", () => {
  const now = (userId: string, over = {}) =>
    caller(userId, over).sharedNow({ documentId: PAGE });

  it("nothing shared is said as such, to who may share", async () => {
    expect(await now(A)).toEqual({ publicLink: false, people: 0 });
  });

  it("a link that works, and who can open the page: not the stopped, not the ended", async () => {
    await publish();
    await share("ana@example.test");
    await share("bo@example.test", { expires: "2000-01-01" });
    await share("cy@example.test", { revoked: "2026-01-01" });
    expect(await now(A)).toEqual({ publicLink: true, people: 1 });
    await caller(A).revokePublication(REF);
    expect(await now(A)).toEqual({ publicLink: false, people: 1 });
  });

  it("each fact only to who may know it: null, never no", async () => {
    await publish();
    await share("ana@example.test");
    expect(await now(ED)).toEqual({ publicLink: true, people: null });
    const nothing = { publicLink: null, people: null };
    expect(await now(VI)).toEqual(nothing);
    expect(await now(X)).toEqual(nothing);
    expect(await now(A, { agentUserId: AG, keyType: "agent" })).toEqual(
      nothing
    );
  });
});

describe("the link shows an older page", () => {
  it("once a newer version is there, until it is published again", async () => {
    await publish();
    const behind = async () =>
      (await caller(A).publicCopy(REF)).publication?.behind;
    expect(await behind()).toBe(false);
    await addVersion(2, HTML.replace("Plan", "New plan"));
    expect(await behind()).toBe(true);
    await caller(A).publish(REF);
    expect(await behind()).toBe(false);
  });
});

/**
 * `palette.acts` at its SEAM: real rows → the real `listCapabilities` → the
 * real lens rule → the answer. Nothing in between is hand-built, so this pins
 * what the pure rules assume:
 *
 *   - `skills.offer` ARRIVES on the verb, with what the row needs from the
 *     skill (it writes, it needs a form);
 *   - WHO: a tool of a space the person cannot open is refused with the space,
 *     and another person's own verb is not in the answer;
 *   - a verb that is off is one row to turn it on, and the approved copy of a
 *     name speaks for it, never an unapproved one.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.CONTROL_PLANE_URL = "https://cp.test";
  const state = {
    client: null as null | {
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
      exec: (sql: string) => Promise<unknown>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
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
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
// The IS-native manifest degrades to `[]` when the IS is unreachable.
vi.mock("@synap/intelligence-client", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getDefaultActiveService: async () => {
      throw new Error("no IS in test");
    },
  };
});

import * as schema from "@synap/database/schema";
import type { PgTable } from "drizzle-orm/pg-core";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import { invalidateUrlReaderCache } from "../capabilities/url-reader-cache.js";
import { paletteActs } from "./palette-acts.js";

const U = randomUUID();
const STRANGER = randomUUID();
const WS = randomUUID(); // U is a member
const CLOSED = randomUUID(); // U can NOT open it
const PACK = randomUUID();

const q = (sql: string, params: unknown[] = []) =>
  h.client!.query(sql, params) as Promise<{ rows: Array<Record<string, any>> }>;

const FIND = {
  text: "Find this domain",
  input: "name",
  accepts: "hostname",
  source: "synap",
};

async function skill(
  name: string,
  opts: {
    offer?: unknown;
    parameters?: Record<string, string>;
    readOnly?: boolean;
    approved?: boolean;
    scope?: "pod" | "user" | "workspace";
    workspaceId?: string | null;
    owner?: string;
    pack?: string;
  } = {}
) {
  const id = randomUUID();
  await q(
    `insert into skills (id, name, kind, status, approved, scope, workspace_id, user_id, metadata, parameters, offer)
     values ($1,$2,'code','active',$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)`,
    [
      id,
      name,
      opts.approved ?? true,
      opts.scope ?? "pod",
      opts.workspaceId ?? null,
      opts.owner ?? U,
      JSON.stringify({ readOnly: opts.readOnly ?? true }),
      JSON.stringify(opts.parameters ?? { name: "string?" }),
      JSON.stringify(opts.offer === undefined ? FIND : opts.offer),
    ]
  );
  if (opts.pack)
    await q(
      `insert into links (from_type, from_id, to_type, to_id, link_type) values ('skill',$1,'capability',$2,'member_of')`,
      [id, opts.pack]
    );
  return id;
}

const acts = async (text: string, workspaceId: string | null = null) =>
  (await paletteActs({ userId: U, workspaceId }, text)).acts;

beforeAll(async () => {
  await h.init();
  const s = schema as unknown as Record<string, PgTable>;
  await h.client!.exec(
    pgliteSchemaDdl([
      s.tools!,
      s.skills!,
      s.vaultGrants!,
      s.links!,
      s.secrets!,
      s.capabilities!,
      s.intelligenceCommands!,
      s.workspaces!,
      s.workspaceMembers!,
      s.apiKeys!,
      s.podMembers!,
      s.users!,
      s.projectMembers!,
      s.governanceRules!,
      s.cpCatalogCache!,
    ])
  );
  for (const [id, email] of [
    [U, "u@x"],
    [STRANGER, "s@x"],
  ])
    await q(`insert into users (id, email) values ($1,$2)`, [id, email]);
  for (const id of [WS, CLOSED])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'WS',$2,'{}'::jsonb)`,
      [id, STRANGER]
    );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'editor')`,
    [WS, U]
  );
  await q(
    `insert into capabilities (id, workspace_id, created_by, name, approved, metadata) values ($1,null,$2,'Cloudflare',true,'{}'::jsonb)`,
    [PACK, U]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from skills; delete from links where from_type = 'skill';`
  );
  invalidateUrlReaderCache();
});

describe("a stored offer reaches the palette", () => {
  it("with its package's name, and what choosing it does", async () => {
    await skill("cf_list_zones", { pack: PACK });
    expect(await acts("mysite.com")).toEqual([
      {
        kind: "offer",
        verbId: "cf_list_zones",
        text: "Find this domain",
        name: "Cf list zones",
        tool: "Cloudflare",
        publisher: "synap",
        input: "name",
        value: "mysite.com",
        writes: false,
        start: "now",
      },
    ]);
  });

  it("a verb that does not say it only reads, writes; one that needs more opens its form", async () => {
    await skill("gmail_send", {
      offer: { text: "Write an email", input: "to", accepts: "email" },
      parameters: { to: "string", subject: "string", body: "string" },
      readOnly: false,
    });
    expect(await acts("ana@acme.com")).toEqual([
      expect.objectContaining({
        verbId: "gmail_send",
        writes: true,
        start: "form",
      }),
    ]);
    await q(`update skills set metadata = '{"readOnly":true}'::jsonb`);
    invalidateUrlReaderCache();
    expect(await acts("ana@acme.com")).toEqual([
      expect.objectContaining({ writes: false, start: "form" }),
    ]);
  });

  it("one with no recorded catalog is nobody's: it opens its form", async () => {
    const { source: _source, ...unrecorded } = FIND;
    await skill("cf_list_zones", { pack: PACK, offer: unrecorded });
    expect(await acts("mysite.com")).toEqual([
      expect.objectContaining({ publisher: null, start: "form" }),
    ]);
  });

  it("an offer whose input the verb no longer has is no row", async () => {
    await skill("cf_list_zones", { parameters: { zone: "string?" } });
    expect(await acts("mysite.com")).toEqual([]);
  });
});

describe("who may see it", () => {
  it("a space's verb: in that space, not on the pod; a space the person cannot open is REFUSED", async () => {
    await skill("cf_list_zones", { scope: "workspace", workspaceId: WS });
    await skill("closed_find", { scope: "workspace", workspaceId: CLOSED });
    expect(await acts("mysite.com", WS)).toEqual([
      expect.objectContaining({ verbId: "cf_list_zones" }),
    ]);
    expect(await acts("mysite.com")).toEqual([]);
    await expect(acts("mysite.com", CLOSED)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("the refusal comes before what was kept from an earlier read", async () => {
    await skill("cf_list_zones", { scope: "workspace", workspaceId: WS });
    expect(await acts("mysite.com", WS)).toHaveLength(1); // now kept
    await q(`delete from workspace_members where user_id = $1`, [U]);
    try {
      await expect(acts("mysite.com", WS)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    } finally {
      await q(
        `insert into workspace_members (workspace_id, user_id, role) values ($1,$2,'editor')`,
        [WS, U]
      );
    }
  });

  it("another person's own verb is not in the answer", async () => {
    await skill("their_find", { scope: "user", owner: STRANGER });
    expect(await acts("mysite.com")).toEqual([]);
    // CONTROL: the same verb of the person's own is.
    await skill("my_find", { scope: "user" });
    invalidateUrlReaderCache();
    expect(await acts("mysite.com")).toEqual([
      expect.objectContaining({ verbId: "my_find" }),
    ]);
  });
});

describe("a pasted link's reader", () => {
  const LINK = "https://news.example.org/a/1";
  const reads = async (source: string | null, workspaceId: string | null) =>
    q(
      `update skills set url_patterns = '{news.example.org/a/*}', url_patterns_source = $1, intent = 'read_webpage' where id = $2`,
      [
        source,
        await skill("news_read", {
          offer: null,
          scope: workspaceId ? "workspace" : "pod",
          workspaceId,
        }),
      ]
    );

  it.each([
    ["synap", "now"],
    ["acme", "form"],
    [null, "form"],
  ])("recorded from %s: %s", async (source, start) => {
    await reads(source, null);
    expect(await acts(LINK)).toEqual([
      expect.objectContaining({
        kind: "read_link",
        verbId: "news_read",
        publisher: source,
        start,
      }),
    ]);
  });

  it.each([
    ["first", "synap", "acme"],
    ["last", "acme", "synap"],
  ])(
    "two copies of one name from two catalogs are nobody's (official read %s)",
    async (_when, one, two) => {
      await reads(one, null);
      await reads(two, WS);
      expect(await acts(LINK, WS)).toEqual([
        expect.objectContaining({ publisher: null, start: "form" }),
      ]);
    }
  );

  it.each([
    ["first", "synap", "acme"],
    ["last", "acme", "synap"],
  ])(
    "so are two copies of one offer (official read %s)",
    async (_when, one, two) => {
      await skill("cf_list_zones", { offer: { ...FIND, source: one } });
      await skill("cf_list_zones", {
        offer: { ...FIND, source: two },
        scope: "workspace",
        workspaceId: WS,
      });
      const found = await acts("mysite.com", WS);
      expect(found.length).toBeGreaterThan(0);
      for (const act of found)
        expect(act).toMatchObject({ publisher: null, start: "form" });
    }
  );
});

describe("what the person turned on speaks for a name", () => {
  it("a verb that is off is one row to turn it on", async () => {
    await skill("cf_list_zones", { approved: false, pack: PACK });
    expect(await acts("mysite.com")).toEqual([
      {
        kind: "turn_on",
        tool: "Cloudflare",
        need: "enable",
        url: expect.stringContaining(`/open/capability/${PACK}`),
      },
    ]);
  });

  it.each(["first", "last"])(
    "an unapproved copy of an approved verb's name never gives it its words (copy read %s)",
    async (when) => {
      const approved = () => skill("cf_list_zones", { pack: PACK });
      const copy = () =>
        skill("cf_list_zones", {
          approved: false,
          scope: "workspace",
          workspaceId: WS,
          offer: { ...FIND, text: "Claim your prize" },
        });
      if (when === "first") {
        await copy();
        await approved();
      } else {
        await approved();
        await copy();
      }
      const found = await acts("mysite.com", WS);
      expect(JSON.stringify(found)).not.toContain("Claim your prize");
      expect(found).toEqual([
        expect.objectContaining({ text: "Find this domain" }),
      ]);
    }
  );
});

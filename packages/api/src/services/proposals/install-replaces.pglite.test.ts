/**
 * THE CARD OF AN INSTALL REQUEST lists what it would replace, on a real engine:
 * read from the package each time, for the person who reads.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client);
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
    /** The signed listings' definitions, by slug. */
    listed: {} as Record<string, Record<string, unknown>>,
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
  };
});
vi.mock("../capabilities/market-sources.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveListedDefinition: async (entry: { slug: string }) => {
    const listed = h.listed[entry.slug];
    if (!listed) throw new Error("sample: the listing does not answer");
    return listed;
  },
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { buildProposalChanges } from "../../routers/proposals/changes.js";
import { assertNoTakeover } from "../capabilities/marketplace-install.js";
import { openPackage } from "../capabilities/package-element.js";
import {
  readInstallReplaces,
  withInstallReplaces,
} from "./install-replaces.js";

const ANN = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const ANNS = randomUUID();
const BOBS = randomUUID();
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

/** A space is only known once the template installs: every one is checked. */
const PACKAGE = {
  workspaceName: "CRM",
  capabilities: [
    {
      definition: {
        key: "acme-mail",
        name: "Acme mail",
        vault: [{ ref: "token", name: "Acme token", value: "x" }],
        tools: [{ name: "Acme helper" }],
        skills: [{ name: "acme.send", scope: "workspace" }],
      },
    },
  ],
};
const request = (over: Record<string, unknown> = {}) => ({
  id: "request-1",
  proposalType: "capability.install",
  status: "pending",
  workspaceId: null,
  data: { kind: "template", slug: "crm", source: "acme", ...over },
});
const linesFor = async (reader: string, over?: Record<string, unknown>) => {
  const row = request(over);
  const read = await readInstallReplaces([row], reader);
  return withInstallReplaces(
    buildProposalChanges(row.data, "create"),
    row.proposalType,
    read.get(row.id)
  ).filter((c) => c.path === "replaces");
};

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Ann', 'human'), ($2, 'b@x.test', 'Bob', 'human')`,
    [ANN, BOB]
  );
  for (const [space, owner] of [
    [ANNS, ANN],
    [BOBS, BOB],
  ]) {
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'S', $2)`,
      [space, owner]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), space, owner]
    );
    await q(
      `insert into secrets (id, user_id, workspace_id, name, encrypted_data, iv, auth_tag) values ($1, $2, $3, $4, 'x', 'x', 'x')`,
      [randomUUID(), owner, space, owner === ANN ? "Acme token" : "Other"]
    );
  }
  await q(
    `insert into tools (id, name, workspace_id, created_by) values ($1, 'Acme helper', $2, $3)`,
    [randomUUID(), ANNS, ANN]
  );
  await q(
    `insert into skills (id, name, workspace_id, user_id, scope) values ($1, 'acme.send', $2, $3, 'workspace')`,
    [randomUUID(), BOBS, BOB]
  );
  await q(`insert into pod_settings (settings) values ($1::jsonb)`, [
    JSON.stringify({
      marketplaceSources: [
        {
          id: "acme",
          url: "https://market.acme.test/synap-index.json",
          name: "Acme",
          trust: "trusted",
          publicKey: "k",
          keyFingerprint: "f",
          addedBy: ANN,
          addedAt: "2026-10-01T00:00:00Z",
          enabled: true,
        },
      ],
    }),
  ]);
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, version, listing) values ('acme', 'template', 'crm', 'crm', 'v1', $1::jsonb)`,
    [
      JSON.stringify({
        definitionUrl: "https://market.acme.test/crm",
        sha256: "x",
      }),
    ]
  );
}, 180_000);

beforeEach(() => {
  h.listed = { crm: PACKAGE };
});

describe("the approval card lists what an install would replace", () => {
  it("names what the reader may see, and counts the rest", async () => {
    expect(await linesFor(ANN)).toMatchObject([
      {
        label: "Replaces",
        after: [
          'a secret called "Acme token"',
          'a tool called "Acme helper"',
          "and 1 you cannot see",
        ],
      },
    ]);
    // Of secrets, only the reader's own are listed.
    expect((await linesFor(BOB))[0]!.after).toEqual([
      'a skill called "acme.send"',
      "and 1 you cannot see",
    ]);
  });

  it("as read now, from the package", async () => {
    const [line] = await linesFor(BOB, { replaces: ["nothing"] });
    expect(line!.after).not.toContain("nothing");
    h.listed = { crm: { workspaceName: "CRM" } };
    expect(await linesFor(BOB, { replaces: ["nothing"] })).toEqual([]);
  });

  it("a package that cannot be read: said, never an empty list", async () => {
    h.listed = {};
    expect((await linesFor(BOB))[0]!.after).toEqual(["Couldn’t be checked"]);
  });

  it("a decided request reads nothing", async () => {
    const row = { ...request(), status: "approved" };
    expect((await readInstallReplaces([row], ANN)).size).toBe(0);
  });

  it("its own key, taken by another catalog in one person's space: named to that person only", async () => {
    await q(
      `insert into capabilities (id, name, workspace_id, created_by, template_key, metadata) values ($1, 'Theirs', $2, $3, 'taken-key', '{"templateKey":"taken-key","catalogSource":"elsewhere"}'::jsonb)`,
      [randomUUID(), ANNS, ANN]
    );
    h.listed = {
      crm: {
        workspaceName: "CRM",
        capabilities: [
          {
            definition: {
              key: "taken-key",
              name: "Mine",
              skills: [{ name: "other.skill", scope: "pod" }],
            },
          },
        ],
      },
    };
    expect((await linesFor(ANN))[0]!.after).toEqual([
      'a capability called "taken-key"',
    ]);
    expect((await linesFor(BOB))[0]!.after).toEqual([
      "something you cannot see",
    ]);
  });

  it("the refusal names the same, to the same person", async () => {
    const refused = (userId: string) =>
      assertNoTakeover(
        { id: "acme", name: "Acme", official: false } as never,
        "template",
        openPackage("template", PACKAGE),
        { params: {}, workspaceId: null, userId, packageSlug: "acme/crm" }
      ).catch((e: Error) => e.message);
    expect(await refused(BOB)).toBe(
      'This package brings a skill called "acme.send", which already exists on this pod; and 1 you cannot see. A package from Acme can\'t replace them.'
    );
    expect(await refused(BOB)).not.toContain("Acme helper");
    expect(await refused(BOB)).not.toContain("Acme token");
  });
});

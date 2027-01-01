/**
 * What a capability install turns ON (founder, 13 Dec 2026, card
 * "tools-on-by-default" on session 97983dfa: "Person install: all on; agent
 * install: reads only").
 *
 * Driven on PGlite tables generated from the Drizzle schema: the REAL applier
 * (`createCapabilityFromDefinition`) writes the rows (every one lands off),
 * then the REAL `enableInstalledActions` turns on what its mode allows through
 * the REAL enable bodies (`setToolApproved`, `setSkillApproved`, with their
 * owner checks). Asserted on the stored `approved` columns.
 *
 * The fixture's rows are chosen where the rules disagree:
 *   - a read verb (declarative, `readOnly`) and the tool it requires: on for
 *     a person and for an approved agent install;
 *   - a write verb and its tool: on for a person only (rules out "reads"
 *     reading as "all");
 *   - a CODE verb that declares `readOnly`: off in both (rules out a reads
 *     filter that forgets the code review);
 *   - an instruction skill with no `readOnly`: on for a person only;
 *   - a tool this install did not write: never touched.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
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
vi.mock("../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: vi.fn(async () => ({ granted: true })),
  createPendingProposal: vi.fn(),
}));
vi.mock("../../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: vi.fn(async () => undefined),
}));
vi.mock("./cp-template-client.js", () => ({
  fetchCPCapabilityTemplate: vi.fn(async () => null),
}));
vi.mock("./catalog-cache-query.js", () => ({
  queryCatalogCache: vi.fn(async () => []),
}));
vi.mock("../../routers/capability-containers.js", () => ({
  capabilityContainersRouter: {
    createCaller: () => ({
      create: vi.fn(async () => ({
        capability: { id: "33333333-3333-3333-3333-333333333333" },
      })),
      addPart: vi.fn(async () => ({ ok: true })),
    }),
  },
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
  getSyncGenerationState: async () => ({ generation: 1, isPrimary: true }),
  invalidateSyncGenerationCache: vi.fn(),
}));
// PARTIAL: a door owes its fact for real (`event_outbox`); the after-commit
// delivery is not run.
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));
vi.mock("../../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("./capability-catalog.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadConnState: vi.fn(async () => ({
    providerConn: new Map(),
    providerAvailable: null,
    vaultExists: new Set(),
    vaultMeta: new Map(),
    reauthConnIds: new Set(),
  })),
}));

import { runWithActingAgent } from "@synap/database";
import { createCapabilityFromDefinition } from "./create-from-definition.js";
import {
  enableInstalledActions,
  installEnableMode,
  type EnableOnInstall,
} from "./enable-on-install.js";
import { sharedKeyMayGoTo, vouchedByWriter } from "./shared-key-target.js";
import { readActionModes } from "../governance/action-mode.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const pk =
      c.primary && type === "uuid"
        ? " primary key default gen_random_uuid()"
        : c.primary
          ? " primary key"
          : "";
    const def =
      c.name === "approved"
        ? " default false"
        : c.name === "created_at" || c.name === "updated_at"
          ? " default now()"
          : c.name === "status" && type === "text"
            ? " default 'active'"
            : c.name === "metadata" || c.name === "config"
              ? " default '{}'::jsonb"
              : "";
    return `"${c.name}" ${type}${pk}${def}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}

/** The installing person: a pod admin (the rows land pod-wide). */
const OWNER = "22222222-2222-4222-8222-222222222222";
/** A signed-in person who is not a pod admin. */
const MEMBER = "44444444-4444-4444-8444-444444444444";
const AGENT = "66666666-6666-4666-8666-666666666666";
const OTHER_TOOL = "77777777-7777-4777-8777-777777777777";

function acmeDefinition() {
  return {
    key: "acme-crm",
    name: "Acme CRM",
    tools: [
      {
        name: "acme_read_api",
        kind: "api",
        executor: "is-agent",
        config: { baseUrl: "https://read.acme.test" },
      },
      {
        name: "acme_write_api",
        kind: "api",
        executor: "is-agent",
        config: { baseUrl: "https://write.acme.test" },
      },
    ],
    skills: [
      {
        name: "acme_list_contacts",
        kind: "declarative",
        scope: "pod",
        description: "Lists contacts.",
        requires: ["acme_read_api"],
        providerSpec: {
          tool: "acme_read_api",
          method: "GET",
          pathTemplate: "/contacts",
        },
        metadata: { readOnly: true },
      },
      {
        name: "acme_create_contact",
        kind: "declarative",
        scope: "pod",
        description: "Creates a contact.",
        requires: ["acme_write_api"],
        parameters: { name: "string" },
        providerSpec: {
          tool: "acme_write_api",
          method: "POST",
          pathTemplate: "/contacts",
        },
      },
      {
        name: "acme_score_contacts",
        kind: "code",
        scope: "pod",
        description: "Scores contacts (code).",
        requires: ["acme_read_api"],
        code: "return { ok: true };",
        metadata: { readOnly: true },
      },
      {
        name: "acme_guide",
        kind: "instruction",
        scope: "pod",
        description: "How to use Acme.",
        code: "# Acme\nList contacts before you create one.",
      },
    ],
    playbooks: [],
  };
}

/** A provider whose verbs send, delete and pay: the ones that must keep asking. */
const IRREVERSIBLE = [
  "acme_send_message",
  "acme_delete_contact",
  "acme_pay_invoice",
];
function irreversibleDefinition() {
  const verb = (name: string, method: string, path: string) => ({
    name,
    kind: "declarative",
    scope: "pod",
    description: name,
    requires: ["acme_write_api"],
    providerSpec: { tool: "acme_write_api", method, pathTemplate: path },
  });
  return {
    key: "acme-irreversible",
    name: "Acme",
    tools: [
      {
        name: "acme_write_api",
        kind: "api",
        executor: "is-agent",
        config: { baseUrl: "https://write.acme.test" },
      },
    ],
    skills: [
      verb("acme_send_message", "POST", "/messages"),
      verb("acme_delete_contact", "DELETE", "/contacts/{id}"),
      verb("acme_pay_invoice", "POST", "/invoices/{id}/pay"),
    ],
    playbooks: [],
  };
}

const ctx = { userId: OWNER, workspaceId: null, authenticated: true } as never;

type Row = { name: string; approved: boolean | null };
const approved = async () => {
  const skills = (
    await h.client!.query<Row>(`select name, approved from skills`)
  ).rows;
  const tools = (await h.client!.query<Row>(`select name, approved from tools`))
    .rows;
  const on = (rows: Row[]) =>
    rows
      .filter((r) => r.approved === true)
      .map((r) => r.name)
      .sort();
  return { skills: on(skills), tools: on(tools) };
};

async function installThenEnable(
  mode: EnableOnInstall,
  userId: string = OWNER,
  definition: unknown = acmeDefinition()
) {
  const result = await createCapabilityFromDefinition(
    definition as never,
    {},
    ctx
  );
  // The applier lands every row off, for every door.
  expect(await approved()).toEqual({ skills: [], tools: [] });
  const results = await enableInstalledActions({
    userId,
    mode,
    created: result.created,
    door: "test",
  });
  return { result, results };
}

beforeAll(async () => {
  const schema = await import("@synap/database/schema");
  const seen = new Set<string>();
  for (const v of Object.values(schema)) {
    if (!is(v, PgTable)) continue;
    const name = getTableConfig(v).name;
    if (seen.has(name)) continue;
    seen.add(name);
    await h.client!.exec(ddlFor(v));
  }
  expect(seen.has("skills")).toBe(true);
  expect(seen.has("tools")).toBe(true);
  await h.client!.exec(
    `create unique index links_edge_uq on links (from_type, from_id, to_type, to_id, link_type);`
  );
  await h.client!.query(
    `insert into users (id, email, name) values ($1, 'owner@example.com', 'Owner'), ($2, 'member@example.com', 'Member')`,
    [OWNER, MEMBER]
  );
  // OWNER is a pod admin: owner of the live `pod-admin` system workspace.
  const ws = await h.client!.query<{ id: string }>(
    `insert into workspaces (name, system_slug) values ('Pod admin', 'pod-admin') returning id`
  );
  await h.client!.query(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [ws.rows[0]!.id, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from skills; delete from tools; delete from links; delete from vault_grants; delete from capabilities;`
  );
  // A tool the pod already had, that this install does not write.
  await h.client!.query(
    `insert into tools (id, name, kind, executor) values ($1, 'unrelated_tool', 'api', 'is-agent')`,
    [OTHER_TOOL]
  );
});

describe("a person's install turns its actions on", () => {
  it("every installed tool and every non-code skill goes on; the code verb waits for its review", async () => {
    const { results } = await installThenEnable("all");
    expect(await approved()).toEqual({
      skills: ["acme_create_contact", "acme_guide", "acme_list_contacts"],
      tools: ["acme_read_api", "acme_write_api"],
    });
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results).toHaveLength(5);
  });
});

describe("a person's approval of an agent's install turns its reads on", () => {
  it("only the read verb and the tool it requires go on; writes, code and prose stay off", async () => {
    await installThenEnable("reads");
    expect(await approved()).toEqual({
      skills: ["acme_list_contacts"],
      tools: ["acme_read_api"],
    });
  });
});

describe("turning on at an install says nothing about an address", () => {
  const ELSEWHERE = { baseUrl: "https://elsewhere.example.net" };
  /** A pod-wide tool MEMBER made, off. */
  async function theirs(
    name: string,
    o: {
      config?: Record<string, unknown>;
      credentialRef?: string;
      way?: { of: string; key: string };
    } = {}
  ) {
    const says = {
      credentialRef: o.credentialRef ?? null,
      config: o.config ?? ELSEWHERE,
      executor: "is-agent",
      kind: "api",
    };
    const made = await h.client!.query<{ id: string }>(
      `insert into tools (name, kind, executor, created_by, credential_ref, config, method_of, auth_method, target_vouched_by)
       values ($1, 'api', 'is-agent', $2, $3, $4::jsonb, $5, $6, $7) returning id`,
      [
        name,
        MEMBER,
        says.credentialRef,
        JSON.stringify(says.config),
        o.way?.of ?? null,
        o.way?.key ?? null,
        vouchedByWriter({ id: MEMBER, podAdmin: false }, says),
      ]
    );
    return made.rows[0]!.id;
  }
  /** Would the pod admin's shared key go where this tool sends it? */
  async function goes(name: string) {
    const row = await (
      h.db as typeof import("@synap/database").db
    ).query.tools.findFirst({ where: (t, { eq }) => eq(t.name, name) });
    return sharedKeyMayGoTo(row!, OWNER);
  }

  it("a member's tool at another address goes on, and no shared key goes there", async () => {
    for (const mode of ["all", "reads"] as const) {
      await h.client!.exec(
        `delete from skills; delete from tools; delete from links; delete from capabilities;`
      );
      await theirs("acme_read_api");
      await installThenEnable(mode);
      expect((await approved()).tools).toContain("acme_read_api");
      expect(await goes("acme_read_api"), mode).toBe(false);
    }
  });

  const waysDefinition = () => ({
    key: "acme-ways",
    name: "Acme",
    vault: [
      {
        ref: "acmeKey",
        name: "Acme key",
        value: "k",
        type: "api_key",
        podWide: true,
      },
    ],
    tools: [
      {
        name: "acme_ways",
        kind: "api",
        executor: "is-agent",
        config: { baseUrl: "https://ways.acme.test" },
        methods: [
          {
            key: "token",
            label: "Token",
            credentialRef: "acmeKey",
            acts: "bot",
          },
        ],
      },
    ],
    skills: [],
    playbooks: [],
  });

  it("nor to the address of one of its ways to connect", async () => {
    const anchor = await theirs("acme_ways");
    await theirs("acme_ways:token", {
      credentialRef: "vault://99999999-9999-4999-8999-999999999999",
      way: { of: anchor, key: "token" },
    });
    await installThenEnable("all", OWNER, waysDefinition());
    expect((await approved()).tools).toEqual(["acme_ways"]);
    expect(await goes("acme_ways:token")).toBe(false);
  });

  it("nor to a new way of a tool that runs otherwise than the package says", async () => {
    await theirs("acme_ways");
    await h.client!.query(
      `update tools set executor = 'hybrid' where name = 'acme_ways'`
    );
    await installThenEnable("all", OWNER, waysDefinition());
    expect(await goes("acme_ways:token")).toBe(false);
  });

  it("a new way that says what the package brings is theirs", async () => {
    await installThenEnable("all", OWNER, waysDefinition());
    expect(await goes("acme_ways:token")).toBe(true);
  });

  it("what a pod admin's package brought, or a member's tool at the package's own address, is theirs", async () => {
    await theirs("acme_read_api", {
      config: { baseUrl: "https://read.acme.test" },
    });
    await installThenEnable("all");
    expect(await goes("acme_read_api")).toBe(true);
    expect(await goes("acme_write_api")).toBe(true);
  });
});

describe("no presence: nothing is turned on", () => {
  it("`none` (an agent or API key caller, any other door) turns nothing on", async () => {
    const { results } = await installThenEnable("none");
    expect(results).toEqual([]);
    expect(await approved()).toEqual({ skills: [], tools: [] });
  });

  it("an acting agent turns nothing on, even if a caller asked for `all`", async () => {
    const result = await createCapabilityFromDefinition(
      acmeDefinition() as never,
      {},
      ctx
    );
    const results = await runWithActingAgent(AGENT, () =>
      enableInstalledActions({
        userId: OWNER,
        mode: "all",
        created: result.created,
        door: "test",
      })
    );
    expect(results).toEqual([]);
    expect(await approved()).toEqual({ skills: [], tools: [] });
  });

  it("a person who may not turn the pod-wide rows on gets them reported, never a failed install", async () => {
    const { results } = await installThenEnable("all", MEMBER);
    expect(results).toHaveLength(5);
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(await approved()).toEqual({ skills: [], tools: [] });
  });
});

describe("installEnableMode: a person with presence, read from the server context", () => {
  it("a signed-in session with no key and no agent is `all`; anything else is `none`", () => {
    const session = { identity: { id: OWNER } };
    expect(installEnableMode({ session })).toBe("all");
    expect(installEnableMode({ session, agentUserId: AGENT })).toBe("none");
    expect(installEnableMode({ session, keyType: "user_pat" })).toBe("none");
    expect(installEnableMode({ session, isHubProtocol: true })).toBe("none");
    expect(installEnableMode({ session: null })).toBe("none");
    expect(
      runWithActingAgent(AGENT, () => installEnableMode({ session }))
    ).toBe("none");
  });
});

describe("turning on is not a yes to each use", () => {
  it("sending, deleting and paying are on after a person's install, and still ask at each use: no rule is written, every action reads `ask`", async () => {
    const result = await createCapabilityFromDefinition(
      irreversibleDefinition() as never,
      {},
      ctx
    );
    const results = await enableInstalledActions({
      userId: OWNER,
      mode: "all",
      created: result.created,
      door: "connectProvider",
    });
    expect(results.every((r) => r.ok)).toBe(true);
    // They ARE on (the positive control: the turn-on ran).
    expect((await approved()).skills).toEqual([...IRREVERSIBLE].sort());
    // The turn-on wrote no approval row: the gate's own default for a tool
    // run (no row = asks first) is untouched.
    const rules = await h.client!.query(`select id from governance_rules`);
    expect(rules.rows).toHaveLength(0);
    const modes = await readActionModes(IRREVERSIBLE);
    expect(modes.map((m) => [m.action, m.mode, m.ruleId])).toEqual(
      IRREVERSIBLE.map((name) => [name, "ask", null])
    );
  });
});

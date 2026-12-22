/**
 * THE CODE-HOST CREDENTIAL (`code-host://github`, design fa4dc38b, slice BE3),
 * driven through the REAL `triggerProviderAction` (and, for the list verb,
 * the real `executeProviderVerb`) on PGlite tables derived from the schema.
 *
 * Rules out:
 *   - a read asking a write level, or a read-only verb's call asking push
 *     (the purpose selection: a token that can write, handed to a read);
 *   - a write asking more than its path needs, or asking a read pass;
 *   - a token minted per call while a valid one is cached, and a token reused
 *     inside its last 5 minutes;
 *   - a person with no verified connection, a mint switched off, a budget
 *     spent, answered as an empty result instead of a typed refusal;
 *   - the token reaching a result;
 *   - `nango://github` routed to the code host (Nango stays refused for
 *     GitHub: the broker's refusal comes back as before, no token is minted).
 *
 * Real: the dispatcher, the scheme table, the credential module, the CP
 * client (`requestInstallationToken`, `readCodeHostConnections`), the tools
 * and skills rows. Stubbed: the database handle (PGlite), the pod's Control
 * Plane URL and credential, `fetch` (the Control Plane), `safePublicFetch`
 * (GitHub), the gate (run), the broker, the audit append.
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
import type { PgTable } from "drizzle-orm/pg-core";

vi.setConfig({ testTimeout: 60_000 });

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
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    /** GitHub API calls (through the pinned fetch). */
    github: [] as Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
    }>,
    /** Calls the broker proxied (a `nango://` tool). */
    proxied: [] as string[],
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return {
    ...actual,
    db,
    getDb: async () => db,
    readPodEnrollment: () => ({
      podId: "pod-1",
      kid: "k",
      issuer: null,
      controlPlaneUrl: null,
      enrolledAt: null,
    }),
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer pod-signed" },
      bearer: "pod-signed",
    }),
  };
});
vi.mock("@synap-core/core/control-plane-url", () => ({
  controlPlaneBaseUrl: () => "https://cp.test",
}));
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: async (
    url: string,
    init: { method?: string; headers?: Record<string, string> }
  ) => {
    h.github.push({
      url,
      method: init.method ?? "GET",
      headers: init.headers ?? {},
    });
    return new Response(
      JSON.stringify([{ number: 7, title: "Ship it", state: "open" }]),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  },
}));
vi.mock("./index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveBroker: async () => ({
    ok: true,
    broker: {
      listConnectionsResult: async () => ({
        ok: true,
        connections: [
          {
            provider: "github",
            connectionId: "conn-github",
            createdAt: new Date(),
          },
        ],
      }),
      getConnectionResult: async () => ({ ok: true, connection: null }),
      // The CP broker refuses GitHub (CP #97).
      proxyRequest: async (req: { providerConfigKey: string }) => {
        h.proxied.push(req.providerConfigKey);
        return {
          status: 409,
          headers: {},
          body: {
            code: "INTEGRATION_NOT_OFFERED",
            error: "This control plane does not broker github.",
          },
        };
      },
    },
  }),
}));
vi.mock("../services/capabilities/gate-capability-execution.js", () => ({
  gateCapabilityExecution: async () => ({ decision: "run" }),
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async () => ({ id: "proposal-1" }),
}));
vi.mock("../utils/domain-mutation.js", () => ({
  recordDomainMutation: async () => undefined,
}));

import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import { triggerProviderAction } from "./external-dispatch.js";
import { executeProviderVerb } from "../services/capabilities/execute-provider-verb.js";
import { __resetCodeHostTokenCacheForTests } from "./code-host-credential.js";

const OWNER = "22222222-2222-4222-8222-222222222222";
const READ_ONLY_VERB = "66666666-6666-4666-8666-666666666666";
const WRITE_VERB = "77777777-7777-4777-8777-777777777777";
const TOKEN = "ghs_code_host_TOKEN_never_in_a_result";

type CpCall = { url: string; method: string; body: any };
let cpCalls: CpCall[];
/** The mint's answer: a function so a test can expire tokens. */
let mintAnswer: () => { status: number; body: unknown };
let connectionsAnswer: { status: number; body: unknown };

const sql = async <T>(text: string, params: unknown[] = []) =>
  (await h.client!.query<T>(text, params)).rows;

beforeAll(async () => {
  await h.init();
  for (const t of [schema.tools, schema.secrets, schema.links, schema.skills])
    await h.client!.exec(pgliteTableDdl(t as unknown as PgTable));
  await sql(
    `insert into tools (name, kind, created_by, executor, approved, credential_ref)
     values ('github', 'provider', $1, 'is-agent', true, 'code-host://github'),
            ('github-nango', 'provider', $1, 'is-agent', true, 'nango://github')`,
    [OWNER]
  );
  await sql(
    `insert into skills (id, name, metadata) values
       ($1, 'github_job_log_tail', '{"readOnly": true}'::jsonb),
       ($2, 'github_mark_ready', '{"verbType": "write"}'::jsonb)`,
    [READ_ONLY_VERB, WRITE_VERB]
  );

  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    cpCalls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    const answer = url.includes("/github/installation-token")
      ? mintAnswer()
      : connectionsAnswer;
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

beforeEach(() => {
  __resetCodeHostTokenCacheForTests();
  cpCalls = [];
  h.github = [];
  h.proxied = [];
  mintAnswer = () => ({
    status: 200,
    body: { token: TOKEN, expiresAt: inAnHour() },
  });
  connectionsAnswer = {
    status: 200,
    body: {
      connected: true,
      connections: [
        {
          provider: "github",
          host: "github.com",
          installationId: "1",
          account: { login: "Synap-core", type: "Organization" },
          verifiedAs: "owner",
          connectedAs: "antoine",
          verifiedAt: "2026-12-20T00:00:00.000Z",
          repositories: {
            selection: "selected",
            names: ["Synap-core/backend", "Synap-core/app-bases"],
            truncated: false,
          },
        },
      ],
    },
  };
});

const mints = () =>
  cpCalls.filter((c) => c.url.endsWith("/github/installation-token"));

const call = (p: {
  method: string;
  path: string;
  verb?: string;
  verbAct?: { skillId: string; toolIds: string[] };
  provider?: string;
}) =>
  triggerProviderAction({
    userId: OWNER,
    provider: p.provider ?? "code-host://github",
    method: p.method,
    path: p.path,
    ...(p.method === "GET" ? {} : { body: { draft: false } }),
    ...(p.verb ? { verb: p.verb } : {}),
    ...(p.verbAct ? { verbAct: p.verbAct } : {}),
  });

describe("code-host://github: which pass a call asks", () => {
  it("a read verb asks purpose read with read levels, and never a write level", async () => {
    const r = await call({
      method: "GET",
      path: "/repos/Synap-core/backend/pulls?state=open",
      verb: "github_pr_list",
    });
    expect(r.success).toBe(true);
    expect(mints()).toHaveLength(1);
    const asked = mints()[0]!;
    expect(asked.url).toBe(
      "https://cp.test/pods/pod-1/github/installation-token"
    );
    expect(asked.body.purpose).toBe("read");
    expect(asked.body.podUserId).toBe(OWNER);
    expect(asked.body.repositories).toEqual(["Synap-core/backend"]);
    const levels = Object.values(asked.body.permissions ?? {});
    expect(levels.length).toBeGreaterThan(0);
    expect(levels.every((l) => l === "read")).toBe(true);
    // The call went to GitHub's API with the token, and only there.
    expect(h.github).toHaveLength(1);
    expect(h.github[0]!.url).toBe(
      "https://api.github.com/repos/Synap-core/backend/pulls?state=open"
    );
    expect(h.github[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it("a verb that declares itself read-only asks a read pass even for a POST, over its installation's repositories when the path names none", async () => {
    const r = await call({
      method: "POST",
      path: "/graphql",
      verbAct: { skillId: READ_ONLY_VERB, toolIds: [] },
    });
    expect(r.success).toBe(true);
    const asked = mints()[0]!;
    expect(asked.body.purpose).toBe("read");
    expect(
      Object.values(asked.body.permissions ?? {}).every((l) => l === "read")
    ).toBe(true);
    expect(asked.body.repositories).toEqual([
      "Synap-core/backend",
      "Synap-core/app-bases",
    ]);
  });

  it("a write asks push with only the permission its path needs; the same verb's reads ask read", async () => {
    const verbAct = { skillId: WRITE_VERB, toolIds: [] };
    await call({
      method: "PUT",
      path: "/repos/Synap-core/app-bases/pulls/9/merge",
      verbAct,
    });
    await call({
      method: "POST",
      path: "/repos/Synap-core/app-bases/pulls",
      verbAct,
    });
    await call({
      method: "GET",
      path: "/repos/Synap-core/app-bases/commits/abc/check-runs",
      verbAct,
    });
    const [merge, open, checks] = mints();
    // A push names no purpose (absent is push, the contract before CP3).
    expect(merge!.body.purpose).toBeUndefined();
    expect(merge!.body.permissions).toEqual({ contents: "write" });
    expect(open!.body.purpose).toBeUndefined();
    expect(open!.body.permissions).toEqual({ pull_requests: "write" });
    expect(checks!.body.purpose).toBe("read");
  });

  it("an issue write asks push with exactly issues: write; a review comment keeps pull_requests: write", async () => {
    // One mint per call: the cache would otherwise serve the second issue
    // write with the first one's token (same person, permission, repository).
    const permissionsOf = async (method: string, path: string) => {
      __resetCodeHostTokenCacheForTests();
      cpCalls = [];
      const r = await call({ method, path });
      expect(r.success, path).toBe(true);
      expect(mints(), path).toHaveLength(1);
      expect(mints()[0]!.body.purpose, path).toBeUndefined();
      return mints()[0]!.body.permissions;
    };
    // Creating an issue.
    expect(
      await permissionsOf("POST", "/repos/Synap-core/app-bases/issues")
    ).toEqual({ issues: "write" });
    // A comment on an issue (a plain issue or a pull request's conversation).
    expect(
      await permissionsOf(
        "POST",
        "/repos/Synap-core/app-bases/issues/12/comments"
      )
    ).toEqual({ issues: "write" });
    // Its labels and assignees.
    expect(
      await permissionsOf(
        "POST",
        "/repos/Synap-core/app-bases/issues/12/labels"
      )
    ).toEqual({ issues: "write" });
    expect(
      await permissionsOf(
        "POST",
        "/repos/Synap-core/app-bases/issues/12/assignees"
      )
    ).toEqual({ issues: "write" });
    // A pull request review comment stays a pull request write.
    expect(
      await permissionsOf(
        "POST",
        "/repos/Synap-core/app-bases/pulls/9/comments"
      )
    ).toEqual({ pull_requests: "write" });
  });

  it("a write whose permission this pod does not know is refused, never sent with a wider token", async () => {
    const r = await call({
      method: "DELETE",
      path: "/repos/Synap-core/app-bases/hooks/1",
    });
    expect(r.success).toBe(false);
    expect(r.reasonCode).toBe("CODE_HOST_WRITE_UNKNOWN");
    expect(mints()).toHaveLength(0);
    expect(h.github).toHaveLength(0);
  });
});

describe("code-host://github: the token cache", () => {
  it("reuses a valid token, and asks again for another repository", async () => {
    const path = "/repos/Synap-core/backend/pulls/7";
    await call({ method: "GET", path });
    await call({ method: "GET", path });
    expect(mints()).toHaveLength(1);
    expect(h.github).toHaveLength(2);
    await call({ method: "GET", path: "/repos/Synap-core/app-bases/pulls/7" });
    expect(mints()).toHaveLength(2);
  });

  it("refreshes a token inside its last 5 minutes", async () => {
    mintAnswer = () => ({
      status: 200,
      body: {
        token: TOKEN,
        expiresAt: new Date(Date.now() + 4 * 60 * 1000).toISOString(),
      },
    });
    const path = "/repos/Synap-core/backend/pulls/7";
    await call({ method: "GET", path });
    await call({ method: "GET", path });
    expect(mints()).toHaveLength(2);
  });
});

describe("code-host://github: refusals are typed, never empty", () => {
  it("no verified connection is a typed refusal, and a list verb returns it, never []", async () => {
    mintAnswer = () => ({
      status: 409,
      body: {
        code: "CODE_HOST_NOT_CONNECTED",
        error: "This person has no verified GitHub connection.",
      },
    });
    const r = await call({
      method: "GET",
      path: "/repos/Synap-core/backend/pulls",
    });
    expect(r.success).toBe(false);
    expect(r.reasonCode).toBe("CODE_HOST_NOT_CONNECTED");
    expect(r.errorClass).toBe("no_connection");
    expect(r.body).toBeUndefined();
    expect(h.github).toHaveLength(0);

    // Through the declarative verb door: the shaped list never comes back
    // empty for a call that never reached GitHub.
    const listed = (await executeProviderVerb(
      {
        tool: "github",
        method: "GET",
        pathTemplate: "/repos/{{owner}}/{{repo}}/pulls",
        paramMapping: {
          owner: { required: true, encode: "uri" },
          repo: { required: true, encode: "uri" },
        },
        responseShape: {
          collectionPath: "",
          collectionAs: "pullRequests",
          item: { number: "number" },
        },
      } as never,
      { owner: "Synap-core", repo: "backend" },
      { userId: OWNER, verb: "github_pr_list" }
    )) as Record<string, unknown>;
    expect(listed.pullRequests).toBeUndefined();
    expect(listed.success).toBe(false);
    expect(listed.reasonCode).toBe("CODE_HOST_NOT_CONNECTED");
  });

  it("a mint switched off and a spent budget keep the Control Plane's code", async () => {
    mintAnswer = () => ({
      status: 503,
      body: { code: "GITHUB_MINT_DISABLED", error: "Not minted here yet." },
    });
    const off = await call({ method: "GET", path: "/repos/a/b/pulls" });
    expect(off.success).toBe(false);
    expect(off.reasonCode).toBe("GITHUB_MINT_DISABLED");

    mintAnswer = () => ({
      status: 429,
      body: { code: "GITHUB_MINT_RATE_LIMITED", error: "Too many." },
    });
    const spent = await call({ method: "GET", path: "/repos/a/b/pulls" });
    expect(spent.success).toBe(false);
    expect(spent.reasonCode).toBe("GITHUB_MINT_RATE_LIMITED");
    expect(spent.errorClass).toBe("rate_limited");
    expect(h.github).toHaveLength(0);
  });

  it("no connection at all, for a call that names no repository, is the same typed refusal", async () => {
    connectionsAnswer = {
      status: 200,
      body: { connected: false, connections: [] },
    };
    const r = await call({
      method: "POST",
      path: "/graphql",
      verbAct: { skillId: READ_ONLY_VERB, toolIds: [] },
    });
    expect(r.success).toBe(false);
    expect(r.reasonCode).toBe("CODE_HOST_NOT_CONNECTED");
    expect(mints()).toHaveLength(0);
  });
});

describe("nango://github is still refused", () => {
  it("goes to the broker, which refuses it as before, and no code-host token is minted", async () => {
    const r = await call({
      provider: "nango://github",
      method: "GET",
      path: "/repos/Synap-core/backend/pulls",
    });
    expect(r.success).toBe(false);
    expect(r.status).toBe(409);
    expect(h.proxied).toEqual(["github"]);
    expect(mints()).toHaveLength(0);
    expect(h.github).toHaveLength(0);
  });
});

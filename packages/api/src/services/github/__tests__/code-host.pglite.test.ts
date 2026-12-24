/**
 * THE CODE-HOST DOORS (plan 388d5136 lane A4): pod admin's three tRPC doors
 * onto the Control Plane's verified GitHub connect flow
 * (control-plane-api `pod-code-host.ts`), driven through the real
 * `preferencesRouter`.
 *
 * Rules out:
 *   - a key (an agent's, a computer's, the person's own API key) reading,
 *     starting or removing the person's GitHub connection: person-only, and
 *     refused BEFORE any Control Plane call;
 *   - a Control Plane call that is not pod-signed (purpose `github`, the ONE
 *     helper the pass uses) or that names anyone but the signed-in person;
 *   - a refusal the Control Plane decided losing its code (GITHUB_MINT_
 *     DISABLED, POD_NOT_LIVE…): it reaches pod admin as `reasonCode`, and a
 *     coded 5xx is never a masked server fault;
 *   - a failed or malformed read drawn as "not connected" (an error, never
 *     `{ connected: false }`);
 *   - an authorize URL that is not https reaching the browser.
 *
 * Real: the tRPC procedure chain (its middleware reads the pod's database,
 * here PGlite with every schema table, as github-pass.pglite.test.ts).
 * Stubbed: the database handle (PGlite), the pod's Control Plane credential
 * and URL, and `fetch` (the Control Plane).
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  enrolled: true,
  cp: "https://cp.test" as string | null,
  purposes: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked: Record<string, unknown> = {
    ...actual,
    readPodEnrollment: () =>
      holder.enrolled
        ? {
            podId: "pod-1",
            kid: "k",
            issuer: null,
            controlPlaneUrl: null,
            enrolledAt: null,
          }
        : null,
    podCpAuthHeaders: async (o: { purpose: string }) => {
      holder.purposes.push(o.purpose);
      return holder.enrolled
        ? {
            via: "pod-jwt",
            headers: { Authorization: "Bearer pod-signed" },
            bearer: "pod-signed",
          }
        : { via: "internal-key", headers: { "X-Internal-Key": "fleet" } };
    },
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("@synap-core/core/control-plane-url", () => ({
  controlPlaneBaseUrl: () => holder.cp,
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { preferencesRouter } from "../../../routers/preferences.js";
import { CODE_HOST_RETURN_PATH } from "../code-host.js";

const OWNER = randomUUID();

beforeAll(async () => {
  const client = new PGlite();
  // As github-pass.pglite.test.ts: session_runners comes from its migrations,
  // which these doors never read.
  for (const t of allSchemaTables()) {
    if (t === (schema.sessionRunners as unknown)) continue;
    await client.exec(pgliteTableDdl(t));
  }
  holder.db = drizzle(client, { schema });
  await client.query(
    `insert into users (id, email, name, user_type) values ($1, 'o@x.test', 'Owner', 'human')`,
    [OWNER]
  );
});

type Call = { url: URL; method: string; headers: Headers; body: unknown };
let calls: Call[] = [];

/** The Control Plane: answers `status` + `body` and records each call. */
function cpAnswers(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({
        url: new URL(String(input)),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(
        typeof body === "string" ? body : JSON.stringify(body),
        { status, headers: { "content-type": "application/json" } }
      );
    })
  );
}

const person = () =>
  preferencesRouter.createCaller({
    authenticated: true,
    workspaceId: null,
    userId: OWNER,
    session: { id: "s" },
    db: holder.db,
  } as never);

const keys = {
  agent: { session: null, keyType: "agent", agentUserId: "agent-1" },
  computer: { session: null, keyType: "machine" },
  "person's API key": { session: { id: "s" }, keyType: "user" },
  "hub protocol": { session: { id: "s" }, isHubProtocol: true },
};
const keyCaller = (shape: object) =>
  preferencesRouter.createCaller({
    authenticated: true,
    workspaceId: null,
    userId: OWNER,
    db: holder.db,
    ...shape,
  } as never);

const CONNECTION = {
  provider: "github",
  host: "github.com",
  installationId: "4242",
  account: { login: "acme", type: "Organization" },
  verifiedAs: "org_admin",
  connectedAs: "octocat",
  verifiedAt: "2026-12-19T10:00:00.000Z",
};

beforeEach(() => {
  holder.enrolled = true;
  holder.cp = "https://cp.test";
  holder.purposes = [];
  calls = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the code-host doors are the person's alone", () => {
  for (const [name, shape] of Object.entries(keys)) {
    it(`${name}: every door is FORBIDDEN, and the Control Plane is never asked`, async () => {
      cpAnswers(200, { connected: false, connections: [] });
      const c = keyCaller(shape);
      await expect(c.codeHostConnections()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(c.connectCodeHost()).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(c.disconnectCodeHost({})).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(calls).toHaveLength(0);
    });
  }
});

describe("each door proxies the Control Plane, pod-signed, for the signed-in person", () => {
  it("read: GET connections with repositories, naming the person", async () => {
    const answer = {
      connected: true,
      connections: [
        {
          ...CONNECTION,
          repositories: {
            selection: "selected",
            names: ["acme/api"],
            truncated: false,
          },
        },
      ],
    };
    cpAnswers(200, answer);
    expect(await person().codeHostConnections()).toEqual(answer);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.method).toBe("GET");
    expect(call!.url.origin + call!.url.pathname).toBe(
      "https://cp.test/pods/pod-1/code-host/connections"
    );
    expect(call!.url.searchParams.get("podUserId")).toBe(OWNER);
    expect(call!.url.searchParams.get("include")).toBe("repositories");
    expect(call!.headers.get("authorization")).toBe("Bearer pod-signed");
    expect(holder.purposes).toEqual(["github"]);
  });

  it("read: the mint switched off is the connection's repositories error, kept as is", async () => {
    const answer = {
      connected: true,
      connections: [
        { ...CONNECTION, repositories: { error: "GITHUB_MINT_DISABLED" } },
      ],
    };
    cpAnswers(200, answer);
    expect(await person().codeHostConnections()).toEqual(answer);
  });

  it("connect: POST with the person, provider github and the pod's return path", async () => {
    cpAnswers(200, {
      provider: "github",
      authorizeUrl: "https://github.com/login/oauth/authorize?state=s",
      expiresAt: "2026-12-20T10:10:00.000Z",
    });
    expect(await person().connectCodeHost()).toEqual({
      authorizeUrl: "https://github.com/login/oauth/authorize?state=s",
      expiresAt: "2026-12-20T10:10:00.000Z",
    });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/pods/pod-1/code-host/connect");
    expect(calls[0]!.body).toEqual({
      podUserId: OWNER,
      provider: "github",
      returnPath: CODE_HOST_RETURN_PATH,
    });
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer pod-signed");
  });

  it("connect: a returnTo rides on the returnPath the Control Plane is given", async () => {
    cpAnswers(200, {
      provider: "github",
      authorizeUrl: "https://github.com/login/oauth/authorize?state=s",
      expiresAt: "2026-12-20T10:10:00.000Z",
    });
    await person().connectCodeHost({
      returnTo: "/marketplace/capability/x?a=1",
    });
    expect(calls[0]!.body).toEqual({
      podUserId: OWNER,
      provider: "github",
      returnPath: `${CODE_HOST_RETURN_PATH}?returnTo=${encodeURIComponent("/marketplace/capability/x?a=1")}`,
    });
  });

  it("connect: an authorize URL that is not https never reaches the browser", async () => {
    cpAnswers(200, {
      authorizeUrl: "javascript:alert(1)",
      expiresAt: "2026-12-20T10:10:00.000Z",
    });
    await expect(person().connectCodeHost()).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
  });

  it("disconnect: DELETE naming the person and the installation", async () => {
    cpAnswers(200, { removed: 1 });
    expect(
      await person().disconnectCodeHost({ installationId: "4242" })
    ).toEqual({ removed: 1 });
    expect(calls[0]!.method).toBe("DELETE");
    expect(calls[0]!.url.pathname).toBe("/pods/pod-1/code-host/connections");
    expect(calls[0]!.body).toEqual({
      podUserId: OWNER,
      installationId: "4242",
    });
  });
});

describe("a refusal keeps its code", () => {
  it("a coded Control Plane 5xx is PRECONDITION_FAILED with the CP's code, never a masked fault", async () => {
    cpAnswers(503, {
      error: "GitHub tokens are switched off.",
      code: "GITHUB_MINT_DISABLED",
    });
    const err = await person()
      .connectCodeHost()
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(
      ((err as { cause?: { reasonCode?: string } }).cause ?? {}).reasonCode
    ).toBe("GITHUB_MINT_DISABLED");
    expect((err as Error).message).toContain("GITHUB_MINT_DISABLED");
  });

  it("a Control Plane 403 (pod not live) is FORBIDDEN with its code", async () => {
    cpAnswers(403, { error: "This pod is not active.", code: "POD_NOT_LIVE" });
    const err = await person()
      .codeHostConnections()
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "FORBIDDEN" });
    expect(
      ((err as { cause?: { reasonCode?: string } }).cause ?? {}).reasonCode
    ).toBe("POD_NOT_LIVE");
  });

  it("a 5xx with no code stays BAD_GATEWAY; a malformed read is an error, never not-connected", async () => {
    cpAnswers(502, "<html>bad gateway</html>");
    await expect(person().codeHostConnections()).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
    cpAnswers(200, { connections: "nope" });
    await expect(person().codeHostConnections()).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
  });

  it("a pod with no enrolled key never asks the Control Plane (GITHUB_POD_NOT_ENROLLED)", async () => {
    holder.enrolled = false;
    cpAnswers(200, { connected: false, connections: [] });
    const err = await person()
      .codeHostConnections()
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(
      ((err as { cause?: { reasonCode?: string } }).cause ?? {}).reasonCode
    ).toBe("GITHUB_POD_NOT_ENROLLED");
    expect(calls).toHaveLength(0);
  });
});

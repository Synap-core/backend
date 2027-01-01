/**
 * DESTRUCTIVE doors at the Hub auth door (finding c26c9a96, 15 Dec 2026): a
 * hard purge of a space or a project is refused to every credential that is
 * not the person at their own controls, whatever its grant, BEFORE any
 * handler runs. Until then the purge handlers asked "is this an agent?"
 * (`rejectAgentPurger`): an `app_person` token was refused by a per-handler
 * special case, and a `service` / `system` key, a `hub_inbound` key minted for
 * an external service or handed to another app, and a PAT pinned to one
 * space all reached the hard purge as the owner.
 *
 * The scanned set is the fence's own declaration (`GRANT_DESTRUCTIVE_REST_WRITES`),
 * which `grant-door-classification.tripwire.test.ts` derives from the served
 * routes (a teardown the list does not name fails there); each declared
 * pattern is turned into a concrete path here, so a new destructive door is
 * tested at the door by existing. Routes are stubs, so a status is the door's
 * verdict alone. The real middleware; the database, the key store, the
 * session lookup and the delegation verifier are stubbed.
 *
 * Rows rule out: a refusal keyed on `app_person` or `isAgentCaller` alone
 * (service, system, external-service and integration keys must be refused),
 * one that trusts a full `*` grant (every refused key holds one), one that
 * ignores the grant (a PAT pinned to one space is refused), one that refuses
 * the person (their PAT, their own CLI key and their session pass), one
 * that refuses by key type rather than by route (every refused key passes a
 * non-destructive write, and a GET of the purge path), and one that skips
 * the AI service's turn delegation.
 */

import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getApiKeyStatus, grant, holder, delegation } = vi.hoisted(() => ({
  getApiKeyStatus: vi.fn(),
  grant: { rows: [] as Array<Record<string, unknown>> },
  holder: { userType: "human" as string, agentType: null as string | null },
  delegation: { agentUserId: null as string | null },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    // The AI service's turn: a pod-signed token, verified by a stub.
    isPodJwtShaped: (t: string) =>
      t.startsWith("pod-jwt.") || actual.isPodJwtShaped(t),
    verifyIsDelegationToken: async () => ({
      operatorUserId: "person-1",
      agentUserId: delegation.agentUserId,
      channelId: null,
      runId: null,
      scopes: ["hub-protocol.read", "hub-protocol.write"],
      appGrant: null,
      ceilingRequired: false,
      audience: "https://is.test",
      jti: "jti-1",
      expiresAt: Math.floor(Date.now() / 1000) + 60,
      maxExpiresAt: Math.floor(Date.now() / 1000) + 60,
    }),
    db: {
      query: {
        users: {
          // `none`: a holder with no users row (the IS `system` sentinel).
          findFirst: async () =>
            holder.userType === "none"
              ? undefined
              : {
                  id: "u",
                  userType: holder.userType,
                  agentType: holder.agentType,
                  hostUserId: null,
                },
        },
      },
      // GrantRepository.resolveForKey — the key's live grant rows.
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: async () => grant.rows }),
        }),
      }),
    },
  };
});
vi.mock("@synap/intelligence-client", () => ({
  isIntelligenceServiceOrigin: async () => true,
}));
vi.mock("@synap/auth", () => ({
  getSession: async () => ({ identity: { id: "person-1" } }),
}));
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../access/pod-access.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  actingAccessOf: async () => "member",
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));

const { hubAuthMiddleware } = await import("./auth.js");
const {
  DESTRUCTIVE_DOOR_REFUSED,
  GRANT_DESTRUCTIVE_REST_WRITES,
  destructiveDoorAllowed,
  hubRouteClass,
  isPersonOwnCredential,
} = await import("../../../access/grant-door-fence.js");
import type { HubHono, HubVariables } from "../rest/_shared.js";

const ID = "3f2a1b4c-5d6e-4f70-8192-a3b4c5d6e7f8";
/** `^\/workspaces\/[^/]+\/purge\/?$` → `/workspaces/<ID>/purge`. */
const pathOf = (r: RegExp): string =>
  r.source
    .replace(/^\^/, "")
    .replace(/\\\/\?\$$/, "")
    .replace(/\[\^\/\]\+/g, ID)
    .replace(/\\\//g, "/");
const DESTRUCTIVE = GRANT_DESTRUCTIVE_REST_WRITES.map(pathOf);
/** A classified, non-destructive write every key below may reach. */
const PLAIN_WRITE = "/entities";

const grantRow = (over: Record<string, unknown>) => ({
  id: "g1",
  permissions: ["*"],
  workspaceIds: null,
  projectIds: null,
  entityIds: null,
  expiresAt: null,
  revokedAt: null,
  clientId: null,
  ...over,
});
const FULL = grantRow({});
const ONE_SPACE = grantRow({
  permissions: ["*"],
  workspaceIds: ["ws-1"],
});

interface Key {
  keyType: string;
  hubId?: string | null;
  /** Who holds it: a person, an agent, a computer, or no users row. */
  holder: "human" | "agent" | "machine" | "none";
  grant: Record<string, unknown>;
}

function asKey(key: Key) {
  grant.rows = [key.grant];
  holder.userType = key.holder === "machine" ? "agent" : key.holder;
  holder.agentType = key.holder === "machine" ? "machine" : null;
  const agentHeld = key.holder === "agent" || key.holder === "machine";
  getApiKeyStatus.mockResolvedValue({
    status: "valid",
    record: {
      id: "key-1",
      userId: agentHeld
        ? "agent-1"
        : key.holder === "none"
          ? "system"
          : "person-1",
      linkedUserId: agentHeld ? "person-1" : null,
      parentKeyId: null,
      scope: ["hub-protocol.read", "hub-protocol.write"],
      keyType: key.keyType,
      hubId: key.hubId ?? null,
      workspaceId: null,
      expiresAt: null,
    },
  });
}

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  for (const path of DESTRUCTIVE) {
    hub.post(path, (c) => c.json({ ok: true }));
    hub.get(path, (c) => c.json({ ok: true }));
  }
  hub.post(PLAIN_WRITE, (c) => c.json({ ok: true }));
  const root = new Hono();
  root.route("/api/hub", hub);
  root.route("/api/hub-protocol", hub);
  return root;
}

const send = (
  method: "GET" | "POST",
  path: string,
  headers: Record<string, string> = { authorization: "Bearer synap_test" },
  mount = "/api/hub"
) =>
  app().request(`${mount}${path}`, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: "{}" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  delegation.agentUserId = null;
  // The delegation's operator (and a session's person) is a pod user.
  holder.userType = "human";
  holder.agentType = null;
});

describe("the scanned set", () => {
  it("is every declared destructive door, as a concrete path (non-vacuity)", () => {
    expect(DESTRUCTIVE.length).toBeGreaterThanOrEqual(2);
    expect(DESTRUCTIVE).toEqual(
      expect.arrayContaining([
        `/workspaces/${ID}/purge`,
        `/projects/${ID}/purge`,
      ])
    );
    for (const path of DESTRUCTIVE) {
      expect(path).not.toMatch(/[\\^$?*+()[\]]/);
      expect(hubRouteClass("POST", path)).toBe("destructive");
      expect(hubRouteClass("GET", path)).toBe("read");
    }
    expect(hubRouteClass("POST", PLAIN_WRITE)).toBe("write");
  });
});

/** Keys that act AS the person but are not the person at their controls. */
const REFUSED: Array<[string, Key]> = [
  [
    "a person's app sign-in (`app_person`), full grant",
    { keyType: "app_person", holder: "human", grant: FULL },
  ],
  [
    "a person's app sign-in (`app_person`), one space",
    { keyType: "app_person", holder: "human", grant: ONE_SPACE },
  ],
  ["an agent's key", { keyType: "hub_inbound", holder: "agent", grant: FULL }],
  [
    "an app's own key (a user_pat its agent holds)",
    { keyType: "user_pat", holder: "agent", grant: FULL },
  ],
  ["a computer's key", { keyType: "user_pat", holder: "machine", grant: FULL }],
  [
    "the AI service's stored key (`is_internal`)",
    { keyType: "is_internal", holder: "none", grant: FULL },
  ],
  [
    "a `service` key the person minted",
    { keyType: "service", holder: "human", grant: FULL },
  ],
  [
    "a pod-admin `system` key",
    { keyType: "system", holder: "human", grant: FULL },
  ],
  [
    "an external-service hub key (pod admin's connections)",
    { keyType: "hub_inbound", holder: "human", grant: FULL },
  ],
  [
    "an integration key handed to another app",
    {
      keyType: "hub_inbound",
      hubId: "integration:custom",
      holder: "human",
      grant: FULL,
    },
  ],
  [
    "the person's PAT pinned to one space",
    { keyType: "user_pat", holder: "human", grant: ONE_SPACE },
  ],
  [
    "a key type nobody decided",
    { keyType: "made_up", holder: "human", grant: FULL },
  ],
];

const ALLOWED: Array<[string, Key]> = [
  [
    "the person's personal access token, unrestricted",
    { keyType: "user_pat", holder: "human", grant: FULL },
  ],
  [
    "the person's own CLI key, unrestricted",
    {
      keyType: "hub_inbound",
      hubId: "integration:cli",
      holder: "human",
      grant: FULL,
    },
  ],
];

describe("a destructive door refuses every key that is not the person's own", () => {
  it.each(REFUSED)(
    "%s → 403 at every purge door, both mounts",
    async (_l, key) => {
      asKey(key);
      for (const path of DESTRUCTIVE)
        for (const mount of ["/api/hub", "/api/hub-protocol"]) {
          const res = await send("POST", path, undefined, mount);
          expect(res.status, `${mount}${path}`).toBe(403);
          const body = (await res.json()) as { code?: string; error?: string };
          expect(body.code).toBe("AGENT_CANNOT_PURGE");
          expect(body.error).toBe(DESTRUCTIVE_DOOR_REFUSED);
        }
    }
  );

  it.each(REFUSED)(
    "%s → the same key still reaches a plain write (refused by route, not by key)",
    async (_l, key) => {
      asKey(key);
      expect((await send("POST", PLAIN_WRITE)).status).toBe(200);
      // A GET of the purge path is a read: only the read fence rules on it
      // (it refuses an unclassified GET to a key pinned to one space).
      if (key.grant === FULL)
        expect((await send("GET", DESTRUCTIVE[0]!)).status).toBe(200);
    }
  );

  it.each(ALLOWED)("CONTROL — %s reaches every purge door", async (_l, key) => {
    asKey(key);
    for (const path of DESTRUCTIVE)
      expect((await send("POST", path)).status, path).toBe(200);
  });

  it("CONTROL — the person's signed-in session reaches every purge door", async () => {
    for (const path of DESTRUCTIVE)
      expect(
        (await send("POST", path, { "x-session-token": "kratos-session" }))
          .status,
        path
      ).toBe(200);
  });
});

describe("the AI service's turn delegation never purges", () => {
  it.each([
    ["with no agent named", null],
    ["as the person's Synap AI", "persona-agent"],
  ])("%s → 403 at every purge door", async (_l, agent) => {
    delegation.agentUserId = agent;
    for (const path of DESTRUCTIVE) {
      const res = await send("POST", path, {
        authorization: "Bearer pod-jwt.turn",
      });
      expect(res.status, path).toBe(403);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "AGENT_CANNOT_PURGE"
      );
    }
  });

  it("CONTROL — the same delegation reaches a plain write", async () => {
    const res = await send("POST", PLAIN_WRITE, {
      authorization: "Bearer pod-jwt.turn",
    });
    expect(res.status).toBe(200);
  });
});

describe("the predicate the handlers ask again (`rejectAgentPurger`)", () => {
  it("admits only the person: a session, their PAT, their own CLI key", () => {
    expect(isPersonOwnCredential({})).toBe(true);
    expect(
      isPersonOwnCredential({ keyType: "user_pat", principalKind: "human" })
    ).toBe(true);
    expect(
      isPersonOwnCredential({
        keyType: "hub_inbound",
        keyHubId: "integration:cli",
        principalKind: "human",
      })
    ).toBe(true);
    for (const caller of [
      { agentUserId: "a" },
      { keyType: "user_pat" }, // no holder known: fail closed
      { keyType: "user_pat", principalKind: "app" },
      { keyType: "user_pat", principalKind: "human", agentUserId: "a" },
      { keyType: "user_pat", principalKind: "human", externalUserId: "x" },
      { keyType: "app_person", principalKind: "human" },
      { keyType: "service", principalKind: "human" },
      { keyType: "system", principalKind: "human" },
      { keyType: "is_internal" },
      { keyType: "hub_inbound", principalKind: "human" },
      {
        keyType: "hub_inbound",
        keyHubId: "integration:raycast",
        principalKind: "human",
      },
    ])
      expect(isPersonOwnCredential(caller), JSON.stringify(caller)).toBe(false);
  });

  it("a key needs an unrestricted grant on a destructive door only", () => {
    const pat = { keyType: "user_pat", principalKind: "human" };
    const [path] = DESTRUCTIVE;
    expect(destructiveDoorAllowed("POST", path!, { ...pat, grant: null })).toBe(
      false
    );
    expect(
      destructiveDoorAllowed("POST", PLAIN_WRITE, { keyType: "service" })
    ).toBe(true);
    expect(destructiveDoorAllowed("GET", path!, { keyType: "service" })).toBe(
      true
    );
  });
});

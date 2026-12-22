/**
 * The Hub REST fence, on the KEY path, names what a refused door needs and
 * files the key's access request for it (permission wave, 19 Dec 2026:
 * "Synap AI agents ask for permission instead of saying I can't"). Through
 * the REAL hub auth door; the refusal recorder (`noteAccessRefusal`, the one
 * writer of access requests, its own pglite tests) records what it was asked.
 *
 * Rows, each ruling out a wrong implementation:
 *  - a limited key refused a door one permission opens gets a 403 naming it
 *    (`missing`, and in words), carrying the request it filed (`request`,
 *    with the review link) — rules out the bare "does not support scoped keys
 *    yet (there is nothing to ask for)" this door answered before;
 *  - the request is filed for THIS key and exactly the missing permission;
 *  - a door no permission opens keeps the typed "nothing to ask for" and
 *    files nothing (rules out filing a request no approval could satisfy);
 *  - an app's key is recorded as an app's (`app: true`, which files no
 *    request) and still names what it needs;
 *  - a filing that fails leaves the refusal naming the permission, never a
 *    500 or a request that does not exist.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const h = vi.hoisted(() => ({
  getApiKeyStatus: vi.fn(),
  grantRows: [] as Array<Record<string, unknown>>,
  noteAccessRefusal: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        users: { findFirst: async () => ({ id: "u", userType: "agent" }) },
      },
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: async () => h.grantRows }),
        }),
      }),
    },
  };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: vi.fn(async () => false),
}));
vi.mock("../../../services/api-keys.js", () => ({
  apiKeyService: {
    getApiKeyStatus: (...a: unknown[]) => h.getApiKeyStatus(...a),
    recordKeyUse: vi.fn(),
    checkRateLimit: () => true,
  },
}));
vi.mock("../../../services/external-user-mapping.js", () => ({
  isSubTokenFeatureEnabled: () => false,
  resolveExternalUserMapping: vi.fn(),
}));
vi.mock("../../../services/access-requests/refusals.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  noteAccessRefusal: (...a: unknown[]) => h.noteAccessRefusal(...a),
}));

const { hubAuthMiddleware } = await import("./auth.js");
const { GRANT_DOOR_UNSUPPORTED } =
  await import("../../../access/grant-door-fence.js");
import type { HubHono, HubVariables } from "../rest/_shared.js";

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
/** A limited key that may change leads in one space, and read nothing else. */
const LIMITED = grantRow({
  permissions: ["entity.lead.update"],
  workspaceIds: ["ws-1"],
});

function app() {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", hubAuthMiddleware as never);
  hub.get("/agent-users", (c) => c.json({ ok: true }));
  hub.get("/events", (c) => c.json({ ok: true }));
  const root = new Hono();
  root.route("/api/hub", hub);
  return root;
}

async function get(path: string, row: Record<string, unknown>) {
  h.grantRows = [row];
  const res = await app().request(`/api/hub${path}`, {
    headers: { authorization: "Bearer synap_test" },
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const PUBLIC_URL = process.env.PUBLIC_URL;
beforeAll(() => {
  process.env.PUBLIC_URL = "https://pod.example.test";
});
afterAll(() => {
  if (PUBLIC_URL === undefined) delete process.env.PUBLIC_URL;
  else process.env.PUBLIC_URL = PUBLIC_URL;
});

beforeEach(() => {
  vi.clearAllMocks();
  h.noteAccessRefusal.mockResolvedValue("req-1");
  h.getApiKeyStatus.mockResolvedValue({
    status: "valid",
    record: {
      id: "key-1",
      userId: "agent-principal",
      linkedUserId: "the-person",
      parentKeyId: null,
      scope: ["hub-protocol.read", "hub-protocol.write"],
      keyType: "hub_inbound",
      workspaceId: null,
      expiresAt: null,
    },
  });
});

describe("the key-path fence names what is missing and files the request", () => {
  it("a door one permission opens: 403 naming it, with the request it filed", async () => {
    const r = await get("/agent-users", LIMITED);
    expect(r.status).toBe(403);
    // A permission to ask for has its own code, never the dead end's.
    expect(r.body.code).toBe("GRANT_PERMISSION_MISSING");
    expect(r.body.missing).toEqual(["agent.read"]);
    expect(String(r.body.error)).toContain("'agent.read'");
    expect(String(r.body.error)).toContain("Filed a request: req-1");
    expect(String(r.body.error)).not.toContain("nothing to ask for");
    expect(r.body.request).toMatchObject({
      kind: "access_request",
      id: "req-1",
      status: "open",
    });
    expect(String((r.body.request as { url: string }).url)).toMatch(
      /\/access\/requests\/req-1$/
    );
    expect(h.noteAccessRefusal).toHaveBeenCalledTimes(1);
    expect(h.noteAccessRefusal).toHaveBeenCalledWith(
      expect.objectContaining({
        keyId: "key-1",
        permissions: ["agent.read"],
        app: false,
      })
    );
  });

  it("a door no permission opens keeps the typed reason and files nothing", async () => {
    const r = await get("/events", LIMITED);
    expect(r.status).toBe(403);
    expect(r.body).toEqual({
      error: GRANT_DOOR_UNSUPPORTED,
      code: "GRANT_DOOR_UNSUPPORTED",
    });
    expect(h.noteAccessRefusal).not.toHaveBeenCalled();
  });

  it("an app's key is recorded as an app's, and still names what it needs", async () => {
    h.noteAccessRefusal.mockResolvedValue(null);
    const r = await get("/agent-users", { ...LIMITED, clientId: "app_x" });
    expect(r.status).toBe(403);
    expect(r.body.missing).toEqual(["agent.read"]);
    expect(r.body.request).toBeUndefined();
    expect(h.noteAccessRefusal).toHaveBeenCalledWith(
      expect.objectContaining({ app: true })
    );
  });

  it("a filing that fails leaves the refusal naming the permission", async () => {
    h.noteAccessRefusal.mockRejectedValue(new Error("db down"));
    const r = await get("/agent-users", LIMITED);
    expect(r.status).toBe(403);
    expect(r.body.missing).toEqual(["agent.read"]);
    expect(String(r.body.error)).toContain("'agent.read'");
    expect(r.body.request).toBeUndefined();
  });

  it("CONTROL: a key holding the permission passes", async () => {
    const r = await get(
      "/agent-users",
      grantRow({ permissions: ["agent.read"], workspaceIds: ["ws-1"] })
    );
    expect(r.status).toBe(200);
    expect(h.noteAccessRefusal).not.toHaveBeenCalled();
  });
});

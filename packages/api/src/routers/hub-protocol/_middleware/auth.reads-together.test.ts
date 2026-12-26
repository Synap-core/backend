/**
 * Every request made with a key waits for the rights reads before its route
 * runs: on a small pod a read cost 0.3 to 0.5 s (26 Dec 2026), and an app's key
 * passed twice the reads of a person's own key, one after the other. The reads
 * that do not need each other start together, and the answers stay the same:
 *  - the key's holder and its grant (`resolveKeyIdentity`);
 *  - an app sign-in's key row and its app (`classifyAppPersonKey`);
 *  - the guest check and the pod-access report (`hubAuthMiddleware`), the guest
 *    refusal still first: it never waits for the report.
 *
 * Each read is held until released, so a read that waits for another one never
 * starts and the test fails.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const h = vi.hoisted(() => ({
  started: [] as string[],
  /** The reads held until `release()`; every other one answers at once. */
  holding: [] as string[],
  gate: Promise.resolve() as Promise<void>,
  release: (): void => undefined,
  guest: false,
  rows: {} as Record<string, unknown[]>,
}));

/** Record that `name` started, then answer once released. */
async function held<T>(name: string, answer: () => T): Promise<T> {
  h.started.push(name);
  if (h.holding.includes(name)) await h.gate;
  return answer();
}

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const { getTableName } = await import("drizzle-orm");
  return {
    ...actual,
    db: {
      query: {
        users: {
          findFirst: () => held("users", () => ({ userType: "human" })),
        },
      },
      select: () => ({
        from: (table: never) => {
          const name = getTableName(table);
          const read = () => held(name, () => h.rows[name] ?? []);
          return { where: () => ({ orderBy: read, limit: read }) };
        },
      }),
    },
  };
});
vi.mock("../../../access/guest-containment.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isGuestPrincipal: () => held("guest", () => h.guest),
}));
const report = vi.hoisted(() => ({ settle: true }));
vi.mock("../../../access/pod-access.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportNoPodAccess: () =>
    report.settle
      ? held("report", () => undefined)
      : new Promise<void>(() => undefined),
}));
vi.mock("../../../services/api-keys.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiKeyService: {
    getApiKeyStatus: async () => ({
      status: "valid",
      record: {
        id: "key-1",
        userId: "person-1",
        linkedUserId: null,
        parentKeyId: null,
        scope: ["hub-protocol.read"],
        keyType: "user_pat",
        workspaceId: null,
        expiresAt: null,
      },
    }),
    recordKeyUse: () => undefined,
    checkRateLimit: () => true,
  },
}));

const { hubAuthMiddleware } = await import("./auth.js");
const { resolveKeyIdentity } = await import("../../../access/key-identity.js");
const { classifyAppPersonKey } =
  await import("../../../services/app-person-token.js");

const FULL_GRANT = {
  permissions: ["*"],
  workspaceIds: null,
  projectIds: null,
  entityIds: null,
  expiresAt: null,
  revokedAt: null,
  clientId: null,
};

function hold(...names: string[]): void {
  h.holding = names;
  h.gate = new Promise<void>((resolve) => (h.release = () => resolve()));
}

function callDoor(): Promise<Response> {
  const app = new Hono();
  app.use("/api/hub/*", hubAuthMiddleware as never);
  app.get("/api/hub/users/me", (c) => c.json({ ok: true }));
  return Promise.resolve(
    app.request("/api/hub/users/me", {
      headers: { authorization: "Bearer synap_test" },
    })
  );
}

beforeEach(() => {
  h.started.length = 0;
  h.holding = [];
  h.guest = false;
  h.rows = { grants: [FULL_GRANT] };
  report.settle = true;
});

describe("a key's rights reads start together", () => {
  it("the holder and the grant", async () => {
    hold("users", "grants");
    const pending = resolveKeyIdentity({
      id: "key-1",
      userId: "person-1",
      linkedUserId: null,
    });
    await vi.waitFor(() =>
      expect([...h.started].sort()).toEqual(["grants", "users"])
    );
    h.release();
    expect(await pending).toMatchObject({
      effectiveUserId: "person-1",
      isAgent: false,
      grant: { scopes: [{ permissions: ["*"] }] },
    });
  });

  it("an app sign-in's key row and its app", async () => {
    hold("api_keys", "apps");
    const pending = classifyAppPersonKey({
      apiKeyId: "key-1",
      holderUserId: "person-1",
      publicId: "app_1",
      grant: { clientId: "app_1", scopes: [] },
    });
    await vi.waitFor(() =>
      expect([...h.started].sort()).toEqual(["api_keys", "apps"])
    );
    h.release();
    // No such key row: any other key, exactly as before.
    expect(await pending).toEqual({ kind: "not_person" });
  });

  it("the guest check and the pod-access report", async () => {
    hold("guest", "report");
    const pending = callDoor();
    await vi.waitFor(() => {
      expect(h.started).toContain("guest");
      expect(h.started).toContain("report");
    });
    h.release();
    expect((await pending).status).toBe(200);
  });

  it("a guest is refused without waiting for the report", async () => {
    h.guest = true;
    report.settle = false;
    expect((await callDoor()).status).toBe(403);
  });
});

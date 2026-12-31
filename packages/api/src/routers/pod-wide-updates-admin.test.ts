/**
 * Applying updates for the whole pod is a pod admin's, at each of its three
 * doors: the two Hub passes and `capabilities.applyUpdates`. The real routes
 * and procedure run; the passes themselves are stubbed and must not be reached.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../context.js";

const USER = "0aaaaaaa-0000-4000-8000-000000000001";
const h = vi.hoisted(() => ({ podAdmin: true, ran: vi.fn(), told: vi.fn() }));
const REPORT = {
  checked: 0,
  dryRun: false,
  applied: [],
  skipped: [],
  updatesAvailable: [],
  conflicts: [],
};

vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => userId === USER && h.podAdmin,
}));
vi.mock(
  "../services/capabilities/reconcile-capabilities-to-templates.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reconcileCapabilitiesToTemplates: async (o: { dryRun?: boolean }) => {
      h.ran("capabilities", !!o.dryRun);
      return { ...REPORT, dryRun: !!o.dryRun, updatesAvailable: [{}] };
    },
  })
);
vi.mock(
  "../services/capabilities/reconcile-standalone-configs-to-templates.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    reconcileStandaloneConfigsToTemplates: async (o: { dryRun?: boolean }) => {
      h.ran("configs", !!o.dryRun);
      return { ...REPORT, dryRun: !!o.dryRun };
    },
  })
);
vi.mock(
  "../services/package-updates/space-update-notices.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    syncSpaceUpdateNotices: async () => h.told(),
  })
);
vi.mock("./hub-protocol/rest/_shared.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveActingContext: async () => ({
    ok: true,
    userId: USER,
    workspaceId: null,
    role: "owner",
  }),
}));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

const { registerCapabilitiesRoutes } =
  await import("./hub-protocol/rest/capabilities.js");
const { capabilitiesRouter } = await import("./capabilities.js");

const post = (path: string, body: object) => {
  const app = new OpenAPIHono();
  app.use("*", async (c, next) => {
    c.set("userId" as never, USER as never);
    c.set("scopes" as never, ["hub-protocol.write"] as never);
    await next();
  });
  registerCapabilitiesRoutes(app as never);
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
};
const applyUpdates = () =>
  capabilitiesRouter
    .createCaller({
      authenticated: true,
      userId: USER,
      workspaceId: null,
    } as unknown as Context)
    .applyUpdates({});

beforeEach(() => {
  h.podAdmin = true;
  h.ran.mockClear();
  h.told.mockClear();
});

describe.each([
  ["/capabilities/reconcile", "capabilities"],
  ["/configs/reconcile", "configs"],
])("POST %s", (path, pass) => {
  it("somebody who is no pod admin: refused, and nothing runs", async () => {
    h.podAdmin = false;
    const res = await post(path, { dryRun: false });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Only a pod admin may apply updates for the whole pod.",
    });
    expect(h.ran).not.toHaveBeenCalled();
  });

  it("a pod admin: it runs", async () => {
    expect((await post(path, { dryRun: false })).status).toBe(200);
    expect(h.ran).toHaveBeenCalledWith(pass, false);
    // The line on Home says at once what still waits.
    expect(h.told).toHaveBeenCalledTimes(1);
  });

  it("a dry run writes nothing: open as before", async () => {
    h.podAdmin = false;
    expect((await post(path, { dryRun: true })).status).toBe(200);
    expect(h.ran).toHaveBeenCalledWith(pass, true);
    expect(h.told).not.toHaveBeenCalled();
  });
});

describe("capabilities.applyUpdates", () => {
  it("somebody who is no pod admin: refused, and nothing runs", async () => {
    h.podAdmin = false;
    await expect(applyUpdates()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.ran).not.toHaveBeenCalled();
  });

  it("a pod admin: it runs", async () => {
    await applyUpdates();
    expect(h.ran).toHaveBeenCalledWith("capabilities", false);
    expect(h.told).toHaveBeenCalledTimes(1);
  });
});

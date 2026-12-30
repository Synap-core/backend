/**
 * `GET /terminal/logs` is for pod admins (finding 2223c47d): it asked only for
 * `hub-protocol.read`, so anybody on the pod could read the server's logs.
 *
 * The real route and the real `isPodAdmin`; mocked: the one reader of the pod
 * role under it (`podRoleOf`, its own tests are in @synap/database) and the
 * `docker logs` process. Each refusal below is red without the check, and
 * asserts that no log was read.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  podRoleOf: vi.fn(),
  execFile: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  podRoleOf: h.podRoleOf,
}));
vi.mock("child_process", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  execFile: h.execFile,
}));

import { registerTerminalRoutes } from "./terminal.js";
import type { HubVariables } from "./_shared.js";

const ROLES: Record<string, "owner" | "admin"> = {
  "the-owner": "owner",
  "an-admin": "admin",
};

function logsAs(
  userId: string | undefined,
  vars: Record<string, unknown> = {},
  query = "service=api"
) {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    if (userId) c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read"]);
    for (const [k, v] of Object.entries(vars)) c.set(k as never, v as never);
    await next();
  });
  registerTerminalRoutes(app);
  return app.request(`/terminal/logs?${query}`);
}

beforeEach(() => {
  h.podRoleOf.mockReset();
  h.podRoleOf.mockImplementation(async (id: string) => ROLES[id] ?? null);
  h.execFile.mockReset();
  h.execFile.mockImplementation(
    (
      _cmd: string,
      _args: string[],
      _opts: unknown,
      done: (err: null, out: { stdout: string; stderr: string }) => void
    ) => done(null, { stdout: "GET /api/hub/entities 200", stderr: "" })
  );
});

describe("GET /terminal/logs", () => {
  it.each([
    ["the pod's owner", "the-owner", {}],
    ["a pod admin", "an-admin", {}],
    ["an admin's own agent key", "an-admin", { agentUserId: "their-agent" }],
    ["an admin's Synap AI turn", "an-admin", { keyType: "is_internal" }],
  ])("%s reads the logs", async (_name, userId, vars) => {
    const res = await logsAs(userId, vars);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      service: "api",
      output: "GET /api/hub/entities 200",
    });
  });

  it.each([
    ["a member who is not a pod admin", "a-member", {}],
    ["a member's agent key", "a-member", { agentUserId: "their-agent" }],
    ["a member's Synap AI turn", "a-member", { keyType: "is_internal" }],
    ["an unknown user id", "nobody", {}],
    ["a call that names no person", undefined, {}],
  ])("%s is refused in plain words", async (_name, userId, vars) => {
    const res = await logsAs(userId, vars);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error:
        "Only a pod admin can read the server's logs: they can mention other people's activity.",
    });
    expect(h.execFile).not.toHaveBeenCalled();
  });

  it("a failed admin check reads nothing", async () => {
    h.podRoleOf.mockRejectedValue(new Error("db down"));
    expect((await logsAs("an-admin")).status).toBe(500);
    expect(h.execFile).not.toHaveBeenCalled();
  });

  it("an unknown service is still a 400 for an admin", async () => {
    expect((await logsAs("an-admin", {}, "service=nope")).status).toBe(400);
  });
});

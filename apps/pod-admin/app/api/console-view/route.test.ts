/**
 * "View as" (decision 7020a986): the route saves the person's own choice
 * through the pod's door, then sets a fresh console-view cookie so the proxy
 * asks "which console?" again at once. Behavioural: the route runs with the
 * Kratos and pod callers mocked, and the test reads what it called.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ path: string; input: unknown }> = [];

let session: "active" | "none" = "active";
let pod: "ok" | "refused" = "ok";
vi.mock("../../../lib/kratos", () => ({
  apiSessionDenial: async () =>
    session === "active" ? null : Response.json({}, { status: 401 }),
}));
vi.mock("../../../lib/pod-trpc", () => ({
  callPodMutation: async (path: string, input: unknown) => {
    calls.push({ path, input });
    return pod === "ok"
      ? {
          ok: true,
          data: {
            podRole: "owner",
            viewAs: (input as { viewAs: string }).viewAs,
            view: "member",
          },
        }
      : { ok: false, status: 503, message: "Could not reach this pod." };
  },
}));

import { CONSOLE_VIEW_COOKIE } from "../../../lib/route-policy";
import { POST } from "./route";

const post = (body: unknown) =>
  POST(
    new Request("https://pod-admin.test/api/console-view", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "s=1" },
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  session = "active";
  pod = "ok";
  calls.length = 0;
});

describe("POST /api/console-view", () => {
  it("saves the choice through the pod's own door and says the level it gives", async () => {
    const res = await post({ viewAs: "member", extra: "dropped" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, viewAs: "member" });
    expect(calls).toEqual([
      { path: "preferences.setViewAs", input: { viewAs: "member" } },
    ]);
  });

  it("sets a fresh console-view cookie each time, so the proxy asks again", async () => {
    const first = (await post({ viewAs: "member" })).headers.get("set-cookie");
    const second = (await post({ viewAs: "owner" })).headers.get("set-cookie");
    expect(first).toMatch(
      new RegExp(`^${CONSOLE_VIEW_COOKIE}=[0-9a-f-]{36}; Path=/; HttpOnly`)
    );
    expect(first).toContain("Secure");
    expect(second).not.toBe(first);
  });

  it("refuses anything but a level, and calls nothing", async () => {
    for (const body of [
      {},
      { viewAs: "boss" },
      { showOperations: true },
      null,
    ]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("calls nothing without a session", async () => {
    session = "none";
    expect((await post({ viewAs: "owner" })).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("says the pod's failure and sets no cookie", async () => {
    pod = "refused";
    const res = await post({ viewAs: "owner" });
    expect(res.status).toBe(503);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

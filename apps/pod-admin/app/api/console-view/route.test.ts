/**
 * "Show pod operations" (founder, 15 Dec 2026): the route saves the person's
 * own choice through the pod's door, then sets a fresh console-view cookie so
 * the proxy asks "which console?" again at once. Behavioural: the route runs
 * with the Kratos and pod callers mocked, and the test reads what it called.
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
            showOperations: (input as { showOperations: boolean })
              .showOperations,
            view: (input as { showOperations: boolean }).showOperations
              ? "admin"
              : "member",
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
  it("saves the choice through the pod's own door and says the console it gives", async () => {
    const res = await post({ showOperations: true, extra: "dropped" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, view: "admin" });
    expect(calls).toEqual([
      {
        path: "preferences.setShowOperations",
        input: { showOperations: true },
      },
    ]);
  });

  it("sets a fresh console-view cookie each time, so the proxy asks again", async () => {
    const first = (await post({ showOperations: false })).headers.get(
      "set-cookie"
    );
    const second = (await post({ showOperations: true })).headers.get(
      "set-cookie"
    );
    expect(first).toMatch(
      new RegExp(`^${CONSOLE_VIEW_COOKIE}=[0-9a-f-]{36}; Path=/; HttpOnly`)
    );
    expect(first).toContain("Secure");
    expect(second).not.toBe(first);
  });

  it("refuses anything but true or false, and calls nothing", async () => {
    for (const body of [{}, { showOperations: "on" }, null]) {
      expect((await post(body)).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("calls nothing without a session", async () => {
    session = "none";
    expect((await post({ showOperations: true })).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("says the pod's failure and sets no cookie", async () => {
    pod = "refused";
    const res = await post({ showOperations: true });
    expect(res.status).toBe(503);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

/**
 * What the proxy tells a page about its reader ("View as", decision
 * 7020a986): the role shown, the pod role and the level they view as. Driven
 * through the real proxy and gate with only the pod's answers stubbed, read
 * from the request headers Next forwards to the page.
 *
 * Each case rules out a wrong outcome: a client forging a header; a receiver
 * page that ignores the choice; a pod that cannot answer closing a
 * self-service page, or being read as an answer; a view that opens or closes
 * a page the gate decides.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const pod = {
  probe: 200,
  podRole: "owner" as "owner" | "admin" | null,
  viewAs: "owner" as "owner" | "admin" | "member",
};

let proxy: (typeof import("../proxy"))["proxy"];

beforeEach(async () => {
  Object.assign(pod, { probe: 200, podRole: "owner", viewAs: "owner" });
  // A fresh gate per test: it remembers a session's answers for 30 s.
  vi.resetModules();
  ({ proxy } = await import("../proxy"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).includes("/sessions/whoami")) {
        return json({
          id: "s1",
          active: true,
          identity: { id: "u1", traits: { email: "a@b.c" } },
        });
      }
      if (String(url).includes("preferences.consoleView")) {
        const { podRole, viewAs } = pod;
        const view = viewAs === "member" ? "member" : "admin";
        return json({ result: { data: { json: { podRole, viewAs, view } } } });
      }
      return json({}, pod.probe);
    })
  );
});

afterEach(() => vi.unstubAllGlobals());

async function visit(path: string, headers: Record<string, string> = {}) {
  const res = await proxy(
    new NextRequest(new URL(path, "https://admin.pod.test"), {
      headers: { cookie: "ory_kratos_session=abc", ...headers },
    })
  );
  // Next forwards an overridden request header under this name.
  const sent = (name: string) =>
    res.headers.get(`x-middleware-request-${name}`);
  return {
    status: res.status,
    location: res.headers.get("location"),
    role: sent("x-pod-console-role"),
    podRole: sent("x-pod-console-pod-role"),
    viewAs: sent("x-pod-console-view-as"),
  };
}

const PASSED = { status: 200, location: null };
const NOTHING = { role: null, podRole: null, viewAs: null };
const FORGED = {
  "x-pod-console-role": "admin",
  "x-pod-console-pod-role": "owner",
  "x-pod-console-view-as": "owner",
};

describe("the proxy stamps who reads and what they are shown", () => {
  it("an owner, on a console page", async () => {
    expect(await visit("/home")).toEqual({
      ...PASSED,
      role: "admin",
      podRole: "owner",
      viewAs: "owner",
    });
  });

  it("an owner viewing as a member, on a console page, a receiver and their own Settings", async () => {
    pod.viewAs = "member";
    for (const path of [
      "/home",
      "/open/project/p1",
      "/proposal/p1",
      "/settings/security",
    ]) {
      expect(await visit(path), path).toEqual({
        ...PASSED,
        role: "member",
        podRole: "owner",
        viewAs: "member",
      });
    }
  });

  it("keeps an admin page open for them: the view gates nothing", async () => {
    pod.viewAs = "member";
    expect(await visit("/keys")).toMatchObject({ ...PASSED, role: "member" });
  });

  it("a member is a member, whatever the client sends or the view says", async () => {
    pod.probe = 403;
    expect(await visit("/home", FORGED)).toEqual({
      ...PASSED,
      role: "member",
      podRole: null,
      viewAs: "member",
    });
    expect((await visit("/keys", FORGED)).location).toContain("/forbidden");
  });
});

describe("when the pod cannot say the role", () => {
  it("a self-service page still opens, with no role and nothing the client sent", async () => {
    pod.probe = 503;
    for (const path of ["/open/project/p1", "/settings/security"]) {
      expect(await visit(path, FORGED), path).toEqual({
        ...PASSED,
        ...NOTHING,
      });
    }
  });

  it("a console page asks to try again", async () => {
    pod.probe = 503;
    expect((await visit("/home")).status).toBe(503);
  });

  it("a page that shows nothing by role is not asked about it", async () => {
    expect(await visit("/connect", FORGED)).toEqual({ ...PASSED, ...NOTHING });
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(asked.some((u) => u.includes("whoami"))).toBe(true);
    expect(asked.some((u) => u.includes("sync.getStatus"))).toBe(false);
  });
});

describe("when the pod hangs on what only shapes the page", () => {
  /** A fetch that never answers, until its own signal gives up on it. */
  const hang = (init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(init.signal!.reason)
      );
    });
  /** Kratos answers; `hangs` says which of the pod's own reads never do. */
  function stub(hangs: (url: string) => boolean) {
    const answered = vi.mocked(fetch).getMockImplementation()!;
    const stubbed = vi.fn(async (url: string, init?: RequestInit) =>
      hangs(String(url)) ? hang(init) : answered(url, init)
    );
    vi.stubGlobal("fetch", stubbed);
    return stubbed;
  }
  const RECOVERY = "/settings/security?flow=f-1";

  it("the recovery page still opens within the timeout, on its own address, its flow kept", async () => {
    stub((url) => !url.includes("whoami"));
    const started = Date.now();
    const res = await proxy(
      new NextRequest(new URL(RECOVERY, "https://admin.pod.test"), {
        headers: { cookie: "ory_kratos_session=abc" },
      })
    );
    expect(Date.now() - started).toBeLessThan(3_000);
    // Passed on as asked: neither redirected nor rewritten, `?flow=` intact.
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(res.headers.get("x-middleware-request-x-pod-admin-id")).toBe("u1");
    expect(
      res.headers.get("x-middleware-request-x-pod-console-role")
    ).toBeNull();
  });

  it("asks again on the next page: giving up is no answer to remember", async () => {
    let hangs = true;
    stub((url) => hangs && !url.includes("whoami"));
    expect(await visit(RECOVERY)).toEqual({ ...PASSED, ...NOTHING });
    hangs = false;
    expect(await visit(RECOVERY)).toMatchObject({ role: "admin" });
  });

  it("an admin page waits for its role as before, however slow: no new refusal", async () => {
    const stubbed = stub(() => false);
    expect(await visit("/keys")).toMatchObject({ ...PASSED, role: "admin" });
    const signalOf = (part: string) =>
      stubbed.mock.calls.find(([url]) => String(url).includes(part))![1]
        ?.signal;
    expect(signalOf("sync.getStatus")).toBeUndefined();
    expect(signalOf("whoami")).toBeUndefined();
    // Only which console to draw is bounded.
    expect(signalOf("preferences.consoleView")).toBeDefined();
  });

  it("an admin page whose console view hangs opens as the probe allows", async () => {
    stub((url) => url.includes("preferences.consoleView"));
    expect(await visit("/keys")).toEqual({
      ...PASSED,
      role: "admin",
      podRole: null,
      viewAs: "admin",
    });
  });
});

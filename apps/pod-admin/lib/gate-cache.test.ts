/**
 * The proxy's gate answers: asked together, a positive one reused for 30 s,
 * a "no" or a "could not tell" never reused (founder accepted the 30 s
 * window, 2026-11-20). Driven through the real `checkSession` /
 * `podAdminRole` with only `fetch` stubbed, so the wire shapes are the real
 * ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ACTIVE = {
  id: "s1",
  active: true,
  identity: { id: "u1", traits: { email: "a@b.c", name: "Ada" } },
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** `preferences.consoleView`'s tRPC envelope. */
const consoleView = (
  podRole: string | null,
  viewAs: "owner" | "admin" | "member"
) =>
  json({
    result: {
      data: {
        json: {
          podRole,
          viewAs,
          view: viewAs === "member" ? "member" : "admin",
        },
      },
    },
  });

/**
 * The pod: whoami, the role probe and "which console?", each answering what
 * the test says.
 */
function pod(
  whoami: () => Response | Promise<Response>,
  role: () => Response | Promise<Response> = () => json({ ok: true }),
  view: () => Response | Promise<Response> = () => consoleView("admin", "admin")
) {
  const fetchMock = vi.fn(async (url: string) =>
    String(url).includes("/sessions/whoami")
      ? whoami()
      : String(url).includes("preferences.consoleView")
        ? view()
        : role()
  );
  vi.stubGlobal("fetch", fetchMock);
  return {
    fetchMock,
    whoamiCalls: () =>
      fetchMock.mock.calls.filter(([u]) => String(u).includes("whoami")).length,
    roleCalls: () =>
      fetchMock.mock.calls.filter(([u]) => String(u).includes("sync.getStatus"))
        .length,
    viewCalls: () =>
      fetchMock.mock.calls.filter(([u]) =>
        String(u).includes("preferences.consoleView")
      ).length,
  };
}

const caller = (cookie: string) =>
  new Headers({ cookie, "x-forwarded-for": "198.51.100.7" });

const SESSION_A = "ory_kratos_session=" + "a".repeat(80);
const SESSION_B = "ory_kratos_session=" + "b".repeat(80);

let gate: typeof import("./gate-cache");

beforeEach(async () => {
  // A fresh module per test: the cache is module state, by design.
  vi.resetModules();
  gate = await import("./gate-cache");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a positive answer is reused within 30 s", () => {
  it("asks the pod nothing the second time for the same session", async () => {
    const p = pod(() => json(ACTIVE));
    const first = await gate.gateAnswers(caller(SESSION_A), true);
    const second = await gate.gateAnswers(caller(SESSION_A), true);
    expect(first).toEqual({
      session: {
        state: "active",
        identity: { id: "u1", email: "a@b.c", name: "Ada" },
      },
      role: "admin",
      shown: {
        role: "admin",
        podRole: "admin",
        viewAs: "admin",
        settled: true,
      },
    });
    expect(second).toEqual(first);
    expect(p.fetchMock).toHaveBeenCalledTimes(3); // the first request's three
  });

  it("keys on the Kratos cookie only: other cookies changing share the entry", async () => {
    const p = pod(() => json(ACTIVE));
    await gate.gateAnswers(caller(`theme=dark; ${SESSION_A}`), true);
    await gate.gateAnswers(caller(`${SESSION_A}; nav=collapsed`), true);
    expect(p.whoamiCalls()).toBe(1);
    expect(p.roleCalls()).toBe(1);
  });

  it("keeps a member's role too", async () => {
    const p = pod(
      () => json(ACTIVE),
      () => json({ error: "FORBIDDEN" }, 403)
    );
    await gate.gateAnswers(caller(SESSION_A), true);
    const again = await gate.gateAnswers(caller(SESSION_A), true);
    expect(again.role).toBe("member");
    expect(p.roleCalls()).toBe(1);
  });

  it("asks again once 30 s have passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T10:00:00Z"));
    const p = pod(() => json(ACTIVE));
    await gate.gateAnswers(caller(SESSION_A), true);
    vi.setSystemTime(new Date("2026-11-20T10:00:29Z"));
    await gate.gateAnswers(caller(SESSION_A), true);
    expect(p.whoamiCalls()).toBe(1);
    vi.setSystemTime(new Date("2026-11-20T10:00:31Z"));
    await gate.gateAnswers(caller(SESSION_A), true);
    expect(p.whoamiCalls()).toBe(2);
    expect(p.roleCalls()).toBe(2);
  });
});

describe("a no, or a could-not-tell, is never reused", () => {
  it.each([
    ["no session (401)", () => json({ error: "no session" }, 401)],
    ["an inactive session", () => json({ ...ACTIVE, active: false })],
    ["a rate-limited pod (429)", () => json({ error: "slow down" }, 429)],
    ["a failing pod (502)", () => json({ error: "bad gateway" }, 502)],
    [
      "an unreachable pod",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("asks Kratos again after %s", async (_, answer) => {
    const p = pod(answer);
    const first = await gate.gateAnswers(caller(SESSION_A), true);
    expect(first.session.state).not.toBe("active");
    await gate.gateAnswers(caller(SESSION_A), true);
    expect(p.whoamiCalls()).toBe(2);
  });

  it("asks the role again after the probe could not answer", async () => {
    const p = pod(
      () => json(ACTIVE),
      () => json({ error: "slow down" }, 429)
    );
    const first = await gate.gateAnswers(caller(SESSION_A), true);
    expect(first.role).toBe("unavailable");
    await gate.gateAnswers(caller(SESSION_A), true);
    expect(p.roleCalls()).toBe(2);
    // The session itself was a yes, and is reused.
    expect(p.whoamiCalls()).toBe(1);
  });
});

describe("a request without a Kratos session cookie asks the pod nothing", () => {
  // Docker's health probe, a bot, a signed-out visit: whoami could only say
  // 401, so the proxy answers "no session" itself (6 Dec 2026: the probe alone
  // cost the backend 240 calls an hour).
  it.each([
    ["no cookie at all", ""],
    ["other cookies only", "theme=dark; nav=collapsed"],
    ["an empty Kratos cookie", "ory_kratos_session="],
  ])("%s: no session, no role, no call", async (_, cookie) => {
    const p = pod(() => json(ACTIVE));
    for (const needRole of [true, false]) {
      expect(await gate.gateAnswers(caller(cookie), needRole)).toEqual({
        session: { state: "none" },
        role: null,
      });
    }
    expect(p.fetchMock).not.toHaveBeenCalled();
  });
});

describe("two sessions never share an answer", () => {
  it("asks for each cookie and returns each its own identity", async () => {
    const p = pod(() => json(ACTIVE));
    await gate.gateAnswers(caller(SESSION_A), true);
    p.fetchMock.mockImplementation(async (url: string) =>
      String(url).includes("whoami")
        ? json({
            ...ACTIVE,
            identity: { id: "u2", traits: { email: "b@b.c" } },
          })
        : json({ error: "FORBIDDEN" }, 403)
    );
    const b = await gate.gateAnswers(caller(SESSION_B), true);
    expect(b.session).toEqual({
      state: "active",
      identity: { id: "u2", email: "b@b.c", name: null },
    });
    expect(b.role).toBe("member");
    const a = await gate.gateAnswers(caller(SESSION_A), true);
    expect(a.role).toBe("admin");
    expect(p.whoamiCalls()).toBe(2);
  });

  it("holds the hash, never the cookie value", () => {
    const key = gate.sessionCacheKey(caller(SESSION_A));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("aaaa");
    expect(gate.sessionCacheKey(caller(SESSION_B))).not.toBe(key);
  });
});

describe("whoami and the role probe start together", () => {
  it("sends both before either answers", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const p = pod(
      async () => {
        await held;
        return json(ACTIVE);
      },
      async () => {
        await held;
        return json({ ok: true });
      }
    );
    const pending = gate.gateAnswers(caller(SESSION_A), true);
    await new Promise((r) => setTimeout(r, 0));
    expect(p.whoamiCalls()).toBe(1);
    expect(p.roleCalls()).toBe(1);
    release();
    expect((await pending).role).toBe("admin");
  });

  it("skips the role probe on a path that does not need it", async () => {
    const p = pod(() => json(ACTIVE));
    const answers = await gate.gateAnswers(caller(SESSION_A), false);
    expect(answers.role).toBeNull();
    expect(answers.shown).toBeUndefined();
    expect(p.roleCalls()).toBe(0);
    expect(p.viewCalls()).toBe(0);
  });
});

describe("the memory is bounded", () => {
  it("drops the oldest session past 1000 entries", async () => {
    const p = pod(() => json(ACTIVE));
    const session = (n: number) =>
      caller(`ory_kratos_session=${String(n).padStart(80, "0")}`);
    for (let n = 0; n <= gate.GATE_CACHE_MAX_ENTRIES; n++) {
      await gate.gateAnswers(session(n), false);
    }
    const asked = p.whoamiCalls();
    await gate.gateAnswers(session(gate.GATE_CACHE_MAX_ENTRIES), false);
    expect(p.whoamiCalls()).toBe(asked); // the newest is still held
    await gate.gateAnswers(session(0), false);
    expect(p.whoamiCalls()).toBe(asked + 1); // the oldest was dropped
  });
});

describe("which console the person is shown (View as, decision 7020a986)", () => {
  it("keeps the owner's admin gate but shows them the member console when they view as a member", async () => {
    const p = pod(
      () => json(ACTIVE),
      () => json({ ok: true }),
      () => consoleView("owner", "member")
    );
    const answers = await gate.gateAnswers(caller(SESSION_A), true);
    expect(answers.role).toBe("admin");
    expect(answers.shown).toEqual({
      role: "member",
      podRole: "owner",
      viewAs: "member",
      settled: true,
    });
    await gate.gateAnswers(caller(SESSION_A), true);
    expect(p.viewCalls()).toBe(1);
  });

  it("reads an older pod's answer, which has no viewAs, by the console it names", async () => {
    const older = (view: "admin" | "member") =>
      json({
        result: {
          data: {
            json: { podRole: "owner", showOperations: view === "admin", view },
          },
        },
      });
    for (const [view, viewAs] of [
      ["admin", "owner"],
      ["member", "member"],
    ] as const) {
      vi.resetModules();
      gate = await import("./gate-cache");
      pod(
        () => json(ACTIVE),
        () => json({ ok: true }),
        () => older(view)
      );
      const { shown } = await gate.gateAnswers(caller(SESSION_A), true);
      expect(shown).toEqual({
        role: view,
        podRole: "owner",
        viewAs,
        settled: true,
      });
    }
  });

  it("never shows a member more than the probe allows", async () => {
    pod(
      () => json(ACTIVE),
      () => json({ error: "FORBIDDEN" }, 403),
      () => consoleView("owner", "owner")
    );
    const answers = await gate.gateAnswers(caller(SESSION_A), true);
    expect(answers.role).toBe("member");
    expect(answers.shown?.role).toBe("member");
    expect(answers.shown?.podRole).toBeNull();
  });

  it("a role it does not know is an answer: the console the pod named, kept", async () => {
    for (const [probe, viewAs, role] of [
      [200, "admin", "admin"],
      [200, "member", "member"],
      [403, "admin", "member"],
    ] as const) {
      vi.resetModules();
      gate = await import("./gate-cache");
      const p = pod(
        () => json(ACTIVE),
        () => json({}, probe),
        () => consoleView("editor", viewAs)
      );
      const { shown } = await gate.gateAnswers(caller(SESSION_A), true);
      expect(shown).toEqual({
        role,
        podRole: null,
        viewAs: role,
        settled: true,
      });
      await gate.gateAnswers(caller(SESSION_A), true);
      expect(p.viewCalls()).toBe(1);
    }
  });

  it("an unread view shows what the probe said, and is asked again", async () => {
    const p = pod(
      () => json(ACTIVE),
      () => json({ ok: true }),
      () => json({ error: "not found" }, 404)
    );
    const first = await gate.gateAnswers(caller(SESSION_A), true);
    expect(first.shown).toEqual({
      role: "admin",
      podRole: null,
      viewAs: "admin",
      settled: false,
    });
    await gate.gateAnswers(caller(SESSION_A), true);
    expect(p.viewCalls()).toBe(2);
    // The role was a yes, and is reused.
    expect(p.roleCalls()).toBe(1);
  });

  it("asks again at once when the console-view cookie changes", async () => {
    const p = pod(() => json(ACTIVE));
    await gate.gateAnswers(caller(SESSION_A), true);
    await gate.gateAnswers(caller(`${SESSION_A}; pod_console_view=n1`), true);
    await gate.gateAnswers(caller(`${SESSION_A}; pod_console_view=n1`), true);
    expect(p.viewCalls()).toBe(2);
    expect(
      gate.sessionCacheKey(caller(`${SESSION_A}; pod_console_view=n2`))
    ).not.toBe(
      gate.sessionCacheKey(caller(`${SESSION_A}; pod_console_view=n1`))
    );
    // Alone, the view cookie is no session.
    expect(gate.sessionCacheKey(caller("pod_console_view=n1"))).toBeNull();
  });
});

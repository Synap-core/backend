/**
 * Host faults reach the operator, and "told" is claimed only when the Control
 * Plane answered that a ticket exists (founder, 21 Dec 2026). Catches: a pod
 * admin line "Your operator has been told" with nobody told; a fault never
 * reported; a cleared fault left open on the CP; the operator's own choices
 * (its policy file, a masked timer) filed as faults.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  podCpAuthHeaders: vi.fn(),
}));
vi.mock("@synap/database", () => ({
  podCpAuthHeaders: auth.podCpAuthHeaders,
}));

import { buildPodUpdatesStatus } from "../pod-updates/index.js";
import {
  HOST_FAULT_REREPORT_MS,
  runHostFaultPass,
  sendHostFault,
  type HostFaultReport,
  type HostFaultSendResult,
} from "./index.js";
import {
  currentOperatorNotices,
  detectHostFaults,
  HOST_REPORT_STALE_MS,
  resetOperatorNotices,
  type HostFaultInput,
} from "./notices.js";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const fresh = new Date(NOW - 2 * 60_000).toISOString();

function host(
  over: Partial<{
    checkedAt: string;
    timer: string;
    auto: boolean;
    source: string;
    pod: string;
  }> = {}
): HostFaultInput {
  return {
    read: "ok",
    checkedAt: over.checkedAt ?? fresh,
    timer: over.timer ?? "disabled",
    effective: { auto: over.auto ?? true },
    source: { auto: over.source ?? "default" },
    pod: { read: over.pod ?? "absent" },
  };
}

beforeEach(() => resetOperatorNotices());

describe("detectHostFaults", () => {
  it("auto on (the pod's choice or default) with a timer still off after heal tried is a fault", () => {
    for (const source of ["pod", "default"]) {
      for (const timer of ["disabled", "not-installed"]) {
        expect(detectHostFaults(host({ source, timer }), NOW)).toEqual([
          { kind: "update_timer_off", timer },
        ]);
      }
    }
  });

  it("the operator's own choices and a healthy timer are not faults", () => {
    expect(detectHostFaults(host({ timer: "enabled" }), NOW)).toEqual([]);
    expect(detectHostFaults(host({ source: "operator" }), NOW)).toEqual([]);
    expect(detectHostFaults(host({ auto: false }), NOW)).toEqual([]);
    for (const timer of ["masked", "no-systemd", "other"]) {
      expect(detectHostFaults(host({ timer }), NOW)).toEqual([]);
    }
    expect(detectHostFaults(host({ pod: "invalid" }), NOW)).toEqual([]);
  });

  it("a report older than heal's rhythm allows is a host that stopped reporting, nothing more", () => {
    const old = new Date(NOW - HOST_REPORT_STALE_MS - 1000).toISOString();
    expect(detectHostFaults(host({ checkedAt: old }), NOW)).toEqual([
      { kind: "host_not_reporting", lastReportAt: old },
    ]);
  });

  it("no report at all is no fault (a new pod, a failed read)", () => {
    expect(detectHostFaults({ read: "absent" }, NOW)).toEqual([]);
    expect(detectHostFaults({ read: "unreadable" }, NOW)).toEqual([]);
    expect(detectHostFaults(host({ checkedAt: "garbage" }), NOW)).toEqual([]);
  });
});

describe("runHostFaultPass", () => {
  function harness(answer: HostFaultSendResult = { told: true }) {
    const sent: HostFaultReport[] = [];
    let report: HostFaultInput = host();
    let now = NOW;
    let reply = answer;
    const deps = {
      readHost: async () => report,
      send: async (r: HostFaultReport) => {
        sent.push(r);
        return r.state === "resolved" ? { told: true as const } : reply;
      },
      now: () => now,
    };
    return {
      sent,
      deps,
      set: (r: HostFaultInput) => (report = r),
      advance: (ms: number) => (now += ms),
      answer: (r: HostFaultSendResult) => (reply = r),
    };
  }

  it("reports an open fault once, says told, and repeats it only every 6 h", async () => {
    const h = harness();
    await runHostFaultPass(h.deps);
    expect(h.sent).toEqual([
      { state: "open", kind: "update_timer_off", timer: "disabled" },
    ]);
    expect(currentOperatorNotices()).toEqual([
      {
        kind: "update_timer_off",
        state: "told",
        toldAt: new Date(NOW).toISOString(),
      },
    ]);
    h.advance(5 * 60_000);
    await runHostFaultPass(h.deps);
    expect(h.sent).toHaveLength(1);
    h.advance(HOST_FAULT_REREPORT_MS);
    await runHostFaultPass(h.deps);
    expect(h.sent).toHaveLength(2);
    // The first time the operator was told stays the one shown.
    expect(currentOperatorNotices()[0]).toMatchObject({
      state: "told",
      toldAt: new Date(NOW).toISOString(),
    });
  });

  it("never claims told when the CP did not file a ticket, and tries again next pass", async () => {
    const h = harness({ told: false, reason: "not_enrolled" });
    await runHostFaultPass(h.deps);
    expect(currentOperatorNotices()).toEqual([
      {
        kind: "update_timer_off",
        state: "not_told",
        reason: "not_enrolled",
        at: new Date(NOW).toISOString(),
      },
    ]);
    h.answer({ told: true });
    h.advance(5 * 60_000);
    await runHostFaultPass(h.deps);
    expect(h.sent).toHaveLength(2);
    expect(currentOperatorNotices()[0]?.state).toBe("told");
  });

  it("a fault that cleared is resolved on the CP once, then forgotten", async () => {
    const h = harness();
    await runHostFaultPass(h.deps);
    h.set(host({ timer: "enabled" }));
    await runHostFaultPass(h.deps);
    expect(h.sent.at(-1)).toEqual({
      state: "resolved",
      kind: "update_timer_off",
    });
    expect(currentOperatorNotices()).toEqual([]);
    await runHostFaultPass(h.deps);
    expect(h.sent).toHaveLength(2);
  });

  it("a fault that was never told is not resolved on the CP (there is no ticket)", async () => {
    const h = harness({ told: false, reason: "no_control_plane" });
    await runHostFaultPass(h.deps);
    h.set(host({ timer: "enabled" }));
    await runHostFaultPass(h.deps);
    expect(h.sent.map((r) => r.state)).toEqual(["open"]);
    expect(currentOperatorNotices()).toEqual([]);
  });
});

describe("sendHostFault", () => {
  const env = { ...process.env };
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env.CONTROL_PLANE_URL = "https://cp.example.com";
    auth.podCpAuthHeaders.mockResolvedValue({
      via: "pod-jwt",
      headers: { Authorization: "Bearer t" },
      bearer: "t",
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    process.env = { ...env };
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    auth.podCpAuthHeaders.mockReset();
  });
  const open: HostFaultReport = {
    state: "open",
    kind: "update_timer_off",
    timer: "disabled",
  };

  it("posts the report to /internal/host-faults under the pod-signed `host` purpose; told = a ticket exists", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ recorded: true, ticketed: true }), {
        status: 202,
      })
    );
    expect(await sendHostFault(open)).toEqual({ told: true });
    expect(auth.podCpAuthHeaders).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "host" })
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://cp.example.com/internal/host-faults");
    expect(JSON.parse(init.body)).toEqual(open);
    expect(init.headers.Authorization).toBe("Bearer t");
  });

  it("recorded without a ticket is not told", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ recorded: true, ticketed: false }), {
        status: 202,
      })
    );
    expect(await sendHostFault(open)).toEqual({
      told: false,
      reason: "no_ticket",
    });
  });

  it("a refusal, no CP, plain http or no enrolled key is not told, and sends nothing it should not", async () => {
    fetchMock.mockResolvedValue(new Response("no", { status: 401 }));
    expect(await sendHostFault(open)).toEqual({
      told: false,
      reason: "failed",
    });
    fetchMock.mockClear();
    process.env.CONTROL_PLANE_URL = "http://cp.example.com";
    expect(await sendHostFault(open)).toEqual({
      told: false,
      reason: "no_control_plane",
    });
    delete process.env.CONTROL_PLANE_URL;
    delete process.env.CP_URL;
    expect(await sendHostFault(open)).toEqual({
      told: false,
      reason: "no_control_plane",
    });
    process.env.CONTROL_PLANE_URL = "https://cp.example.com";
    auth.podCpAuthHeaders.mockResolvedValue(null);
    expect(await sendHostFault(open)).toEqual({
      told: false,
      reason: "not_enrolled",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/pod-updates carries the notices", () => {
  const told = {
    kind: "update_timer_off" as const,
    state: "told" as const,
    toldAt: "2026-12-22T10:00:00.000Z",
  };
  it("buildPodUpdatesStatus returns what this process told the operator", async () => {
    const s = await buildPodUpdatesStatus({
      readSettingsRaw: async () => ({}),
      readLastUpdate: async () => ({ read: "absent" }),
      readHostAutoUpdate: async () => ({ read: "absent" }),
      readOperatorNotices: () => [told],
    });
    expect(s.operatorNotices).toEqual([told]);
  });
});

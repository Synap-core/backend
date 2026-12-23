/**
 * Does this pod's Kratos run "Continue with Synap Cloud"? `flowOffersCloud` is
 * pure; `probeKratosCloudMethod` asks Kratos for a login flow and never folds
 * "Kratos did not answer" into "the method is off".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

import {
  flowOffersCloud,
  probeKratosCloudMethod,
  resetKratosCloudMethodCache,
} from "./kratos-cloud-method.js";

const node = (group: string, name: string, value: unknown) => ({
  group,
  attributes: { name, value },
});

const withCloud = {
  ui: {
    nodes: [
      node("default", "csrf_token", "t"),
      node("oidc", "provider", "github"),
      node("oidc", "provider", "cp"),
    ],
  },
};
const withoutCloud = {
  ui: {
    nodes: [node("default", "csrf_token", "t"), node("password", "x", "")],
  },
};

describe("flowOffersCloud", () => {
  it("is true only for an oidc provider button whose value is cp", () => {
    expect(flowOffersCloud(withCloud)).toBe(true);
  });

  it("is false with no oidc group at all (the method is disabled)", () => {
    expect(flowOffersCloud(withoutCloud)).toBe(false);
  });

  it("is false when oidc runs other providers but not cp", () => {
    expect(
      flowOffersCloud({ ui: { nodes: [node("oidc", "provider", "github")] } })
    ).toBe(false);
  });

  it("is false for a cp value outside the oidc group or under another name", () => {
    expect(
      flowOffersCloud({ ui: { nodes: [node("default", "provider", "cp")] } })
    ).toBe(false);
    expect(
      flowOffersCloud({ ui: { nodes: [node("oidc", "other", "cp")] } })
    ).toBe(false);
  });

  it("is false for anything that is not a flow", () => {
    expect(flowOffersCloud(null)).toBe(false);
    expect(flowOffersCloud({})).toBe(false);
    expect(flowOffersCloud({ ui: { nodes: "x" } })).toBe(false);
  });
});

describe("probeKratosCloudMethod", () => {
  const URL_ = "http://kratos:4433/";
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  beforeEach(() => {
    resetKratosCloudMethodCache();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("live when the login flow offers the cp provider; asks the login flow, JSON, no redirect", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(withCloud));
    vi.stubGlobal("fetch", fetchMock);

    expect(await probeKratosCloudMethod(URL_)).toBe("live");
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "http://kratos:4433/self-service/login/browser"
    );
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      headers: { Accept: "application/json" },
      redirect: "manual",
    });
  });

  it("off when the flow came back without the cp provider", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(withoutCloud)));
    expect(await probeKratosCloudMethod(URL_)).toBe("off");
  });

  it("unknown, never off, when Kratos errors, is unreachable or answers a non-flow", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({}, 500)));
    expect(await probeKratosCloudMethod(URL_)).toBe("unknown");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("ECONNREFUSED"))
    );
    expect(await probeKratosCloudMethod(URL_)).toBe("unknown");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>", { status: 200 }))
    );
    expect(await probeKratosCloudMethod(URL_)).toBe("unknown");
  });

  it("unknown with no Kratos configured (local mode)", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await probeKratosCloudMethod("")).toBe("unknown");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("remembers a live or off answer for 30 s, never an unknown one", async () => {
    let t = 1_000;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({}, 500))
      .mockResolvedValueOnce(json(withoutCloud))
      .mockResolvedValue(json(withCloud));
    vi.stubGlobal("fetch", fetchMock);

    expect(await probeKratosCloudMethod(URL_, () => t)).toBe("unknown");
    expect(await probeKratosCloudMethod(URL_, () => t)).toBe("off");
    t += 10_000;
    expect(await probeKratosCloudMethod(URL_, () => t)).toBe("off");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    t += 25_000;
    expect(await probeKratosCloudMethod(URL_, () => t)).toBe("live");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

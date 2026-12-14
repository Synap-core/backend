import { afterEach, describe, expect, it, vi } from "vitest";
import {
  POD_PUBLIC_URL_CONFIGURATION_ERROR,
  canonicalPublicPodUrl,
  serverPodUrl,
} from "./public-pod-url";
import {
  fetchPodAddress,
  podUrl,
  podUrlOrNull,
  resetPodAddress,
  setPodAddress,
} from "./pod-address";
import { createLoginFlow } from "./kratos-flow";

const initialPublicPodUrl = process.env.POD_PUBLIC_URL;

afterEach(() => {
  vi.restoreAllMocks();
  if (initialPublicPodUrl === undefined) {
    delete process.env.POD_PUBLIC_URL;
  } else {
    process.env.POD_PUBLIC_URL = initialPublicPodUrl;
  }
});

describe("serverPodUrl", () => {
  it("rejects an insecure remote Pod URL instead of falling back to Pod Admin", () => {
    process.env.POD_PUBLIC_URL = "http://pod.example.test";

    expect(serverPodUrl()).toBe("");
  });

  it("keeps a canonical HTTPS Pod URL", () => {
    process.env.POD_PUBLIC_URL = "https://pod.example.test/";

    expect(serverPodUrl()).toBe("https://pod.example.test");
  });

  it("surfaces deployment configuration before attempting a Kratos request", async () => {
    process.env.POD_PUBLIC_URL = "http://pod.example.test";
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await expect(createLoginFlow()).rejects.toThrow(
      POD_PUBLIC_URL_CONFIGURATION_ERROR
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("creates a JSON browser flow through the configured Pod API", async () => {
    process.env.POD_PUBLIC_URL = "https://pod.example.test";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "login-flow",
          ui: {
            action: "https://pod.example.test/login",
            method: "POST",
            nodes: [],
          },
        }),
        { headers: { "content-type": "application/json" } }
      )
    );

    await expect(createLoginFlow()).resolves.toEqual({
      flow: expect.objectContaining({ id: "login-flow" }),
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://pod.example.test/.ory/kratos/public/self-service/login/browser",
      expect.objectContaining({
        credentials: "include",
        headers: { Accept: "application/json" },
      })
    );
  });
});

describe("canonicalPublicPodUrl", () => {
  it("keeps an origin, refuses anything that is not a bare https (or local http) origin", () => {
    expect(canonicalPublicPodUrl("https://pod.example.test/")).toBe(
      "https://pod.example.test"
    );
    expect(canonicalPublicPodUrl("http://localhost:4000")).toBe(
      "http://localhost:4000"
    );
    for (const bad of [
      "http://pod.example.test",
      "https://u:p@pod.example.test",
      "https://pod.example.test/x",
      "https://pod.example.test/?q=1",
      "",
      "/trpc",
      null,
      { podUrl: "https://pod.example.test" },
    ])
      expect(canonicalPublicPodUrl(bad), String(bad)).toBeNull();
  });
});

describe("the pod address accessor", () => {
  afterEach(() => {
    resetPodAddress();
    vi.unstubAllGlobals();
  });

  it("on the server reads the environment at call time, not at import", () => {
    process.env.POD_PUBLIC_URL = "https://one.example.test";
    expect(podUrl()).toBe("https://one.example.test");
    process.env.POD_PUBLIC_URL = "https://two.example.test";
    expect(podUrl()).toBe("https://two.example.test");
    delete process.env.POD_PUBLIC_URL;
    expect(() => podUrl()).toThrow(POD_PUBLIC_URL_CONFIGURATION_ERROR);
    expect(podUrlOrNull()).toBeNull();
  });

  it("in the browser throws until the address is stored, then answers it", () => {
    vi.stubGlobal("window", {});
    expect(() => podUrl()).toThrow(POD_PUBLIC_URL_CONFIGURATION_ERROR);
    expect(setPodAddress("http://pod.example.test")).toBe(false);
    expect(() => podUrl()).toThrow(POD_PUBLIC_URL_CONFIGURATION_ERROR);
    expect(setPodAddress("https://pod.example.test/")).toBe(true);
    expect(podUrl()).toBe("https://pod.example.test");
  });

  it("reads the address from /api/runtime-config, and a failed or unusable answer is null", async () => {
    const ok = vi
      .fn()
      .mockResolvedValue(Response.json({ podUrl: "https://pod.example.test" }));
    await expect(fetchPodAddress(ok)).resolves.toBe("https://pod.example.test");
    expect(ok).toHaveBeenCalledWith("/api/runtime-config", {
      cache: "no-store",
    });
    await expect(
      fetchPodAddress(
        vi
          .fn()
          .mockResolvedValue(Response.json({ podUrl: "" }, { status: 503 }))
      )
    ).resolves.toBeNull();
    await expect(
      fetchPodAddress(
        vi.fn().mockResolvedValue(Response.json({ podUrl: "http://x.test" }))
      )
    ).resolves.toBeNull();
    await expect(
      fetchPodAddress(vi.fn().mockRejectedValue(new Error("offline")))
    ).resolves.toBeNull();
  });
});

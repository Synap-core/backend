import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  endpoint: { endpoint: "http://is.test", apiKey: "pod-key" },
  rows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      query: { aiProviders: { findMany: vi.fn(async () => h.rows) } },
    },
    resolveDefaultIntelligenceEndpoint: vi.fn(async () => h.endpoint),
    resolveServiceKey: (k: string) => k,
  })
);
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import {
  ISProviderError,
  probeProviderOnIS,
  pushProvidersToIS,
} from "./push-providers-to-is.js";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  h.endpoint = { endpoint: "http://is.test", apiKey: "pod-key" };
  h.rows = [
    {
      providerId: "p1",
      name: "P1",
      baseUrl: "https://api.example.com",
      apiKeyEnvVar: null,
      encryptedApiKey: "sk-test",
      enabled: true,
      priority: 1,
      tags: [],
      models: [],
      rateLimit: null,
      extraBody: null,
      systemPromptPrefix: null,
      transcriptionModel: null,
    },
  ];
});

describe("pushProvidersToIS", () => {
  it("PUTs /api/provider-config with the pod's own Bearer key", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    await pushProvidersToIS();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://is.test/api/provider-config");
    expect(init.method).toBe("PUT");
    expect(init.headers.Authorization).toBe("Bearer pod-key");
    expect(init.headers["X-Admin-Key"]).toBeUndefined();
    expect(JSON.parse(init.body).providers[0].id).toBe("p1");
  });

  it("carries a provider's transcriptionModel, and omits it when unset or blank", async () => {
    // The IS rejects an empty string and falls back to its per-id default
    // only when the field is ABSENT, so NULL and blank are never sent.
    h.rows = [
      { ...h.rows[0], providerId: "groq", transcriptionModel: " whisper-x " },
      { ...h.rows[0], providerId: "unset", transcriptionModel: null },
      { ...h.rows[0], providerId: "blank", transcriptionModel: "  " },
    ];
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    await pushProvidersToIS();
    const { providers } = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(providers[0]).toMatchObject({
      id: "groq",
      transcriptionModel: "whisper-x",
    });
    expect(providers[1].id).toBe("unset");
    expect(providers[1]).not.toHaveProperty("transcriptionModel");
    expect(providers[2].id).toBe("blank");
    expect(providers[2]).not.toHaveProperty("transcriptionModel");
  });

  it("throws a typed error on a non-2xx answer", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 403 }));
    await expect(pushProvidersToIS()).rejects.toMatchObject({
      name: "ISProviderError",
      code: "IS_REJECTED",
      status: 403,
    });
  });

  it("throws (never skips silently) when the pod has no IS key", async () => {
    h.endpoint = { endpoint: "http://is.test", apiKey: "" };
    await expect(pushProvidersToIS()).rejects.toBeInstanceOf(ISProviderError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("probeProviderOnIS", () => {
  it("POSTs /api/provider-config/:id/test with the Bearer key", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, models: ["m"], latencyMs: 5 }))
    );
    const out = await probeProviderOnIS("p 1");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://is.test/api/provider-config/p%201/test");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer pod-key");
    expect(out.ok).toBe(true);
  });

  it("surfaces a non-2xx as ISProviderError, not an ok body", async () => {
    fetchMock.mockResolvedValue(new Response("gone", { status: 404 }));
    await expect(probeProviderOnIS("p1")).rejects.toMatchObject({
      code: "IS_REJECTED",
      status: 404,
    });
  });

  it("throws IS_NOT_CONFIGURED without a key", async () => {
    h.endpoint = { endpoint: "http://is.test", apiKey: "" };
    await expect(probeProviderOnIS("p1")).rejects.toMatchObject({
      code: "IS_NOT_CONFIGURED",
    });
  });
});

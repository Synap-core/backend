/**
 * The query side of recall sends the pod's embedding model to the IS
 * (`embedQuery` → IS `POST /api/embeddings`), so a query vector is made by the
 * same model, on the same provider (BYOK), as the stored ones. Unset: no
 * `model`, the IS default, as before.
 *
 * Stubbed: the IS endpoint resolver, the pod setting reader, `fetch`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const h = vi.hoisted(() => ({ model: undefined as string | undefined }));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readPodEmbeddingModel: async () => h.model,
}));
vi.mock("../../utils/intelligence-routing.js", () => ({
  getDefaultActiveService: async () => ({
    endpoint: "http://is.local",
    apiKey: "k",
  }),
}));

const { embedQuery, hybridRecall } = await import("./hybrid-recall.js");

const fetchMock = vi.fn();

beforeEach(() => {
  h.model = undefined;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ embedding: [0.1, 0.2] }), { status: 200 })
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const sentBody = () =>
  JSON.parse(
    (fetchMock.mock.calls[0] as [string, { body: string }])[1].body
  ) as Record<string, unknown>;

describe("embedQuery — the pod's embedding model", () => {
  it("sends the pod's model when one is set", async () => {
    h.model = "openai/text-embedding-3-small";
    expect(await embedQuery("pricing")).toEqual({
      embedding: [0.1, 0.2],
      degraded: false,
    });
    expect(fetchMock.mock.calls[0]![0]).toBe("http://is.local/api/embeddings");
    expect(sentBody()).toEqual({
      text: "pricing",
      model: "openai/text-embedding-3-small",
    });
  });

  it("sends no model when none is set", async () => {
    await embedQuery("pricing");
    expect(sentBody()).toEqual({ text: "pricing" });
  });
});

describe("hybridRecall — was the vector half expected and missing?", () => {
  const recall = () =>
    hybridRecall({
      query: "ideal client",
      userId: "u",
      limit: 5,
      facetVisibilityScope: {} as never,
    });

  it("the provider fails: down", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 503 }));
    expect(await recall()).toMatchObject({
      usedVector: false,
      vectorDown: true,
    });
  });

  it("nothing to embed is not down", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({})));
    expect(await recall()).toMatchObject({
      usedVector: false,
      vectorDown: false,
    });
  });
});

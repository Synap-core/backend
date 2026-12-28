/**
 * `importLabel` (POST /api/import/label, plan 4ad38d8f): every answer comes
 * back as a value, and an IS without the route is told apart from a failure,
 * so the import can read the run with its other engine and say so.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IntelligenceAuthError,
  IntelligenceHubClient,
} from "./intelligence-hub-client.js";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
afterEach(() => fetchMock.mockReset());

const client = new IntelligenceHubClient("http://intelligence.test", "key");
const request = {
  note: { path: "Projects/A.md", title: "A" },
  units: [{ n: 1, text: "One idea.", headingPath: [] }],
  kinds: [{ slug: "knowledge", label: "Knowledge", fields: [] }],
};

describe("IntelligenceHubClient.importLabel", () => {
  it("returns the labels of an answer", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          units: [{ n: 1, keep: true, kind: "knowledge", title: "One" }],
          meta: { model: "m", provider: "p", promptVersion: "import-label-v1" },
        }),
        { status: 200 }
      )
    );
    const out = await client.importLabel(request);
    expect(out).toMatchObject({
      ok: true,
      answer: { units: [{ n: 1, keep: true }], meta: { model: "m" } },
    });
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "http://intelligence.test/api/import/label"
    );
  });

  it("reads a 404 with no code as an IS without the route", async () => {
    fetchMock.mockResolvedValue(new Response("404 Not Found", { status: 404 }));
    expect(await client.importLabel(request)).toMatchObject({
      ok: false,
      status: 404,
      code: "is_route_missing",
    });
  });

  it("keeps the IS's own code (the pinned model unavailable)", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ code: "MODEL_UNAVAILABLE", error: "not served" }),
        { status: 409 }
      )
    );
    expect(await client.importLabel(request)).toMatchObject({
      ok: false,
      code: "MODEL_UNAVAILABLE",
      error: "not served",
    });
  });

  it("a failure is not a missing route", async () => {
    fetchMock.mockResolvedValue(new Response("oops", { status: 502 }));
    expect(await client.importLabel(request)).toMatchObject({
      ok: false,
      code: "is_invalid_response",
    });
    fetchMock.mockRejectedValue(new Error("fetch failed"));
    expect(await client.importLabel(request)).toMatchObject({
      ok: false,
      status: 0,
      code: "is_unreachable",
    });
  });

  it("throws on rejected credentials", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 401 }));
    await expect(client.importLabel(request)).rejects.toBeInstanceOf(
      IntelligenceAuthError
    );
  });
});

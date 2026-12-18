import { afterEach, describe, expect, it, vi } from "vitest";
import { callPodQueryAnonymous } from "./pod-trpc";

afterEach(() => vi.unstubAllGlobals());

describe("callPodQueryAnonymous", () => {
  it("is a GET with no cookie and no input", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ result: { data: { json: { a: 1 } } } }))
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await callPodQueryAnonymous<{ a: number }>("consoleTheme.get");
    expect(res).toEqual({ ok: true, data: { a: 1 } });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toMatch(/\/trpc\/consoleTheme\.get$/);
    expect(init.method).toBe("GET");
    expect(
      Object.keys(init.headers as object).map((k) => k.toLowerCase())
    ).not.toContain("authorization");
    expect((init.headers as Record<string, string>).Cookie).toBe("");
  });
});

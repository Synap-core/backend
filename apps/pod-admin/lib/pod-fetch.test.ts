import { afterEach, describe, expect, it, vi } from "vitest";
import { podFetch } from "./pod-fetch";
import { POD_PUBLIC_URL_CONFIGURATION_ERROR } from "./public-pod-url";

afterEach(() => vi.unstubAllGlobals());

describe("podFetch", () => {
  it("sends an absolute pod URL with the session cookie", async () => {
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await podFetch("https://pod.example.com/trpc/users.me", {
      method: "GET",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://pod.example.com/trpc/users.me",
      { method: "GET", credentials: "include" }
    );
  });

  it("never sends a relative target: it would reach the console itself", async () => {
    const fetchMock = vi.fn(async () => new Response("<html>500</html>"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(podFetch("/trpc/users.me?batch=1")).rejects.toThrow(
      POD_PUBLIC_URL_CONFIGURATION_ERROR
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

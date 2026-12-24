import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequestError } from "./instrumentation";
import { getErrorLedger } from "./lib/error-ledger";

const request = { path: "/x?token=secret", method: "GET", headers: {} };
const context = {
  routerKind: "App Router" as const,
  routePath: "/(admin)/hook-test",
  routeType: "render" as const,
  revalidateReason: undefined,
};
const here = () =>
  getErrorLedger()
    .entries()
    .filter((e) => e.routePath === context.routePath);

afterEach(() => vi.unstubAllEnvs());

describe("onRequestError", () => {
  it("feeds the ledger on the Node runtime, with the route pattern and digest only", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const before = here().length;
    await onRequestError(
      Object.assign(new Error("boom"), { digest: "42" }),
      request,
      context
    );
    const added = here().slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      kind: "render",
      digest: "42",
      routePath: context.routePath,
    });
    expect(JSON.stringify(added)).not.toMatch(/boom|secret/);
  });

  it("ignores a redirect", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const before = here().length;
    await onRequestError(
      Object.assign(new Error("NEXT_REDIRECT"), {
        digest: "NEXT_REDIRECT;replace;/login;307;",
      }),
      request,
      context
    );
    expect(here()).toHaveLength(before);
  });

  it("records nothing outside the Node runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    const before = here().length;
    await onRequestError(new Error("boom"), request, context);
    expect(here()).toHaveLength(before);
  });
});

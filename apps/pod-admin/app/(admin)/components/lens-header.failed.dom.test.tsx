// @vitest-environment jsdom
/**
 * A lens whose place could not be read does not leave a bare "Synap /": it
 * says so and offers Try again, which asks the failed read once more (pod
 * task 4d928cad).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  PROJECT: "d4b84ad8-6fbe-4c09-9cee-5715be1637d9",
  refetched: 0,
}));

vi.mock("../../../lib/trpc", () => {
  const failed = () => ({
    data: undefined,
    isLoading: false,
    isError: true,
    error: new Error("boom"),
    refetch: async () => {
      h.refetched += 1;
    },
  });
  const door = (): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useQuery") return failed;
        if (key === "useUtils") return () => door();
        return door();
      },
    });
  return { trpc: door() };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/home",
  useSearchParams: () => new URLSearchParams(`scope=project:${h.PROJECT}`),
}));

import { en } from "../../_lib/lens/copy";
import { LensHeader } from "./lens-header";

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  h.refetched = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

describe("a lens whose read failed", () => {
  it("offers Try again, and the button asks the read once more", async () => {
    await act(async () => root!.render(<LensHeader />));
    const retry = host.querySelector<HTMLButtonElement>(
      '[data-testid="lens-retry"]'
    );
    expect(retry?.textContent).toBe(en["lens.failed"]);
    await act(async () => retry!.click());
    expect(h.refetched).toBeGreaterThanOrEqual(1);
  });
});

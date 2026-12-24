// @vitest-environment jsdom
/**
 * `/review?guides=<package>` in a real DOM: each guide that is off opens on
 * its own page, "Leave them off" sends exactly the ones listed, and nothing
 * here turns one on. A failed read says so, never "nothing waits".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  read: {} as Record<string, unknown>,
  asked: [] as unknown[],
  left: [] as unknown[],
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/review",
  useRouter: () => ({ push() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams("guides=club-kit"),
}));
vi.mock("../../../_lib/receipt/decision-receipt-toast", () => ({
  showReceipt() {},
}));
vi.mock("../../../../lib/i18n/locale-provider", async (original) => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    ...(await original<object>()),
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof createT>[1]) => createT("en", catalogs),
  };
});
vi.mock("../../../../lib/trpc", () => {
  const utils: unknown = new Proxy(() => undefined, {
    get: () => utils,
    apply: () => Promise.resolve(),
  });
  return {
    trpc: {
      useUtils: () => utils,
      skills: {
        guidesOff: {
          useQuery: (input: unknown) => {
            h.asked.push(input);
            return { isLoading: false, error: null, refetch() {}, ...h.read };
          },
        },
        leaveGuidesOff: {
          useMutation: () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => void h.left.push(input),
          }),
        },
      },
    },
  };
});

import { ReviewPage } from "./review-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.asked.length = 0;
  h.left.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const open = (read: Record<string, unknown>) => {
  h.read = read;
  act(() => root.render(<ReviewPage viewer={{} as never} />));
};
const G1 = "6f1c2c1e-0000-4000-8000-000000000001";
const G2 = "6f1c2c1e-0000-4000-8000-000000000002";
const PACK = {
  slug: "club-kit",
  name: "Club kit",
  at: new Date(),
  guides: [
    { id: G1, name: "Greet members", description: "When one joins" },
    { id: G2, name: "Name amounts", description: null },
  ],
};

describe("the guides one package brought that are off", () => {
  it("lists each with a door to its page, and leaves off exactly those", async () => {
    open({ data: { pack: PACK } });
    expect(h.asked[0]).toEqual({ slug: "club-kit" });
    expect(host.textContent).toContain("Club kit brought these guides");
    expect(host.textContent).toContain("2 guides are off");
    const doors = [...host.querySelectorAll("a")].map((a) =>
      a.getAttribute("href")
    );
    for (const id of [G1, G2])
      expect(doors.some((href) => href?.includes(id))).toBe(true);
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Leave them off"]);
    await act(async () => buttons[0]!.click());
    expect(h.left).toEqual([{ ids: [G1, G2] }]);
  });

  it("none waits, or the read failed: two different things said", () => {
    open({ data: { pack: null } });
    expect(host.textContent).toContain("No guide of this package waits");
    open({ data: undefined, error: { message: "x", data: { code: "X" } } });
    expect(host.textContent).toContain("couldn’t be read");
    expect(host.textContent).not.toContain("No guide of this package waits");
  });
});

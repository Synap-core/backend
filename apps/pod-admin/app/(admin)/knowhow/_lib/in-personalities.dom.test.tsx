// @vitest-environment jsdom
/**
 * "In personalities" on a rule's and a skill's page: the ones it is in, and
 * "Add" for whoever may edit another, writing through `personalities.upsert`
 * with its slug appended. Stubbed: the tRPC client and HeroUI's dropdown
 * (drawn open, as buttons).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  mine: true,
  calls: [] as Array<[string, unknown]>,
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  Dropdown: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownItem: () => null,
  DropdownMenu: <T,>({
    items,
    onAction,
    children,
  }: {
    items: T[];
    onAction: (key: string) => void;
    children: (item: T) => ReactElement;
  }) => (
    <span>
      {items.map((item) => {
        const key = String(children(item).key);
        return (
          <button key={key} data-item={key} onClick={() => onAction(key)}>
            {key}
          </button>
        );
      })}
    </span>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => "/knowhow/rules/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("../../../../lib/trpc", () => {
  const row = (slug: string, name: string, skills: string[]) => ({
    id: slug,
    slug,
    name,
    icon: null,
    description: null,
    instructions: "",
    skills,
    contextRefs: [],
    toolEmphasis: [],
    modelTier: null,
    scope: "pod",
    mine: h.mine,
    archived: false,
  });
  const answers: Record<string, () => unknown> = {
    "personalities.list": () => ({
      personalities: [
        row("dev", "Dev", ["rules/no-main"]),
        row("cto", "CTO", ["waves"]),
      ],
    }),
  };
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: answers[path]?.(),
            error: null,
            isLoading: false,
            isError: false,
            refetch: async () => undefined,
          });
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutate: (input: unknown) => h.calls.push([path, input]),
          });
        if (key === "useUtils") return () => leaf("utils");
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});

import { RuleRail } from "./object-parts";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  h.calls.length = 0;
  h.mine = true;
});

function mount() {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root!.render(
      <RuleRail
        skill={{
          id: "r1",
          name: "Never push to main",
          slug: "rules/no-main",
          kind: "instruction",
          approved: true,
          createdAt: "2026-01-01T00:00:00.000Z",
        }}
      />
    )
  );
}

describe("a rule's page, In personalities", () => {
  it("adds it to another personality, its slug appended", async () => {
    mount();
    expect(host.textContent).toContain("In personalities");
    // Already in Dev: only CTO is offered.
    expect(host.querySelector('[data-item="dev"]')).toBeNull();
    const cto = host.querySelector<HTMLElement>('[data-item="cto"]')!;
    await act(async () => cto.click());
    expect(h.calls).toEqual([
      [
        "personalities.upsert",
        expect.objectContaining({
          slug: "cto",
          scope: "pod",
          skills: ["waves", "rules/no-main"],
        }),
      ],
    ]);
  });

  it("shows the list only, with no Add, to who cannot edit them", () => {
    h.mine = false;
    mount();
    expect(host.textContent).toContain("Dev");
    expect(
      host.querySelector('button[aria-label="Add to a personality"]')
    ).toBeNull();
  });
});

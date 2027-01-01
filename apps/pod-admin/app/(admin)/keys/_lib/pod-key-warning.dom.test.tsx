// @vitest-environment jsdom
/**
 * The pod key's page says what it can do (a pod key may act as any member):
 *  - the New key form shows the warning band only with "System" chosen, and
 *    it comes before the create button in reading order;
 *  - the key's own panel shows it for a pod key and for no other key;
 *  - a pod key's row carries the short mark, a person's key does not.
 * In a real DOM, tRPC and the presence door stubbed; the form's sections and
 * review bar are stand-ins (their look is not under test).
 * Not covered: the look in light and dark, at phone width.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  query: "",
}));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: h.answers.get(path),
            isLoading: false,
            isSuccess: h.answers.has(path),
            isError: false,
            error: null,
            refetch: () => undefined,
          });
        if (key === "useMutation")
          return () => ({ mutate() {}, isPending: false });
        if (key === "useUtils") return () => leaf("utils");
        if (key === "invalidate") return () => Promise.resolve();
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
// Every sensitive-action hook the panel and its parts import is a stub door.
vi.mock("../../../_lib/presence/use-sensitive-actions", () => {
  const door = () => ({ isPending: false, mutateAsync: async () => ({}) });
  return new Proxy(
    {},
    {
      has: () => true,
      get: (_t, key) => (key === "then" ? undefined : door),
    }
  );
});
// The real hooks stay (the panel reads the access of its key through the
// stubbed tRPC); only the row's access mark is drawn as nothing.
vi.mock("../../../_lib/access/access-summary", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../_lib/access/access-summary")
  >()),
  AccessSummary: () => null,
}));
vi.mock("../../../../lib/pod-address", () => ({
  usePodAddress: () => "https://pod.example",
}));
vi.mock("./key-sections", () => ({
  ChoiceCard: ({ title, onPress }: { title: string; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {title}
    </button>
  ),
  KeySections: ({ holderSlot }: { holderSlot: unknown }) => (
    <div>{holderSlot as never}</div>
  ),
  KeyReviewBar: () => <button type="button">Create key</button>,
}));
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: unknown;
    href: string;
  }) => (
    <a {...rest} href={href}>
      {children as never}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/keys",
  useRouter: () => ({ push() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(h.query),
}));
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  // HeroUI's DrawerContent takes `(onClose) => node`.
  const Pass = ({ children }: { children?: unknown }) => (
    <div>
      {
        (typeof children === "function"
          ? (children as (close: () => void) => unknown)(() => undefined)
          : children) as never
      }
    </div>
  );
  const Open = ({
    isOpen,
    children,
  }: {
    isOpen?: boolean;
    children?: unknown;
  }) => (isOpen ? <div role="dialog">{children as never}</div> : null);
  return {
    ...real,
    Modal: Open,
    ModalContent: Pass,
    ModalHeader: Pass,
    ModalBody: Pass,
    ModalFooter: Pass,
    Drawer: Open,
    DrawerContent: Pass,
    DrawerHeader: Pass,
    DrawerBody: Pass,
    DrawerFooter: Pass,
  };
});

import { KeyCreateForm } from "../new/_lib/key-create-form";
import { KeyDrawer } from "./key-drawer";
import { KeyRow } from "./api-keys-section";
import type { UnifiedKey } from "./key-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const LEAD = /can act as any member of your pod/;

let root: Root | null = null;
function mount(el: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(el);
  });
}
function unmount() {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
}
afterEach(() => {
  unmount();
  h.answers.clear();
  h.query = "";
});
const body = () => document.body.textContent ?? "";

function key(keyType: string): UnifiedKey {
  return {
    id: "e34d39dc-a912-4fec-86aa-d3b7affd1f7c",
    userId: "u1",
    keyName: "A key",
    keyType,
    keyPrefix: "synap_user",
    isActive: true,
  } as unknown as UnifiedKey;
}

describe("the New key form", () => {
  it("shows the warning before the button when System is chosen, not otherwise", async () => {
    mount(<KeyCreateForm />);
    expect(body()).not.toMatch(LEAD);
    const system = [...document.querySelectorAll("button")].find((b) =>
      /Automation|The pod/.test(b.textContent ?? "")
    );
    expect(system).toBeTruthy();
    await act(async () => (system as HTMLElement).click());
    expect(body()).toMatch(LEAD);
    const text = body();
    expect(text.indexOf("can act as any member")).toBeLessThan(
      text.indexOf("Create key")
    );
  });

  it("opens with the warning on a link that names the System holder", () => {
    h.query = "holder=system";
    mount(<KeyCreateForm />);
    expect(body()).toMatch(LEAD);
  });
});

describe("the key's panel and row", () => {
  it("the panel shows the warning for a pod key only", () => {
    h.answers.set("apiKeys.adminKeyDetail", {
      grants: [],
      usage: { retentionDays: 30, days: [], clients: [] },
      proposals: [],
      sessions: [],
    });
    mount(<KeyDrawer apiKey={key("system")} onClose={() => undefined} />);
    expect(body()).toMatch(LEAD);
    unmount();
    mount(<KeyDrawer apiKey={key("user_pat")} onClose={() => undefined} />);
    expect(body()).not.toMatch(LEAD);
  });

  it("the row carries the mark for a pod key only", () => {
    mount(
      <KeyRow apiKey={key("system")} category="system" onOpen={() => {}} />
    );
    expect(body()).toContain("acts as any member");
    unmount();
    mount(
      <KeyRow apiKey={key("user_pat")} category="operator" onOpen={() => {}} />
    );
    expect(body()).not.toContain("acts as any member");
  });
});

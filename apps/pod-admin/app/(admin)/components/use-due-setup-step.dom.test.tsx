// @vitest-environment jsdom
/**
 * The REAL console shell (`AdminShell` with its real top bar) mounted in a
 * DOM, against a fake tRPC whose `onboarding.startState` answer each row
 * sets: the account button's mark points at a setup step still due.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a step due, off Home: the mark shows with no security ask at all, and
 *    the menu leads to that step (secure access to its page, any other to
 *    Home's card);
 *  - a step due, on Home: no mark, though the ways in are short too (the card
 *    says it: never twice);
 *  - done, a kept copy not asked again, or a failed read: only the ways-in
 *    mark, and the read is asked on mount whatever its age;
 *  - a member: the pod is not even asked.
 *
 * Stood in: tRPC, the router, the side nav, the beside panel, the device
 * requests banner, the ⌘K bar, the live socket and the security nudge's
 * reads (`useSecurityNudge` answers a set ask). Not covered: the look.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  pathname: "/settings/members",
  start: {} as {
    data?: unknown;
    isError?: boolean;
    isFetchedAfterMount?: boolean;
  },
  startOptions: [] as Array<{ enabled?: boolean; refetchOnMount?: unknown }>,
  nudge: "first-way" as string | null,
  router: { push() {}, replace() {}, refresh: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useRouter: () => h.router,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("../../../lib/trpc", () => {
  const quiet = () => ({
    data: undefined,
    error: null,
    isError: false,
    isLoading: false,
    isFetchedAfterMount: false,
    refetch: async () => undefined,
  });
  const node = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get(_t, prop) {
        if (typeof prop !== "string") return undefined;
        const key = path.join(".");
        if (prop === "useQuery") {
          return (
            _input: unknown,
            options?: { enabled?: boolean; refetchOnMount?: unknown }
          ) => {
            if (key !== "onboarding.startState") return quiet();
            h.startOptions.push(options ?? {});
            if (options?.enabled === false) return quiet();
            return {
              ...quiet(),
              data: h.start.data,
              isError: h.start.isError ?? false,
              error: h.start.isError ? new Error("503") : null,
              isFetchedAfterMount: h.start.isFetchedAfterMount ?? false,
            };
          };
        }
        if (prop === "useMutation") {
          return () => ({
            mutate() {},
            mutateAsync: async () => undefined,
            isPending: false,
          });
        }
        return node([...path, prop]);
      },
      apply() {
        return node(path);
      },
    });
  return { trpc: node([]) };
});

vi.mock("./use-attention-live", () => ({ useAttentionLive: () => {} }));
vi.mock("./scope-nav/shell-nav", () => ({
  ShellSideNav: () => null,
  ShellNavDrawer: () => null,
}));
vi.mock("../../_lib/beside/beside-host", () => ({
  BesideHost: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("../../_lib/beside/beside-panel", () => ({ BesideSlot: () => null }));
vi.mock("../../_lib/presence/device-link/DeviceLinkRequests", () => ({
  DeviceLinkRequests: () => null,
}));
vi.mock("../../_lib/command-bar/command-bar", () => ({
  useCommandBar: () => null,
  useCommandBarRole: () => {},
}));
vi.mock("./recovery-codes-nudge", () => ({
  useSecurityNudge: () => h.nudge,
}));
vi.mock("../../../lib/kratos-flow", () => ({
  signOutOfConsole: async () => {},
}));

import { AdminShell } from "./admin-shell";
import { DesktopWindowProvider } from "../../_lib/desktop-window";
import { en } from "./copy";
import { ASK_AGAIN_AFTER_MS } from "./use-ask-role-again";
import type { ConsoleRole } from "../../../lib/route-policy";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.pathname = "/settings/members";
  h.start = {};
  h.startOptions.length = 0;
  h.nudge = "first-way";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function mount(role: ConsoleRole = "admin") {
  await act(async () => {
    root.render(
      <AdminShell
        role={role}
        view={{ podRole: role === "admin" ? "admin" : null, viewAs: role }}
        operatorEmail="o@pod.test"
      >
        <p data-page>The members page</p>
      </AdminShell>
    );
  });
}

const answered = (data: unknown) => ({ data, isFetchedAfterMount: true });

/** The top bar's quiet "keep your access" mark on the account button. */
const warningMark = () =>
  host.querySelector("header button span[data-keep-access-mark]") !== null;

const account = () =>
  host.querySelector<HTMLElement>('header button[aria-label^="Account menu"]')!;

describe("a console drawn while the pod left the role unanswered", () => {
  const draw = (unsettled: boolean) =>
    act(async () => {
      root.render(
        <AdminShell
          role={unsettled ? "member" : "admin"}
          view={{ podRole: null, viewAs: unsettled ? "member" : "admin" }}
          unsettled={unsettled}
        >
          <p>A page</p>
        </AdminShell>
      );
    });
  const pass = (ms: number) =>
    act(async () => {
      vi.advanceTimersByTime(ms);
    });

  beforeEach(() => {
    vi.useFakeTimers();
    h.router.refresh.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks again, later each time, three times at most", async () => {
    await draw(true);
    for (const [asked, wait] of ASK_AGAIN_AFTER_MS.entries()) {
      await pass(wait - 1);
      expect(h.router.refresh).toHaveBeenCalledTimes(asked);
      await pass(1);
      expect(h.router.refresh).toHaveBeenCalledTimes(asked + 1);
    }
    await pass(600_000);
    expect(h.router.refresh).toHaveBeenCalledTimes(3);
  });

  it("stops once the pod answered", async () => {
    await draw(true);
    await pass(ASK_AGAIN_AFTER_MS[0]);
    await draw(false);
    await pass(600_000);
    expect(h.router.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("the account button's mark while setup is due", () => {
  it.each([
    ["start:access", "/start/access", en["user.mark.keepAccess"]],
    ["start:tools", "/home", en["user.mark.setup"]],
  ])(
    "off Home, %s shows it and the menu leads to %s",
    async (next, href, words) => {
      h.nudge = null;
      h.start = answered({ due: true, next });
      await mount();
      expect(warningMark()).toBe(true);
      await act(async () => account().click());
      const link = [...document.querySelectorAll("a")].find(
        (a) => a.textContent === words
      );
      expect(link?.getAttribute("href")).toBe(href);
      expect(h.startOptions.at(-1)?.refetchOnMount).toBe("always");
    }
  );

  it("on Home the card says it: no mark, though the ways in are short", async () => {
    h.pathname = "/home";
    h.start = answered({ due: true, next: "start:access" });
    await mount();
    expect(host.querySelector("header")).not.toBeNull();
    expect(warningMark()).toBe(false);
  });

  it.each([
    ["setup done", answered({ due: false, next: null })],
    [
      "a copy restored from the cache",
      {
        data: { due: true, next: "start:access" },
        isFetchedAfterMount: false,
      },
    ],
    ["a failed read", { isError: true, isFetchedAfterMount: true }],
  ])("%s: only the ways-in ask marks it", async (_name, start) => {
    h.start = start;
    await mount();
    expect(warningMark()).toBe(true);
    h.nudge = null;
    await mount();
    expect(warningMark()).toBe(false);
  });

  it("in a desktop app window: the page alone, no top bar", async () => {
    await act(async () => {
      root.render(
        <DesktopWindowProvider value>
          <AdminShell role="admin" view={{ podRole: "admin", viewAs: "admin" }}>
            <p data-page>The members page</p>
          </AdminShell>
        </DesktopWindowProvider>
      );
    });
    expect(host.querySelector("[data-page]")).not.toBeNull();
    expect(host.querySelector("header")).toBeNull();
  });

  it("a member is never asked about setup", async () => {
    h.start = answered({ due: true, next: "start:intent" });
    await mount("member");
    expect(h.startOptions.length).toBeGreaterThan(0);
    expect(h.startOptions.every((o) => o.enabled === false)).toBe(true);
  });
});

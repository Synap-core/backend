// @vitest-environment jsdom
/**
 * The REAL console shell (`AdminShell`, with its real top bar, member preview
 * and "Continue setup" line) mounted in a DOM, on a deep page, against a fake
 * tRPC whose `onboarding.startState` answer each row sets.
 *
 * Rows, each ruling out a wrong outcome:
 *  - due at the access step, on a deep page: the shell draws the line above
 *    the page, naming the step and its place, with ONE door to that step's
 *    page; and the top bar's ⚠ waits (rules out "the line is built but not
 *    mounted", and two nudges about the same ways in at once);
 *  - due at the defaults step: the line leads there and the ⚠ is lit again
 *    (rules out "the ⚠ is hidden whenever setup is due");
 *  - done: no line, the ⚠ as before;
 *  - an answer restored from the disk cache and not yet asked again in this
 *    mount: no line (rules out a copy from before the person finished
 *    drawing the line on the page they land on), and the read is asked on
 *    mount whatever its age;
 *  - a failed read: no line (a nudge, never a guess);
 *  - a member: no line, and the pod is not even asked.
 *
 * Stood in: tRPC, the router, the side nav, the beside panel, the device
 * requests banner, the ⌘K bar, the live socket and the security nudge's
 * reads (`useSecurityNudge` answers a set ask). Not covered: the look, and
 * the click (the door is a plain link to the step's page).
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
}));

vi.mock("next/navigation", () => ({
  usePathname: () => h.pathname,
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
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
      <AdminShell role={role} operations={null} operatorEmail="o@pod.test">
        <p data-page>The members page</p>
      </AdminShell>
    );
  });
}

const answered = (data: unknown) => ({ data, isFetchedAfterMount: true });

/** The line, found by its mark; null when the shell drew none. */
const line = () => host.querySelector<HTMLElement>("[data-continue-setup]");
/** The top bar's quiet "keep your access" mark on the account button. */
const warningMark = () =>
  host.querySelector("header button span[data-keep-access-mark]") !== null;

describe("the console shell's Continue setup line", () => {
  it("in a desktop app window: the page and the line, no top bar", async () => {
    h.start = answered({ due: true, next: "start:access" });
    await act(async () => {
      root.render(
        <DesktopWindowProvider value>
          <AdminShell role="admin" operations={null}>
            <p data-page>The members page</p>
          </AdminShell>
        </DesktopWindowProvider>
      );
    });
    expect(host.querySelector("[data-page]")).not.toBeNull();
    expect(host.querySelector("header")).toBeNull();
    expect(line(), "what waits for the person stays").not.toBeNull();
  });

  it("on a deep page, while setup is due, names the step and leads to it; the ⚠ waits", async () => {
    h.start = answered({ due: true, next: "start:access" });
    await mount();

    // Non-vacuity: the shell and the page drew, the top bar too.
    expect(host.querySelector("[data-page]")).not.toBeNull();
    expect(host.querySelector("header")).not.toBeNull();

    const drawn = line();
    expect(drawn, "the shell draws the line").not.toBeNull();
    expect(drawn!.dataset.continueSetup).toBe("start:access");
    expect(drawn!.closest("main")).not.toBeNull();
    expect(drawn!.textContent).toContain(
      "Setup isn’t finished. Step 6 of 6: Keep your access"
    );
    const doors = drawn!.querySelectorAll("a");
    expect(doors.length, "one action").toBe(1);
    expect(doors[0]!.getAttribute("href")).toBe("/start/access");
    expect(doors[0]!.textContent).toContain(en["setup.continue"]);
    // Above the page, not after it.
    expect(
      drawn!.compareDocumentPosition(host.querySelector("[data-page]")!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // The access step asks for the same ways in: one nudge at a time.
    expect(warningMark()).toBe(false);
    // Asked on mount, whatever the cached copy's age.
    expect(h.startOptions.at(-1)?.refetchOnMount).toBe("always");
  });

  it("before the access step it leads there, and the ⚠ is lit again", async () => {
    h.start = answered({ due: true, next: "start:tools" });
    await mount();
    expect(line()?.querySelector("a")?.getAttribute("href")).toBe(
      "/start/tools"
    );
    expect(line()?.textContent).toContain("Step 2 of 6");
    expect(warningMark()).toBe(true);
  });

  it("once setup is done there is no line, and the ⚠ is as before", async () => {
    h.start = answered({ due: false, next: null });
    await mount();
    expect(host.querySelector("[data-page]")).not.toBeNull();
    expect(line()).toBeNull();
    expect(warningMark()).toBe(true);
  });

  it("a copy restored from the cache, not yet asked again in this mount, draws nothing", async () => {
    h.start = {
      data: { due: true, next: "start:intent" },
      isFetchedAfterMount: false,
    };
    await mount();
    expect(line()).toBeNull();
  });

  it("a failed read draws nothing", async () => {
    h.start = { isError: true, isFetchedAfterMount: true };
    await mount();
    expect(host.querySelector("[data-page]")).not.toBeNull();
    expect(line()).toBeNull();
  });

  it("a member is never asked to continue, and the pod is not asked", async () => {
    h.start = answered({ due: true, next: "start:intent" });
    await mount("member");
    expect(line()).toBeNull();
    expect(h.startOptions.length).toBeGreaterThan(0);
    expect(h.startOptions.every((o) => o.enabled === false)).toBe(true);
  });
});

// @vitest-environment jsdom
/**
 * The invite page's JOIN step, mounted for real (jsdom), when Synap Cloud
 * sign-in is off or broken on the pod. The page leads with Cloud only when the
 * pod really runs it; when it does not, the person is told why and what to use
 * instead, never sent to a 404 (founder, 22 Dec 2026). Each row rules out one
 * way that breaks:
 *   - the admin turned Cloud off: the notice says so, names the other ways,
 *     and no Cloud button is drawn;
 *   - Cloud is simply not set up (no notice from discovery): nothing about
 *     Cloud is said at all;
 *   - discovery said yes but this pod's Kratos lists no `cp` provider (the
 *     live fault): pressing "Continue with Synap Cloud" does not leave the
 *     page, withdraws the Cloud way and says it is not working.
 * Stubbed: the tRPC client, the Kratos session read (signed out) and flow
 * start, the receiver shell and HeroUI's Button. What this cannot see: a real
 * Kratos or a real browser's passkey support.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  assigned: [] as string[],
  submits: [] as unknown[],
}));

const PREVIEW = {
  expired: false as const,
  type: "project" as const,
  inviterName: "Ada Owner",
  role: "guest",
  email: "grace@example.test",
  expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000),
  projectName: "Portal",
  resourceTitle: "Q3 plan",
  resource: { type: "document" as const, id: "doc-1" },
};

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

// A registration flow with NO oidc provider button: Kratos' `oidc` method is
// off on this pod (the sillage pod, 22 Dec 2026).
const FLOW_WITHOUT_CLOUD = {
  id: "f1",
  ui: {
    action: "https://pod.example.test/self-service/registration?flow=f1",
    method: "POST",
    nodes: [
      {
        type: "input",
        group: "default",
        attributes: { name: "csrf_token", type: "hidden", value: "c" },
      },
    ],
  },
};

vi.mock("../../../lib/kratos-flow", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  whoami: async () => null,
  createBrowserFlow: async () => ({ flow: FLOW_WITHOUT_CLOUD }),
  submitSelfServiceFlow: async (_f: unknown, body: unknown) => {
    h.submits.push(body);
    return { kind: "redirect", to: "https://api.synap.live/oauth" };
  },
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    workspaces: {
      previewInvite: {
        useQuery: () => ({
          data: PREVIEW,
          isLoading: false,
          isError: false,
          refetch: async () => undefined,
        }),
      },
      inviteAccountStatus: {
        useQuery: () => ({ data: undefined, isLoading: false, isError: false }),
      },
      acceptInvite: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async () => ({}),
        }),
      },
    },
    apps: {
      adminPodApps: {
        useQuery: () => ({ data: [], isError: false, error: null }),
      },
    },
  },
}));

vi.mock("../../_lib/receiver-shell", () => ({
  ReceiverShell: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  const Button = (props: Record<string, unknown>) =>
    createElement(
      "button",
      { type: "button", onClick: props.onPress as () => void },
      props.children as ReactNode
    );
  return { ...real, Button, CardBody: Pass };
});

import { AcceptForm } from "./AcceptForm";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// HeroUI's Tabs (drawn when two ways are offered) measure with a
// ResizeObserver, which jsdom does not have.
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let root: Root;
let host: HTMLDivElement;
const realLocation = window.location;

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

const cloudButton = () =>
  [...host.querySelectorAll("button")].find((b) =>
    /Continue with Synap Cloud/.test(b.textContent ?? "")
  );

async function mount(props: {
  cloudSignIn: boolean;
  cloudNotice?: "turned_off" | "sign_in_unavailable" | null;
}) {
  await act(async () => {
    root.render(createElement(AcceptForm, { token: "tok-1", ...props }));
  });
  await settle();
}

beforeEach(() => {
  h.assigned.length = 0;
  h.submits.length = 0;
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      href: realLocation.href,
      origin: realLocation.origin,
      host: realLocation.host,
      hostname: realLocation.hostname,
      protocol: realLocation.protocol,
      pathname: realLocation.pathname,
      search: realLocation.search,
      assign: (url: string) => h.assigned.push(url),
    },
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: realLocation,
  });
});

describe("the invite page when Synap Cloud sign-in is not on", () => {
  it("turned off by the admin: says so, names the other way, draws no Cloud button", async () => {
    await mount({ cloudSignIn: false, cloudNotice: "turned_off" });
    expect(host.textContent).toContain(
      "Synap Cloud sign-in is turned off on this pod by its admin."
    );
    expect(host.textContent).toMatch(/Use a (passkey or a )?password instead/);
    expect(cloudButton()).toBeUndefined();
  });

  it("not set up on the pod (no notice): nothing about Cloud is said", async () => {
    await mount({ cloudSignIn: false, cloudNotice: null });
    // non-vacuity: the join step did render.
    expect(host.textContent).toContain("password");
    expect(host.textContent).not.toMatch(/Synap Cloud sign-in/);
    expect(cloudButton()).toBeUndefined();
  });

  it("offered by discovery but absent from Kratos: pressing it withdraws the way and says it is not working, without leaving the page", async () => {
    await mount({ cloudSignIn: true });
    expect(cloudButton()).toBeDefined();
    expect(host.textContent).not.toMatch(/isn’t working/);

    await act(async () => {
      cloudButton()!.click();
    });
    await settle();

    expect(host.textContent).toContain(
      "Synap Cloud sign-in isn’t working on this pod right now."
    );
    expect(cloudButton()).toBeUndefined();
    // Never sent to a Kratos 404: nothing was submitted, nothing navigated.
    expect(h.submits).toEqual([]);
    expect(h.assigned).toEqual([]);
  });
});

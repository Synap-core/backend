// @vitest-environment jsdom
/**
 * The "Get set up" card, pressed: what each act asks of the pod and what the
 * person sees next. The tRPC reads are answered by path from `pod.reads`; the
 * writes go through the real `fetch("/api/start")`, recorded here.
 * Not covered: the Marketplace window itself, and the look.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pod = vi.hoisted(() => ({
  reads: {} as Record<string, { data?: unknown; isError?: boolean }>,
  /** What `onboarding.startState` answers once a write was accepted. */
  after: undefined as unknown,
  posts: [] as unknown[],
  ok: true,
  opened: [] as Array<{
    filter?: { kind?: string };
    onInstalled?: () => void;
  }>,
}));

vi.mock("../../../lib/trpc", async () => {
  const { useReducer } = await import("react");
  const node = (path: string[]): unknown =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (typeof prop !== "string") return undefined;
          if (prop === "useQuery") {
            return (_i: unknown, options?: { enabled?: boolean }) => {
              const [, redraw] = useReducer((n: number) => n + 1, 0);
              const key = path.join(".");
              const read =
                options?.enabled === false ? {} : (pod.reads[key] ?? {});
              return {
                data: read.data,
                isError: read.isError ?? false,
                isFetching: false,
                isFetchedAfterMount: true,
                refetch: async () => redraw(),
              };
            };
          }
          return node([...path, prop]);
        },
      }
    );
  return { trpc: node([]) };
});
vi.mock("../../../lib/i18n/locale-provider", async () => {
  const i18n = await import("@synap-core/types/i18n");
  return {
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof i18n.createT>[1]) =>
      i18n.createT("en", catalogs),
  };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    prefetch: _prefetch,
    children,
    ...rest
  }: {
    href: string;
    prefetch?: boolean;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("../../(admin)/marketplace/_lib/marketplace-modal", () => ({
  useMarketplaceModal: () => ({
    open: (request: (typeof pod.opened)[number]) => pod.opened.push(request),
    close() {},
  }),
}));

import type { ConsoleRole } from "../../../lib/route-policy";
import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";
import { WELCOME_SKIPS_KEY } from "../../welcome/_lib/welcome-skips";
import { en } from "./copy";
import { SetupCard } from "./setup-card";
import { useSetup } from "./use-setup";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const start = (done: string[], over: Record<string, unknown> = {}) => ({
  due: true,
  next: "start:tools",
  journey: { status: "active" },
  cloud: null,
  steps: ["intent", ...done].map((id) => ({ id: `start:${id}`, done: true })),
  facts: {
    toolsInstalled: 0,
    projectsCount: 0,
    spacesCount: 0,
    agentsConnected: 0,
    waysIn: 0,
  },
  ...over,
});
const completed = start([], { due: false, journey: { status: "completed" } });

function Card() {
  return <SetupCard setup={useSetup()} />;
}

let root: Root;
let host: HTMLDivElement;
async function mount(
  role: ConsoleRole = "admin",
  podRole: "owner" | "admin" | null = role === "admin" ? "owner" : null
) {
  await act(async () =>
    root.render(
      <ConsoleRoleProvider role={role} view={{ podRole, viewAs: role }}>
        <Card />
      </ConsoleRoleProvider>
    )
  );
}
const button = (label: string) =>
  host.querySelector<HTMLElement>(`[aria-label^="${label}:"]`);
const named = (text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === text);
async function press(el: HTMLElement | null | undefined) {
  expect(el).toBeTruthy();
  await act(async () => el!.click());
}
const states = () =>
  [...host.querySelectorAll<HTMLElement>("[data-setup-step]")].map(
    (li) => `${li.dataset.setupStep}:${li.dataset.state}`
  );

beforeEach(() => {
  pod.reads = { "onboarding.startState": { data: start([]) } };
  pod.after = undefined;
  pod.posts = [];
  pod.ok = true;
  pod.opened = [];
  window.localStorage.clear();
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    pod.posts.push(JSON.parse(init.body));
    if (pod.ok) pod.reads["onboarding.startState"] = { data: pod.after };
    return { ok: pod.ok };
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the owner's card", () => {
  it("Later is on the current step only; it is recorded on the pod, and the next step leads", async () => {
    pod.after = start(["tools"]);
    await mount();
    expect(host.querySelectorAll('button[aria-label^="Later:"]')).toHaveLength(
      1
    );
    await press(button("Later"));
    expect(pod.posts).toEqual([{ action: "tools" }]);
    expect(states()).toEqual([
      "tools:later",
      "projects:open",
      "ai:open",
      "access:open",
    ]);
    expect(host.textContent).toContain("1 of 4");
    // The keyboard stays on the card, not on <body>.
    expect(host.contains(document.activeElement)).toBe(true);
  });

  it("tools and spaces open the Marketplace in place, filtered; an install settles the step", async () => {
    pod.after = start(["tools"]);
    await mount();
    await press(button(en["setup.tools.action"]));
    await press(button(en["setup.projects.action"]));
    expect(pod.opened.map((o) => o.filter)).toEqual([
      { kind: "capability" },
      { kind: "template" },
    ]);
    expect(pod.posts).toEqual([]);
    await act(async () => pod.opened[0]!.onInstalled!());
    expect(pod.posts).toEqual([{ action: "tools" }]);
  });

  it("a refused record is said, and the step stays", async () => {
    pod.ok = false;
    await mount();
    await press(button("Later"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      en["setup.saveFailed"]
    );
    expect(states()[0]).toBe("tools:open");
  });

  it("the last Later keeps the set-aside steps, each with its own button; Close takes the card away with nothing more to record", async () => {
    pod.reads["onboarding.startState"] = {
      data: start(["tools", "projects", "ai"]),
    };
    pod.after = completed;
    await mount();
    await press(button("Later"));
    expect(states()).toEqual([
      "tools:later",
      "projects:later",
      "ai:later",
      "access:later",
    ]);
    // The start pages are closed now: a person's own page does the step.
    expect(button(en["setup.ai.action"])?.getAttribute("href")).toBe(
      "/welcome?step=ai"
    );
    expect(button(en["setup.tools.action"])).toBeTruthy();
    expect(button(en["setup.projects.action"])).toBeTruthy();
    expect(host.querySelector('a[href^="/settings"]')).toBeNull();
    await press(named(en["setup.close"]));
    expect(host.innerHTML).toBe("");
    expect(pod.posts).toEqual([{ action: "access" }]);
  });

  it("a set-aside step since done is not listed as set aside", async () => {
    await mount();
    pod.after = start(["tools"]);
    await press(button("Later"));
    pod.after = start(["tools", "projects"], {
      facts: { ...start([]).facts, toolsInstalled: 1 },
    });
    await press(button("Later"));
    expect(states()[0]).toBe("tools:done");
    pod.after = completed;
    await press(button("Later"));
    expect(states()).toEqual(["projects:later", "ai:later"]);
  });

  it("a refused Later is not kept as set aside", async () => {
    await mount();
    pod.ok = false;
    // The journey finished elsewhere; the read after the refusal says so.
    pod.reads["onboarding.startState"] = { data: completed };
    await press(button("Later"));
    expect(states()).toEqual([]);
    expect(host.textContent).toContain(en["setup.finished"]);
  });

  it("every step done by facts: Close tells the pod, so the card never comes back", async () => {
    pod.reads["onboarding.startState"] = {
      data: start(["tools", "projects", "ai", "access"], {
        next: "start:done",
      }),
    };
    pod.after = completed;
    await mount();
    await press(named(en["setup.close"]));
    expect(pod.posts).toEqual([{ action: "access" }]);
    expect(host.innerHTML).toBe("");
  });

  it("a failed read says it could not check, with Try again; never the closing line", async () => {
    pod.reads["onboarding.startState"] = { isError: true };
    await mount();
    expect(host.textContent).toContain(en["setup.failed"]);
    expect(host.textContent).toContain("Try again");
    expect(host.textContent).not.toContain(en["setup.finished"]);
  });

  it("a finished journey draws nothing", async () => {
    pod.reads["onboarding.startState"] = { data: completed };
    await mount();
    expect(host.innerHTML).toBe("");
  });
});

describe("an owner viewing as a member", () => {
  it("is offered no setup step, and nothing is recorded", async () => {
    await mount("member", "owner");
    expect(host.innerHTML).toBe("");
    expect(pod.posts).toEqual([]);
  });
});

describe("a member's card", () => {
  beforeEach(() => {
    pod.reads = {
      "tools.list": { data: [] },
      "connectors.providers": {
        data: { configured: true, nangoStatus: "ok", providers: [] },
      },
      "apps.podApproved": { data: [] },
      "apps.list": { data: [] },
      "apiKeys.list": { data: [] },
      "presence.factors": {
        data: { passkeys: 1, hasPassword: true, cloudLinked: false },
      },
    };
  });

  it("each step opens /welcome on it; Later is kept in the skips of this browser, never sent to the pod", async () => {
    await mount("member");
    expect(states()).toEqual(["ai:open", "access:done"]);
    expect(
      host.querySelector('a[href="/welcome?step=ai"]')?.textContent
    ).toContain(en["setup.ai.action"]);
    await press(button("Later"));
    expect(window.localStorage.getItem(WELCOME_SKIPS_KEY)).toBe('["ai"]');
    expect(pod.posts).toEqual([]);
    expect(states()).toEqual(["ai:later"]);
    expect(
      host.querySelector('a[href="/welcome?step=ai"]')?.textContent
    ).toContain(en["setup.ai.action"]);
  });

  it("everything done or set aside before: the card does not come back on the next page load", async () => {
    window.localStorage.setItem(WELCOME_SKIPS_KEY, '["ai"]');
    await mount("member");
    expect(host.innerHTML).toBe("");
  });
});

// @vitest-environment jsdom
/**
 * The goal page with its lead (the REAL `GoalObject`): the lead's word sits
 * above "Done when" on Progress; the lead's name is a door to its session among
 * the facts; "Release the lead" is in ⋯ only while a lead exists and the goal
 * is open; a closed goal keeps only the transcript door; Send is not filled
 * when the page already has a primary (an ask waits on the person).
 *
 * NOT covered: the block's own states (`goal-lead.dom.test.tsx`), a real pod.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  GOAL: "8ee85334-618c-4b5f-b918-7478337ee227",
  PROJECT: "d4b84ad8-6fbe-4c09-9cee-5715be1637d9",
  ME: "11111111-1111-4111-8111-111111111111",
  ROOM: "5b1c2c1e-0000-4000-8000-0000000000aa",
  status: "active",
  lead: null as null | {
    sessionId: string;
    title: string;
    channelId: string | null;
    status: string;
  },
  sessions: [] as unknown[],
  released: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => {
  const goal = () => ({
    id: h.GOAL,
    projectId: h.PROJECT,
    name: "Fix the onboarding",
    status: h.status,
    verdict: null,
    verdictReason: null,
    direction: "Get people in.",
    endState: "People get in.",
    criteria: [],
    dropConditions: [],
    workKind: "project",
    uncertainty: "complicated",
    kindConfirmedBy: h.ME,
    inReview: false,
    waitingOn: [],
    participants: [],
    periodReading: null,
    conversationId: h.ROOM,
    lead: h.lead,
  });
  const answers = (): Record<string, unknown> => ({
    "tracks.get": goal(),
    "users.me": { id: h.ME },
    "projects.get": {
      project: { id: h.PROJECT, name: "Launch", workspaceId: null },
      pillars: [],
    },
    "projects.outputs": { items: [], nextCursor: null, truncated: false },
    "lifecycle.statusOf": [],
    "focusSessions.list": h.sessions,
    "workspaces.list": [],
    "chat.getMessages": {
      messages: [
        {
          id: "a1",
          role: "assistant",
          authorType: "ai_agent",
          content: "The draft is ready for review.",
          timestamp: new Date().toISOString(),
        },
      ],
      hasMore: false,
    },
    "sendLine.preview": { holder: null },
    "renderers.status": {
      bundle: null,
      defaults: {},
      installed: [],
      packs: [],
      choices: { default: null, types: {} },
    },
    "profiles.getEffectiveRenderers": {
      attached: { "entity-detail": null, "entity-card": null },
    },
  });
  const door = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useUtils") return () => door("utils");
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              if (path === "tracks.setLead") h.released.push(input);
              return { status: "released" };
            },
          });
        if (key === "useQuery")
          return () => ({
            data: answers()[path],
            isLoading: false,
            isSuccess: true,
            isError: false,
            error: null,
            refetch: async () => undefined,
          });
        return door(path ? `${path}.${String(key)}` : String(key));
      },
    });
  return { trpc: door("") };
});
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
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => `/open/track/${h.GOAL}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));

import { ObjectPage } from "../object-page";
import { GoalObject } from "./goal-object";
import type { ObjectFrame } from "./object-frame";
import { en as LEAD } from "./goal-lead-copy";
import { en as WORK } from "./goal-work-copy";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

// jsdom has no `CSS.escape`; a menu that takes the keyboard asks for it.
globalThis.CSS ??= { escape: (v: string) => v } as typeof CSS;
// The renderer is loaded on demand: loaded once here, so a draw finds it ready.
beforeAll(async () => {
  await import("../content/markdown-view");
}, 60_000);

let root: Root | null = null;
let host: HTMLElement;
const settle = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

beforeEach(() => {
  h.status = "active";
  h.lead = null;
  h.sessions = [];
  h.released = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

const open = async () => {
  act(() =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <GoalObject id={h.GOAL} frame={FRAME} />
      </QueryClientProvider>
    )
  );
  await settle(300);
};
const LEAD_SESSION = {
  sessionId: "6f1c2c1e-0000-4000-8000-000000000001",
  title: "Writer",
  channelId: null,
  status: "active",
};
const openMenu = async () => {
  const more = host.querySelector<HTMLElement>(
    `button[aria-label="${WORK["goal.menu.aria"]}"]`
  )!;
  await act(async () => {
    more.focus();
    more.click();
  });
  await settle(300);
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};

describe("the goal page with the lead's word", () => {
  it("opens on the lead's word, above Done when", async () => {
    await open();
    const word = host.querySelector('[data-testid="goal-lead"]')!;
    expect(word.textContent).toContain("The draft is ready for review.");
    const doneWhen = [...host.querySelectorAll("*")].find(
      (n) =>
        n.children.length === 0 && n.textContent === WORK["goal.doneWhen.title"]
    )!;
    expect(
      word.compareDocumentPosition(doneWhen) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("with a lead, its name is a door to its session in the facts", async () => {
    h.lead = LEAD_SESSION;
    await open();
    const door = [...host.querySelectorAll("a")].find(
      (a) => a.textContent === "Writer"
    )!;
    expect(door.getAttribute("href")).toContain(
      `/session/${LEAD_SESSION.sessionId}`
    );
    expect(host.textContent).toContain(LEAD["goal.lead.fact"]);
    expect(host.textContent).not.toContain(LEAD["goal.lead.nobody"]);
  });

  it("without a lead, says so, and ⋯ has no release", async () => {
    await open();
    expect(host.textContent).toContain(LEAD["goal.lead.nobody"]);
    const items = await openMenu();
    expect(items.map((i) => i.textContent)).not.toContain(
      LEAD["goal.lead.release"]
    );
  });

  it("with a lead, ⋯ releases it through the one door, naming the session", async () => {
    h.lead = LEAD_SESSION;
    await open();
    const release = (await openMenu()).find(
      (i) => i.textContent === LEAD["goal.lead.release"]
    )!;
    await act(async () => {
      release.click();
    });
    await settle(1200);
    expect(h.released).toEqual([
      { id: h.GOAL, sessionId: LEAD_SESSION.sessionId, lead: false },
    ]);
  });

  it("a closed goal has the transcript door only: no composer, no release", async () => {
    h.status = "completed";
    h.lead = LEAD_SESSION;
    await open();
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).toContain(LEAD["goal.lead.door"]);
    expect(host.textContent).not.toContain("The draft is ready for review.");
    const items = await openMenu();
    expect(items.map((i) => i.textContent)).not.toContain(
      LEAD["goal.lead.release"]
    );
  });

  it("Send is filled when it is the page's only primary, quiet when an ask holds it", async () => {
    // Work under way that asks nothing: the page has no other primary.
    h.sessions = [
      { id: "s0", status: "active", title: "Writing", unitFacts: {} },
    ];
    await open();
    const send = () =>
      [...host.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === LEAD["goal.lead.send"]
      )!;
    expect(send().className).toMatch(/bg-primary\b/);
    act(() => root!.unmount());
    root = createRoot(host);
    h.sessions = [
      {
        id: "s1",
        status: "active",
        title: "Answer the question",
        unitFacts: { owedFromYou: 1 },
      },
    ];
    await open();
    expect(send().className).not.toMatch(/bg-primary\b/);
  });
});

// @vitest-environment jsdom
/**
 * A goal's page mounted for real over the REAL React Query, with its playbooks
 * read failing: said once, asked once, never a loop of placeholders (the fault
 * a stubbed `useQuery` cannot show, backend#2508). And with two claims on the
 * page, sending one back never makes a second filled button.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no `CSS.escape`; a menu that takes the keyboard asks for it.
globalThis.CSS ??= { escape: (v: string) => v } as typeof CSS;

const h = vi.hoisted(() => ({
  GOAL: "8ee85334-618c-4b5f-b918-7478337ee227",
  PROJECT: "d4b84ad8-6fbe-4c09-9cee-5715be1637d9",
  ME: "11111111-1111-4111-8111-111111111111",
  /** How many times the playbooks of a check were asked for. */
  asked: 0,
  criteria: [] as unknown[],
  /** What the playbooks read answers; `null` = it fails. */
  playbooks: null as unknown,
  sessions: [] as unknown[],
  /** When it last changed project. */
  movedAt: null as string | null,
  /** The read of that move fails; how many times it was asked again. */
  moveUnread: false,
  askedAgain: 0,
  /** What the page wrote, by door. */
  sent: [] as Array<{ path: string; input: unknown }>,
}));

vi.mock("../../../../lib/trpc", () => {
  const goal = {
    id: h.GOAL,
    projectId: h.PROJECT,
    name: "Fix the onboarding",
    status: "active",
    verdict: null,
    verdictReason: null,
    direction: "One minute.",
    endState: "People get in.",
    get criteria() {
      return h.criteria;
    },
    dropConditions: [],
    workKind: "project",
    uncertainty: "complicated",
    kindConfirmedBy: h.ME,
    inReview: false,
    waitingOn: [],
    participants: [
      { id: "p", principalKind: "person", principalId: h.ME, role: "owner" },
    ],
    periodReading: null,
    get movedAt() {
      return h.movedAt;
    },
  };
  const answers: Record<string, unknown> = {
    "tracks.get": goal,
    "users.me": { id: h.ME },
    "projects.get": {
      project: { id: h.PROJECT, name: "Launch", workspaceId: null },
      pillars: [],
    },
    "projects.outputs": { items: [], nextCursor: null, truncated: false },
    "lifecycle.statusOf": [],
    get "focusSessions.list"() {
      return h.sessions;
    },
    "entities.list": { items: [], total: 0 },
    "projects.list": {
      items: [{ id: "other", name: "Whiteboard", parent: null }],
      pagination: { hasMore: false },
    },
    "workspaces.list": [],
    "profiles.getEffectiveRenderers": {
      attached: { "entity-detail": null, "entity-card": null },
    },
    "renderers.status": {
      bundle: null,
      defaults: {},
      installed: [],
      packs: [],
      choices: { default: null, types: {} },
    },
  };
  const door = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useUtils") return () => door("utils");
        if (key === "useMutation")
          return () => ({
            isPending: false,
            mutateAsync: async (input: unknown) => {
              h.sent.push({ path, input });
              return {};
            },
          });
        if (key === "useQuery" && path === "tracks.criterionPlaybooks") {
          // The page's OWN options: taking its `retry: false` away must show.
          return (_input: unknown, opts: object) =>
            useQuery({
              ...opts,
              queryKey: [path],
              queryFn: async (): Promise<unknown> => {
                h.asked += 1;
                await new Promise((r) => setTimeout(r, 5));
                if (h.playbooks) return h.playbooks;
                throw new Error("sample failure");
              },
            });
        }
        if (key === "useQuery" && path === "tracks.moveState" && h.moveUnread)
          return () => ({
            data: undefined,
            isError: true,
            isFetching: false,
            refetch: async () => {
              h.askedAgain += 1;
            },
          });
        if (key === "useQuery")
          return () => ({
            data: answers[path],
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
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => `/open/track/${h.GOAL}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../use-reauth", () => ({ useReauthOnUnauthorized: () => undefined }));

import { ObjectPage } from "../object-page";
import { GoalObject } from "./goal-object";
import { en } from "./goal-work-copy";
import { en as MOVE_EN } from "../goal-move/copy";
import type { ObjectFrame } from "./object-frame";

const FRAME: ObjectFrame = {
  loading: (label) => <p>{label}</p>,
  failure: ({ failure }) => <p>{failure.title}</p>,
  object: (props) => <ObjectPage {...props} />,
};

let root: Root | null = null;
let host: HTMLElement;
const settle = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

beforeEach(() => {
  h.asked = 0;
  h.playbooks = null;
  h.sessions = [];
  h.movedAt = null;
  h.moveUnread = false;
  h.askedAgain = 0;
  h.sent = [];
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

const criterion = (key: string, mark: string) => ({
  key,
  statement: `Check ${key}`,
  check: { kind: "human" },
  acceptance: null,
  mark,
  acceptanceState: mark === "claimed" ? "waiting" : null,
  meaning: "judged",
  currentValue: null,
  claim: null,
  servedBy: [],
});
const filled = () =>
  [...host.querySelectorAll("button")].filter((b) =>
    /\bbg-primary\b/.test(b.className)
  );

describe("a goal's page over the real React Query", () => {
  it("playbooks that could not be read: said, and asked for once", async () => {
    h.criteria = [criterion("a", "not_started"), criterion("b", "not_started")];
    await open();
    expect(host.textContent).toContain(en["goal.next.failed"]);
    expect(h.asked).toBe(1);
  });

  it("while a start form is open, the page keeps to it: the other doors step back, one filled button", async () => {
    h.criteria = [criterion("a", "not_started"), criterion("b", "not_started")];
    h.playbooks = {
      criterionKey: "a",
      subjectId: null,
      playbooks: [
        {
          id: "11111111-0000-4000-8000-000000000001",
          name: "Interview",
          description: null,
          why: "declared",
          params: [],
          workspaceId: "22222222-2222-4222-8222-222222222222",
          subjectId: null,
          blocked: "record",
          record: { kind: "lead", scope: "pod", role: true },
          runs: { ended: 0, checked: 0 },
        },
      ],
    };
    h.sessions = [
      {
        id: "33333333-0000-4000-8000-000000000001",
        status: "active",
        title: "Draw it",
        goal: null,
        workspaceId: null,
        unitFacts: { owedFromYou: 0, pendingDecisions: 0 },
        holder: { status: "ok", holder: { waitKind: "ci" } },
      },
    ];
    await open();
    const how = () => host.textContent!.includes(en["goal.next.how"]);
    const filter = () => host.querySelector('[data-testid="goal-wait-chip"]');
    const act_ = async (label: string) => {
      const b = [...host.querySelectorAll("button")].find(
        (x) => x.textContent === label
      )!;
      await act(async () => b.click());
      await settle(20);
    };
    expect([how(), filter() !== null]).toEqual([true, true]);
    await act_("Start");
    expect(host.querySelector("form")).toBeTruthy();
    expect([how(), filter() !== null]).toEqual([false, false]);
    expect(filled().map((b) => b.textContent)).toEqual(["Start"]);
    await act_("Back");
    expect([how(), filter() !== null]).toEqual([true, true]);
  });

  it("sending back a second claim keeps the first one's Accept the only filled button", async () => {
    h.criteria = [criterion("a", "claimed"), criterion("b", "claimed")];
    await open();
    expect(filled().map((b) => b.textContent)).toEqual(["Accept"]);
    const sendBack = [...host.querySelectorAll("button")].filter(
      (b) => b.textContent === "Send back"
    );
    await act(async () => sendBack[1]!.click());
    await settle(20);
    expect(host.querySelector("textarea")).toBeTruthy();
    expect(filled().map((b) => b.textContent)).toEqual(["Accept"]);
  });

  it("a check that is theirs to answer is accepted here, with a note or none, and no run", async () => {
    const press = async (label: string, at = 0) => {
      const b = [...host.querySelectorAll("button")].filter(
        (x) => x.textContent === label
      )[at]!;
      await act(async () => b.click());
      await settle(20);
    };
    h.criteria = [
      { ...criterion("a", "not_started"), check: { kind: "judge" } },
      criterion("b", "not_started"),
      criterion("c", "not_met"),
    ];
    h.playbooks = { criterionKey: "a", subjectId: null, playbooks: [] };
    await open();
    // The AI's check has none; both of the person's have one, at rest.
    const offers = () =>
      [...host.querySelectorAll("button")].filter(
        (b) => b.textContent === "Accept…"
      ).length;
    expect(offers()).toBe(2);
    expect(filled()).toHaveLength(1);
    await press("Accept…");
    expect(host.textContent).toContain("How do you know? (optional)");
    expect(host.textContent).toContain(en["goal.note.readers"]);
    expect(filled()).toHaveLength(1);
    await press("Accept");
    expect(h.sent).toEqual([
      {
        path: "tracks.acceptCriterion",
        input: { id: h.GOAL, criterionKey: "b", decision: "accepted" },
      },
    ]);
  });

  it("their answer is shown with its note and can be taken back, with a reason; a run's pass cannot", async () => {
    const buttons = (label: string) =>
      [...host.querySelectorAll("button")].filter(
        (b) => b.textContent === label
      );
    const accepted = {
      decision: "accepted",
      by: h.ME,
      at: "2026-12-26T09:00:00.000Z",
      note: "Her mail of 3 Dec",
    };
    const met = (key: string, over: object) => ({
      ...criterion(key, "met"),
      acceptanceState: "accepted",
      ...over,
    });
    h.criteria = [
      met("a", { acceptance: accepted }),
      met("b", { claim: { by: h.ME, sessionId: "run", at: accepted.at } }),
    ];
    await open();
    expect(host.textContent).toContain("Her mail of 3 Dec");
    expect(buttons("Take back…")).toHaveLength(1);
    await act(async () => buttons("Take back…")[0]!.click());
    await settle(20);
    expect(host.textContent).toContain("Why is it not so?");
    // No reason, no take-back: the pod would refuse it.
    expect(buttons("Take back")[0]!.disabled).toBe(true);
    const box = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!.call(box, "She meant the first draft");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(20);
    await act(async () => buttons("Take back")[0]!.click());
    await settle(20);
    expect(h.sent).toEqual([
      {
        path: "tracks.acceptCriterion",
        input: {
          id: h.GOAL,
          criterionKey: "a",
          decision: "changes_asked",
          note: "She meant the first draft",
        },
      },
    ]);
  });

  it("whether its move can be undone was not read: said, with Try again; never on a goal that did not move", async () => {
    h.criteria = [criterion("a", "claimed")];
    h.moveUnread = true;
    h.movedAt = "2026-12-23T10:00:00.000Z";
    await open();
    expect(host.textContent).toContain(MOVE_EN["state.failed"]);
    const again = [...host.querySelectorAll("button")].find((b) =>
      /again|retry/i.test(b.textContent ?? "")
    )!;
    await act(async () => again.click());
    expect(h.askedAgain).toBe(1);

    act(() => root!.unmount());
    root = createRoot(host);
    h.movedAt = null;
    await open();
    expect(host.textContent).not.toContain(MOVE_EN["state.failed"]);
  });

  it("closing the move sheet gives the focus back to ⋯, where it was opened from", async () => {
    h.criteria = [criterion("a", "claimed")];
    await open();
    const more = host.querySelector<HTMLElement>(
      `button[aria-label="${en["goal.menu.aria"]}"]`
    )!;
    const press = async (el: HTMLElement) => {
      await act(async () => {
        el.focus();
        el.click();
      });
      await settle(300);
    };
    await press(more);
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((i) => i.textContent === MOVE_EN["move.menu"])!;
    await press(item);
    for (let i = 0; i < 60 && !document.querySelector('[role="dialog"]'); i++)
      await settle(100);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Whiteboard");
    // The keyboard is in the sheet, not on the page behind it.
    for (let i = 0; i < 60 && !dialog.contains(document.activeElement); i++)
      await settle(50);
    expect(dialog.contains(document.activeElement)).toBe(true);
    const cancel = [...dialog.querySelectorAll("button")].find(
      (b) => b.textContent === MOVE_EN["move.cancel"]
    )!;
    await press(cancel);
    for (let i = 0; i < 60 && document.querySelector('[role="dialog"]'); i++)
      await settle(100);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    for (let i = 0; i < 60 && document.activeElement !== more; i++)
      await settle(50);
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      en["goal.menu.aria"]
    );
  });
});

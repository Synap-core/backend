// @vitest-environment jsdom
/**
 * Start under a goal's criterion, pressed for real over a fake tRPC: what is
 * sent to the one start door, and what each answer leaves on the page.
 * HeroUI's Button is drawn plain so a press is a click.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  read: null as unknown,
  readFailed: false,
  runs: [] as unknown[],
  creates: [] as unknown[],
  answer: null as unknown,
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    tracks: {
      criterionPlaybooks: {
        useQuery: () => ({
          data: h.readFailed ? undefined : h.read,
          isLoading: false,
          isError: h.readFailed,
          refetch: async () => {},
        }),
      },
    },
    playbooks: {
      run: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.runs.push(input);
            return h.answer;
          },
        }),
      },
    },
    focusSessions: {
      create: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.creates.push(input);
            return { id: "plain-session" };
          },
        }),
      },
    },
  },
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  Button: (p: {
    children?: ReactNode;
    onPress?: () => unknown;
    color?: string;
    href?: string;
    type?: "submit";
    isDisabled?: boolean;
  }) =>
    p.href ? (
      <a href={p.href} data-filled={p.color === "primary"}>
        {p.children}
      </a>
    ) : (
      <button
        type={p.type ?? "button"}
        disabled={p.isDisabled}
        data-filled={p.color === "primary"}
        onClick={() => void p.onPress?.()}
      >
        {p.children}
      </button>
    ),
}));

import { CriterionNext } from "./goal-criterion-next";
import { en } from "./goal-work-copy";

const GOAL = "8ee85334-618c-4b5f-b918-7478337ee227";
const PROJECT = "d4b84ad8-6fbe-4c09-9cee-5715be1637d9";
const PLAYBOOK = {
  id: "11111111-0000-4000-8000-000000000001",
  name: "Landing page",
  description: null,
  why: "declared",
  params: [],
  workspaceId: "space-1",
  subjectId: "subject-1",
  startsHere: true,
  mayStart: true,
  runs: { ended: 3, checked: 1 },
};
const reads = (playbooks: unknown[], over: object = {}) => ({
  criterionKey: "live",
  playbooks,
  subjectId: "subject-1",
  mayStart: true,
  ...over,
});

let root: Root;
let host: HTMLElement;
const started = vi.fn();
const show = (over: Partial<Parameters<typeof CriterionNext>[0]> = {}) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <CriterionNext
        goalId={GOAL}
        projectId={PROJECT}
        row={{ key: "live", statement: "The page is live." }}
        judgedByPerson={false}
        primary
        onStarted={started}
        {...over}
      />
    )
  );
};
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label);
const press = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => {
    button(label)!.click();
    await new Promise((r) => setTimeout(r, 0));
  });
};
const filled = () => host.querySelectorAll('[data-filled="true"]').length;

beforeEach(() => {
  h.read = reads([PLAYBOOK]);
  h.readFailed = false;
  h.runs.length = 0;
  h.creates.length = 0;
  h.answer = {
    status: "running",
    message: "",
    proposalId: null,
    session: { id: "new-session" },
  };
  started.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Start, under a criterion", () => {
  it("runs the playbook for this goal, this criterion and the goal's subject, and opens the session", async () => {
    show();
    expect(filled()).toBe(1);
    await press("Start");
    expect(h.runs).toEqual([
      {
        playbookId: PLAYBOOK.id,
        trackId: GOAL,
        projectId: PROJECT,
        goalCriterionKeys: ["live"],
        workspaceId: "space-1",
        subjectId: "subject-1",
        reasoning: "The page is live.",
      },
    ]);
    expect(h.creates).toEqual([]);
    expect(started).toHaveBeenCalledWith("new-session");
  });

  it("sent for approval is said, and Start is gone: it is never sent twice", async () => {
    h.answer = {
      status: "proposed",
      message: "",
      proposalId: "22222222-0000-4000-8000-000000000002",
      session: null,
    };
    show();
    await press("Start");
    expect(host.textContent).toContain("waits for approval");
    expect(button("Start")).toBeUndefined();
    expect(started).not.toHaveBeenCalled();
  });

  it("already running on another check: its door, and a second run only when asked", async () => {
    h.answer = {
      status: "already_running",
      message: "",
      proposalId: null,
      session: { id: "live-session" },
      goalCriteria: "This open session does not carry live yet",
    };
    show();
    await press("Start");
    expect(host.textContent).toContain(en["goal.next.busy"]);
    expect(h.runs).toHaveLength(1);
    await press(en["goal.next.another"]);
    expect(h.runs[1]).toMatchObject({ startAnother: true });
  });

  it("asks for what the playbook requires before anything is sent", async () => {
    h.read = reads([
      {
        ...PLAYBOOK,
        params: [{ name: "headline", type: "string", required: true }],
      },
    ]);
    show();
    await press("Start");
    expect(h.runs).toEqual([]);
    expect(host.querySelector("form")).toBeTruthy();
    expect(filled()).toBe(1);
  });
});

describe("no playbook fits", () => {
  it("says so and starts a session on this criterion without one", async () => {
    h.read = reads([]);
    show();
    expect(host.textContent).toContain(en["goal.next.none"]);
    await press(en["goal.next.startPlain"]);
    expect(h.runs).toEqual([]);
    expect(h.creates).toEqual([
      {
        goal: "The page is live.",
        trackId: GOAL,
        projectId: PROJECT,
        goalCriterionKeys: ["live"],
        subjectEntityId: "subject-1",
      },
    ]);
    expect(started).toHaveBeenCalledWith("plain-session");
  });

  it("a person's check says they judge it", () => {
    h.read = reads([]);
    show({ judgedByPerson: true });
    expect(host.textContent).toContain(en["goal.next.noneHuman"]);
  });

  it("an outside decision is recorded, not started", () => {
    h.read = reads([]);
    show({ onAcceptWithSource: () => {} });
    expect(host.textContent).toContain(en["goal.next.noneOutside"]);
    expect(button(en["goal.next.startPlain"])).toBeUndefined();
    expect(filled()).toBe(1);
  });

  it("a failed read is a failure, never 'no playbook fits'", () => {
    h.readFailed = true;
    show();
    expect(host.textContent).toContain(en["goal.next.failed"]);
    expect(host.textContent).not.toContain(en["goal.next.none"]);
  });
});

describe("a person who may not start work here", () => {
  it("sees the playbook as a door and why, with no Start", () => {
    h.read = reads([{ ...PLAYBOOK, mayStart: false }], { mayStart: false });
    show();
    expect(host.textContent).toContain("Landing page");
    expect(host.textContent).toContain(en["goal.next.mayNot"]);
    expect(button("Start")).toBeUndefined();
    expect(filled()).toBe(0);
  });

  it("and no session without a playbook either", () => {
    h.read = reads([], { mayStart: false });
    show();
    expect(host.textContent).toContain(en["goal.next.mayNot"]);
    expect(button(en["goal.next.startPlain"])).toBeUndefined();
  });
});

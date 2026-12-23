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
  made: null as unknown,
  /** The records the list answers, by the title filter it was sent. */
  records: [] as Array<{ id: string; title: string }>,
  recordsFailed: false,
  lists: [] as Array<Record<string, unknown>>,
  recordCreates: [] as unknown[],
  recordMade: null as unknown,
  runFails: false,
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
            if (h.runFails) throw new Error("The pod is busy");
            return h.answer;
          },
        }),
      },
    },
    entities: {
      list: {
        useQuery: (input: {
          limit: number;
          filters?: Array<{ value: string }>;
        }) => {
          h.lists.push(input);
          const words = (input.filters?.[0]?.value ?? "").toLowerCase();
          const found = h.records.filter((r) =>
            r.title.toLowerCase().includes(words)
          );
          return {
            data: h.recordsFailed
              ? undefined
              : { items: found.slice(0, input.limit), total: found.length },
            isError: h.recordsFailed,
            isFetching: false,
            refetch: async () => {},
          };
        },
      },
      create: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.recordCreates.push(input);
            return h.recordMade;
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
            return h.made;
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
  blocked: null,
  runs: { ended: 3, checked: 1 },
};
const reads = (playbooks: unknown[], over: object = {}) => ({
  criterionKey: "live",
  playbooks,
  subjectId: "subject-1",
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
  h.records = [];
  h.recordsFailed = false;
  h.lists.length = 0;
  h.recordCreates.length = 0;
  h.recordMade = { status: "created", entity: { id: "new-record" } };
  h.runFails = false;
  h.made = { id: "plain-session" };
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

  it("a second press after the session started sends nothing: the page is on its way", async () => {
    show();
    await press("Start");
    await press("Start");
    expect(h.runs).toHaveLength(1);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it("when Start gives way to an answer, the keyboard's place moves to it", async () => {
    h.answer = {
      status: "proposed",
      message: "",
      proposalId: "22222222-0000-4000-8000-000000000002",
      session: null,
    };
    show();
    button("Start")!.focus();
    await press("Start");
    expect(document.activeElement).toBe(
      host.querySelector('[data-testid="criterion-next"]')
    );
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

describe("a session with the same words is already open", () => {
  it("on this check: it opens", async () => {
    h.read = reads([]);
    h.made = { id: "twin", title: "The page is live.", deduped: true };
    show();
    await press(en["goal.next.startPlain"]);
    expect(started).toHaveBeenCalledWith("twin");
  });

  it("not on this check: said, with its door, and another one only when asked", async () => {
    h.read = reads([]);
    h.made = {
      id: "twin",
      title: "Write it",
      deduped: true,
      goalCriteria: "This open session does not carry live yet",
    };
    show();
    await press(en["goal.next.startPlain"]);
    expect(started).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Write it");
    expect(host.textContent).toContain(en["goal.next.busy"]);
    expect(host.querySelector('a[href*="twin"]')).toBeTruthy();
    expect(button(en["goal.next.startPlain"])).toBeUndefined();
    h.made = { id: "second" };
    await press(en["goal.next.another"]);
    expect(h.creates[1]).toMatchObject({ forceCreate: true });
    expect(started).toHaveBeenCalledWith("second");
  });
});

describe("why it is offered", () => {
  it("only the template's own naming is 'for this check'; the goal's playbook is the goal's", () => {
    h.read = reads([{ ...PLAYBOOK, why: "goal" }]);
    show();
    expect(host.textContent).toContain(en["goal.next.ofGoal"]);
    expect(host.textContent).not.toContain(en["goal.next.declared"]);
  });
});

describe("the playbook works on a record this goal does not name", () => {
  const NEEDS = {
    ...PLAYBOOK,
    subjectId: null,
    blocked: "record",
    record: { kind: "lead", scope: "pod" },
  };
  const rows = () => [
    ...host.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ];
  const choose = async (words: string) => {
    const row = rows().find((r) => r.textContent!.includes(words));
    expect(row, words).toBeTruthy();
    await act(async () => row!.click());
  };
  const type = async (words: string) => {
    const input = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(input, words);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
    });
  };
  /** The form's own Start, a submit. */
  const send = async () => {
    await act(async () => {
      button("Start")!.click();
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  beforeEach(() => {
    h.read = reads([NEEDS]);
    h.records = [
      { id: "r1", title: "Ada" },
      { id: "r2", title: "Grace" },
    ];
  });

  it("Start asks which one, among those the run can take, and sends nothing before", async () => {
    show();
    await press("Start");
    expect(h.runs).toEqual([]);
    expect(h.lists.at(-1)).toMatchObject({
      profileSlug: "lead",
      workspaceId: "space-1",
      includePodWide: true,
    });
    expect(rows()).toHaveLength(2);
    expect(button("Start")!.disabled).toBe(true);
    expect(filled()).toBe(1);
    await choose("Grace");
    await send();
    expect(h.recordCreates).toEqual([]);
    expect(h.runs).toEqual([
      expect.objectContaining({
        subjectId: "r2",
        trackId: GOAL,
        goalCriterionKeys: ["live"],
      }),
    ]);
    expect(started).toHaveBeenCalledWith("new-session");
  });

  it("a new name is created by the normal door, then the run is about it", async () => {
    show();
    await press("Start");
    await type("Katherine");
    await choose("Create “Katherine”");
    expect(h.recordCreates).toEqual([]);
    await send();
    expect(h.recordCreates).toEqual([
      { profileSlug: "lead", title: "Katherine", homeWorkspaceId: "space-1" },
    ]);
    expect(h.runs).toEqual([
      expect.objectContaining({ subjectId: "new-record" }),
    ]);
  });

  it("a kind each space keeps for itself is created in the run's space", async () => {
    h.read = reads([
      { ...NEEDS, record: { kind: "lead", scope: "workspace" } },
    ]);
    show();
    await press("Start");
    await type("Katherine");
    await choose("Create “Katherine”");
    await send();
    expect(h.recordCreates).toEqual([
      { profileSlug: "lead", title: "Katherine", targetWorkspaceId: "space-1" },
    ]);
  });

  it("a name that exists is chosen, never offered as new; typing again drops the choice", async () => {
    show();
    await press("Start");
    await type("ada");
    expect(rows().map((r) => r.textContent)).toHaveLength(1);
    expect(host.textContent).not.toContain("Create “");
    await choose("Ada");
    expect(button("Start")!.disabled).toBe(false);
    await type("ad");
    expect(button("Start")!.disabled).toBe(true);
  });

  it("a creation that waits for approval starts nothing, and says so", async () => {
    h.recordMade = {
      status: "proposed",
      entity: null,
      proposalId: "33333333-0000-4000-8000-000000000003",
    };
    show();
    await press("Start");
    await type("Katherine");
    await choose("Create “Katherine”");
    await send();
    expect(h.runs).toEqual([]);
    expect(host.textContent).toContain("“Katherine” waits for approval");
    expect(host.querySelector('a[href*="33333333"]')).toBeTruthy();
    expect(button("Start")).toBeUndefined();
  });

  it("the start fails after the record was made: trying again uses it, never a second one", async () => {
    h.runFails = true;
    show();
    await press("Start");
    await type("Katherine");
    await choose("Create “Katherine”");
    await send();
    expect(started).not.toHaveBeenCalled();
    h.runFails = false;
    await send();
    expect(h.recordCreates).toHaveLength(1);
    expect(h.runs).toHaveLength(2);
    expect(started).toHaveBeenCalledWith("new-session");
  });

  it("records that could not be read are a failure, and nothing is offered as new", async () => {
    h.recordsFailed = true;
    show();
    await press("Start");
    await type("Katherine");
    expect(host.textContent).toContain("couldn’t be loaded");
    expect(host.textContent).not.toContain("Nothing here yet");
    expect(rows()).toEqual([]);
  });
});

describe("no playbook can start from here", () => {
  const blocked = [
    ["record", en["goal.next.blocked.record"]],
    ["no_space", en["goal.next.blocked.noSpace"]],
    ["no_access", en["goal.next.blocked.noAccess"]],
  ] as const;
  it.each(blocked)(
    "%s: says why, and a session on this check is still one press away",
    async (why, sentence) => {
      h.read = reads([{ ...PLAYBOOK, blocked: why }]);
      show();
      expect(host.textContent).toContain(en["goal.next.noneStarts"]);
      expect(host.textContent).toContain(sentence);
      expect(button("Start")).toBeUndefined();
      expect(filled()).toBe(1);
      await press(en["goal.next.startPlain"]);
      expect(h.creates).toEqual([
        expect.objectContaining({ trackId: GOAL, goalCriterionKeys: ["live"] }),
      ]);
    }
  );
});

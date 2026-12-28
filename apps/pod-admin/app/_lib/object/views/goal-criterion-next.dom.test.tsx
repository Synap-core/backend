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
  records: [] as Array<{
    id: string;
    title: string;
    workspaceId?: string;
  }>,
  recordsFailed: false,
  lists: [] as Array<Record<string, unknown>>,
  recordCreates: [] as unknown[],
  recordMade: null as unknown,
  /** Who already has the name typed (`entities.named`), beyond the list. */
  named: [] as Array<{
    id: string;
    title: string;
    kind: string;
    fit: string;
    near?: boolean;
  }>,
  namedFailed: false,
  attached: [] as unknown[],
  attachAnswer: null as unknown,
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
              : {
                  items: found
                    .slice(0, input.limit)
                    .map((r) => ({ workspaceId: null, type: "person", ...r })),
                  total: found.length,
                },
            isError: h.recordsFailed,
            isFetching: false,
            refetch: async () => {},
          };
        },
      },
      named: {
        useQuery: (input: { title: string }, opts: { enabled: boolean }) => {
          const same = (title: string) =>
            title.toLowerCase() === input.title.toLowerCase();
          const records = [
            ...h.records
              .filter((r) => same(r.title))
              .map((r) => ({ ...r, kind: "person", fit: "ready" })),
            ...h.named.filter((r) => r.near || same(r.title)),
          ];
          return {
            data:
              opts.enabled && !h.namedFailed
                ? {
                    status: records.length > 0 ? "possible" : "clear",
                    records,
                    waiting: false,
                  }
                : undefined,
            isError: opts.enabled && h.namedFailed,
            isFetching: false,
            refetch: async () => {},
          };
        },
      },
      attachFacet: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.attached.push(input);
            return h.attachAnswer;
          },
        }),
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
  h.named = [];
  h.namedFailed = false;
  h.attached.length = 0;
  h.attachAnswer = { status: "attached", facetId: "f" };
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

  it("a check that is theirs to answer: Accept is the one button", async () => {
    h.read = reads([]);
    const own = vi.fn();
    show({ judgedByPerson: true, onAcceptOwn: own });
    expect(host.textContent).toContain(en["goal.next.noneOwn"]);
    expect(button(en["goal.next.startPlain"])).toBeUndefined();
    expect(filled()).toBe(1);
    await press("Accept…");
    expect(own).toHaveBeenCalledOnce();
    expect(h.creates).toEqual([]);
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
    record: { kind: "lead", scope: "pod", role: true },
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
      forRunHere: true,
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
      { ...NEEDS, record: { kind: "lead", scope: "workspace", role: true } },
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

  it("an exact name hidden behind newer ones is offered first, not a new one", async () => {
    h.records = [
      ...["Ada B", "Ada C", "Ada D", "Ada E", "Ada F"].map((title, i) => ({
        id: `n${i}`,
        title,
      })),
      { id: "old-ada", title: "Ada" },
    ];
    show();
    await press("Start");
    await type("Ada");
    expect(rows()[0]!.textContent).toContain("Already here with this name");
    expect(host.textContent).not.toContain("Create “Ada”");
    await act(async () => rows()[0]!.click());
    await send();
    expect(h.recordCreates).toEqual([]);
    expect(h.runs).toEqual([expect.objectContaining({ subjectId: "old-ada" })]);
  });

  it("a person who is here without the role is made one, never written a second time", async () => {
    h.records = [];
    h.named = [
      {
        id: "p1",
        title: "Ada Lovelace",
        kind: "person",
        fit: "needs_role",
      },
    ];
    show();
    await press("Start");
    await type("Ada Lovelace");
    expect(host.textContent).not.toContain("Nothing has this name yet");
    expect(host.textContent).toContain(
      "“Ada Lovelace” is already here as a person. Make them a lead and start?"
    );
    await act(async () => rows()[0]!.click());
    await send();
    expect(h.recordCreates).toEqual([]);
    expect(h.attached).toEqual([
      { entityId: "p1", profileSlug: "lead", workspaceId: "space-1" },
    ]);
    expect(h.runs).toEqual([expect.objectContaining({ subjectId: "p1" })]);
  });

  it("the same name with other accents: asked, with both ways on", async () => {
    h.records = [];
    h.named = [
      {
        id: "p1",
        title: "Hélène",
        kind: "person",
        fit: "needs_role",
        near: true,
      },
    ];
    show();
    await press("Start");
    await type("Helene");
    expect(host.textContent).not.toContain("Nothing has this name yet");
    expect(rows().map((r) => r.textContent)).toEqual([
      "Use “Hélène”Person",
      "Create “Helene” anywayNew lead",
    ]);
    expect(host.textContent).toContain(
      "“Hélène” is already here as a person. Is it them? Start also makes them a lead."
    );
    expect(button("Start")!.disabled).toBe(true);
    await choose("Use “Hélène”");
    await send();
    expect(h.recordCreates).toEqual([]);
    expect(h.attached).toEqual([
      { entityId: "p1", profileSlug: "lead", workspaceId: "space-1" },
    ]);
  });

  it("lists three matches at most, and says how many more there are", async () => {
    h.records = ["Ada B", "Ada C", "Ada D", "Ada E", "Ada F"].map(
      (title, i) => ({ id: `n${i}`, title })
    );
    show();
    await press("Start");
    expect(rows()).toHaveLength(3);
    await type("Ada");
    // Three, and the new one.
    expect(rows()).toHaveLength(4);
    expect(host.textContent).toContain("2 more");
  });

  it("giving the role waits for approval: nothing starts, and it is said", async () => {
    h.records = [];
    h.named = [{ id: "p1", title: "Ada", kind: "person", fit: "needs_role" }];
    h.attachAnswer = {
      status: "proposed",
      proposalId: "33333333-0000-4000-8000-000000000003",
    };
    show();
    await press("Start");
    await type("Ada");
    await act(async () => rows()[0]!.click());
    await send();
    expect(h.runs).toEqual([]);
    expect(host.textContent).toContain("waits for approval");
  });

  it("the create door says the new one looks like one already here: the person chooses", async () => {
    h.recordMade = {
      status: "created",
      entity: { id: "new-record" },
      duplicateCheck: {
        status: "possible",
        subject: "entity",
        candidates: [
          {
            ref: "record",
            id: "p9",
            kind: "person",
            title: "Katherine Johnson",
            why: "similar_claim",
          },
        ],
      },
    };
    show();
    await press("Start");
    await type("Katherine");
    await choose("Create “Katherine”");
    await send();
    expect(h.runs).toEqual([]);
    expect(host.textContent).toContain("looks like one that was already here");
    expect(button("Start")!.disabled).toBe(true);
    await choose("Katherine Johnson");
    await send();
    expect(h.recordCreates).toHaveLength(1);
    expect(h.runs).toEqual([expect.objectContaining({ subjectId: "p9" })]);
  });

  it("one a run here cannot use is said in words, never a choice; one kept elsewhere that it can is a choice", async () => {
    // In the space's own list, one of another space wears a role here.
    h.records = [
      { id: "far", title: "Far Known", workspaceId: "space-9" },
      { id: "near", title: "Near", workspaceId: "space-1" },
    ];
    h.named = [
      {
        id: "locked",
        title: "Far Away",
        kind: "person",
        fit: "other_space",
      },
    ];
    show();
    await press("Start");
    expect(rows().map((r) => r.textContent)).toHaveLength(2);
    await type("Far Away");
    expect(host.textContent).toContain(
      "Kept in another space, so a run here can’t use it: Far Away."
    );
    expect(rows().some((r) => r.textContent?.startsWith("Far Away"))).toBe(
      false
    );
  });

  it("what a search found is announced", async () => {
    show();
    await press("Start");
    await type("Ada");
    expect(host.querySelector('[role="status"]')!.textContent).toBe("1 result");
  });

  it("who has the name could not be asked: nothing is offered as new", async () => {
    h.records = [];
    h.namedFailed = true;
    show();
    await press("Start");
    await type("Katherine");
    expect(host.textContent).toContain("couldn’t be loaded");
    expect(rows()).toEqual([]);
  });

  it("a name that exists is chosen; typing again drops the choice", async () => {
    show();
    await press("Start");
    await type("ada");
    expect(host.textContent).toContain("Create another “ada”");
    await choose("Already here with this name");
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
    expect(host.textContent).toContain(
      "“Katherine” was created, but the job did not start."
    );
    expect(rows()[0]!.textContent).toContain("Just created");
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

describe("a playbook asks for what this form cannot give yet", () => {
  const HOUSE = {
    ...PLAYBOOK,
    id: "11111111-0000-4000-8000-000000000002",
    name: "Visit",
    params: [{ name: "house", type: "entity", required: true }],
  };
  const line =
    "Visit can’t start here yet: it asks for a record (House) that this form can’t choose.";
  it("is said in the open, beside the one that starts instead", () => {
    h.read = reads([HOUSE, PLAYBOOK]);
    show();
    const said = [...host.querySelectorAll("p")].find(
      (p) => p.textContent === line
    );
    expect(said).toBeTruthy();
    expect(said!.closest("details")).toBeNull();
    expect(button("Start")).toBeTruthy();
  });

  it("is said when nothing else can start either", () => {
    h.read = reads([HOUSE]);
    show();
    expect(host.textContent).toContain(line);
    expect(button(en["goal.next.startPlain"])).toBeTruthy();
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

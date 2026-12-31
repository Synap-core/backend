// @vitest-environment jsdom
/**
 * Moving a goal and taking it back, mounted for real over the real React
 * Query; only the pod's answers are written here.
 *
 * Rows rule out:
 *   - a move of something else than what was read (the fingerprint sent is the
 *     preview's), or a dead end when it changed meanwhile;
 *   - a filled button that can be pressed before the preview is read, or while
 *     something stands in the way;
 *   - an undo that cuts or leaves something without saying so first, or one
 *     that asks when it only puts things back;
 *   - a paused worker with no way to try again, or no word when that fails;
 *   - a request card that names what its reader may not see.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  answers: {} as Record<string, (input: any) => unknown>,
  calls: [] as Array<[string, any]>,
  toasts: [] as string[],
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addToast: (t: { title: string }) => h.toasts.push(t.title),
}));
vi.mock("../../../../lib/trpc", () => {
  const ask = async (path: string, input: unknown) => {
    h.calls.push([path, input]);
    const answer = h.answers[path];
    if (!answer) throw new Error(`no answer for ${path}`);
    return answer(input);
  };
  const door = (path: string): any =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (key === "useUtils")
          return () => {
            const client = useQueryClient();
            const utils = (p: string): any =>
              new Proxy(() => undefined, {
                get: (_u, k) =>
                  k === "fetch"
                    ? (input: unknown) =>
                        client.fetchQuery({
                          queryKey: [p, input],
                          queryFn: () => ask(p, input),
                          retry: false,
                        })
                    : utils(p ? `${p}.${String(k)}` : String(k)),
              });
            return utils("");
          };
        if (key === "useQuery")
          return (input: unknown, opts: object) =>
            useQuery({
              ...opts,
              retry: false,
              queryKey: [path, input],
              queryFn: () => ask(path, input),
            });
        if (key === "useMutation")
          return () =>
            useMutation({ mutationFn: (i: unknown) => ask(path, i) });
        return door(path ? `${path}.${String(key)}` : String(key));
      },
    });
  return { trpc: door("") };
});

import { GoalMoveSheet } from "./goal-move-sheet";
import {
  GoalMovedLines,
  UndoGoalMoveSheet,
  useUndoGoalMove,
} from "./goal-moved";
import { RequestedGoalMove } from "./requested-goal-move";

const FROM = { id: "p-from", name: "Synap" };
const TO = { id: "p-to", name: "Whiteboard" };
const preview = (over: object = {}) => ({
  goal: { id: "g", name: "Ship it" },
  from: FROM,
  to: TO,
  subGoals: [{ id: "c", name: "Its sketch" }],
  sessions: {
    total: 3,
    open: 1,
    notVisible: 1,
    others: 2,
    ownersWithoutAccess: 0,
  },
  subSessions: { total: 2, open: 0, notVisible: 0 },
  cut: {
    parentGoals: [{ id: "q", name: "Grow" }],
    spaces: { total: 2, named: [{ id: "s", name: "Brand" }] },
    mainGoal: true,
  },
  checksOnOldProject: [],
  workers: { total: 1, notVisible: 0 },
  pendingRequests: { total: 1, notVisible: 0 },
  recordsFiled: { total: 5, notVisible: 2 },
  homeSurfaces: 0,
  people: { lose: 2, gain: 0, loseNamed: ["Ada"] },
  leftEmpty: null,
  blockers: [],
  leftOut: ["blocks_on_pages"],
  fingerprint: "one",
  ...over,
});
const back = (over: object = {}) => ({
  to: FROM,
  goals: 1,
  sessions: 3,
  newWork: { goals: 0, sessions: 0 },
  staying: { total: 0, notVisible: 0, named: [] },
  cut: { parentGoals: [], spaces: { total: 0, named: [] }, mainGoal: false },
  people: { lose: 0, gain: 0, loseNamed: [] },
  leftEmpty: null,
  refusals: [],
  leftOut: ["blocks_on_pages"],
  pausedWorkers: 0,
  fingerprint: "undo-one",
  ...over,
});

const projects = (items: object[], hasMore = false) => ({
  items,
  pagination: { hasMore },
});

let root: Root;
let host: HTMLElement;
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
const text = () => document.body.textContent ?? "";
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === name
  )!;
const press = async (name: string) => {
  await act(async () => button(name).click());
  await settle();
};
const show = async (element: ReactElement) => {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        {element}
      </QueryClientProvider>
    )
  );
  await settle();
};
const called = (path: string) =>
  h.calls.filter(([p]) => p === path).map(([, input]) => input);

beforeEach(() => {
  h.answers = {
    "projects.list": () => projects([FROM, TO]),
    "tracks.movePreview": () => preview(),
  };
  h.calls.length = 0;
  h.toasts.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

describe("the sheet", () => {
  const moved = vi.fn();
  const closed = vi.fn();
  const sheet = async () => {
    moved.mockClear();
    closed.mockClear();
    await show(
      <GoalMoveSheet
        goal={{ id: "g", name: "Ship it", projectId: FROM.id }}
        open
        onClose={closed}
        onMoved={moved}
      />
    );
  };
  const names = () =>
    [...document.querySelectorAll('[role="radio"]')].map((r) =>
      r.textContent?.trim()
    );
  const choose = async (label: string) => {
    const row = [
      ...document.querySelectorAll<HTMLElement>('[role="radio"]'),
    ].find((r) => r.textContent?.includes(label))!;
    await act(async () => row.click());
    await settle();
  };

  it("offers the projects the person can edit, but the goal's own; no move before the preview", async () => {
    await sheet();
    expect(called("projects.list")[0]).toMatchObject({ editable: true });
    expect(names()).toEqual([TO.name]);
    // The one filled button comes with a choice.
    expect(button("Move goal")).toBeUndefined();
    expect(called("tracks.movePreview")).toEqual([]);
  });

  it("says what moves, stays and changes, then moves exactly that", async () => {
    h.answers["tracks.move"] = () => ({ status: "moved" });
    await sheet();
    await choose(TO.name);
    for (const line of [
      "3 jobs, with their rooms · 1 still open · 1 you cannot see",
      "2 smaller jobs started from them",
      "Smaller goal: “Its sketch”",
      "1 request waiting for a yes",
      "1 worker, stopped for a moment and started again there",
      "5 records its jobs made stay in Synap · 2 you cannot see",
      "It no longer serves “Grow”",
      "It no longer counts for Brand and 1 space you cannot see",
      "Synap has no main goal any more",
      "Ada and 1 person you cannot see will no longer see it",
    ])
      expect(text()).toContain(line);
    // What can hurt someone is read first of what changes.
    const changes = [...document.querySelectorAll("dt")].find(
      (d) => d.textContent === "Changes"
    )!;
    expect(changes.nextElementSibling!.textContent).toContain(
      "will no longer see it"
    );
    expect(text().toLowerCase()).not.toContain("session");
    await press("Move goal");
    expect(called("tracks.move")).toEqual([
      { id: "g", toProjectId: TO.id, fingerprint: "one" },
    ]);
    expect(moved).toHaveBeenCalledWith(TO);
  });

  it("says what it did not look at, and is read out when it lands", async () => {
    await sheet();
    await choose(TO.name);
    expect(text()).toContain("Not listed here");
    expect(text()).toContain("Blocks that read Synap, on this goal’s Home");
    const live = document.querySelector('[role="status"]')!;
    expect(live.textContent).toContain("3 jobs, with their rooms");
    expect(live.getAttribute("aria-busy")).toBe("false");
  });

  it("the search is the pod's: it finds a project past the ones listed", async () => {
    const newest = Array.from({ length: 50 }, (_, n) => ({
      id: `n${n}`,
      name: `Newer ${n}`,
    }));
    h.answers["projects.list"] = (input) =>
      input.search === "white"
        ? projects([TO])
        : input.search
          ? projects([])
          : projects(newest, true);
    await sheet();
    expect(names()).not.toContain(TO.name);
    expect(text()).toContain("The 50 newest are listed.");
    const type = async (value: string) => {
      const field = document.querySelector<HTMLInputElement>("input")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 330));
      });
      await settle();
    };
    await type("white");
    expect(names()).toEqual([TO.name]);
    await type("nowhere");
    expect(text()).toContain("No project you can edit matches “nowhere”.");
    expect(document.querySelector("input")).not.toBeNull();
  });

  it("it changed meanwhile: says so, shows what would move now, and moves that", async () => {
    let version = 1;
    h.answers["tracks.movePreview"] = () =>
      version === 1
        ? preview()
        : preview({
            fingerprint: "two",
            sessions: { ...preview().sessions, total: 4 },
          });
    h.answers["tracks.move"] = (input) => {
      if (input.fingerprint === "one") {
        version = 2;
        throw Object.assign(new Error("changed"), {
          data: { code: "CONFLICT" },
        });
      }
      return { status: "moved" };
    };
    await sheet();
    await choose(TO.name);
    await press("Move goal");
    expect(moved).not.toHaveBeenCalled();
    expect(text()).toContain("Something changed since you looked.");
    expect(text()).toContain("4 jobs, with their rooms");
    await press("Move goal");
    expect(called("tracks.move").at(-1)).toMatchObject({ fingerprint: "two" });
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it("something stands in the way: said first, and the button is off", async () => {
    h.answers["tracks.movePreview"] = () =>
      preview({ blockers: [{ kind: "seats_without_access", people: 2 }] });
    await sheet();
    await choose(TO.name);
    expect(text()).toContain(
      "2 people on this goal cannot see Whiteboard. Give them access first."
    );
    // Only that: the rest cannot happen yet.
    expect(
      [...document.querySelectorAll("dt")].map((d) => d.textContent)
    ).toEqual(["In the way"]);
    expect(button("Move goal").disabled).toBe(true);
  });

  it("a failed read is said, never an empty preview", async () => {
    h.answers["tracks.movePreview"] = () => {
      throw new Error('[{"code":"invalid_type"}]');
    };
    await sheet();
    await choose(TO.name);
    expect(text()).toContain("What would move couldn’t be read.");
    expect(button("Move goal").disabled).toBe(true);
  });
});

describe("after the move", () => {
  const undone = vi.fn();
  type State = Parameters<typeof GoalMovedLines>[0]["state"];
  function Page({
    paused = [] as Array<string | null>,
    just = true,
    state = { undo: "yes", undoUntil: null } as State,
  }) {
    const undo = useUndoGoalMove({ goalId: "g", onUndone: undone });
    return (
      <>
        <GoalMovedLines
          goalId="g"
          projectName={TO.name}
          justMoved={just}
          state={state}
          pausedWorkers={paused}
          undo={undo}
          onRetried={async () => {}}
        />
        <UndoGoalMoveSheet
          undo={undo}
          goalName="Ship it"
          projectName={TO.name}
        />
      </>
    );
  }
  beforeEach(() => {
    undone.mockClear();
    h.answers["tracks.undoMove"] = () => ({ status: "moved" });
  });

  it("one line; an undo that only puts things back runs at once", async () => {
    h.answers["tracks.undoMovePreview"] = () => back();
    await show(<Page />);
    expect(text()).toContain("Moved to Whiteboard.");
    await press("Undo");
    expect(called("tracks.undoMove")).toEqual([
      { id: "g", fingerprint: "undo-one" },
    ]);
    expect(undone).toHaveBeenCalledWith(FROM);
  });

  it("says until when, on a pod that cleans up; then why it is gone, never nothing", async () => {
    await show(
      <Page state={{ undo: "yes", undoUntil: "2027-03-05T10:00:00Z" }} />
    );
    expect(button("Undo")).toBeDefined();
    expect(text()).toMatch(/until .*2027/);
    await show(<Page state={{ undo: "gone", undoUntil: null }} />);
    expect(button("Undo")).toBeUndefined();
    expect(text()).toContain("It can no longer be undone");
  });

  it("one that cuts or leaves something says it first, and waits", async () => {
    h.answers["tracks.undoMovePreview"] = () =>
      back({
        staying: { total: 2, notVisible: 1, named: [] },
        cut: { ...back().cut, parentGoals: [{ id: "n", name: "Newer" }] },
      });
    await show(<Page />);
    await press("Undo");
    expect(called("tracks.undoMove")).toEqual([]);
    expect(text()).toContain(
      "2 jobs stay in Whiteboard, filed in another goal since · 1 you cannot see"
    );
    expect(text()).toContain("It no longer serves “Newer”");
    await press("Move back");
    expect(called("tracks.undoMove")).toHaveLength(1);
  });

  it("one that cannot be done says why, and its button is off", async () => {
    h.answers["tracks.undoMovePreview"] = () =>
      back({ refusals: ['The goal "Its sketch" was moved since.'] });
    await show(<Page />);
    await press("Undo");
    expect(text()).toContain('The goal "Its sketch" was moved since.');
    expect(button("Move back").disabled).toBe(true);
  });

  it("a paused worker stays on the page with Try again, and says why it is still paused", async () => {
    h.answers["tracks.rebuildWorkers"] = () => ({
      pausedWorkers: [{ name: "Weekly", why: "you may not change it" }],
    });
    await show(<Page just={false} paused={["Weekly", null]} />);
    expect(text()).not.toContain("Moved to");
    expect(text()).toContain(
      "“Weekly” and A worker you cannot see are paused since the goal moved."
    );
    await press("Try again");
    expect(text()).toContain("Still paused: you may not change it.");
    h.answers["tracks.rebuildWorkers"] = () => ({ pausedWorkers: [] });
    await press("Try again");
    expect(h.toasts).toContain("Running again.");
  });

  it("nothing to say: nothing drawn", async () => {
    await show(<Page just={false} />);
    expect(document.querySelector("[data-testid=goal-moved]")).toBeNull();
  });
});

describe("an agent's request", () => {
  const card = (pending = true) => (
    <RequestedGoalMove
      proposalId="r"
      says="Moves this goal to a project you cannot see. With 3 jobs."
      pending={pending}
    />
  );
  it("shows the mover's own preview, and says when it is no longer true", async () => {
    h.answers["tracks.requestedMove"] = () => ({
      preview: preview(),
      asAsked: false,
    });
    await show(card());
    expect(text()).toContain("3 jobs, with their rooms");
    expect(text()).toContain("a yes moves nothing");
  });
  it("a reader who may not do it reads the request's own line", async () => {
    await show(card());
    expect(text()).toContain("a project you cannot see");
    expect(text()).toContain("couldn’t be shown to you");
  });
  it("decided: its line, and no read", async () => {
    await show(card(false));
    expect(h.calls).toEqual([]);
  });
});

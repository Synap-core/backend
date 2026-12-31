// @vitest-environment jsdom
/**
 * Starting a goal from a template, mounted for real over the real React
 * Query; only the pod's answers are written here.
 *
 * Rows rule out:
 *   - a template list that hides "Start from scratch", or that shows what a
 *     template counts only after it is started;
 *   - a param form that does not carry the template's defaults, or that sends
 *     a number as text, or that lets a start through with a required answer
 *     missing;
 *   - a failed read shown as "no templates" (it says so, with Try again, and
 *     Start from scratch stays);
 *   - a start that is not the agents' door (`tracks.start` with `playbookId`
 *     and `params`), or a refusal swallowed;
 *   - a template that opens a sub-project started blind: where it goes is
 *     read (`tracks.homePreview`) and said first, a home already there is
 *     ONE choice sent as `home`, a taken name is a field (never the pod's
 *     "(home.name)"), a failed read holds the start with Try again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
} from "@tanstack/react-query";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  answers: {} as Record<string, (input: any) => unknown>,
  calls: [] as Array<[string, any]>,
  toasts: [] as string[],
  doors: [] as Array<string | undefined>,
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addToast: (t: {
    title: string;
    endContent?: { props?: { href?: string } };
  }) => {
    h.toasts.push(t.title);
    h.doors.push(t.endContent?.props?.href);
  },
}));
// The console's language: English unless a case sets it.
const loc = vi.hoisted(() => ({ value: "en" as "en" | "fr" }));
vi.mock("../../../lib/i18n/locale-provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../lib/i18n/locale-provider")>();
  const { createT } = await import("@synap-core/types/i18n");
  return {
    ...actual,
    useConsoleLocale: () => loc.value,
    useT: (catalogs: Parameters<typeof createT>[1]) =>
      createT(loc.value, catalogs),
  };
});
vi.mock("../../../lib/trpc", () => {
  const ask = async (path: string, input: unknown) => {
    h.calls.push([path, input]);
    const answer = h.answers[path];
    if (!answer) throw new Error(`no answer for ${path}`);
    return answer(input);
  };
  const door = (path: string): any =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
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

import { GoalStartSheet } from "./goal-start-sheet";

const GROW = {
  id: "t-grow",
  name: "Grow the newsletter",
  for: "Reach a number of subscribers in a window",
  counts: ["{n} new subscribers in {days} days"],
  params: [
    { name: "n", label: "Subscribers", type: "number", required: true },
    { name: "days", label: "Window in days", type: "number", default: 30 },
  ],
  opensHome: true,
  periodParams: [],
};
const PAID = {
  id: "t-paid",
  name: "Get paid on time",
  counts: [],
  params: [],
  opensHome: false,
  periodParams: [],
};
/** A template whose check counts over a period the person picks. */
const READ = {
  id: "t-read",
  name: "Read books",
  counts: ["{books} books this {per}"],
  params: [
    { name: "books", label: "Books", type: "number", required: true },
    {
      name: "per",
      label: "Counted per",
      type: "choice",
      options: ["month", "year"],
      default: "year",
    },
  ],
  opensHome: false,
  periodParams: ["per"],
};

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
const row = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((r) =>
    r.textContent?.includes(label)
  )!;
const choose = async (label: string) => {
  await act(async () => row(label).click());
  await settle();
};
const field = (label: string) => {
  const l = [...document.querySelectorAll("label")].find((x) =>
    x.textContent?.includes(label)
  )!;
  return ((l.htmlFor && document.getElementById(l.htmlFor)) ||
    l.parentElement!.querySelector("input")!) as HTMLInputElement;
};
const type = async (label: string, value: string) => {
  const input = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // The answers rest before where the goal goes is read again.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 320));
  });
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

const started = vi.fn();
const closed = vi.fn();
const sheet = async () => {
  started.mockClear();
  closed.mockClear();
  await show(
    <GoalStartSheet projectId="p1" open onClose={closed} onStarted={started} />
  );
};

/** Where GROW's goal goes: a new sub-project, nothing there yet. */
const READING = {
  opens: { name: "Newsletter", inside: { id: "p1", name: "Acme" } },
  existing: [] as Array<Record<string, unknown>>,
  isHome: false,
  spaces: [],
  unusableSpaces: [] as string[],
  takeBack: "",
};

beforeEach(() => {
  loc.value = "en";
  h.answers = {
    "tracks.readyTemplates": () => ({ templates: [GROW, PAID] }),
    "tracks.homePreview": () => READING,
    "tracks.start": () => ({
      status: "started",
      track: { id: "g1", projectId: "p-home" },
    }),
  };
  h.calls.length = 0;
  h.toasts.length = 0;
  h.doors.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

describe("the picker", () => {
  it("offers Start from scratch and the templates, by name, for this project", async () => {
    await sheet();
    expect(row("Start from scratch")).toBeTruthy();
    expect(row("Grow the newsletter")).toBeTruthy();
    expect(row("Get paid on time")).toBeTruthy();
    expect(called("tracks.readyTemplates")).toEqual([{ projectId: "p1" }]);
    // Nothing chosen: no filled button yet.
    expect(button("Start")).toBeUndefined();
  });

  it("shows what a template counts before anything is started", async () => {
    await sheet();
    await choose("Grow the newsletter");
    expect(text()).toContain("What it checks");
    expect(text()).toContain("Subscribers new subscribers in 30 days");
    expect(text()).toContain("It opens its own sub-project.");
    expect(called("tracks.start")).toEqual([]);
  });

  it("a failed read is an error with Try again, never 'no templates'", async () => {
    h.answers["tracks.readyTemplates"] = () => {
      throw new Error("boom");
    };
    await sheet();
    expect(text()).toContain("The templates couldn’t be loaded.");
    expect(button("Try again")).toBeTruthy();
    // The way that needs no template stays.
    expect(row("Start from scratch")).toBeTruthy();
    h.answers["tracks.readyTemplates"] = () => ({ templates: [PAID] });
    await press("Try again");
    expect(row("Get paid on time")).toBeTruthy();
    expect(text()).not.toContain("couldn’t be loaded");
  });
});

describe("the param form", () => {
  it("prefills the template's defaults and holds the start until a required answer is given", async () => {
    await sheet();
    await choose("Grow the newsletter");
    expect(field("Window in days").value).toBe("30");
    expect(field("Subscribers").value).toBe("");
    expect(text()).toContain("Answer Subscribers to start.");
    expect(button("Start").disabled).toBe(true);
    await type("Subscribers", "500");
    expect(button("Start").disabled).toBe(false);
    // The check's sentence reads with the answers written in.
    expect(text()).toContain("500 new subscribers in 30 days");
  });

  it("starts through the agents' door with the numbers as numbers, then reports where the goal is", async () => {
    await sheet();
    await choose("Grow the newsletter");
    await type("Subscribers", "500");
    await press("Start");
    expect(called("tracks.start")).toEqual([
      {
        projectId: "p1",
        playbookId: "t-grow",
        params: { n: 500, days: 30 },
      },
    ]);
    // A template that opens a sub-project files the goal THERE.
    expect(started).toHaveBeenCalledWith({ id: "g1", projectId: "p-home" });
    expect(closed).toHaveBeenCalled();
  });

  it("a refusal stays on the sheet, in words, and starts nothing", async () => {
    h.answers["tracks.start"] = () => {
      throw new Error("That did not work");
    };
    await sheet();
    await choose("Get paid on time");
    await press("Start");
    expect(document.querySelector('[role="alert"]')).toBeTruthy();
    expect(started).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });

  it("a goal sent for review says so, with a door to the request, and opens no page", async () => {
    h.answers["tracks.start"] = () => ({
      status: "proposed",
      proposalId: "prop-1",
    });
    await sheet();
    await choose("Get paid on time");
    await press("Start");
    expect(h.toasts).toEqual(["Sent for review."]);
    expect(h.doors).toEqual(["/proposal/prop-1"]);
    expect(started).not.toHaveBeenCalled();
  });

  it("the sheet's title is the act, and a param with no label reads in words", async () => {
    h.answers["tracks.readyTemplates"] = () => ({
      templates: [
        {
          ...PAID,
          params: [{ name: "target_count", type: "number", required: true }],
        },
      ],
    });
    await sheet();
    expect(text()).toContain("New goal");
    await choose("Get paid on time");
    expect(text()).toContain("Answer Target count to start.");
    expect(text()).not.toContain("target_count");
  });
});

describe("a check counted over a period", () => {
  it("offers the template's periods in the person's words, and sends the period itself", async () => {
    h.answers["tracks.readyTemplates"] = () => ({ templates: [READ] });
    await sheet();
    await choose("Read books");
    // The default, named as a period: "Year", never the token "year".
    expect(text()).toContain("Year");
    await type("Books", "12");
    await press("Start");
    expect(called("tracks.start")).toEqual([
      {
        projectId: "p1",
        playbookId: "t-read",
        params: { books: 12, per: "year" },
      },
    ]);
  });

  it("speaks French when the console does", async () => {
    loc.value = "fr";
    h.answers["tracks.readyTemplates"] = () => ({ templates: [READ] });
    await sheet();
    await choose("Read books");
    expect(text()).toContain("Année");
  });
});

describe("start from scratch", () => {
  it("needs a name, then starts with no template", async () => {
    await sheet();
    await choose("Start from scratch");
    expect(button("Start").disabled).toBe(true);
    await type("Goal name", "Grow the list");
    await press("Start");
    expect(called("tracks.start")).toEqual([
      { projectId: "p1", name: "Grow the list" },
    ]);
    expect(started).toHaveBeenCalledWith({ id: "g1", projectId: "p-home" });
  });
});

describe("where a goal goes, for a template that opens a sub-project", () => {
  const ready = async () => {
    await sheet();
    await choose("Grow the newsletter");
    await type("Subscribers", "500");
  };
  const radio = (label: string) =>
    [
      ...document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ].find((r) => r.closest("label")?.textContent?.includes(label))!;

  it("reads it with the answers and says what it opens before the start", async () => {
    await ready();
    expect(called("tracks.homePreview")).toContainEqual({
      projectId: "p1",
      playbookId: "t-grow",
      params: { n: 500, days: 30 },
    });
    expect(text()).toContain(
      "It opens the sub-project “Newsletter” inside Acme."
    );
    await press("Start");
    // Nothing to choose: no home is sent.
    expect(called("tracks.start")[0]).not.toHaveProperty("home");
  });

  it("a home already there is ONE choice: put it in (the start point), sent as home.projectId", async () => {
    h.answers["tracks.homePreview"] = () => ({
      ...READING,
      existing: [
        { id: "p-old", name: "Newsletter", why: "same_home", status: "active" },
      ],
    });
    await ready();
    expect(text()).toContain("Where it goes");
    expect(radio("Put it in “Newsletter”").checked).toBe(true);
    expect(radio("Open a new sub-project").checked).toBe(false);
    await press("Start");
    expect(called("tracks.start")[0]).toMatchObject({
      home: { projectId: "p-old" },
    });
  });

  it("a new one whose name is taken: the field says so and holds the start; another name is sent", async () => {
    h.answers["tracks.homePreview"] = () => ({
      ...READING,
      existing: [
        { id: "p-old", name: "Newsletter", why: "same_name", status: "active" },
      ],
    });
    await ready();
    await act(async () => radio("Open a new sub-project").click());
    await settle();
    expect(text()).toContain(
      "“Newsletter” is taken. Give the new sub-project another name."
    );
    expect(button("Start").disabled).toBe(true);
    await type("Name of the new sub-project", "Newsletter 2026");
    expect(button("Start").disabled).toBe(false);
    await press("Start");
    expect(called("tracks.start")[0]).toMatchObject({
      home: { open: true, name: "Newsletter 2026" },
    });
  });

  it("the pod's taken refusal opens the name field, in our words, never its '(home.name)'", async () => {
    h.answers["tracks.start"] = () => {
      throw Object.assign(
        new Error(
          '"Newsletter" has that name already. Give the new home its own (home.name).'
        ),
        { data: { code: "CONFLICT", reasonCode: "PROJECT_NAME_TAKEN" } }
      );
    };
    await ready();
    await press("Start");
    expect(text()).not.toContain("home.name");
    expect(text()).toContain(
      "“Newsletter” is taken. Give the new sub-project another name."
    );
    expect(field("Name of the new sub-project").value).toBe("Newsletter");
    expect(button("Start").disabled).toBe(true);
    expect(closed).not.toHaveBeenCalled();
  });

  it("a failed read says so with Try again and holds the start", async () => {
    h.answers["tracks.homePreview"] = () => {
      throw new Error("boom");
    };
    await ready();
    expect(text()).toContain("Where it goes couldn’t be read.");
    expect(button("Start").disabled).toBe(true);
    h.answers["tracks.homePreview"] = () => READING;
    await press("Try again");
    expect(button("Start").disabled).toBe(false);
  });

  it("spaces it cannot use are said in words; the start waits for 'Start without them'", async () => {
    h.answers["tracks.homePreview"] = () => ({
      ...READING,
      unusableSpaces: ['"Finance"', '"Legal"'],
    });
    await ready();
    expect(text()).toContain(
      'It needs spaces you cannot use: "Finance" and "Legal".'
    );
    expect(button("Start").disabled).toBe(true);
    const box = [
      ...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ].find((c) =>
      c.closest("label")?.textContent?.includes("Start without them")
    )!;
    await act(async () => box.click());
    await settle();
    await press("Start");
    expect(called("tracks.start")[0]).toMatchObject({
      home: { withoutSpaces: true },
    });
  });
});

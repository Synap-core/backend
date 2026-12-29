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
 *     and `params`), or a refusal swallowed.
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
}));

vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addToast: (t: { title: string }) => h.toasts.push(t.title),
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

beforeEach(() => {
  loc.value = "en";
  h.answers = {
    "tracks.readyTemplates": () => ({ templates: [GROW, PAID] }),
    "tracks.start": () => ({
      status: "started",
      track: { id: "g1", projectId: "p-home" },
    }),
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
    expect(text()).toContain("It counts");
    expect(text()).toContain("Subscribers new subscribers in 30 days");
    expect(text()).toContain("It opens a project of its own.");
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

  it("a goal sent for review says so and opens no page", async () => {
    h.answers["tracks.start"] = () => ({ status: "proposed" });
    await sheet();
    await choose("Get paid on time");
    await press("Start");
    expect(h.toasts).toEqual(["Sent for review."]);
    expect(started).not.toHaveBeenCalled();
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

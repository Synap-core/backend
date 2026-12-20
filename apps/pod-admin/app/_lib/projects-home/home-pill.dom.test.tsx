// @vitest-environment jsdom
/**
 * Home's pill in a real DOM, on its REAL hooks (`usePodSearch`,
 * `useIntentRoutes`, `useRowHighlight`, `useDictation`): what Enter takes.
 * The pure rules are `command-bar/routes-model.test.ts`; this file types,
 * presses keys and reads what was sent to the pod.
 *
 * Rows, each ruling out a wrong outcome (reviews of 14 Dec 2026):
 *  - Enter on a typed intent that matches a process runs nothing (rules out
 *    "two shared words start a run"); with a found row it opens that row;
 *  - Enter on a typo creates nothing, "Nothing found" is said and no row is
 *    highlighted (rules out "a typo starts a session");
 *  - ArrowDown then Enter, and Cmd+Enter, do write (rules out "nothing can
 *    be started from the keyboard any more");
 *  - a pointer resting where a route is drawn does not put it under Enter;
 *  - a failed list read is said and blocks nothing else; a list still in
 *    flight holds a route (rules out "a failed read is an empty list");
 *  - Enter while typing rests opens nothing of the previous words (rules out
 *    "Enter opens the old row");
 *  - two Enters in one frame file once;
 *  - a process that asks: its Run is the filled control, the send button is
 *    not, and Esc goes back to the list with the words kept;
 *  - the pod is asked about dictation as soon as the pill is drawn, once,
 *    so the microphone shows at rest (founder dogfood, 20 Dec 2026); Esc
 *    while listening drops the recording; cancel while the pod writes it
 *    down aborts the request.
 *
 * Stood in: tRPC (each read answers from a table, by its input; each
 * mutation is recorded and never settles), the router, the language, the
 * browser's recorder and `fetch`. Not covered: the look, and the ⌘K bar's
 * own modal (it runs the same hooks and rules).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { SEARCH_DESTINATION } from "../../../lib/console-nav";
import { setPodAddress } from "../../../lib/pod-address";
import { ConsoleRoleProvider } from "../../(admin)/components/side-nav-role";
import { en as barEn } from "../command-bar/copy";
import { en } from "./copy";

interface Read {
  data?: unknown;
  isError?: boolean;
  /** Still in flight: no answer yet. */
  pending?: boolean;
}
type ReadRule = Read | ((input: unknown) => Read);

const pod = vi.hoisted(() => ({
  reads: {} as Record<string, unknown>,
  sent: [] as Array<{ path: string; input: unknown }>,
  refetched: [] as string[],
  pushed: [] as string[],
}));

vi.mock("../../../lib/trpc", () => {
  const node = (path: string[]): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== "string") return undefined;
          const key = path.join(".");
          if (prop === "useQuery") {
            return (input: unknown, options?: { enabled?: boolean }) => {
              const rule = pod.reads[key] as ReadRule | undefined;
              const read: Read =
                options?.enabled === false
                  ? {}
                  : typeof rule === "function"
                    ? rule(input)
                    : (rule ?? {});
              return {
                data: read.data,
                isError: read.isError ?? false,
                isLoading: read.pending ?? false,
                isFetching: read.pending ?? false,
                error: null,
                refetch: () => void pod.refetched.push(key),
              };
            };
          }
          if (prop === "useMutation") {
            return () => ({
              mutate: (input: unknown) =>
                void pod.sent.push({ path: key, input }),
              isPending: false,
            });
          }
          return node([...path, prop]);
        },
      }
    );
  return { trpc: node([]) };
});
vi.mock("../../../lib/i18n/locale-provider", async () => {
  const { createT } = await import("@synap-core/types/i18n");
  return {
    useConsoleLocale: () => "en",
    useT: (catalogs: Parameters<typeof createT>[1]) => createT("en", catalogs),
  };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => void pod.pushed.push(href),
    replace() {},
    refresh() {},
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/home",
}));

import { HomePill } from "./home-pill";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
setPodAddress("https://pod.test");

// ─── The pod ────────────────────────────────────────────────────────────────

/** A process the words "prepare the prospect list" match strongly. */
function process(over: Record<string, unknown> = {}) {
  return {
    id: "pb-1",
    name: "Build a prospect list",
    reason: "You mentioned “prospect”, “list”",
    scope: "session",
    runsWithoutSubject: true,
    workspaceId: null,
    params: [],
    signals: [{ type: "intent", terms: ["prospect", "list"] }],
    ...over,
  };
}

/** The find door's answer: one entity per title, opened at `/open/<id>`. */
function found(...ids: string[]) {
  return {
    entities: {
      matches: ids.map((id) => ({
        id,
        kind: "entity",
        title: `Found ${id}`,
        open: `/open/entity/${id}`,
      })),
    },
  };
}

/** Every list read answered and empty; nothing found, no process. */
function quietPod(): Record<string, ReadRule> {
  return {
    "workspaces.adminListAll": { data: [] },
    "workspaces.listPodMembers": { data: [] },
    "system.listUsers": { data: { users: [] } },
    "machines.adminList": { data: [] },
    "trustedIssuers.list": { data: [] },
    "apiKeys.adminListAll": { data: [] },
    "proposals.list": { data: { items: [] } },
    "system.listAuditLogs": { data: { events: [] } },
    "knowledge.find": { data: {} },
    "playbooks.match": { data: { playbooks: [] } },
  };
}

const INTENT = "prepare the prospect list";
const matching =
  (over: Record<string, unknown> = {}): ReadRule =>
  (input) =>
    (input as { intentText: string }).intentText === INTENT
      ? { data: { playbooks: [process(over)] } }
      : { data: { playbooks: [] } };
const finds =
  (byWords: Record<string, string[]>): ReadRule =>
  (input) => ({
    data: found(...(byWords[(input as { query: string }).query] ?? [])),
  });

// ─── The page ───────────────────────────────────────────────────────────────

let host: HTMLDivElement;
let root: Root;
let fetched: Array<{ url: string; method: string; signal?: AbortSignal }>;

beforeEach(() => {
  pod.reads = quietPod();
  pod.sent = [];
  pod.refetched = [];
  pod.pushed = [];
  fetched = [];
  // The transcription door: configured; a recording sent is never answered
  // (the test decides), and gives up when its request is aborted.
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      fetched.push({
        url: String(url),
        method,
        signal: init?.signal ?? undefined,
      });
      if (method === "GET") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ available: true, model: "m" }),
        });
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError"))
        );
      });
    })
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function draw() {
  const client = new QueryClient();
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <ConsoleRoleProvider role="admin">
          <HomePill />
        </ConsoleRoleProvider>
      </QueryClientProvider>
    );
  });
}
const pill = () =>
  host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const page = () => host.textContent ?? "";
/** Typing rests: the find and the match are asked (250 ms), then answer. */
const rest = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 320));
  });
/** A read or the browser answers (a few turns of the loop). */
const answer = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
async function type(words: string, settle = true) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(pill(), words);
    pill().dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (settle) await rest();
}
function key(name: string, init: KeyboardEventInit = {}, on: Element = pill()) {
  return act(async () => {
    on.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: name,
        bubbles: true,
        cancelable: true,
        ...init,
      })
    );
  });
}
const options = () => [
  ...host.querySelectorAll<HTMLElement>('[role="option"]'),
];
const option = (text: string) =>
  options().find((o) => o.textContent?.includes(text)) ?? null;
const highlighted = () =>
  options()
    .filter((o) => o.getAttribute("aria-selected") === "true")
    .map((o) => o.textContent ?? "");
const SEND_LABELS: string[] = [
  en["pill.send.open"],
  en["pill.send.search"],
  en["pill.send.take"],
];
const send = () =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    SEND_LABELS.includes(b.getAttribute("aria-label") ?? "")
  )!;
const isDisabled = (b: HTMLButtonElement) =>
  b.disabled || b.getAttribute("data-disabled") === "true";
const RUN_ROW = "Run Build a prospect list";
const START_ROW = "Start work on:";
const KEEP_ROW = "Keep as a note:";

describe("Enter never writes by default", () => {
  it("a typed intent that matches a process runs nothing on Enter, nor on the send button", async () => {
    pod.reads["playbooks.match"] = matching();
    await draw();
    await type(INTENT);
    // The row that would run is drawn and reachable: it is just not Enter's.
    expect(option(RUN_ROW)).not.toBeNull();
    expect(option(START_ROW)).not.toBeNull();
    expect(highlighted()).toEqual([]);
    await key("Enter");
    await act(async () => send().click());
    expect(pod.sent).toEqual([]);
    expect(pod.pushed).toEqual([]);
    expect(isDisabled(send())).toBe(true);
  });

  it("with a found row, Enter opens it and still runs nothing", async () => {
    pod.reads["playbooks.match"] = matching();
    pod.reads["knowledge.find"] = finds({ [INTENT]: ["e1"] });
    await draw();
    await type(INTENT);
    expect(option(RUN_ROW)).not.toBeNull();
    expect(highlighted()).toHaveLength(1);
    expect(highlighted()[0]).toContain("Found e1");
    await key("Enter");
    expect(pod.pushed).toEqual(["/open/entity/e1"]);
    expect(pod.sent).toEqual([]);
  });

  it("a typo creates nothing: 'Nothing found' is said and no row is highlighted", async () => {
    await draw();
    await type("crmm");
    expect(page()).toContain("Nothing found for “crmm”.");
    expect(option(START_ROW)).not.toBeNull();
    expect(highlighted()).toEqual([]);
    await key("Enter");
    expect(pod.sent).toEqual([]);
    expect(pod.pushed).toEqual([]);
  });

  it("the groups are headed, found rows are capped at 4 once the routes follow, and the keys are said", async () => {
    pod.reads["knowledge.find"] = finds({
      crm: ["a", "b", "c", "d", "e", "f"],
    });
    await draw();
    await type("crm");
    const groups = [...host.querySelectorAll("[data-group]")].map((g) => [
      g.getAttribute("data-group"),
      g.querySelectorAll('[role="option"]').length,
    ]);
    expect(groups).toEqual([
      ["open", 4],
      ["start", 1],
      ["keep", 1],
    ]);
    expect(page()).toContain(barEn["group.open"]);
    expect(page()).toContain(barEn["group.startWork"]);
    expect(page()).toContain(barEn["group.keep"]);
    const hints = host.querySelector("[data-key-hints]")!.textContent ?? "";
    expect(hints).toContain(barEn["keys.open"]);
    expect(hints).toContain(barEn["keys.start"]);
    expect(hints).toContain(barEn["keys.clear"]);
  });
});

describe("a route is taken by an explicit act", () => {
  it("ArrowDown to a route, then Enter, starts it", async () => {
    await draw();
    await type("crmm");
    await key("ArrowDown");
    expect(highlighted()).toHaveLength(1);
    expect(highlighted()[0]).toContain(START_ROW);
    await key("Enter");
    expect(pod.sent).toEqual([
      { path: "focusSessions.create", input: { goal: "crmm" } },
    ]);
  });

  it("Cmd+Enter takes the first route: the process the words match", async () => {
    pod.reads["playbooks.match"] = matching();
    pod.reads["knowledge.find"] = finds({ [INTENT]: ["e1"] });
    await draw();
    await type(INTENT);
    await key("Enter", { metaKey: true });
    expect(pod.pushed).toEqual([]);
    expect(pod.sent).toHaveLength(1);
    expect(pod.sent[0]).toMatchObject({
      path: "playbooks.run",
      input: { playbookId: "pb-1" },
    });
  });

  it("Ctrl+Enter with nothing found starts work on the words", async () => {
    await draw();
    await type("crmm");
    await key("Enter", { ctrlKey: true });
    expect(pod.sent.map((s) => s.path)).toEqual(["focusSessions.create"]);
  });

  it("a click on a route takes it", async () => {
    await draw();
    await type("crmm");
    await act(async () => option(KEEP_ROW)!.click());
    expect(pod.sent.map((s) => s.path)).toEqual(["capture.execute"]);
  });

  it("a pointer over a route does not put it under Enter", async () => {
    await draw();
    await type("crmm");
    await act(async () => {
      // React reads `mouseenter` off `mouseover`.
      option(START_ROW)!.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true })
      );
    });
    expect(highlighted()).toEqual([]);
    await key("Enter");
    expect(pod.sent).toEqual([]);
  });

  it("two Enters in one frame file once", async () => {
    await draw();
    await type("crmm");
    await key("ArrowDown");
    await act(async () => {
      for (let i = 0; i < 2; i++) {
        pill().dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
        );
      }
    });
    expect(pod.sent).toHaveLength(1);
  });
});

describe("the reads behind the rows", () => {
  it("a failed list read is said, by its name, and blocks nothing else", async () => {
    pod.reads["workspaces.listPodMembers"] = { isError: true };
    pod.reads["knowledge.find"] = finds({ crm: ["e1"] });
    await draw();
    await type("crm");
    expect(page()).toContain(
      `Couldn’t search: ${SEARCH_DESTINATION.person.label}.`
    );
    // Never "nothing found": the list could not be read.
    expect(page()).not.toContain("Nothing found");
    // The rest of the list is there and Enter still opens what was found.
    expect(option("Found e1")).not.toBeNull();
    await key("Enter");
    expect(pod.pushed).toEqual(["/open/entity/e1"]);
    // Retry asks the failed list again.
    const retry = [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === en.retry
    )!;
    await act(async () => retry.click());
    expect(pod.refetched).toEqual(["workspaces.listPodMembers"]);
  });

  it("a failed list with nothing found says the failure, never 'Nothing found'", async () => {
    pod.reads["proposals.list"] = { isError: true };
    await draw();
    await type("crmm");
    expect(page()).toContain(
      `Couldn’t search: ${SEARCH_DESTINATION.proposal.label}.`
    );
    expect(page()).not.toContain("Nothing found");
  });

  it("a list still in flight holds a route: the rows can still change", async () => {
    pod.reads["workspaces.adminListAll"] = { pending: true };
    await draw();
    await type("crmm");
    await key("ArrowDown");
    await key("Enter");
    expect(pod.sent).toEqual([]);
    expect(page()).not.toContain("Nothing found");
    expect(page()).toContain(barEn["find.searching"]);
    // The list answers (a re-draw on the same words): the route the person
    // moved to is still the highlighted one, and Enter now starts it.
    pod.reads["workspaces.adminListAll"] = { data: [] };
    await type("crmm ");
    expect(highlighted()[0]).toContain(START_ROW);
    await key("Enter");
    expect(pod.sent.map((s) => s.path)).toEqual(["focusSessions.create"]);
  });

  it("Enter while typing rests opens nothing found for the previous words", async () => {
    pod.reads["knowledge.find"] = finds({ alpha: ["a1"], beta: ["b1"] });
    await draw();
    await type("alpha");
    expect(option("Found a1")).not.toBeNull();
    // New words, and Enter before the pod is asked about them.
    await type("beta", false);
    expect(option("Found a1")).toBeNull();
    await key("Enter");
    expect(pod.pushed).toEqual([]);
    expect(pod.sent).toEqual([]);
    await rest();
    await key("Enter");
    expect(pod.pushed).toEqual(["/open/entity/b1"]);
  });
});

describe("a process that asks for its inputs", () => {
  const asks = () =>
    matching({ params: [{ name: "topic", label: "Topic", required: true }] });
  const filled = () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => /\bbg-primary\b/.test(b.className) && !isDisabled(b)
    );

  it("Enter opens its form and runs nothing; Run is the one filled control and the send button steps back", async () => {
    pod.reads["playbooks.match"] = asks();
    await draw();
    await type(INTENT);
    // Opening the ask form is a door: it is Enter's default.
    expect(highlighted()[0]).toContain(RUN_ROW);
    await key("Enter");
    expect(pod.sent).toEqual([]);
    const form = host.querySelector("form")!;
    expect(form.textContent).toContain("Build a prospect list needs");
    expect(isDisabled(send())).toBe(true);
    expect(send().className).not.toMatch(/\bbg-primary\b/);
    const run = [...form.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === barEn["ask.run"]
    )!;
    expect(run.className).toMatch(/\bbg-primary\b/);
    // Not ready yet: nothing filled is enabled.
    expect(filled()).toEqual([]);
  });

  it("Esc in the form goes back to the list and keeps the words", async () => {
    pod.reads["playbooks.match"] = asks();
    await draw();
    await type(INTENT);
    await key("Enter");
    const field = host.querySelector<HTMLInputElement>("form input")!;
    await key("Escape", {}, field);
    expect(host.querySelector("form")).toBeNull();
    expect(pill().value).toBe(INTENT);
    expect(option(RUN_ROW)).not.toBeNull();
    expect(pod.sent).toEqual([]);
  });
});

describe("dictation", () => {
  class Recorder {
    static last: Recorder | null = null;
    state = "inactive";
    mimeType = "audio/webm";
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor() {
      Recorder.last = this;
    }
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["sound"]) });
      this.onstop?.();
    }
  }
  let tracksStopped = 0;

  beforeEach(() => {
    tracksStopped = 0;
    Recorder.last = null;
    vi.stubGlobal("MediaRecorder", Recorder);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => ({
          getTracks: () => [{ stop: () => void (tracksStopped += 1) }],
        }),
      },
    });
  });
  afterEach(() => {
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  });

  const control = (which: "start" | "stop") =>
    host.querySelector<HTMLButtonElement>(`[data-voice-control="${which}"]`);
  const asked = (method: string) =>
    fetched.filter(
      (f) => f.method === method && f.url.endsWith("/api/media/transcribe")
    );
  async function listen() {
    await draw();
    await act(async () => pill().focus());
    await answer();
    await act(async () => control("start")!.click());
    await answer();
  }

  it("the pod is asked whether it can write a recording down as soon as the pill is drawn: the microphone shows at rest", async () => {
    await draw();
    await answer();
    expect(asked("GET")).toHaveLength(1);
    expect(control("start")).not.toBeNull();
    // The focus asks nothing more: the answer is kept.
    await act(async () => pill().focus());
    await answer();
    expect(asked("GET")).toHaveLength(1);
  });

  it("Esc while listening drops the recording: nothing is sent to be written down", async () => {
    await listen();
    expect(host.querySelector('[data-voice-mark="listening"]')).not.toBeNull();
    await key("Escape");
    expect(host.querySelector("[data-voice-mark]")).toBeNull();
    expect(tracksStopped).toBe(1);
    expect(asked("POST")).toEqual([]);
  });

  it("cancel while the pod writes the recording down aborts that request", async () => {
    await listen();
    await act(async () => control("stop")!.click());
    await answer();
    expect(host.querySelector('[data-voice-mark="writing"]')).not.toBeNull();
    const [post] = asked("POST");
    expect(post).toBeDefined();
    expect(post!.signal?.aborted).toBe(false);
    await key("Escape");
    expect(post!.signal?.aborted).toBe(true);
    expect(host.querySelector("[data-voice-mark]")).toBeNull();
    // Nothing was written into the pill.
    expect(pill().value).toBe("");
  });
});

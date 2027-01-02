// @vitest-environment jsdom
/**
 * The command bar drawn by a renderer cell (frame contract 22), in a real
 * DOM: the warm overlay frame and its fallback.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the cell's frame is mounted, hidden, before any ⌘K (rules out "⌘K waits
 *    for a boot"): its iframe is in the page, aria-hidden, the overlay warm;
 *  - ⌘K on the window opens the cell once it is ready, never pod admin's bar
 *    beside it (rules out "two bars");
 *  - ⌘K before the cell is ready, or while the slot is still read, opens at
 *    once the field drawn where the cell will be, never pod admin's bar
 *    (finding 8f1259ee: rules out "a slow start opens the old search box");
 *    what is typed there goes to the cell once ready (its show `query`), or
 *    to pod admin's bar if the start fails or no cell is named (rules out
 *    "the words typed while it starts are lost");
 *  - a cell whose read fails, or that never says it is ready, is a failed
 *    boot: ⌘K opens pod admin's bar, never an empty overlay (rules out "a
 *    failed boot is an empty bar");
 *  - an error the cell reports once it is ready keeps it ready (finding
 *    4b6f25d9: rules out "one failed read inside the cell swaps to pod
 *    admin's bar for the rest of the session"); before it is ready, an error
 *    is a failed start;
 *  - a failed start is tried again when pod admin's bar closes: the frame is
 *    mounted again, warm, and the next ⌘K opens the cell once it is ready
 *    (rules out "a failed boot is final until the page reloads");
 *  - the frame's own dismiss and ⌘K close the bar; another window's do not;
 *  - words handed to the bar (Home's pill) open the CELL with them when it is
 *    ready (frame contract 38: its show message carries them as `query`),
 *    the starting field ON them when it is not, then the cell (rules out "the
 *    old bar opens for handed words" and "the bar opens empty and drops
 *    them");
 *  - the real frame's show message carries the handed words, a hide none;
 *  - a new page's pending read keeps the warm frame mounted, and ⌘K still
 *    opens the cell (rules out "the frame boots again on every first visit");
 *  - on a project page the cell is told, and its frame reads and writes in,
 *    the project AND its space (rules out "every action refused there");
 *  - Tab leaving the open frame goes back into it (rules out "focus reaches
 *    the page behind a modal");
 *  - a cell that declares `chat.send` asks the pod AI through the host's
 *    turn relay: its question is sent AS THE PERSON as a NEW conversation in
 *    the page's space (no channel), and the pod's first event, naming the
 *    room it made, reaches the frame (frame contract 53; rules out "the bar's
 *    host never answers a turn message"); a cell that does not declare it
 *    sends nothing.
 *
 * Stood in: tRPC (the cell's row), the host modules read, the theme and the
 * language. The frame host and its protocol are `module-frame`'s, tested
 * there.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useEffect, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  cell: { data: undefined as unknown, error: null as unknown },
  modules: { state: "loading" } as Record<string, unknown>,
  // `surfaces.context`: a project's context, and what was asked.
  projectContext: undefined as unknown,
  contextAsked: [] as unknown[],
  // The lens each frame host was built with.
  hostLenses: [] as unknown[],
  // What the host posted to the frame (`postToFrame`).
  posted: [] as unknown[],
  // What the turn relay sent the pod (`POST /api/chat/turns`).
  fetched: [] as Array<{ url: string; body: unknown }>,
}));

vi.mock("../../../lib/pod-address", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/pod-address")>()),
  podUrl: () => "https://pod.test",
}));
vi.mock("../../../lib/pod-fetch", () => ({
  podFetch: async (url: string, init?: RequestInit) => {
    h.fetched.push({
      url,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    const part = (data: Record<string, unknown>) =>
      `data: ${JSON.stringify({ type: "data-synap-turn", id: "e", data })}\n\n`;
    const room = "22222222-2222-4222-8222-222222222222";
    return new Response(
      part({ type: "start", seq: 0, turnId: "t1", channelId: room }) +
        part({ type: "complete", seq: 1, turnId: "t1", channelId: room }),
      { status: 200, headers: { "content-type": "text/event-stream" } }
    );
  },
}));

vi.mock("@synap-core/types/cell-bridge", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@synap-core/types/cell-bridge")>();
  return {
    ...real,
    postToFrame: (...args: Parameters<typeof real.postToFrame>) => {
      h.posted.push(args[1]);
      real.postToFrame(...args);
    },
  };
});

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
    surfaces: {
      context: {
        useQuery: (input: unknown, opts: { enabled?: boolean }) => {
          if (opts?.enabled) h.contextAsked.push(input);
          return {
            data: opts?.enabled ? h.projectContext : undefined,
            isError: false,
            error: null,
            refetch: () => {},
          };
        },
      },
    },
    widgetDefinitions: {
      get: {
        useQuery: () => ({
          data: h.cell.data,
          error: h.cell.error,
          isLoading: h.cell.data === undefined && !h.cell.error,
        }),
      },
    },
  },
}));
vi.mock("../object/content/use-host-modules", () => ({
  useHostModules: () => h.modules,
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));
vi.mock("../../../lib/i18n/locale-provider", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../lib/i18n/locale-provider")
  >()),
  useConsoleLocale: () => "en",
}));
vi.mock("../object/content/module-frame", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../object/content/module-frame")>();
  return {
    ...real,
    createModuleFrameHost: (
      options: Parameters<typeof real.createModuleFrameHost>[0]
    ) => {
      h.hostLenses.push(options.lens);
      return real.createModuleFrameHost(options);
    },
  };
});
vi.mock("../object/content/frame-link-door", () => ({
  useFrameLinkDoor: () => null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/open/entity/e-1",
  useRouter: () => ({ push() {}, replace() {} }),
}));
// The frame reads the pod's dictation door (a query, for the microphone it
// lends the cell); this file is about the frame's protocol, so the door
// answers "no microphone" without a query client.
vi.mock("./voice-door", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./voice-door")>()),
  useVoiceDoor: () => ({
    shown: false,
    setup: false,
    records: false,
    status: { state: "loading" as const },
    fetching: false,
    refetch() {},
  }),
}));
// Pod admin's own bar, as a probe: whether it is open, and on which words.
vi.mock("../../(admin)/components/search-modal", () => ({
  SearchModal: ({
    isOpen,
    initialQuery,
  }: {
    isOpen: boolean;
    initialQuery?: string;
  }) => (
    <span
      data-builtin={isOpen ? "open" : "closed"}
      data-query={initialQuery ?? ""}
    />
  ),
}));

import {
  FRAME_COMMAND_BAR_DISMISS_TYPE,
  FRAME_COMMAND_BAR_TYPE,
  type CommandBarContext,
  type CommandBarPage,
} from "@synap-core/types/cell-bridge";
import { routeAccess } from "../../../lib/route-policy";
import {
  CommandBarProvider,
  useCommandBar,
  type CommandBarControls,
} from "./command-bar";
import { ResolvedCommandBar } from "./resolved-command-bar";
import {
  COMMAND_BAR_BARE_OVERLAY_CLASS,
  COMMAND_BAR_BOX_CLASS,
  COMMAND_BAR_OVERLAY_CLASS,
  CommandBarFrame,
  closesCommandBar,
  type CommandBarFrameState,
} from "./command-bar-frame";
import { FRAME_START_TIMEOUT_MS } from "../object/content/module-frame";
import type { DesktopApp } from "../../../lib/desktop-app";
import { CommandBarHostProvider } from "./command-bar-host";
import type { CommandBarSlot } from "./command-bar-slot";
import { rememberedCommandBarParts } from "./command-bar-warmup";
import { hostItems, runHostItem } from "./host-items";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const KEY = "cell:synap-renderers:command-bar";
const MODULES = {
  react: "export default {}",
  reactDom: "export default {}",
  reactDomClient: "export function createRoot() {}",
  jsxRuntime: "export function jsx() {}",
  tokensCss: ":root { --synap-color: black; }",
};
const CONTEXT = { workspaceId: null, projectId: null, anchor: null };

let root: Root | null = null;
let host: HTMLDivElement | null = null;
function mount(node: ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  h.cell = { data: undefined, error: null };
  h.modules = { state: "loading" };
  h.projectContext = undefined;
  h.contextAsked = [];
  h.hostLenses = [];
  h.posted = [];
  h.fetched = [];
  // A bar that got ready leaves its parts for the next load.
  window.localStorage.clear();
  vi.useRealTimers();
});

/** Types into a React-controlled field as a person does (the input event). */
function typeInto(field: HTMLInputElement, text: string) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    setValue.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const pressCommandK = () =>
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", metaKey: true })
    );
  });
const q = (sel: string) => document.querySelector(sel);

/**
 * The provider with the resolved bar, its frame a probe that reports the
 * state the test sets (the real frame is driven below). `resolve` swaps the
 * slot the resolution answers and draws again; `controls` are the bar's
 * (Home's pill opens it through them).
 */
function withProbeFrame(
  first: CommandBarSlot,
  page: CommandBarContext = CONTEXT
) {
  const report: {
    set: ((s: CommandBarFrameState) => void) | null;
    mounts: number;
    context: CommandBarContext | null;
    pages: readonly CommandBarPage[] | undefined;
    controls: CommandBarControls | null;
    resolve: (slot: CommandBarSlot) => void;
  } = {
    set: null,
    mounts: 0,
    context: null,
    pages: undefined,
    controls: null,
    resolve: () => {},
  };
  function ProbeFrame(props: {
    open: boolean;
    query?: string;
    pages?: readonly CommandBarPage[];
    context: CommandBarContext;
    onState: (s: CommandBarFrameState) => void;
  }) {
    report.set = (s) => act(() => props.onState(s));
    report.context = props.context;
    report.pages = props.pages;
    useEffect(() => {
      report.mounts += 1;
    }, []);
    return (
      <span
        data-probe-frame={props.open ? "open" : "warm"}
        data-query={props.query ?? ""}
      />
    );
  }
  function Pill() {
    report.controls = useCommandBar();
    return null;
  }
  const tree = (slot: CommandBarSlot) => (
    <CommandBarProvider
      signedIn
      role="member"
      bar={(p) => (
        <ResolvedCommandBar
          {...p}
          usePageContextSeam={() => page}
          useSlot={() => slot}
          useItemsSeam={() => ({ items: [], run: () => undefined })}
          Frame={ProbeFrame as never}
        />
      )}
    >
      <Pill />
    </CommandBarProvider>
  );
  mount(tree(first));
  report.resolve = (slot) => act(() => root!.render(tree(slot)));
  return report;
}

describe("the resolved bar in the provider", () => {
  it("mounts the cell's frame warm before ⌘K, and ⌘K opens it once ready, alone", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "warm"
    );
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    frame.set!("ready");
    pressCommandK();
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "open"
    );
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    pressCommandK();
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "warm"
    );
  });

  it("⌘K before the cell is ready opens the field where the cell will be, never pod admin's bar; once ready, the cell opens on what was typed", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    pressCommandK();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "warm"
    );
    const starting = q("[data-command-bar-starting]") as HTMLElement;
    expect(starting).not.toBeNull();
    // Where the cell will draw: the same overlay and box, no jump.
    expect(starting.className).toBe(COMMAND_BAR_OVERLAY_CLASS);
    const box = starting.querySelector("[role=dialog]") as HTMLElement;
    expect(box.className).toBe(COMMAND_BAR_BOX_CLASS);
    // The host's tokens only: no colour of its own.
    expect(box.getAttribute("style")).not.toMatch(/#[0-9a-f]{3}|rgb|hsl/i);
    const field = starting.querySelector("input") as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    typeInto(field, "plan");
    expect(field.value).toBe("plan");
    frame.set!("ready");
    expect(q("[data-command-bar-starting]")).toBeNull();
    const cell = q("[data-probe-frame]")!;
    expect(cell.getAttribute("data-probe-frame")).toBe("open");
    expect(cell.getAttribute("data-query")).toBe("plan");
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    // Closed, the words go: the next ⌘K opens the cell empty.
    pressCommandK();
    pressCommandK();
    expect(q("[data-probe-frame]")?.getAttribute("data-query")).toBe("");
  });

  it("a start that fails while the field is open hands what was typed to pod admin's bar", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    pressCommandK();
    typeInto(q("[data-command-bar-starting] input") as HTMLInputElement, "crm");
    frame.set!("failed");
    expect(q("[data-command-bar-starting]")).toBeNull();
    const builtin = q("[data-builtin]")!;
    expect(builtin.getAttribute("data-builtin")).toBe("open");
    expect(builtin.getAttribute("data-query")).toBe("crm");
  });

  it("while the slot is still read, ⌘K opens the field too; no cell named hands the words to pod admin's bar", () => {
    const frame = withProbeFrame({ kind: "loading" });
    pressCommandK();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    typeInto(
      q("[data-command-bar-starting] input") as HTMLInputElement,
      "notes"
    );
    frame.resolve({ kind: "builtin" });
    expect(q("[data-command-bar-starting]")).toBeNull();
    const builtin = q("[data-builtin]")!;
    expect(builtin.getAttribute("data-builtin")).toBe("open");
    expect(builtin.getAttribute("data-query")).toBe("notes");
  });

  it("Escape closes the field", () => {
    withProbeFrame({ kind: "cell", cellKey: KEY });
    pressCommandK();
    expect(q("[data-command-bar-starting]")).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(q("[data-command-bar-starting]")).toBeNull();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
  });

  it("a failed boot falls back: the frame goes, ⌘K opens pod admin's bar", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    frame.set!("failed");
    expect(q("[data-probe-frame]")).toBeNull();
    pressCommandK();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("open");
  });

  it("a failed start is tried again when pod admin's bar closes, and the next ⌘K opens the cell", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    frame.set!("failed");
    expect(q("[data-probe-frame]")).toBeNull();
    pressCommandK();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("open");
    // Still failed while pod admin's bar is open: no boot behind it.
    expect(q("[data-probe-frame]")).toBeNull();
    pressCommandK();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "warm"
    );
    frame.set!("ready");
    pressCommandK();
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "open"
    );
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
  });

  it("a frame that reports failed while open hands over to pod admin's bar (the real frame does so only before it is ready)", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    frame.set!("ready");
    pressCommandK();
    frame.set!("failed");
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("open");
  });

  it("no bar cell: pod admin's bar, and no frame at all", () => {
    withProbeFrame({ kind: "builtin" });
    expect(q("[data-probe-frame]")).toBeNull();
    pressCommandK();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("open");
  });

  it("words handed over (Home's pill) open the CELL with them when it is ready, never pod admin's bar", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    frame.set!("ready");
    act(() => frame.controls!.open("crm"));
    const cell = q("[data-probe-frame]")!;
    expect(cell.getAttribute("data-probe-frame")).toBe("open");
    expect(cell.getAttribute("data-query")).toBe("crm");
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    // Closed, a bare ⌘K opens the cell again, empty.
    act(() => frame.controls!.close());
    pressCommandK();
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "open"
    );
    expect(q("[data-probe-frame]")?.getAttribute("data-query")).toBe("");
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
  });

  it("the cell is handed pod admin's pages the viewer may open, from the page's scope (frame contract 41)", () => {
    const space = "0b7e8c1a-1111-4a5b-9c3d-000000000001";
    const frame = withProbeFrame(
      { kind: "cell", cellKey: KEY },
      { workspaceId: space, projectId: null, anchor: null }
    );
    const pages = frame.pages ?? [];
    expect(pages.length).toBeGreaterThan(0);
    // The provider's role is a member's: no page the route policy keeps
    // for admins, and the space's own Home first, as a member opens it.
    for (const p of pages)
      expect(routeAccess(p.path.split("?")[0]!), p.path).not.toBe("admin");
    expect(pages[0]?.path).toBe(`/open/workspace/${space}`);
    expect(pages.map((p) => p.path)).toContain("/home");
  });

  it("words handed over before the cell is ready open the starting field ON them, then the cell", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    act(() => frame.controls!.open("crm"));
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    const field = q("[data-command-bar-starting] input") as HTMLInputElement;
    expect(field.value).toBe("crm");
    frame.set!("ready");
    const cell = q("[data-probe-frame]")!;
    expect(cell.getAttribute("data-probe-frame")).toBe("open");
    expect(cell.getAttribute("data-query")).toBe("crm");
  });

  it("a new page's pending read keeps the warm frame mounted, and ⌘K opens the cell", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    frame.set!("ready");
    expect(frame.mounts).toBe(1);
    // The first visit to another space: its bindings read is pending.
    frame.resolve({ kind: "loading" });
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "warm"
    );
    expect(frame.mounts).toBe(1);
    pressCommandK();
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "open"
    );
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("closed");
    expect(frame.mounts).toBe(1);
    // An ANSWER replaces it: that space draws pod admin's bar.
    pressCommandK();
    frame.resolve({ kind: "builtin" });
    expect(q("[data-probe-frame]")).toBeNull();
  });

  it("on a project page the cell is told the project AND its space; a space page is its own", () => {
    const P = "33333333-3333-4333-8333-333333333333";
    const S = "22222222-2222-4222-8222-222222222222";
    h.projectContext = { workspaceId: S, workspaceIds: [S] };
    const frame = withProbeFrame(
      { kind: "cell", cellKey: KEY },
      { workspaceId: null, projectId: P, anchor: null }
    );
    expect(h.contextAsked).toContainEqual(
      expect.objectContaining({ kind: "project", id: P })
    );
    expect(frame.context).toEqual({
      workspaceId: S,
      projectId: P,
      anchor: null,
    });
  });

  it("a pod-wide page (the pod's Home) has no space, and asks for none", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    expect(h.contextAsked).toEqual([]);
    expect(frame.context).toEqual(CONTEXT);
  });
});

describe("the real overlay frame", () => {
  const states: CommandBarFrameState[] = [];
  const draw = (
    open: boolean,
    onClose = () => undefined,
    context: CommandBarContext = CONTEXT,
    query?: string
  ) => (
    <CommandBarFrame
      cellKey={KEY}
      open={open}
      query={query}
      context={context}
      onClose={onClose}
      onState={(s) => states.push(s)}
    />
  );

  it("is mounted hidden and warm, then shown as a dialog", () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    mount(draw(false));
    const overlay = q("[data-command-bar-frame]")!;
    expect(overlay.getAttribute("data-command-bar-frame")).toBe("warm");
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
    expect(q("iframe")).not.toBeNull();
    expect(q("[role=dialog]")).toBeNull();
    act(() => root!.render(draw(true)));
    expect(overlay.getAttribute("data-command-bar-frame")).toBe("open");
    expect(q("[role=dialog]")).not.toBeNull();
  });

  it("open, the dialog only places the cell: no card of its own around the palette's", () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    mount(draw(true));
    const dialog = q("[role=dialog]")!;
    // The cell draws the field, the list and its card; a second surface here
    // is the box the founder saw around the palette (11 Dec 2026).
    expect(dialog.className).not.toMatch(/\bbg-|\bshadow|\brounded/);
  });

  it("its frame reads and writes in the page's project and space (never projectId null)", () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    mount(
      draw(false, undefined, {
        workspaceId: "w-1",
        projectId: "p-1",
        anchor: null,
      })
    );
    expect(h.hostLenses.at(-1)).toEqual({
      workspaceId: "w-1",
      projectId: "p-1",
    });
  });

  it("open, Tab leaving the frame goes back into it, never to the page behind", () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    mount(draw(false));
    // Warm (hidden): no guard takes a Tab stop on the page.
    expect(q("[data-focus-guard]")).toBeNull();
    act(() => root!.render(draw(true)));
    const iframe = q("iframe") as HTMLIFrameElement;
    for (const edge of ["start", "end"]) {
      const guard = q(`[data-focus-guard="${edge}"]`) as HTMLElement;
      expect(guard.tabIndex).toBe(0);
      act(() => guard.focus());
      expect(document.activeElement).toBe(iframe);
    }
  });

  it("its show tells the cell the words the opening was handed; its hide tells none", () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    mount(draw(false, undefined, CONTEXT, "crm"));
    // The cell says it is mounted: the host now tells it shown or hidden.
    const win = (q("iframe") as HTMLIFrameElement).contentWindow!;
    const mounted = new MessageEvent("message", {
      data: { type: "synap:mounted" },
      origin: "null",
    });
    Object.defineProperty(mounted, "source", { value: win });
    act(() => {
      window.dispatchEvent(mounted);
    });
    const shows = () =>
      h.posted.filter(
        (m) => (m as { type?: unknown }).type === FRAME_COMMAND_BAR_TYPE
      );
    expect(shows().at(-1)).toEqual({
      type: FRAME_COMMAND_BAR_TYPE,
      open: false,
      context: CONTEXT,
    });
    act(() => root!.render(draw(true, undefined, CONTEXT, "crm")));
    expect(shows().at(-1)).toEqual({
      type: FRAME_COMMAND_BAR_TYPE,
      open: true,
      context: CONTEXT,
      query: "crm",
      dictation: "unavailable",
    });
    act(() => root!.render(draw(false, undefined, CONTEXT, "crm")));
    expect(shows().at(-1)).not.toHaveProperty("query");
  });

  it("tells the cell the host's pages on a show, never on a hide (frame contract 41)", () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    const pages = [
      { id: "page:members", title: "Members", path: "/members" },
      { id: "page:home", title: "Home", path: "/home", keywords: ["start"] },
    ];
    const drawPages = (open: boolean) => (
      <CommandBarFrame
        cellKey={KEY}
        open={open}
        pages={pages}
        context={CONTEXT}
        onClose={() => undefined}
        onState={() => undefined}
      />
    );
    mount(drawPages(false));
    const win = (q("iframe") as HTMLIFrameElement).contentWindow!;
    const mounted = new MessageEvent("message", {
      data: { type: "synap:mounted" },
      origin: "null",
    });
    Object.defineProperty(mounted, "source", { value: win });
    act(() => {
      window.dispatchEvent(mounted);
    });
    const shows = () =>
      h.posted.filter(
        (m) => (m as { type?: unknown }).type === FRAME_COMMAND_BAR_TYPE
      );
    expect(shows().at(-1)).not.toHaveProperty("pages");
    act(() => root!.render(drawPages(true)));
    expect(shows().at(-1)).toEqual({
      type: FRAME_COMMAND_BAR_TYPE,
      open: true,
      context: CONTEXT,
      pages,
      dictation: "unavailable",
    });
    act(() => root!.render(drawPages(false)));
    expect(shows().at(-1)).not.toHaveProperty("pages");
  });

  it("an error the cell reports once ready stays inside it; before it is ready, it is a failed start", () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    const fromFrame = (data: unknown) => {
      const win = (q("iframe") as HTMLIFrameElement).contentWindow!;
      const event = new MessageEvent("message", { data, origin: "null" });
      Object.defineProperty(event, "source", { value: win });
      act(() => {
        window.dispatchEvent(event);
      });
    };
    const error = { type: "synap:error", message: "search.records failed" };

    states.length = 0;
    mount(draw(true));
    expect(rememberedCommandBarParts()).toBeNull();
    fromFrame({ type: "synap:mounted" });
    expect(states.at(-1)).toBe("ready");
    // Its parts are left for the next page load (`command-bar-warmup.tsx`).
    expect(rememberedCommandBarParts()).toEqual({
      cellKey: KEY,
      kitLayers: [],
    });
    fromFrame(error);
    expect(states.at(-1)).toBe("ready");
    expect(q("iframe")).not.toBeNull();
    act(() => root?.unmount());
    host?.remove();

    states.length = 0;
    mount(draw(false));
    fromFrame(error);
    expect(states.at(-1)).toBe("failed");
  });

  it("a cell whose read fails is a failed boot, with no frame", () => {
    states.length = 0;
    h.cell = { data: undefined, error: new Error("not found") };
    mount(draw(false));
    expect(states.at(-1)).toBe("failed");
    expect(q("iframe")).toBeNull();
  });

  it("a cell that never says it is ready failed, in time", () => {
    vi.useFakeTimers();
    states.length = 0;
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    mount(draw(false));
    expect(states.at(-1)).toBe("starting");
    act(() => {
      vi.advanceTimersByTime(FRAME_START_TIMEOUT_MS + 10);
    });
    expect(states.at(-1)).toBe("failed");
  });
});

describe("the bar runs pod admin's items (frame contract 59)", () => {
  it("tells the cell the items on a show, runs a pick of one of them (the theme switches), and drops an id it did not send", () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    const built = hostItems({
      theme: "light",
      pinned: [],
      external: [],
      words: {
        theme: { light: "Light", dark: "Dark", system: "Device" },
        themeGroup: "Appearance",
        themeKeywords: ["theme"],
        apps: "Your apps",
        pinned: "Pinned",
        cells: "Cells",
        asDesktop: "Open as a desktop",
      },
    });
    const doors = {
      setTheme: vi.fn(),
      push: vi.fn(),
      openExternal: vi.fn(),
    };
    const picked = vi.fn((id: string) => runHostItem(built.targets, id, doors));
    const drawItems = (open: boolean) => (
      <CommandBarFrame
        cellKey={KEY}
        open={open}
        items={built.items}
        onItem={picked}
        context={CONTEXT}
        onClose={() => undefined}
        onState={() => undefined}
      />
    );
    const fromFrame = (data: unknown) => {
      const win = (q("iframe") as HTMLIFrameElement).contentWindow!;
      const event = new MessageEvent("message", { data, origin: "null" });
      Object.defineProperty(event, "source", { value: win });
      act(() => {
        window.dispatchEvent(event);
      });
    };
    mount(drawItems(false));
    fromFrame({ type: "synap:mounted" });
    // Not shown yet: nothing was offered, so nothing runs.
    fromFrame({ type: "synap:command-bar:item", id: "theme:dark" });
    expect(picked).not.toHaveBeenCalled();
    act(() => root!.render(drawItems(true)));
    expect(h.posted.at(-1)).toMatchObject({
      type: FRAME_COMMAND_BAR_TYPE,
      open: true,
      items: built.items,
    });
    fromFrame({ type: "synap:command-bar:item", id: "page:anything" });
    expect(picked).not.toHaveBeenCalled();
    fromFrame({ type: "synap:command-bar:item", id: "theme:dark" });
    expect(doors.setTheme).toHaveBeenCalledWith("dark");
    expect(doors.push).not.toHaveBeenCalled();
    expect(doors.openExternal).not.toHaveBeenCalled();
  });
});

describe("the bar alone in the desktop app's window (`/desktop/palette`)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const drive = () => {
    h.cell = {
      data: {
        rendererType: "frame",
        rendererSource: "export default function Bar() { return null; }",
      },
      error: null,
    };
    h.modules = {
      state: "ready",
      setSha256: "a",
      modules: MODULES,
      kitExports: [],
    };
    const size = vi.fn();
    const onClose = vi.fn();
    const app = { size } as unknown as DesktopApp;
    mount(
      <CommandBarHostProvider value={{ app, items: [], away: false }}>
        <CommandBarFrame
          cellKey={KEY}
          open
          context={CONTEXT}
          onClose={onClose}
          onState={() => undefined}
        />
      </CommandBarHostProvider>
    );
    const say = (data: unknown) => {
      const win = (q("iframe") as HTMLIFrameElement).contentWindow!;
      const event = new MessageEvent("message", { data, origin: "null" });
      Object.defineProperty(event, "source", { value: win });
      act(() => {
        window.dispatchEvent(event);
      });
    };
    say({ type: "synap:mounted" });
    return { size, onClose, say };
  };

  it("has no scrim and no top offset", () => {
    drive();
    const classes = q("[data-command-bar-frame]")!.className;
    expect(classes).toBe(COMMAND_BAR_BARE_OVERLAY_CLASS);
    expect(classes).not.toMatch(/bg-|backdrop|pt-/);
  });

  it("the window follows the height the cell asks, and never shrinks with itself", () => {
    vi.stubGlobal("screen", { availHeight: 1000 });
    const { size, say } = drive();
    say({ type: "synap:resize", height: 560 });
    expect(size).toHaveBeenLastCalledWith(560);
    // The app made the window that high, and the cell asks again.
    vi.stubGlobal("innerHeight", 560);
    say({ type: "synap:resize", height: 561 });
    expect(size).toHaveBeenLastCalledWith(561);
  });

  it("closes on a pick, and stays under the question another site asks first", () => {
    const { onClose, say } = drive();
    const go = (href: string) =>
      say({ type: "synap:navigate", href, newTab: false });
    go("https://another.test/page");
    expect(onClose).not.toHaveBeenCalled();
    go(`${window.location.origin}/open/entity/e1`);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("the bar asks the pod AI (frame contract 53)", () => {
  const ROOM = "22222222-2222-4222-8222-222222222222";
  const cellRow = (writes: unknown[]) => ({
    rendererType: "frame",
    rendererSource: "export default function Bar() { return null; }",
    trustLevel: "installed",
    writes,
  });
  const ready = () => ({
    state: "ready",
    setSha256: "a",
    modules: MODULES,
    kitExports: [],
  });
  const fromFrame = (data: unknown) => {
    const win = (q("iframe") as HTMLIFrameElement).contentWindow!;
    const event = new MessageEvent("message", { data, origin: "null" });
    Object.defineProperty(event, "source", { value: win });
    act(() => {
      window.dispatchEvent(event);
    });
  };
  const ask = {
    type: "synap:turn:send",
    v: 1,
    clientRequestId: "k1",
    text: "What is due this week?",
    newConversation: true,
  };
  const drawIn = (context: CommandBarContext) => (
    <CommandBarFrame
      cellKey={KEY}
      open
      context={context}
      onClose={() => undefined}
      onState={() => undefined}
    />
  );

  it("sends the question as a NEW conversation in the page's space, and the pod's first event names the room it made", async () => {
    h.cell = { data: cellRow([{ op: "chat.send" }]), error: null };
    h.modules = ready();
    mount(drawIn({ workspaceId: "w-1", projectId: null, anchor: null }));
    fromFrame({ type: "synap:mounted" });
    fromFrame(ask);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(h.fetched).toEqual([
      {
        url: "https://pod.test/api/chat/turns",
        body: {
          newConversation: true,
          workspaceId: "w-1",
          content: "What is due this week?",
          clientRequestId: "k1",
        },
      },
    ]);
    const turn = h.posted.filter((m) =>
      String((m as { type?: unknown }).type).startsWith("synap:turn:")
    ) as Array<{ type: string; event?: Record<string, unknown> }>;
    expect(turn[0]?.type).toBe("synap:turn:event");
    expect(turn[0]?.event).toMatchObject({ type: "start", channelId: ROOM });
    expect(turn.at(-1)?.type).toBe("synap:turn:done");
  });

  it("on a pod-wide page the question carries no space", async () => {
    h.cell = { data: cellRow([{ op: "chat.send" }]), error: null };
    h.modules = ready();
    mount(drawIn(CONTEXT));
    fromFrame({ type: "synap:mounted" });
    fromFrame(ask);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(h.fetched.map((f) => f.body)).toEqual([
      {
        newConversation: true,
        content: "What is due this week?",
        clientRequestId: "k1",
      },
    ]);
  });

  it("a cell that does not declare chat.send sends nothing", async () => {
    h.cell = { data: cellRow([{ op: "run_command" }]), error: null };
    h.modules = ready();
    mount(drawIn({ workspaceId: "w-1", projectId: null, anchor: null }));
    fromFrame({ type: "synap:mounted" });
    fromFrame(ask);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(h.fetched).toEqual([]);
    expect(
      h.posted.some((m) =>
        String((m as { type?: unknown }).type).startsWith("synap:turn:")
      )
    ).toBe(false);
  });
});

describe("what closes the bar from inside its frame", () => {
  const frame = {} as Window;
  const from = (data: unknown, source: unknown = frame, origin = "null") => ({
    data,
    source,
    origin,
  });

  it("its dismiss, its ⌘K, and an object it opens", () => {
    expect(
      closesCommandBar(from({ type: FRAME_COMMAND_BAR_DISMISS_TYPE }), frame)
    ).toBe(true);
    expect(
      closesCommandBar(
        from({ type: "synap:hotkey", key: "k", mod: true }),
        frame
      )
    ).toBe(true);
    expect(
      closesCommandBar(
        from({ type: "synap:navigate", target: { kind: "entity" } }),
        frame
      )
    ).toBe(true);
    expect(closesCommandBar(from({ type: "synap:resize" }), frame)).toBe(false);
  });

  it("never another window's, nor another origin's", () => {
    const dismiss = { type: FRAME_COMMAND_BAR_DISMISS_TYPE };
    expect(closesCommandBar(from(dismiss, {}), frame)).toBe(false);
    expect(
      closesCommandBar(from(dismiss, frame, "https://evil.test"), frame)
    ).toBe(false);
    expect(closesCommandBar(from(dismiss), null)).toBe(false);
  });
});

describe("the overlay is the prototype's (review 86f14e8d, K13)", () => {
  it("scrims with the page's own background token and a blur, never a literal black, 9vh from the top", () => {
    const classes = COMMAND_BAR_OVERLAY_CLASS.split(" ");
    expect(classes).toContain(
      "bg-[color:color-mix(in_srgb,var(--synap-background)_55%,transparent)]"
    );
    expect(classes).toContain("backdrop-blur-[2px]");
    expect(classes).toContain("pt-[9vh]");
    expect(COMMAND_BAR_OVERLAY_CLASS).not.toContain("bg-black");
  });

  it("is 640px wide, narrower only on a small window", () => {
    expect(COMMAND_BAR_BOX_CLASS.split(" ")).toContain("w-[min(640px,92vw)]");
  });
});

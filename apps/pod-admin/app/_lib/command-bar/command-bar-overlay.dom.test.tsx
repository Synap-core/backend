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
 *  - ⌘K before the cell is ready opens pod admin's bar;
 *  - a cell whose read fails, or that never says it is ready, is a failed
 *    boot: ⌘K opens pod admin's bar, never an empty overlay (rules out "a
 *    failed boot is an empty bar");
 *  - the frame's own dismiss and ⌘K close the bar; another window's do not.
 *
 * Stood in: tRPC (the cell's row), the host modules read, the theme and the
 * language. The frame host and its protocol are `module-frame`'s, tested
 * there.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  cell: { data: undefined as unknown, error: null as unknown },
  modules: { state: "loading" } as Record<string, unknown>,
}));

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ client: {} }),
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
vi.mock("../../../lib/i18n/locale-provider", () => ({
  useConsoleLocale: () => "en",
}));
vi.mock("../object/content/frame-link-door", () => ({
  useFrameLinkDoor: () => null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/open/entity/e-1",
  useRouter: () => ({ push() {}, replace() {} }),
}));
// Pod admin's own bar, as a probe: whether it is open.
vi.mock("../../(admin)/components/search-modal", () => ({
  SearchModal: ({ isOpen }: { isOpen: boolean }) => (
    <span data-builtin={isOpen ? "open" : "closed"} />
  ),
}));

import { FRAME_COMMAND_BAR_DISMISS_TYPE } from "@synap-core/types/cell-bridge";
import { CommandBarProvider } from "./command-bar";
import { ResolvedCommandBar } from "./resolved-command-bar";
import {
  CommandBarFrame,
  closesCommandBar,
  type CommandBarFrameState,
} from "./command-bar-frame";
import { FRAME_START_TIMEOUT_MS } from "../object/content/module-frame";
import type { CommandBarSlot } from "./command-bar-slot";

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
  vi.useRealTimers();
});

const pressCommandK = () =>
  act(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", metaKey: true })
    );
  });
const q = (sel: string) => document.querySelector(sel);

/**
 * The provider with the resolved bar, its frame a probe that reports the
 * state the test sets (the real frame is driven below).
 */
function withProbeFrame(slot: CommandBarSlot) {
  const report: { set: ((s: CommandBarFrameState) => void) | null } = {
    set: null,
  };
  function ProbeFrame(props: {
    open: boolean;
    onState: (s: CommandBarFrameState) => void;
  }) {
    report.set = (s) => act(() => props.onState(s));
    return <span data-probe-frame={props.open ? "open" : "warm"} />;
  }
  mount(
    <CommandBarProvider
      signedIn
      role="member"
      bar={(p) => (
        <ResolvedCommandBar
          {...p}
          useContext={() => CONTEXT}
          useSlot={() => slot}
          Frame={ProbeFrame as never}
        />
      )}
    >
      <span />
    </CommandBarProvider>
  );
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

  it("⌘K before the cell is ready opens pod admin's bar", () => {
    withProbeFrame({ kind: "cell", cellKey: KEY });
    pressCommandK();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("open");
    expect(q("[data-probe-frame]")?.getAttribute("data-probe-frame")).toBe(
      "warm"
    );
  });

  it("a failed boot falls back: the frame goes, ⌘K opens pod admin's bar", () => {
    const frame = withProbeFrame({ kind: "cell", cellKey: KEY });
    frame.set!("failed");
    expect(q("[data-probe-frame]")).toBeNull();
    pressCommandK();
    expect(q("[data-builtin]")?.getAttribute("data-builtin")).toBe("open");
  });

  it("a cell that fails while open hands over to pod admin's bar", () => {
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
});

describe("the real overlay frame", () => {
  const states: CommandBarFrameState[] = [];
  const draw = (open: boolean, onClose = () => undefined) => (
    <CommandBarFrame
      cellKey={KEY}
      open={open}
      context={CONTEXT}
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

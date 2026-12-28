// @vitest-environment jsdom
/**
 * A document or a view beside the page (founder, 28 Dec 2026, on a page
 * placed on a whiteboard: no way "to open it as a sidebar"). With the real
 * host, panel slot and module frame, over a fake window address:
 *
 *   - a frame's "Open beside" on a document opens it in the panel;
 *   - an ordinary link to a document or a view still leads to its page;
 *   - the frame is told which kinds open beside (`besideKinds` in its
 *     `synap:init`), but not with no beside host, nor inside the panel (one
 *     slot, never a panel in a panel).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ href: "/open/view/board" }));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/open/view/board",
  useRouter: () => ({ push() {}, replace() {} }),
  useSearchParams: () => new URL(h.href, "http://pod.invalid").searchParams,
}));

vi.mock("../../../lib/trpc", () => {
  // Stable answers: the frame's host is keyed on what the context read says.
  const context = { data: { brand: null }, isError: false, refetch() {} };
  const utils = { client: {} };
  const leaf = (path = ""): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () =>
            path === ".surfaces.context"
              ? context
              : { data: undefined, isLoading: true, error: null };
        if (key === "useMutation")
          return () => ({ mutate: () => undefined, isPending: false });
        if (key === "useUtils") return () => utils;
        return leaf(`${path}.${key}`);
      },
    });
  return { trpc: leaf() };
});

// The document's own view is tested beside it: here it is one frame, so what
// a frame INSIDE the panel is told can be read.
vi.mock("../../open/_views/document-view", () => ({
  DocumentView: ({ id }: { id: string }) => (
    <div data-document={id}>
      <TestFrame title="inside" />
    </div>
  ),
}));

import type { CellFrameHostModules } from "@synap-core/types/cell-bridge";
import { ModuleFrame } from "../object/content/module-frame";
import { FRAME_BESIDE_KINDS } from "../object/content/html-frame-links";
import { BesideHost } from "./beside-host";
import type { BesideWindow } from "./beside-actions";
import { ObjectPageLink } from "./beside-door";
import { BesideSlot } from "./beside-panel";

const DOC = "6f1c2c1e-0000-4000-8000-0000000000d1";
const PAGE = "/open/view/board";
const MODULES: CellFrameHostModules = {
  react: "export default {}",
  reactDom: "export default {}",
  reactDomClient: "export function createRoot() {}",
  jsxRuntime: "export function jsx() {}",
  tokensCss: ":root{}",
};
const IDENTITY = { typeKey: "cell:synap-renderers:whiteboard" };

function TestFrame({ title }: { title: string }) {
  return (
    <ModuleFrame
      code="export default function Cell() { return null; }"
      hostModules={MODULES}
      identity={IDENTITY}
      workspaceId="ws-1"
      title={title}
    />
  );
}

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  h.href = PAGE;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

const win: BesideWindow = {
  href: () => h.href,
  replace: (next) => {
    h.href = next;
  },
  activeElement: () => null,
  wide: () => true,
  pageFallback: () => null,
  later: (run) => run(),
};

const render = (el: ReactElement) => act(async () => root.render(el));
/** A page with its beside host and panel; drawn anew, it reads the address. */
const page = (body: ReactNode) =>
  render(
    <BesideHost email="a@example.com" canSwitchOff win={win}>
      {body}
      <BesideSlot placement="page" />
    </BesideHost>
  );

/** One message from the frame named `title`, as its sandbox posts it. */
async function say(title: string, data: unknown, port?: unknown) {
  const frame = document.querySelector<HTMLIFrameElement>(
    `iframe[title="${title}"]`
  );
  expect(frame, title).not.toBeNull();
  const event = new Event("message");
  Object.defineProperties(event, {
    data: { value: data },
    origin: { value: "null" },
    source: { value: frame!.contentWindow },
    ports: { value: port ? [port] : [] },
  });
  await act(async () => {
    window.dispatchEvent(event);
  });
}

/** The context the frame named `title` is given on its `synap:init`. */
async function initOf(title: string): Promise<Record<string, unknown>> {
  const posted: Array<{ type?: string; context?: Record<string, unknown> }> =
    [];
  await say(
    title,
    { type: "synap:hello" },
    { postMessage: (m: { type?: string }) => posted.push(m) }
  );
  await say(title, { type: "synap:ready" });
  const init = posted.find((m) => m.type === "synap:init");
  expect(init, `${title} was told its context`).toBeDefined();
  return init!.context!;
}

describe("a document beside the page", () => {
  it("a frame's Open beside opens it in the panel", async () => {
    await page(<TestFrame title="board" />);
    await say("board", {
      type: "synap:surface:open",
      surface: {
        kind: "object",
        objectKind: "document",
        objectId: DOC,
        placement: "side",
      },
    });
    expect(h.href).toBe(`${PAGE}?beside=document%3A${DOC}`);
    await page(<TestFrame title="board" />);
    expect(
      document.querySelector('[data-beside-kind="document"]')
    ).not.toBeNull();
    expect(document.querySelector(`[data-document="${DOC}"]`)).not.toBeNull();
  });

  it("an ordinary link to a document or a view follows to its page", async () => {
    for (const kind of ["document", "view"]) {
      const href = `/open/${kind}/${DOC}`;
      await page(<ObjectPageLink href={href}>The page</ObjectPageLink>);
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
      });
      act(() => {
        document.querySelector(`a[href="${href}"]`)!.dispatchEvent(click);
      });
      expect(click.defaultPrevented, kind).toBe(false);
      expect(h.href, kind).toBe(PAGE);
    }
  });
});

describe("what a frame is told opens beside (`besideKinds`)", () => {
  it("on a page with a beside host: the panel's kinds", async () => {
    await page(<TestFrame title="board" />);
    expect((await initOf("board")).besideKinds).toEqual(FRAME_BESIDE_KINDS);
  });

  it("with no beside host: nothing", async () => {
    await render(<TestFrame title="board" />);
    expect(await initOf("board")).not.toHaveProperty("besideKinds");
  });

  it("inside the panel: nothing, while the page's own frame is told", async () => {
    h.href = `${PAGE}?beside=document%3A${DOC}`;
    await page(<TestFrame title="board" />);
    expect(await initOf("inside")).not.toHaveProperty("besideKinds");
    expect(await initOf("board")).toHaveProperty("besideKinds");
  });
});

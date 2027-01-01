// @vitest-environment jsdom
/**
 * Share in the reader bar, mounted for real (jsdom), with HeroUI's popovers
 * replaced by ones a test opens and closes: a closed popover UNMOUNTS its
 * content, as HeroUI's does. The reader draws Share twice (the bar, and the
 * ⋯ menu below `sm`); each row rules out one way that breaks:
 *   - a PDF run from the ⋯ copy, then every popover closed and opened again:
 *     the mark is still there, in both copies (ONE state, held outside the
 *     popovers), and the outcome was a toast (seen with the popover closed);
 *   - ONE live region for the page, outside every popover;
 * What Copy link says is `_lib/object/share/share-document.dom.test.tsx`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  open: false,
  runs: [] as unknown[],
  toasts: [] as { title: string; color?: string }[],
  type: "markdown",
  /** `shares.publicCopy`'s answer, once asked. */
  copy: undefined as unknown,
}));

vi.mock("../../lib/trpc", async () => ({
  trpc: {
    shares: {
      ...(
        await import("../_lib/object/share/__tests__/shares-trpc-double")
      ).sharesTrpcDouble(),
      publicCopy: {
        useQuery: (_: unknown, { enabled }: { enabled: boolean }) => ({
          data: enabled ? h.copy : undefined,
          error: null,
          refetch: async () => ({}),
        }),
      },
    },
    workspaces: { addMember: { useMutation: () => ({}) } },
    useUtils: () => ({ documents: { get: { fetch: async () => ({}) } } }),
    documents: {
      get: {
        useQuery: () => ({
          data: {
            document: { type: h.type, mimeType: "text/markdown" },
            content: "# Q",
            canShare: true,
          },
          error: null,
          isLoading: false,
        }),
      },
      exportStatus: {
        useQuery: () => ({
          data: { pdfEngine: "ok", keep: "ok" },
          error: null,
        }),
      },
      saveVersion: { useMutation: () => ({}) },
      exportPdf: {
        useMutation: () => ({
          isPending: false,
          mutateAsync: async (input: unknown) => {
            h.runs.push(input);
            return { status: "created", fileEntityId: "f1", title: "Q" };
          },
        }),
      },
    },
  },
}));

vi.mock("../_lib/receiver-shell", () => ({
  useReceiverIdentity: () => ({
    podHost: null,
    identity: null,
    canGoHome: false,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...rest }: Record<string, unknown>) =>
    createElement("a", { href, ...rest }, children as ReactNode),
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children);
  /** Tells its owner when a test opens it, as HeroUI's own. */
  const Popover = (props: Record<string, unknown>) => {
    const tell = props.onOpenChange as ((open: boolean) => void) | undefined;
    useEffect(() => {
      if (h.open) tell?.(true);
      // Once per mount: `tell` is a new function each render.
    }, []);
    return createElement("div", null, props.children as ReactNode);
  };
  /** Unmounted while closed, as HeroUI's own. */
  const PopoverContent = (props: Record<string, unknown>) =>
    h.open
      ? createElement(
          "div",
          { role: "dialog", "aria-label": props["aria-label"] },
          props.children as ReactNode
        )
      : null;
  const Button = (props: Record<string, unknown>) =>
    createElement(
      "button",
      {
        type: "button",
        "aria-label": props["aria-label"],
        "data-share-row": props["data-share-row"],
        onClick: props.onPress as () => void,
      },
      props.children as ReactNode
    );
  return {
    ...real,
    Button,
    Popover,
    PopoverTrigger: Pass,
    PopoverContent,
    Spinner: () => null,
    addToast: (t: { title: string; color?: string }) => {
      h.toasts.push(t);
      return "";
    },
  };
});

import { OpenReader } from "./open-reader";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: true,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  setAmbientCatalogLocale("en");
  h.open = false;
  h.runs.length = 0;
  h.toasts.length = 0;
  h.type = "markdown";
  h.copy = undefined;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const reader = () => (
  <OpenReader
    layout="fill"
    header={{ kind: "document", title: "Q3 plan" }}
    shareDocumentId="d1"
  >
    <p>body</p>
  </OpenReader>
);
const draw = (open: boolean) => {
  h.open = open;
  act(() => root.render(reader()));
};

describe("Share in the reader: one state, held outside the popovers", () => {
  it("a PDF run from the ⋯ copy survives closing and reopening every popover", async () => {
    const all = (what: string) => [...host.querySelectorAll<HTMLElement>(what)];
    draw(true);
    // Both copies are drawn: the bar's and the ⋯ menu's.
    expect(all("[data-share-row=download]")).toHaveLength(2);
    act(() => all("[data-share-row=download]").at(-1)!.click());
    await act(async () => all("[data-share-row=pdf]").at(-1)!.click());
    expect(h.runs).toEqual([{ documentId: "d1" }]);
    // Said where the person is, popover open or not.
    expect(h.toasts).toEqual([{ title: "PDF ready: Q", color: "success" }]);
    draw(false);
    expect(all("[data-share-step]")).toHaveLength(0);
    draw(true);
    // It is back in BOTH copies: the run's state never lived in one.
    expect(all("[data-share-row=download]").map((r) => r.textContent)).toEqual([
      expect.stringContaining("PDF ready"),
      expect.stringContaining("PDF ready"),
    ]);
    expect(h.runs).toHaveLength(1);
  });

  it("the page has ONE live region, outside every popover", () => {
    draw(true);
    const live = host.querySelectorAll('[aria-live="polite"][data-share-live]');
    expect(live).toHaveLength(1);
    expect(live[0]!.closest('[role="dialog"]')).toBeNull();
  });
});

describe("Comment in the reader", () => {
  const comments = (props: Partial<Parameters<typeof OpenReader>[0]>) => {
    act(() =>
      root.render(
        <OpenReader
          layout="fill"
          header={{ kind: "view", title: "Roadmap" }}
          {...props}
        >
          <p>body</p>
        </OpenReader>
      )
    );
    return host.querySelectorAll('button[aria-label="Comment"]').length;
  };

  it("one on a saved view; none on a text document, whose margin has them", () => {
    expect(
      comments({ shareSubject: { resourceType: "view", resourceId: "v1" } })
    ).toBe(1);
    expect(comments({ shareSubject: null, shareDocumentId: "d1" })).toBe(0);
  });
});

describe("a web page that is the body of something else", () => {
  it("has no public link of its own to offer, and no row that says so", async () => {
    h.type = "html";
    h.open = true;
    await act(async () =>
      root.render(
        <OpenReader
          layout="fill"
          header={{ kind: "document", title: "Q3 page" }}
          shareDocumentId="p1"
        >
          <p>body</p>
        </OpenReader>
      )
    );
    expect(host.textContent).toContain("Copy link for your team");
    expect(host.querySelector("[data-share-row=public]")).toBeNull();
    expect(host.querySelector("[data-share-still]")).toBeNull();
    expect(host.textContent).not.toContain("Stop sharing");
  });
});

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
 *   - Copy link: what the clipboard did is said in that live region, and a
 *     refusal is also a line in the popover (never only a text change).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  open: false,
  /** Each Listbox's onAction, in render order (the ⋯ copy renders last). */
  actions: [] as ((key: string) => void)[],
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
        onClick: props.onPress as () => void,
      },
      props.children as ReactNode
    );
  const Listbox = (props: Record<string, unknown>) => {
    h.actions.push(props.onAction as (key: string) => void);
    return createElement("ul", null, props.children as ReactNode);
  };
  const ListboxItem = (props: Record<string, unknown>) =>
    createElement(
      "li",
      { "data-item": props["data-download-item"] },
      props.children as ReactNode
    );
  return {
    ...real,
    Button,
    Popover,
    PopoverTrigger: Pass,
    PopoverContent,
    Listbox,
    ListboxItem,
    Spinner: () => null,
    addToast: (t: { title: string; color?: string }) => {
      h.toasts.push(t);
      return "";
    },
  };
});

import { OpenReader } from "./open-reader";
import { ShareMenu } from "../_lib/object/share/share-menu";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.open = false;
  h.actions.length = 0;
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
    draw(true);
    // Both copies are drawn: the bar's and the ⋯ menu's.
    expect(host.querySelectorAll("[data-download-section]")).toHaveLength(2);
    const fromMore = h.actions.at(-1)!;
    await act(async () => {
      fromMore("pdf");
    });
    expect(h.runs).toEqual([{ documentId: "d1" }]);
    // Said where the person is, popover open or not.
    expect(h.toasts).toEqual([{ title: "PDF ready: Q", color: "success" }]);
    draw(false);
    expect(host.querySelectorAll("[data-download-section]")).toHaveLength(0);
    draw(true);
    // The mark is back in BOTH copies: the run's state never lived in one.
    expect(
      host.querySelectorAll(
        '[data-download-section] a[aria-label^="PDF ready"]'
      )
    ).toHaveLength(2);
    expect(h.runs).toHaveLength(1);
  });

  it("the page has ONE live region, outside every popover", () => {
    draw(true);
    const live = host.querySelectorAll('[aria-live="polite"][data-share-live]');
    expect(live).toHaveLength(1);
    expect(live[0]!.closest('[role="dialog"]')).toBeNull();
  });
});

describe("a web page, on its own address", () => {
  const openShareOf = async (webPage: boolean) => {
    h.type = "html";
    h.copy = {
      availability: "allowed",
      workspaceId: "w1",
      canAllowInSpace: false,
      publicPagesOn: true,
      publication: {
        live: true,
        publishedAt: "2026-12-26T10:00:00Z",
        hasToken: true,
      },
    };
    h.open = true;
    await act(async () =>
      root.render(
        <OpenReader
          layout="fill"
          header={{ kind: "document", title: "Q3 page" }}
          shareDocumentId="p1"
          shareWebPage={webPage}
        >
          <p>body</p>
        </OpenReader>
      )
    );
    return host.textContent ?? "";
  };

  it("a live copy can be stopped there, whoever made it", async () => {
    expect(await openShareOf(true)).toContain("Stop sharing");
  });

  it("a page that is the body of something else still says it cannot be published", async () => {
    const text = await openShareOf(false);
    expect(text).toContain("Only a text document");
    expect(text).not.toContain("Stop sharing");
  });
});

describe("Copy link says what the clipboard did", () => {
  const pressCopy = async () => {
    const button = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent === "Copy link"
    )!;
    expect(button).toBeTruthy();
    await act(async () => {
      button.click();
    });
  };
  const live = () =>
    host.querySelector('[aria-live="polite"][data-share-live]')!.textContent;

  it("copied: 'Link copied' in the live region, the address of this page", async () => {
    const writes: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async (t: string) => {
          writes.push(t);
        },
      },
    });
    h.open = true;
    act(() => root.render(<ShareMenu path="/open/view/v1" />));
    await pressCopy();
    expect(writes).toEqual([`${window.location.origin}/open/view/v1`]);
    expect(live()).toBe("Link copied");
    expect(host.querySelector("[data-share-copy-failed]")).toBeNull();
  });

  it("refused: said in the live region AND as a line in the popover; never 'Link copied'", async () => {
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    h.open = true;
    act(() => root.render(<ShareMenu path="/open/view/v1" />));
    await pressCopy();
    expect(live()).toBe(
      "Couldn’t copy the link. Copy it from your browser’s address bar."
    );
    expect(
      host.querySelector("[data-share-copy-failed]")?.textContent
    ).toContain("Couldn’t copy the link");
    expect(host.textContent).not.toContain("Link copied");
  });
});

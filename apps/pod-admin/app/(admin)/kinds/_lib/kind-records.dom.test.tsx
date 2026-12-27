// @vitest-environment jsdom
/**
 * The Records tab draws the kind's SAVED views through the renderer bundle
 * (`RenderedObject`), never by hand (founder, 22 Dec 2026): Table, Board and
 * Grid each hand the frame the kind's own view, and no hand-made row or column
 * is drawn. ONE filter row narrows the drawn view live (`narrow`, contract 55):
 * it never reloads the frame.
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  view: null as string | null,
  stage: null as string | null,
  views: [] as unknown[],
  created: [] as unknown[],
  updateError: null as Error | null,
  refetched: 0,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (k: string) =>
      k === "view" ? h.view : k === "stage" ? h.stage : null,
  }),
}));
vi.mock("@heroui/react", () => ({
  Button: ({
    children,
    onPress,
  }: {
    children: ReactNode;
    onPress?: () => void;
  }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  Input: ({
    value,
    onValueChange,
    ...rest
  }: {
    value: string;
    onValueChange: (v: string) => void;
    placeholder?: string;
  }) => (
    <input
      data-testid="search"
      value={value}
      placeholder={rest.placeholder}
      onChange={(e) => onValueChange(e.target.value)}
    />
  ),
}));
vi.mock("../../components/filter-chip", () => ({
  FilterRow: ({
    search,
    filters,
    tabs,
  }: {
    search?: ReactNode;
    filters?: ReactNode;
    tabs?: ReactNode;
  }) => (
    <div>
      {search}
      {filters}
      {tabs}
    </div>
  ),
  FilterChip: ({
    label,
    options = [],
  }: {
    label: string;
    options?: { id: string; label: string; count?: unknown }[];
  }) => (
    <>
      <div data-testid="chip">{label}</div>
      {options.map((o) => (
        <span key={o.id} data-testid="option">
          {`${o.label}=${String(o.count)}`}
        </span>
      ))}
    </>
  ),
}));
vi.mock("../../components/resource-row", () => ({
  ResourceRowEmpty: ({ message }: { message: ReactNode }) => <p>{message}</p>,
  ResourceRowError: ({
    message,
    onRetry,
  }: {
    message: ReactNode;
    onRetry?: () => void;
  }) => (
    <div role="alert">
      {message}
      {onRetry && <button onClick={onRetry}>Try again</button>}
    </div>
  ),
}));
vi.mock("../../../../lib/use-replace-params", () => ({
  useReplaceParams: () => () => {},
}));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ views: { list: { invalidate: () => {} } } }),
    views: {
      list: {
        useQuery: () => ({
          isSuccess: true,
          isError: false,
          isFetching: false,
          error: null,
          data: { items: h.views },
          refetch: () => {},
        }),
      },
      create: {
        useMutation: () => ({
          mutate: (input: unknown) => void h.created.push(input),
          reset: () => {},
          isError: false,
          isPending: false,
        }),
      },
      update: {
        useMutation: () => ({
          mutate: () => {},
          isError: !!h.updateError,
          error: h.updateError,
        }),
      },
    },
  },
}));
vi.mock("../../../_lib/object/content/rendered-object", () => ({
  RenderedObject: ({
    subject,
    narrow,
  }: {
    subject: object;
    narrow?: object;
  }) => (
    <div
      data-testid="frame"
      data-subject={JSON.stringify(subject)}
      data-narrow={narrow ? JSON.stringify(narrow) : ""}
    />
  ),
}));

import { KindRecordsTab, SEARCH_DELAY_MS } from "./kind-records";
import type { KindCtx } from "./kind-context";

const ctx = {
  slug: "finding",
  profileId: "00000000-0000-4000-8000-000000000001",
  name: "Finding",
  role: false,
  fields: [],
  reads: {
    none: false,
    lifecycle: { isLoading: false, data: { options: [] } },
    stages: [
      { key: "open", label: "Open", count: 2, windowDays: null },
      { key: "won", label: "Won", count: 1, windowDays: 30 },
    ],
  },
} as unknown as KindCtx;

const draw = () =>
  renderToStaticMarkup(<KindRecordsTab ctx={ctx} />).replace(/&quot;/g, '"');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});
const mount_ = (c: KindCtx) => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<KindRecordsTab ctx={c} />));
};
const mount = () => mount_(ctx);
const frame = () => host!.querySelector('[data-testid="frame"]')!;
const narrowOf = () => frame().getAttribute("data-narrow");
const type = (value: string) => {
  const input = host!.querySelector<HTMLInputElement>(
    '[data-testid="search"]'
  )!;
  const set = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  h.view = null;
  h.stage = null;
  h.created = [];
  h.updateError = null;
  h.refetched = 0;
  h.views = [
    { id: "v-table", type: "table", config: { profileSlug: "finding" } },
    { id: "v-pipe", type: "pipeline", config: { profileSlug: "finding" } },
    { id: "v-grid", type: "gallery", config: { profileSlug: "finding" } },
    { id: "v-other", type: "pipeline", config: { profileSlug: "deal" } },
  ];
});

describe("the Records tab", () => {
  it("draws Board as the kind's saved pipeline in the frame, not by hand", () => {
    h.view = "board";
    const html = draw();
    expect(html).toContain('"viewId":"v-pipe"');
    expect(html).toContain('"viewType":"pipeline"');
    expect(html).not.toContain("v-other");
    // The old hand-drawn columns: a stray column named "Other status", a
    // stage section, a card button.
    expect(html).not.toContain("Other status");
    expect(html).not.toContain("<section");
  });
  it("draws Table and Grid as the kind's table and gallery views", () => {
    expect(draw()).toContain('"viewId":"v-table"');
    h.view = "grid";
    expect(draw()).toContain('"viewId":"v-grid"');
    expect(draw()).toContain('"viewType":"gallery"');
  });
  it("the view switch is a control (icon buttons, one pressed), not a second tab row", () => {
    h.view = "grid";
    const html = draw();
    expect(html).toContain('aria-label="Show records as"');
    expect(html).not.toContain('role="radiogroup"');
    const pressed = (label: string, on: boolean) =>
      new RegExp(`aria-pressed="${on}"[^>]*aria-label="${label}"`).test(html);
    expect(pressed("Grid", true)).toBe(true);
    expect(pressed("Table", false)).toBe(true);
  });
  it("offers no Board to a kind that has neither a lifecycle nor a choice field", () => {
    const none = {
      ...ctx,
      reads: { none: true, lifecycle: { isLoading: false, data: undefined } },
    } as unknown as KindCtx;
    h.view = "board";
    const html = renderToStaticMarkup(<KindRecordsTab ctx={none} />);
    expect(html).not.toContain("Board");
    expect(html).not.toContain("v-pipe");
  });

  it("hands the typed search to the frame as `narrow`, after the debounce", () => {
    vi.useFakeTimers();
    mount();
    expect(narrowOf()).toBe("");
    type("acme");
    // Typing alone has not reached the frame yet.
    expect(narrowOf()).toBe("");
    act(() => void vi.advanceTimersByTime(SEARCH_DELAY_MS));
    expect(JSON.parse(narrowOf()!)).toEqual({ search: "acme" });
  });
  it("never hands the frame a search longer than the pod reads (it would show every row)", () => {
    vi.useFakeTimers();
    mount();
    type("a".repeat(250));
    act(() => void vi.advanceTimersByTime(SEARCH_DELAY_MS));
    expect(JSON.parse(narrowOf()!)).toEqual({ search: "a".repeat(200) });
  });
  it("adds the chosen stage as `statuses`, and none on a board", () => {
    h.stage = "won";
    mount();
    expect(JSON.parse(narrowOf()!)).toEqual({ statuses: ["won"] });
    act(() => root!.unmount());
    host!.remove();
    h.view = "board";
    mount();
    expect(narrowOf()).toBe("");
  });
  it("a done/lost stage says its count covers the last N days; an open one shows its count", () => {
    const options = Array.from(
      new DOMParser()
        .parseFromString(draw(), "text/html")
        .querySelectorAll('[data-testid="option"]')
    ).map((o) => o.textContent);
    expect(options).toEqual(["Open=2", "Won=1 · last 30 days"]);
  });

  it("has a stage chip on Table, none on a pipeline Board", () => {
    mount();
    expect(host!.querySelector('[data-testid="chip"]')?.textContent).toBe(
      "Stage"
    );
    act(() => root!.unmount());
    host!.remove();
    h.view = "board";
    mount();
    expect(host!.querySelector('[data-testid="chip"]')).toBeNull();
    expect(host!.querySelector('[data-testid="search"]')).not.toBeNull();
  });
  it("keeps the same frame element while the search changes (no reload)", () => {
    vi.useFakeTimers();
    mount();
    const before = frame();
    type("acme");
    act(() => void vi.advanceTimersByTime(SEARCH_DELAY_MS));
    expect(narrowOf()).not.toBe("");
    expect(frame()).toBe(before);
  });
});

describe("what the Records tab does when a read fails", () => {
  const failedLifecycle = {
    ...ctx,
    reads: {
      ...ctx.reads,
      lifecycle: {
        isLoading: false,
        isError: true,
        isFetching: false,
        data: undefined,
        refetch: () => void h.refetched++,
      },
    },
  } as unknown as KindCtx;

  it("opening Records with no saved view writes nothing: it invites the person to save one", () => {
    h.views = [
      { id: "v-other", type: "table", config: { profileSlug: "deal" } },
    ];
    mount();
    expect(h.created).toEqual([]);
    expect(host!.querySelector('[data-testid="frame"]')).toBeNull();
    const save = Array.from(host!.querySelectorAll("button")).find(
      (b) => b.textContent === "Save this view"
    );
    expect(save).toBeDefined();
    act(() =>
      save!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    expect(h.created).toHaveLength(1);
    expect(h.created[0]).toMatchObject({ type: "table" });
  });

  it("a failed lifecycle read says so with Try again, draws no view and makes none", () => {
    h.views = [];
    mount_(failedLifecycle);
    expect(host!.textContent).toContain("Couldn’t read this part.");
    expect(host!.textContent).toContain("Try again");
    expect(host!.querySelector('[data-testid="frame"]')).toBeNull();
    expect(h.created).toEqual([]);
    act(() =>
      host!
        .querySelector<HTMLButtonElement>("button")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true }))
    );
    expect(h.refetched).toBe(1);
  });

  it("a failed Group-by change shows the error and keeps the board", () => {
    const kanban = {
      ...ctx,
      fields: [
        { slug: "area", label: "Area", type: "enum", isLifecycle: false },
      ],
      reads: { none: true, lifecycle: { isLoading: false, data: undefined } },
    } as unknown as KindCtx;
    h.view = "board";
    h.views = [
      {
        id: "v-kanban",
        type: "kanban",
        config: { profileSlug: "finding", groupByField: "properties.area" },
      },
    ];
    h.updateError = new Error("Not allowed");
    mount_(kanban);
    expect(host!.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t change the grouping"
    );
  });
});

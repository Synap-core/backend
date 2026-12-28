// @vitest-environment jsdom
/**
 * The Work tab keeps three facts apart (read-states): a process read still
 * in flight, one that failed, and one never asked for (cut by the cap). Only
 * when EVERY process was read does a stage say "Nothing starts here on its own".
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Read = {
  isLoading?: boolean;
  isError?: boolean;
  isSuccess?: boolean;
  data?: unknown;
  refetch?: () => void;
};
const h = vi.hoisted(() => ({ reads: [] as unknown[] }));

vi.mock("@heroui/react", () => ({
  Button: ({ children }: { children: React.ReactNode }) => (
    <button>{children}</button>
  ),
}));
vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("../../../../lib/console-nav", () => ({ navHref: () => "/p" }));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useQueries: (fn: (q: unknown) => unknown[]) => {
      const q = { playbooks: { get: () => ({}) } };
      fn(q);
      return h.reads;
    },
  },
}));
vi.mock("../../components/resource-row", () => ({
  ResourceRow: ({
    primary,
    secondary,
  }: {
    primary: React.ReactNode;
    secondary?: React.ReactNode;
  }) => (
    <div data-row={String(primary)}>
      {primary}|{secondary}
    </div>
  ),
  ResourceRowEmpty: ({ message }: { message: React.ReactNode }) => (
    <p>{message}</p>
  ),
  ResourceRowError: ({ message }: { message: React.ReactNode }) => (
    <div role="alert">{message}</div>
  ),
  ResourceRowSkeleton: () => <div data-testid="skeleton" />,
}));
vi.mock("../../components/section-card", () => ({
  SectionCard: ({ children }: { children: React.ReactNode }) => (
    <section>{children}</section>
  ),
}));
vi.mock("./kind-home", () => ({
  StageDot: () => null,
  stageWord: (s: { label: string }) => s.label,
}));

import { KindWorkTab, StageInspector } from "./kind-work";
import type { KindCtx } from "./kind-context";

const ctxOf = (n: number): KindCtx =>
  ({
    reads: {
      none: false,
      lifecycle: { isLoading: false, isError: false },
      stages: [{ key: "open", label: "Open", count: 1 }],
    },
    processes: Array.from({ length: n }, (_, i) => ({
      id: `p${i}`,
      name: `Process ${i}`,
      status: "active",
    })),
    processesRead: "ready",
    onRetryProcesses: () => {},
  }) as unknown as KindCtx;

const ok: Read = {
  isSuccess: true,
  data: { subjectProfile: { activators: [] } },
};

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});
const draw = (reads: Read[], n = reads.length) => {
  h.reads = reads;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(<KindWorkTab ctx={ctxOf(n)} onSelectStage={() => {}} />)
  );
  return host.textContent ?? "";
};

describe("the Work tab's read states", () => {
  it("while a process read is in flight it shows loading, never 'could not read'", () => {
    const text = draw([{ isLoading: true }]);
    expect(host!.querySelector('[data-testid="skeleton"]')).not.toBeNull();
    expect(text).not.toContain("Couldn’t read when these start");
    expect(text).not.toContain("Nothing starts here");
  });
  it("a failed process read is said, and a stage does not claim nothing starts", () => {
    const text = draw([{ isError: true, refetch: () => {} }]);
    expect(text).toContain("Couldn’t read when these start");
    expect(text).not.toContain("Nothing starts here");
  });
  it("a process cut by the cap was never read: no 'nothing starts'", () => {
    const text = draw(Array<Read>(12).fill(ok), 13);
    expect(text).not.toContain("Nothing starts here");
  });
  it("says nothing starts only when every process was read", () => {
    expect(draw([ok])).toContain("Nothing starts here on its own.");
  });
});

describe("the stage panel's read states", () => {
  const inspect = (ctx: KindCtx, reads: Read[]) => {
    h.reads = reads;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() =>
      root!.render(
        <StageInspector
          ctx={ctx}
          stageKey="open"
          onClose={() => {}}
          onAdding={() => {}}
        />
      )
    );
    return host.textContent ?? "";
  };
  it("a process list that failed to load never reads as 'nothing starts'", () => {
    const failed = {
      ...ctxOf(0),
      processes: null,
      processesRead: "failed",
    } as unknown as KindCtx;
    expect(inspect(failed, [])).not.toContain("Nothing starts here");
  });
  it("says nothing starts once the list and every process were read", () => {
    expect(inspect(ctxOf(1), [ok])).toContain("Nothing starts here");
  });
});

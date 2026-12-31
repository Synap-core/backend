// @vitest-environment jsdom
/**
 * A run's goal on its page, pressed for real over a fake tRPC: what Undo and a
 * choice send, and what is drawn in each state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  read: null as unknown,
  readFailed: false,
  reverted: [] as unknown[],
  updated: [] as unknown[],
  revertAnswer: { success: true } as unknown,
}));

vi.mock("../../../../lib/trpc", () => {
  const mutation = (sent: unknown[], answer: () => unknown) => ({
    useMutation: () => ({
      isPending: false,
      mutateAsync: async (input: unknown) => {
        sent.push(input);
        return answer();
      },
    }),
  });
  return {
    trpc: {
      tracks: {
        ofSession: {
          useQuery: () => ({
            data: h.readFailed ? undefined : h.read,
            isLoading: false,
            isError: h.readFailed,
            refetch: async () => {},
          }),
        },
      },
      proposals: { revert: mutation(h.reverted, () => h.revertAnswer) },
      focusSessions: { update: mutation(h.updated, () => ({})) },
    },
  };
});
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@heroui/react")>()),
  Button: (p: {
    children?: ReactNode;
    onPress?: () => unknown;
    color?: string;
  }) => (
    <button
      type="button"
      data-filled={p.color === "primary"}
      onClick={() => void p.onPress?.()}
    >
      {p.children}
    </button>
  ),
}));
vi.mock("../../../(admin)/components/confirm-modal", () => ({
  ConfirmModal: (p: {
    isOpen: boolean;
    consequence: ReactNode;
    confirmLabel: string;
    onConfirm: () => void;
  }) =>
    p.isOpen ? (
      <div role="dialog">
        {p.consequence}
        <button type="button" onClick={p.onConfirm}>
          {p.confirmLabel}
        </button>
      </div>
    ) : null,
}));
vi.mock("../../beside/beside-door", () => ({
  ObjectPageLink: (p: { href: string; children?: ReactNode }) => (
    <a href={p.href}>{p.children}</a>
  ),
}));

import { SessionGoal } from "./session-goal";
import { en } from "./copy";

const SESSION = "11111111-0000-4000-8000-000000000001";
const GOAL = "8ee85334-618c-4b5f-b918-7478337ee227";
const OTHER = "8ee85334-618c-4b5f-b918-7478337ee228";

let root: Root;
let host: HTMLElement;
const changed = vi.fn();
const show = () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(<SessionGoal sessionId={SESSION} onChanged={changed} />)
  );
};
const press = async (n: number) => {
  await act(async () => {
    host.querySelectorAll("button")[n]!.click();
    await new Promise((r) => setTimeout(r, 0));
  });
};

beforeEach(() => {
  h.readFailed = false;
  h.reverted.length = 0;
  h.updated.length = 0;
  h.revertAnswer = { success: true };
  changed.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a run's goal on its page", () => {
  it("filed by the pod: the goal, why, and Undo on its receipt", async () => {
    h.read = {
      status: "filed",
      goal: { trackId: GOAL, name: "Ten interviews" },
      receiptId: "receipt-1",
    };
    show();
    expect(host.textContent).toContain("Ten interviews");
    expect(host.textContent).toContain(en["session.goal.because"]);
    await press(0);
    expect(h.reverted).toEqual([{ proposalId: "receipt-1" }]);
    expect(changed).toHaveBeenCalled();
  });

  it("filed by a person: the goal alone, nothing to undo", () => {
    h.read = {
      status: "filed",
      goal: { trackId: GOAL, name: "Ten interviews" },
      receiptId: null,
    };
    show();
    expect(host.textContent).not.toContain(en["session.goal.because"]);
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("an Undo that changes the goal says so first, and sends nothing until confirmed", async () => {
    h.read = {
      status: "filed",
      goal: { trackId: GOAL, name: "Ten interviews" },
      receiptId: "receipt-1",
      undo: {
        goalEnded: false,
        reopens: ["Ten were held"],
        staysMet: ["The page is live"],
        subSessions: 2,
      },
    };
    show();
    await press(0);
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Ten were held");
    expect(dialog.textContent).toContain("The page is live");
    expect(dialog.textContent).toContain(
      "2 smaller jobs leave the goal with it"
    );
    expect(h.reverted).toEqual([]);
    await press(1);
    expect(h.reverted).toEqual([{ proposalId: "receipt-1" }]);
  });

  it("a goal that has ended offers no Undo, and says why", () => {
    h.read = {
      status: "filed",
      goal: { trackId: GOAL, name: "Ten interviews" },
      receiptId: "receipt-1",
      undo: { goalEnded: true, reopens: [], staysMet: [], subSessions: 0 },
    };
    show();
    expect(host.textContent).toContain(en["session.goal.ended"]);
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  it("an Undo that undid nothing says so", async () => {
    h.read = {
      status: "filed",
      goal: { trackId: GOAL, name: "Ten interviews" },
      receiptId: "receipt-1",
    };
    h.revertAnswer = { success: false };
    show();
    await press(0);
    expect(host.textContent).toContain(en["session.goal.moved"]);
  });

  it("several goals: one quiet press each, sent with the checks it names", async () => {
    h.read = {
      status: "choose",
      goals: [
        {
          trackId: GOAL,
          name: "First",
          projectId: "p",
          projectName: "Launch",
          criterionKeys: ["held"],
        },
        {
          trackId: OTHER,
          name: "Second",
          projectId: "p",
          projectName: "Launch",
          criterionKeys: ["asked"],
        },
      ],
    };
    show();
    expect(host.textContent).toContain(en["session.goal.choose"]);
    expect(host.querySelectorAll('[data-filled="true"]')).toHaveLength(0);
    await press(1);
    expect(h.updated).toEqual([
      { id: SESSION, trackId: OTHER, goalCriterionKeys: ["asked"] },
    ]);
  });

  it("one goal the pod did not file it into: asked in the singular", () => {
    h.read = {
      status: "choose",
      goals: [
        {
          trackId: GOAL,
          name: "First",
          projectId: "p",
          projectName: "Launch",
          criterionKeys: ["held"],
        },
      ],
    };
    show();
    expect(host.textContent).toContain(en["session.goal.chooseOne"]);
    expect(host.textContent).not.toContain(en["session.goal.choose"]);
  });

  it("nothing to say draws nothing; a failed read is said", () => {
    h.read = { status: "none" };
    show();
    expect(host.textContent).toBe("");
    act(() => root.unmount());
    host.remove();
    h.readFailed = true;
    show();
    expect(host.textContent).toContain(en["session.goal.failed"]);
  });
});

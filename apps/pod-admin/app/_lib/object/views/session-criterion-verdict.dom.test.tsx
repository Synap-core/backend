// @vitest-environment jsdom
/**
 * The owner's own grade of a criterion (`CriterionGrade`, spent branch, and
 * `CriterionVerdict`) in a real DOM, where its states can be walked.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the control says WHY it is there (the AI's checks ran out) and that the
 *    grade can be changed (rules out an unexplained Pass / Fail pair);
 *  - Fail is not sent by one press: it asks, in one sentence, with Confirm
 *    and Cancel; Cancel sends nothing (rules out a one-click Fail);
 *  - Pass is one press (the confirm is only for Fail);
 *  - after a grade the control does not vanish silently and does not stay:
 *    a receipt (toast and one line) says what was graded, and one folded
 *    "Change grade" door opens the control again (rules out silence, and a
 *    wrong Fail nobody can correct). Changing sends a second grade through the
 *    same door; the pod's side is `session-evaluations.pglite.test.ts`.
 *
 * Stood in: the tRPC client (the pod's rule is `record.ts`), the toast.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  sent: [] as unknown[],
  receipts: [] as Array<{ title: string; tone: string }>,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/sessions/x",
  useRouter: () => ({ replace() {}, push() {} }),
}));
vi.mock("../../receipt/decision-receipt-toast", () => ({
  showReceipt: (r: { title: string; tone: string }) => h.receipts.push(r),
}));
vi.mock("../../../../lib/trpc", () => {
  const utils: unknown = new Proxy(() => undefined, {
    get: () => utils,
    apply: () => Promise.resolve(),
  });
  const mutation = (onSend?: (input: unknown) => void) => ({
    useMutation: (opts?: {
      onSuccess?: (res: unknown, input: unknown) => void;
    }) => ({
      isPending: false,
      mutate: (input: unknown) => {
        onSend?.(input);
        opts?.onSuccess?.({}, input);
      },
    }),
  });
  return {
    trpc: {
      useUtils: () => utils,
      signals: {
        list: {
          useQuery: () => ({
            data: { signals: [] },
            isLoading: false,
            error: null,
            dataUpdatedAt: 1,
            refetch() {},
          }),
        },
      },
      focusSessions: {
        grade: mutation((i) => h.sent.push(i)),
        evaluate: mutation(),
        answerOutput: mutation(),
      },
    },
  };
});

import { CriterionGrade } from "./session-needs-you";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.sent.length = 0;
  h.receipts.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <CriterionGrade sessionId="s1" criterionKey="gate-is-green" spent />
    )
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const labels = () =>
  [...host.querySelectorAll("button")].map((b) => b.textContent);
const press = (label: string) =>
  act(async () => {
    const b = [...host.querySelectorAll("button")].find(
      (x) => x.textContent === label
    );
    expect(b, `the button "${label}"`).toBeTruthy();
    b!.click();
  });

describe("the owner's own grade of a spent check", () => {
  it("says why it is there, and what the grade does", () => {
    expect(host.textContent).toContain("automatic checks ran out");
    expect(host.textContent).toContain("you can change it later");
    expect(labels()).toEqual(["Pass", "Fail", "Add a note"]);
  });

  it("Fail asks first; Cancel sends nothing and goes back", async () => {
    await press("Fail");
    expect(h.sent).toEqual([]);
    expect(host.textContent).toContain("this check is not met");
    expect(labels()).toEqual(["Confirm Fail", "Cancel"]);
    await press("Cancel");
    expect(h.sent).toEqual([]);
    expect(labels()).toEqual(["Pass", "Fail", "Add a note"]);
  });

  it("Confirm Fail grades once, then a receipt says so and one Change grade door stays", async () => {
    await press("Fail");
    await press("Confirm Fail");
    expect(h.sent).toEqual([
      { sessionId: "s1", criterionKey: "gate-is-green", verdict: "fail" },
    ]);
    expect(h.receipts).toEqual([
      expect.objectContaining({
        title: "Graded Fail. You can change it.",
        tone: "success",
      }),
    ]);
    expect(host.querySelector("[data-graded=fail]")?.textContent).toBe(
      "Graded Fail. You can change it."
    );
    expect(labels()).toEqual(["Change grade"]);
  });

  it("Change grade opens the control again: a wrong Fail is corrected to Pass, and Fail still asks", async () => {
    await press("Fail");
    await press("Confirm Fail");
    await press("Change grade");
    expect(labels()).toEqual(["Pass", "Fail", "Add a note"]);
    await press("Fail");
    expect(h.sent).toHaveLength(1);
    await press("Cancel");
    await press("Pass");
    expect(h.sent.slice(1)).toEqual([
      { sessionId: "s1", criterionKey: "gate-is-green", verdict: "pass" },
    ]);
    expect(host.querySelector("[data-graded=fail]")).toBeNull();
    expect(host.querySelector("[data-graded=pass]")).toBeTruthy();
    expect(labels()).toEqual(["Change grade"]);
  });

  it("Pass is one press and is receipted too", async () => {
    await press("Pass");
    expect(h.sent).toEqual([
      { sessionId: "s1", criterionKey: "gate-is-green", verdict: "pass" },
    ]);
    expect(host.querySelector("[data-graded=pass]")).toBeTruthy();
    expect(h.receipts.map((r) => r.title)).toEqual([
      "Graded Pass. You can change it.",
    ]);
  });
});

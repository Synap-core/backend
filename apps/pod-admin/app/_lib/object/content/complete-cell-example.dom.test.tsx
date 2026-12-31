// @vitest-environment jsdom
/**
 * The one complete example the cell guide gives an author
 * (`skills/surfaces/cell-authoring.md`, "A complete cell") is drawn here, read
 * from the guide itself, by the frame's own boot script: it reads, opens a
 * record in the form the host accepts, draws another, and says a failed read
 * failed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkCellCode } from "@synap-core/types/cell-code";
import { parseCellFrameMessage } from "@synap-core/types/cell-bridge";
import { moduleFrameStatusOf } from "./module-frame";
import { runModuleFrame } from "./run-module-frame";

const GUIDE = readFileSync(
  path.resolve(
    import.meta.dirname,
    "../../../../../../skills/surfaces/cell-authoring.md"
  ),
  "utf8"
);
const EXAMPLE =
  /<!-- example:complete-cell[^>]*-->\s*```js\n([\s\S]*?)```/.exec(
    GUIDE
  )?.[1] ?? "";

const TASKS = [
  { id: "t1", title: "Call Ada" },
  { id: "t2", title: "Send the quote" },
];

const button = (root: HTMLElement, label: string) => {
  const found = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label
  );
  if (!found) throw new Error(`No button "${label}" in: ${root.textContent}`);
  return found;
};

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(Math, "random").mockReturnValue(0);
});

describe("the guide's complete cell", () => {
  it("is there, and the define-time check has nothing to say about it", () => {
    expect(EXAMPLE).toContain("export default function");
    expect(checkCellCode(EXAMPLE)).toEqual({ refusals: [], advice: [] });
  });

  it("draws a record, opens it, and draws another", async () => {
    const query = vi.fn(async () => TASKS);
    const navigate = vi.fn();
    const { statuses, root } = await runModuleFrame(EXAMPLE, {
      query,
      navigate,
    });
    expect(statuses.map(moduleFrameStatusOf)).toEqual(["ready"]);
    expect(root.textContent).toContain("Call Ada");

    await act(async () => button(root, "Open").click());
    const target = navigate.mock.calls[0]?.[0];
    // The host drops a target it does not know, with no error.
    expect(
      parseCellFrameMessage({ type: "synap:navigate", target })
    ).toMatchObject({ target: { type: "entity", id: "t1" } });

    vi.mocked(Math.random).mockReturnValue(0.9);
    await act(async () => button(root, "Draw another").click());
    expect(root.textContent).toContain("Send the quote");
  });

  it("says a failed read failed, and tries again", async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(new Error("The pod did not answer."))
      .mockResolvedValue(TASKS);
    const { root } = await runModuleFrame(EXAMPLE, { query });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      "The pod did not answer."
    );
    expect(root.textContent).not.toContain("No tasks");
    await act(async () => button(root, "Try again").click());
    expect(root.textContent).toContain("Call Ada");
  });
});

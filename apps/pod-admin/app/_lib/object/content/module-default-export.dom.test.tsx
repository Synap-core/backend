// @vitest-environment jsdom
/**
 * What pod admin's frame does with each kind of default export: the reason
 * `checkCellCode` (`@synap-core/types/cell-code`) refuses some when a cell is
 * defined. Each case runs the frame's own boot script (`run-module-frame.ts`)
 * and asks both sides: a source the check accepts must draw, one it refuses
 * for its default export must be a source the frame shows as stopped.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { checkCellCode } from "@synap-core/types/cell-code";
import { moduleFrameStatusOf } from "./module-frame";
import { runModuleFrame } from "./run-module-frame";

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

const REACT = 'import * as React from "react";\n';

describe("a module the frame cannot mount is one the check refuses", () => {
  it.each([
    [
      "plain script with onInit and no default export",
      'SynapWidget.onInit(() => { document.getElementById("root").textContent = "hi"; });',
    ],
    ["an object", "export default {};"],
    ["memo", `${REACT}export default React.memo(() => "hi");`],
    ["forwardRef", `${REACT}export default React.forwardRef(() => "hi");`],
    ["an element", `${REACT}export default React.createElement("p");`],
  ])("%s", async (_label, source) => {
    const { statuses } = await runModuleFrame(source, {
      onInit: (fn: () => void) => fn(),
    });
    expect(statuses.map(moduleFrameStatusOf)).toEqual(["failed"]);
    expect(checkCellCode(source).refusals).toHaveLength(1);
  });
});

describe("a module the check accepts is one the frame draws", () => {
  it.each([
    ["a function", 'export default function A() { return "drawn"; }'],
    ["an arrow", 'export default () => "drawn";'],
    [
      "a class",
      `${REACT}export default class A extends React.Component { render() { return "drawn"; } }`,
    ],
    [
      "what a bundler writes",
      'function a(){return "drawn"}export{a as default};',
    ],
  ])("%s", async (_label, source) => {
    const { statuses, root } = await runModuleFrame(source);
    expect(statuses.map(moduleFrameStatusOf)).toEqual(["ready"]);
    expect(root.textContent).toBe("drawn");
    expect(checkCellCode(source)).toEqual({ refusals: [], advice: [] });
  });
});

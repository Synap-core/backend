/**
 * What `checkCellCode` refuses, what it lets through, and that its list of
 * browser names holds every one the installed TypeScript declares.
 *
 * What it does NOT see: that a module it accepts really draws (pod admin's
 * `module-default-export.dom.test.tsx` runs the frame's own mount code).
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  BROWSER_GLOBAL_NAMES,
  CELL_CODE_NAMES_MAX_CHARS,
  checkCellCode,
} from "./index.js";

const refused = (source: string) =>
  checkCellCode(source).refusals.map((r) => [r.code, r.line]);
const advised = (source: string) =>
  checkCellCode(source).advice.map((a) => [a.code, a.line]);
const CLEAN = { refusals: [], advice: [] };

/**
 * The cell this check exists for, as the pod stored it on 30 Dec 2026: made by
 * the AI, saved, and stopped each time it was opened.
 */
const STORED_AND_STOPPED = `const tasks = (await window.synap.query({ op: "entities.list", params: { profileSlug: "task" } })).filter(t => t.status === "todo" || t.status === "in-progress");
let current = null;
function draw() {
  if (tasks.length === 0) { current = null; return; }
  current = tasks[Math.floor(Math.random() * tasks.length)];
}
draw();
render(
  <Card>
    {current ? (
      <>
        <Title>{current.title}</Title>
        <Dot state={current.status === "in-progress" ? "active" : "open"} /> {current.status === "in-progress" ? "In progress" : "To do"}
        <Button onClick={draw}>Draw another</Button>
        <Button onClick={() => navigate(current.id)}>Open task</Button>
      </>
    ) : (
      <Empty>No open tasks.</Empty>
    )}
  </Card>
);`;

describe("a source that is not JavaScript", () => {
  it("the stored cell that stopped: refused at its first tag, with what to write instead", () => {
    const [refusal, ...more] = checkCellCode(STORED_AND_STOPPED).refusals;
    expect(more).toEqual([]);
    expect(refusal).toMatchObject({ code: "not_javascript", line: 9 });
    expect(refusal!.message).toContain("JSX");
    expect(refusal!.fix).toContain("createElement");
  });

  it("the same cell with its tags compiled: refused for what is left", () => {
    const source =
      'import { createElement as h } from "react";\nrender(h(Card, null, h(Title)));';
    const { refusals } = checkCellCode(source);
    expect(refusals.map((r) => r.code)).toEqual([
      "no_default_export",
      "undefined_name",
      "undefined_name",
      "undefined_name",
    ]);
    const said = refusals.map((r) => r.message).join("\n");
    for (const name of ["`render`", "`Card`", "`Title`"])
      expect(said).toContain(name);
  });

  it("TypeScript and a plain typing error name their line", () => {
    expect(refused("const n: number = 1;\nexport default () => null;")).toEqual(
      [["not_javascript", 1]]
    );
    expect(refused("export default function A() {\n  return (;\n}")).toEqual([
      ["not_javascript", 2],
    ]);
  });
});

describe("the default export", () => {
  it.each([
    ["a function", "export default function A() { return null; }"],
    ["an arrow", "export default () => null;"],
    ["a class", "export default class A { render() { return null; } }"],
    ["a name", "const A = () => null;\nexport default A;"],
    ["what a bundler writes", "function a(){return null}export{a as default};"],
    ["another module's", 'export { default } from "@synap/kit";'],
    ["an import", 'import { Board } from "@synap/kit";\nexport default Board;'],
    [
      "a call that may return one",
      'import { make } from "@synap/kit";\nexport default make();',
    ],
    [
      "a name given its component later",
      "let A = null;\nA = () => null;\nexport default A;",
    ],
  ])("%s is let through", (_label, source) => {
    expect(checkCellCode(source)).toEqual(CLEAN);
  });

  it("none at all is refused, plain script included, and the fix names both forms that work", () => {
    const source =
      'SynapWidget.onInit(() => { document.body.textContent = "hi"; });';
    expect(refused(source)).toEqual([["no_default_export", null]]);
    const { fix } = checkCellCode(source).refusals[0]!;
    expect(fix).toContain("export default function");
    expect(fix).toContain("HTML page");
  });

  it.each([
    ["an object", "export default {};"],
    ["a number", "export default 1;"],
    ["a list", "export default [];"],
    ["memo", 'import { memo } from "react";\nexport default memo(() => null);'],
    [
      "React.memo",
      'import * as React from "react";\nconst A = React.memo(() => null);\nexport default A;',
    ],
    [
      "a bundled forwardRef",
      'import{forwardRef as f}from"react";var a=f(()=>null);export{a as default};',
    ],
    [
      "an element",
      'import { createElement as h } from "react";\nexport default h("p");',
    ],
  ])("%s is refused: the frame mounts functions", (_label, source) => {
    expect(refused(source).map(([code]) => code)).toEqual([
      "default_not_component",
    ]);
  });
});

describe("a name nobody defines", () => {
  const cell = (body: string) =>
    `import { createElement as h, useEffect } from "react";\nexport default function A() {\n${body}\n}`;

  it("as a component: refused wherever it is drawn, once per name", () => {
    expect(
      refused(
        cell(
          '  const row = () => h(Card);\n  return h("p", null, row(), h(Card));'
        )
      )
    ).toEqual([["undefined_name", 3]]);
  });

  it("while the module loads, or while the default component draws: refused", () => {
    expect(refused("start();\nexport default () => null;")).toEqual([
      ["undefined_name", 1],
    ]);
    expect(refused(cell("  const t = useTasks();\n  return t;"))).toEqual([
      ["undefined_name", 3],
    ]);
  });

  it("in a click, an effect or a branch: advice with the line, never a refusal", () => {
    for (const body of [
      '  return h("button", { onClick: () => navigate("x") });',
      "  useEffect(() => { refresh(); }, []); return null;",
      "  return A.ready ? show() : null;",
    ]) {
      expect(refused(cell(body))).toEqual([]);
      expect(advised(cell(body))).toEqual([["undefined_name_later", 3]]);
    }
  });

  it("tested with typeof, used inside a try, or set on window: nothing is said", () => {
    for (const body of [
      '  if (typeof process !== "undefined") process.exit(); return null;',
      "  try { probe(); } catch { /* not here */ } return null;",
      "  window.kept = 1; return kept;",
    ])
      expect(checkCellCode(cell(body))).toEqual(CLEAN);
  });

  it("what the browser, the frame, React and the source define is known", () => {
    expect(
      checkCellCode(
        `import React, { useState } from "react";
import * as kit from "@synap/kit";
const { a: { b }, ...rest } = kit;
export * as more from "@synap/kit";
export { Row as TaskRow } from "@synap/kit";
class Store { #n = 0; get n() { return this.#n; } }
label: for (const x of [1]) { if (x) break label; }
export default function A({ size = 1, ...more }) {
  const [n] = useState(() => new Store().n);
  if (n === undefined || globalThis.closed || arguments.length > 9) return null;
  SynapWidget.toast("x"); synap.opens; crypto.randomUUID(); requestAnimationFrame(() => {});
  return React.createElement(kit.SpatialButton, { ...more, ...rest, n, size, b, k: { Card: 1 }.Card });
}`
      )
    ).toEqual(CLEAN);
  });

  it("knows every name TypeScript's browser and ECMAScript libraries declare", () => {
    const dir = path.dirname(
      createRequire(import.meta.url).resolve("typescript")
    );
    const declared = new Set<string>();
    for (const file of readdirSync(dir)) {
      if (!/^lib\..*\.d\.ts$/.test(file) || /webworker|scripthost/.test(file))
        continue;
      const lib = ts.createSourceFile(
        file,
        readFileSync(path.join(dir, file), "utf8"),
        ts.ScriptTarget.Latest
      );
      for (const s of lib.statements) {
        if (ts.isVariableStatement(s))
          for (const d of s.declarationList.declarations)
            declared.add((d.name as ts.Identifier).text);
        else if (
          (ts.isFunctionDeclaration(s) ||
            ts.isClassDeclaration(s) ||
            ts.isModuleDeclaration(s)) &&
          s.name
        )
          declared.add(s.name.text);
      }
    }
    expect(declared.size).toBeGreaterThan(800);
    expect([...declared].filter((n) => !BROWSER_GLOBAL_NAMES.has(n))).toEqual(
      []
    );
  });
});

describe("a very large source", () => {
  it("over the limit: parsed, its names not read, and it says so", () => {
    const filler = `/*${"x".repeat(CELL_CODE_NAMES_MAX_CHARS)}*/`;
    const source = `${filler}\nstart();\nexport default () => null;`;
    expect(refused(source)).toEqual([]);
    expect(advised(source)).toEqual([["names_not_checked", null]]);
    expect(refused(`${filler}\nexport default 1;`)).toEqual([
      ["default_not_component", 2],
    ]);
  });

  it("nested deeper than the parser follows: let through, not an error", () => {
    const deep = `export default () => ${"[".repeat(200_000)}${"]".repeat(200_000)};`;
    expect(checkCellCode(deep)).toEqual(CLEAN);
  });
});

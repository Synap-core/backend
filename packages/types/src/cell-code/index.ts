/**
 * Whether a `frame` cell's module can draw at all: the second half of the
 * define-time check. `checkCellSource` (`../renderables/cell-source-checks`)
 * reads what a source LOADS, as text; this reads what it IS, as a parsed
 * module. Run by the pod's one cell writer and the doors that file a cell
 * proposal (`assertCellSourceMounts`, `@synap/api`). Its own subpath, so an
 * app that imports `renderables` does not load a parser.
 *
 * Nothing compiles a stored cell: the frame imports the source as written and
 * mounts its default export as a React component
 * (`../cell-bridge/module-frame.ts`). So it refuses:
 *   - a source that is not JavaScript (JSX and TypeScript included);
 *   - no default export, or one the frame cannot mount (a value, an element,
 *     what `memo` / `forwardRef` / `lazy` return: the frame mounts functions);
 *   - a name nobody defines, where it stops the cell: used as a component, or
 *     used while the module loads or its default component draws.
 *
 * A name nobody defines anywhere else (a click handler, a helper, a branch) is
 * ADVICE: a bundled library may name a browser feature this file does not
 * know, behind its own test. Not said at all: a name the source tests with
 * `typeof`, or uses inside a `try`.
 *
 * It cannot see: a component that is undefined at run time, a crash on real
 * data, a value changed without a redraw.
 */

import * as acorn from "acorn";
import * as acornWalk from "acorn-walk";
import { collectPatternNames } from "../skill-code/index.js";
import type { CellSourceFinding } from "../renderables/cell-source-checks.js";
import { BROWSER_GLOBAL_NAMES } from "./browser-globals.js";

export { BROWSER_GLOBAL_NAMES } from "./browser-globals.js";

/** Why a module cannot draw. */
export type CellCodeRefusalCode =
  | "not_javascript"
  | "no_default_export"
  | "default_not_component"
  | "undefined_name";

/** What may stop later, never a refusal. */
export type CellCodeAdviceCode = "undefined_name_later" | "names_not_checked";

export interface CellCodeCheck {
  refusals: CellSourceFinding<CellCodeRefusalCode>[];
  advice: CellSourceFinding<CellCodeAdviceCode>[];
}

/** Above this many characters the names are not read (the parse still is). */
export const CELL_CODE_NAMES_MAX_CHARS = 1_000_000;

/** At most this many names are reported, each once. */
const MAX_NAMES = 5;

/**
 * What the frame itself puts on `window` (`../cell-bridge/frame-sdks.ts`), and
 * what the language has without any library declaring it.
 */
const FRAME_AND_LANGUAGE_NAMES: ReadonlySet<string> = new Set([
  "SynapWidget",
  "synap",
  "SynapView",
  "createSynapView",
  "arguments",
  "globalThis",
  "undefined",
]);

const ELEMENT_FACTORIES: ReadonlySet<string> = new Set([
  "createElement",
  "jsx",
  "jsxs",
  "jsxDEV",
]);
/** React calls whose result is a component the frame does not mount. */
const COMPONENT_WRAPPERS: ReadonlySet<string> = new Set([
  "memo",
  "forwardRef",
  "lazy",
]);

const FIX = {
  not_javascript:
    "The frame runs the source as written: nothing compiles JSX or TypeScript. Write plain JavaScript with `createElement` from react, or build the source first (`synap cell build <entry>`).",
  no_default_export:
    "Default-export a React component (`export default function MyCell() { … }`), or write the cell as an HTML page (a source that opens with `<`), which runs plain inline script.",
  default_not_component:
    "Default-export the component function itself: `export default function MyCell() { … }`. To keep a `memo` or `forwardRef` component, draw it inside that function.",
  undefined_name:
    "Import it from react or @synap/kit, or define it in the source. The frame gives a cell only `SynapWidget` (and `synap`): no `render`, no `navigate`, no ready-made Card or Button. The frame draws the default export; `SynapWidget.navigate(...)` opens a record.",
  names_not_checked: "Nothing to do if the cell draws.",
} as const;

type Node = acorn.Node & Record<string, unknown>;

const isFunction = (n: Node): boolean =>
  n.type === "FunctionDeclaration" ||
  n.type === "FunctionExpression" ||
  n.type === "ArrowFunctionExpression";

/** `memo` in `memo(x)`, `React.memo(x)`; null for any other callee. */
function calleeName(call: Node): string | null {
  const callee = call.callee as Node;
  if (callee.type === "Identifier") return callee.name as string;
  if (callee.type === "MemberExpression" && !callee.computed)
    return (callee.property as Node).name as string;
  return null;
}

interface ModuleShape {
  /** What the default export is: the node when the source shows it. */
  defaultExport: Node | null;
  hasDefault: boolean;
  /** Local name -> the name it was imported as. */
  imported: Map<string, string>;
}

/**
 * The module's imports and default export, from its top level. The walker does
 * not visit export specifiers, and `export { X as default }` is what every
 * bundler writes.
 */
function readShape(program: Node): ModuleShape {
  const imported = new Map<string, string>();
  const declared = new Map<string, Node>();
  let defaultExport: Node | null = null;
  let hasDefault = false;
  for (const statement of program.body as Node[]) {
    if (statement.type === "ImportDeclaration") {
      for (const s of statement.specifiers as Node[]) {
        const from = s.imported as Node | undefined;
        imported.set(
          (s.local as Node).name as string,
          (from?.name ?? from?.value ?? "") as string
        );
      }
    }
    if (statement.type === "ExportDefaultDeclaration") {
      hasDefault = true;
      defaultExport = statement.declaration as Node;
    }
    if (statement.type === "ExportNamedDeclaration") {
      for (const s of statement.specifiers as Node[]) {
        const as = s.exported as Node;
        if ((as.name ?? as.value) !== "default") continue;
        hasDefault = true;
        // `export { default } from "x"`: another module's, unknown here.
        defaultExport = statement.source ? null : (s.local as Node);
      }
    }
    const own = (statement.declaration as Node | undefined) ?? statement;
    if (own.type === "FunctionDeclaration" || own.type === "ClassDeclaration") {
      const id = own.id as Node | null;
      if (id) declared.set(id.name as string, own);
    }
    if (own.type === "VariableDeclaration") {
      for (const d of own.declarations as Node[]) {
        const id = d.id as Node;
        const init = d.init as Node | null;
        // A `let x = null` may be given its component later: only what is
        // already a function or a call says what the name holds.
        const settled =
          own.kind === "const" ||
          (init && (isFunction(init) || init.type === "CallExpression"));
        if (id.type === "Identifier" && init && settled)
          declared.set(id.name as string, init);
      }
    }
  }
  // Follow names to what they are (`const a = b` chains are short: bounded).
  for (let i = 0; i < 10 && defaultExport?.type === "Identifier"; i++) {
    const next = declared.get(defaultExport.name as string);
    if (!next) break;
    defaultExport = next;
  }
  return { defaultExport, hasDefault, imported };
}

/** Why the frame cannot mount this default export, or null when it may. */
function unmountable(node: Node, imported: Map<string, string>): string | null {
  switch (node.type) {
    case "Literal":
    case "TemplateLiteral":
      return "a value";
    case "ObjectExpression":
      return "an object";
    case "ArrayExpression":
      return "a list";
    case "CallExpression": {
      const name = calleeName(node);
      if (!name) return null;
      const direct = (node.callee as Node).type === "Identifier";
      const called = direct ? imported.get(name) : name;
      if (called && COMPONENT_WRAPPERS.has(called))
        return `what \`${called}\` returns`;
      if (called && ELEMENT_FACTORIES.has(called)) return "an element";
      return null;
    }
    default:
      return null;
  }
}

/** An identifier that names a property, a label or an export, not a variable. */
function isNotVariable(node: Node, parent: Node | undefined): boolean {
  if (!parent) return false;
  switch (parent.type) {
    case "MemberExpression":
      return parent.property === node && !parent.computed;
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return parent.key === node && !parent.computed && parent.value !== node;
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return parent.label === node;
    case "ExportAllDeclaration":
    case "ExportNamedDeclaration":
    case "ExportSpecifier":
      return true;
    default:
      return false;
  }
}

/** Whether the code at the end of `path` runs only when some test allows it. */
function isConditional(path: Node[]): boolean {
  return path.some((n, i) => {
    const child = path[i + 1];
    if (!child) return false;
    switch (n.type) {
      case "IfStatement":
      case "ConditionalExpression":
      case "WhileStatement":
        return child !== n.test;
      case "LogicalExpression":
        return child === n.right;
      case "AssignmentPattern":
        return child === n.right;
      case "SwitchCase":
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement":
      case "ChainExpression":
        return true;
      default:
        return false;
    }
  });
}

interface FreeName {
  index: number;
  /** Used where it stops the cell, not only where it might. */
  stops: boolean;
}

/** Every name the module uses that neither it, the browser nor the frame defines. */
function freeNames(program: Node, shape: ModuleShape): Map<string, FreeName> {
  const bound = new Set(shape.imported.keys());
  const guarded = new Set<string>();
  const used = new Map<string, FreeName>();
  const factories = new Set(ELEMENT_FACTORIES);
  for (const [local, name] of shape.imported)
    if (ELEMENT_FACTORIES.has(name)) factories.add(local);

  // First what is defined, anywhere: a name bound in one scope and used in
  // another is let through rather than guessed at.
  acornWalk.full(program, (visited) => {
    const n = visited as Node;
    if (n.type === "VariableDeclarator") {
      collectPatternNames(n.id as Node, bound);
      const init = n.init as Node | null;
      // `const h = React.createElement`
      if (
        (n.id as Node).type === "Identifier" &&
        init?.type === "MemberExpression" &&
        ELEMENT_FACTORIES.has((init.property as Node).name as string)
      )
        factories.add((n.id as Node).name as string);
    } else if (isFunction(n)) {
      if (n.id) bound.add((n.id as Node).name as string);
      for (const p of n.params as Node[]) collectPatternNames(p, bound);
    } else if (n.type === "ClassDeclaration" || n.type === "ClassExpression") {
      if (n.id) bound.add((n.id as Node).name as string);
    } else if (n.type === "CatchClause") {
      collectPatternNames(n.param as Node | null, bound);
    } else if (n.type === "AssignmentExpression") {
      // `window.x = …` defines `x`.
      const left = n.left as Node;
      const holder = left.object as Node | undefined;
      if (
        left.type === "MemberExpression" &&
        !left.computed &&
        ["window", "globalThis", "self"].includes(holder?.name as string)
      )
        bound.add((left.property as Node).name as string);
    } else if (n.type === "UnaryExpression" && n.operator === "typeof") {
      const tested = n.argument as Node;
      if (tested.type === "Identifier") guarded.add(tested.name as string);
    }
  });

  acornWalk.fullAncestor(program, (visited, _state, ancestors) => {
    const n = visited as Node;
    if (n.type !== "Identifier") return;
    const name = n.name as string;
    if (
      bound.has(name) ||
      guarded.has(name) ||
      BROWSER_GLOBAL_NAMES.has(name) ||
      FRAME_AND_LANGUAGE_NAMES.has(name)
    )
      return;
    const path = ancestors as Node[];
    const parent = path[path.length - 2];
    if (isNotVariable(n, parent)) return;
    if (
      path.some(
        (a, i) =>
          a.type === "TryStatement" && a.handler && a.block === path[i + 1]
      )
    )
      return;

    const asComponent =
      parent?.type === "CallExpression" &&
      (parent.arguments as Node[])[0] === n &&
      factories.has(calleeName(parent) ?? "");
    const functions = path.filter(isFunction);
    const draws =
      functions.length === 0 ||
      (functions.length === 1 && functions[0] === shape.defaultExport);
    const stops = asComponent || (draws && !isConditional(path));

    const seen = used.get(name);
    if (!seen) used.set(name, { index: n.start, stops });
    else if (stops && !seen.stops) used.set(name, { index: n.start, stops });
  });
  return used;
}

const lineOf = (source: string, index: number): number =>
  acorn.getLineInfo(source, index).line;

/** Read a `frame` cell's module: what stops it drawing, and what may later. */
export function checkCellCode(source: string): CellCodeCheck {
  const refusals: CellCodeCheck["refusals"] = [];
  const advice: CellCodeCheck["advice"] = [];
  try {
    let program: Node;
    try {
      program = acorn.parse(source, {
        ecmaVersion: "latest",
        sourceType: "module",
      }) as Node;
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      // Nested deeper than the parser follows: not read, so never refused.
      if (err.message.startsWith("Not enough stack space"))
        return { refusals, advice };
      const at = err as SyntaxError & { pos?: number };
      const line = lineOf(source, at.pos ?? 0);
      const isTag = /^<[A-Za-z>]/.test(source.slice(at.pos ?? 0));
      refusals.push({
        code: "not_javascript",
        line,
        message: isTag
          ? `Line ${line} is JSX, which the frame cannot run.`
          : `Line ${line} is not valid JavaScript: ${err.message.replace(/ \(\d+:\d+\)$/, "")}.`,
        fix: FIX.not_javascript,
      });
      return { refusals, advice };
    }

    const shape = readShape(program);
    if (!shape.hasDefault) {
      refusals.push({
        code: "no_default_export",
        line: null,
        message:
          "The source has no default export, so the frame has nothing to draw.",
        fix: FIX.no_default_export,
      });
    } else if (shape.defaultExport) {
      const what = unmountable(shape.defaultExport, shape.imported);
      if (what) {
        const line = lineOf(source, shape.defaultExport.start);
        refusals.push({
          code: "default_not_component",
          line,
          message: `Line ${line}: the default export is ${what}, not a component function.`,
          fix: FIX.default_not_component,
        });
      }
    }

    if (source.length > CELL_CODE_NAMES_MAX_CHARS) {
      advice.push({
        code: "names_not_checked",
        line: null,
        message:
          "The source is over 1 MB, so the names it uses were not checked: open the cell once to see it draw.",
        fix: FIX.names_not_checked,
      });
      return { refusals, advice };
    }

    let stopping = 0;
    let later = 0;
    for (const [name, { index, stops }] of freeNames(program, shape)) {
      if (stops ? ++stopping > MAX_NAMES : ++later > MAX_NAMES) continue;
      const line = lineOf(source, index);
      if (stops)
        refusals.push({
          code: "undefined_name",
          line,
          message: `Line ${line} uses \`${name}\`, which nothing defines: the cell stops there.`,
          fix: FIX.undefined_name,
        });
      else
        advice.push({
          code: "undefined_name_later",
          line,
          message: `Line ${line} uses \`${name}\`, which nothing in the source defines: the cell stops if it gets there.`,
          fix: FIX.undefined_name,
        });
    }
    return { refusals, advice };
  } catch (err) {
    // The same, met by the walk instead of the parser.
    if (err instanceof RangeError) return { refusals: [], advice: [] };
    throw err;
  }
}

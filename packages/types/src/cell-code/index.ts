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
 * The calls to the host are read too, in a module and in an HTML page's inline
 * scripts (`checkPageCode`): a write the frame has no name for is refused (it
 * can never be made), an older or unanswered call is advice with what to use.
 * Only on an object followed back to the frame's bridge (`SynapWidget`,
 * `window.synap`, or a name that only ever holds it).
 *
 * It cannot see: a component that is undefined at run time, a crash on real
 * data, a value changed without a redraw.
 */

import * as acorn from "acorn";
import * as acornWalk from "acorn-walk";
import { collectPatternNames } from "../skill-code/index.js";
import type { CellSourceFinding } from "../renderables/cell-source-checks.js";
import { frameInlineScripts } from "../cell-bridge/network-loads.js";
import {
  CELL_BRIDGE_WRITE_OPS,
  isCellBridgeWriteOp,
} from "../cell-bridge/write-ops.js";
import { BROWSER_GLOBAL_NAMES } from "./browser-globals.js";

export { BROWSER_GLOBAL_NAMES } from "./browser-globals.js";

/** Why a module cannot draw. */
export type CellCodeRefusalCode =
  | "not_javascript"
  | "no_default_export"
  | "default_not_component"
  | "undefined_name"
  | "unknown_write";

/** What may stop later, never a refusal. */
export type CellCodeAdviceCode =
  | "undefined_name_later"
  | "names_not_checked"
  | "older_call"
  | "unanswered_call"
  | "page_write";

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
    "Import it from react or @synap/kit, or define it in the source. The frame gives a cell only `SynapWidget` (and `synap`): no `render`, no `navigate`, no ready-made Card or Button. The frame draws the default export.",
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

const BRIDGE_NAMES: ReadonlySet<string> = new Set([
  "SynapWidget",
  "synap",
  "SynapView",
]);
const OPEN_FIX =
  'Write `window.synap.open(kind, id)`, from a click: `window.synap.open("entity", id)` opens a record.';
const OLDER_CALLS: ReadonlySet<string> = new Set(["navigate", "openPanel"]);
/** What pod admin does nothing with, and what to do instead. */
const UNANSWERED_CALLS: Readonly<Record<string, string>> = {
  toast: "Show the message in the cell itself.",
  updateContext: "Leave it out: no page listens to it.",
};
/** The same, from an HTML page only. */
const UNANSWERED_IN_PAGE: Readonly<Record<string, string>> = {
  ...UNANSWERED_CALLS,
  onUpdate: "Leave it out: nothing calls it in an HTML page.",
};

/** The frame's bridge, however the source names it. */
function bridgeReader(program: Node): (n: Node | null | undefined) => boolean {
  // How many times each name is bound: one that also names something else
  // (a minifier reuses letters) is not followed.
  const bindings = new Map<string, number>();
  const holds = new Map<string, number>();
  const answers = new Map<string, number>();
  const isBridge = (n: Node | null | undefined): boolean => {
    if (!n) return false;
    switch (n.type) {
      case "Identifier":
        return BRIDGE_NAMES.has(n.name as string)
          ? !bindings.has(n.name as string)
          : isOnly(holds, n.name as string);
      case "MemberExpression":
        return (
          !n.computed &&
          ["window", "globalThis", "self"].includes(
            (n.object as Node).name as string
          ) &&
          BRIDGE_NAMES.has((n.property as Node).name as string)
        );
      case "ChainExpression":
        return isBridge(n.expression as Node);
      case "LogicalExpression":
        return isBridge(n.left as Node) || isBridge(n.right as Node);
      case "ConditionalExpression":
        return isBridge(n.consequent as Node) || isBridge(n.alternate as Node);
      case "CallExpression":
        return (
          (n.callee as Node).type === "Identifier" &&
          isOnly(answers, (n.callee as Node).name as string)
        );
      default:
        return false;
    }
  };
  const isOnly = (as: Map<string, number>, name: string) =>
    as.has(name) && as.get(name) === bindings.get(name);
  const count = (map: Map<string, number>, name: string) =>
    map.set(name, (map.get(name) ?? 0) + 1);
  const bind = (pattern: Node | null) => {
    const names = new Set<string>();
    collectPatternNames(pattern, names);
    for (const name of names) count(bindings, name);
  };
  const answer = (fn: Node): Node | null => {
    const body = fn.body as Node;
    if (body.type !== "BlockStatement") return body;
    const [only, ...more] = body.body as Node[];
    return only?.type === "ReturnStatement" && more.length === 0
      ? (only.argument as Node | null)
      : null;
  };
  const found: Array<() => void> = [];
  acornWalk.full(program, (visited) => {
    const n = visited as Node;
    if (n.type === "VariableDeclarator") {
      bind(n.id as Node);
      const id = n.id as Node;
      const init = n.init as Node | null;
      if (id.type !== "Identifier" || !init) return;
      const name = id.name as string;
      if (isFunction(init))
        found.push(() => isBridge(answer(init)) && count(answers, name));
      else found.push(() => isBridge(init) && count(holds, name));
    } else if (isFunction(n)) {
      for (const p of n.params as Node[]) bind(p);
      if (n.type === "FunctionDeclaration" && n.id) {
        const name = (n.id as Node).name as string;
        count(bindings, name);
        found.push(() => isBridge(answer(n)) && count(answers, name));
      }
    } else if (n.type === "AssignmentExpression") {
      if ((n.left as Node).type === "Identifier") bind(n.left as Node);
    }
  });
  for (const read of found) read();
  return isBridge;
}

/** What the source asks of its host that the host does not do. Each once. */
function readHostCalls(
  program: Node,
  page: boolean,
  lineAt: (index: number) => number,
  out: CellCodeCheck
): void {
  const isBridge = bridgeReader(program);
  const unanswered = page ? UNANSWERED_IN_PAGE : UNANSWERED_CALLS;
  const said = new Set<string>();
  acornWalk.full(program, (visited) => {
    const n = visited as Node;
    if (n.type !== "CallExpression") return;
    const callee = n.callee as Node;
    if (callee.type !== "MemberExpression" || callee.computed) return;
    const call = (callee.property as Node).name as string;
    const asked = (n.arguments as Node[])[0];
    const op =
      call === "mutate" &&
      asked?.type === "Literal" &&
      typeof asked.value === "string"
        ? asked.value
        : null;
    const older = OLDER_CALLS.has(call);
    const instead = Object.hasOwn(unanswered, call) ? unanswered[call] : null;
    if (!older && !instead && op === null) return;
    const known = op !== null && isCellBridgeWriteOp(op);
    if (known && !page) return;
    const key = known ? "mutate" : `${call} ${op ?? ""}`;
    if (said.has(key) || !isBridge(callee.object as Node)) return;
    said.add(key);
    const line = lineAt((callee.property as Node).start);
    if (older)
      out.advice.push({
        code: "older_call",
        line,
        message: `Line ${line} calls \`${call}\`, an older way to open something.`,
        fix: OPEN_FIX,
      });
    else if (instead)
      out.advice.push({
        code: "unanswered_call",
        line,
        message: `Line ${line} calls \`${call}\`, which does nothing in pod admin.`,
        fix: instead,
      });
    else if (known)
      out.advice.push({
        code: "page_write",
        line,
        message: `Line ${line} changes data from an HTML page, which may only read in pod admin.`,
        fix: "Write the cell as an ES module that default-exports a React component: that one may ask for a change.",
      });
    else
      out.refusals.push({
        code: "unknown_write",
        line,
        message: `Line ${line} asks for the change \`${op}\`, which no frame can make: it is denied every time.`,
        fix: writeFix(op!),
      });
  });
}

/** The name the frame has for a write named as another door names it. */
function writeFix(op: string): string {
  const bare = op.replace(/^(?:pod__|synap_)/, "");
  const name = bare === "link_entities" ? "create_relation" : bare;
  return isCellBridgeWriteOp(name)
    ? `Write \`mutate("${name}", …)\` with { ${Object.keys(CELL_BRIDGE_WRITE_OPS[name]).join(", ")} }.`
    : "Use a change a frame has: `create_entity`, `update_entity`, `delete_entity`, `create_relation`, `run_playbook` or `run_capability`.";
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
      }) as unknown as Node;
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

    readHostCalls(program, false, (i) => lineOf(source, i), {
      refusals,
      advice,
    });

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

/** A script a browser does not run: its type is neither JavaScript nor a module. */
const NOT_RUN =
  /\btype\s*=\s*["']?(?!module\b|text\/javascript|application\/javascript)[^"'\s>]/i;
const IS_MODULE = /\btype\s*=\s*["']?module\b/i;

/**
 * Read an HTML page's inline scripts for the calls its host does not do. A
 * script that does not parse, or a page over the limit, is not read.
 */
export function checkPageCode(html: string): CellCodeCheck {
  const out: CellCodeCheck = { refusals: [], advice: [] };
  if (html.length > CELL_CODE_NAMES_MAX_CHARS) return out;
  const said = new Set<string>();
  for (const { attrs, body, bodyAt } of frameInlineScripts(html)) {
    if (NOT_RUN.test(attrs) || !body.trim()) continue;
    const found: CellCodeCheck = { refusals: [], advice: [] };
    try {
      const program = acorn.parse(body, {
        ecmaVersion: "latest",
        sourceType: IS_MODULE.test(attrs) ? "module" : "script",
      }) as unknown as Node;
      readHostCalls(program, true, (i) => lineOf(html, bodyAt + i), found);
    } catch (err) {
      if (err instanceof SyntaxError || err instanceof RangeError) continue;
      throw err;
    }
    const first = (f: CellSourceFinding) => {
      const key = `${f.code} ${f.message.replace(/^Line \d+/, "")}`;
      return !said.has(key) && Boolean(said.add(key));
    };
    out.refusals.push(...found.refusals.filter(first));
    out.advice.push(...found.advice.filter(first));
  }
  return out;
}

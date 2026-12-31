/**
 * What `no-ai-call-from-a-screen.test.ts` reads: the pod's procedures that run
 * a model, derived from the routers the pod serves, and where a pod admin
 * source calls one or carries words written for a model. Syntax only (the
 * TypeScript parser, no types).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";

/** How many calls away from the procedure the model may be asked. */
const DEPTH = 3;

interface Parsed {
  /** The file's own top-level functions and values. */
  own: Map<string, ts.Node>;
  /** An imported or re-exported name: its file, and its name there. */
  from: Map<string, [file: string, name: string]>;
}

const parsed = new Map<string, Parsed>();

function parse(file: string): Parsed {
  const known = parsed.get(file);
  if (known) return known;
  const own: Parsed["own"] = new Map();
  const from: Parsed["from"] = new Map();
  const at = (path: string) =>
    resolve(dirname(file), path).replace(/\.js$/, ".ts");
  const source = sourceOf(file, readFileSync(file, "utf8"));
  for (const s of source.statements) {
    if (ts.isFunctionDeclaration(s) && s.name) own.set(s.name.text, s);
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer)
          own.set(d.name.text, d.initializer);
    if (!ts.isImportDeclaration(s) && !ts.isExportDeclaration(s)) continue;
    const path = s.moduleSpecifier && textOf(s.moduleSpecifier);
    if (!path?.startsWith(".")) continue;
    const names = ts.isImportDeclaration(s)
      ? s.importClause?.namedBindings
      : s.exportClause;
    if (names && (ts.isNamedImports(names) || ts.isNamedExports(names)))
      for (const e of names.elements)
        from.set(e.name.text, [at(path), (e.propertyName ?? e.name).text]);
  }
  // `const { x } = await import("./y.js")`, wherever it stands.
  visit(source, (n) => {
    if (!ts.isVariableDeclaration(n) || !ts.isObjectBindingPattern(n.name))
      return;
    const call = n.initializer && bare(n.initializer);
    if (!call || !ts.isCallExpression(call)) return;
    if (call.expression.kind !== ts.SyntaxKind.ImportKeyword) return;
    const path = call.arguments[0] && textOf(call.arguments[0]);
    if (!path?.startsWith(".")) return;
    for (const e of n.name.elements)
      from.set(e.name.getText(), [at(path), boundName(e)]);
  });
  const result = { own, from };
  parsed.set(file, result);
  return result;
}

const sourceOf = (name: string, code: string) =>
  ts.createSourceFile(
    name,
    code,
    ts.ScriptTarget.Latest,
    true,
    name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

function visit(node: ts.Node, see: (n: ts.Node) => void): void {
  see(node);
  ts.forEachChild(node, (n) => visit(n, see));
}

/** The expression without its parentheses, casts, `!` and `await`. */
function bare(node: ts.Expression): ts.Expression {
  let e = node;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isAwaitExpression(e)
  )
    e = e.expression;
  return e;
}

const textOf = (n: ts.Node): string | null =>
  ts.isStringLiteralLike(n) ? n.text : null;

const boundName = (e: ts.BindingElement): string => {
  const name = e.propertyName ?? e.name;
  return textOf(name) ?? name.getText();
};

/** `a.b` and `a["b"]`: the object and the name read on it. */
function member(node: ts.Node): { of: ts.Expression; name: string } | null {
  if (ts.isPropertyAccessExpression(node))
    return { of: bare(node.expression), name: node.name.text };
  if (ts.isElementAccessExpression(node)) {
    const name = textOf(node.argumentExpression);
    return name === null ? null : { of: bare(node.expression), name };
  }
  return null;
}

/** The last name of `a.b.c`, or the identifier itself. */
const lastName = (e: ts.Expression): string | null =>
  member(e)?.name ?? (ts.isIdentifier(e) ? e.text : null);

/** Follows a name to where it is written, through imports and re-exports. */
function find(file: string, name: string): [string, ts.Node] | null {
  let [at, as] = [file, name];
  for (let hops = 0; hops < 5; hops++) {
    if (!existsSync(at)) return null;
    const { own, from } = parse(at);
    const node = own.get(as);
    if (node) return [at, node];
    const next = from.get(as);
    if (!next) return null;
    [at, as] = next;
  }
  return null;
}

/** The AI service's calls that end in a model, by what they are not. */
const NO_ANSWER_FROM_A_MODEL = new Set([
  "healthCheck", // is it up
  "transcriptionStatus", // which speech engines it has
  "transcribe", // the person's own voice, typed
  "generateEmbedding", // numbers for search, no words
]);

/** The public methods of the client the pod asks the AI service with. */
export function modelMethods(clientFile: string): Set<string> {
  const out = new Set<string>();
  visit(sourceOf(clientFile, readFileSync(clientFile, "utf8")), (n) => {
    if (!ts.isClassDeclaration(n) || n.name?.text !== "IntelligenceHubClient")
      return;
    for (const m of n.members) {
      if (!ts.isMethodDeclaration(m)) continue;
      const kinds = m.modifiers?.map((x) => x.kind) ?? [];
      if (kinds.includes(ts.SyntaxKind.PrivateKeyword)) continue;
      if (!kinds.includes(ts.SyntaxKind.AsyncKeyword)) continue;
      const name = m.name.getText();
      if (!NO_ANSWER_FROM_A_MODEL.has(name)) out.add(name);
    }
  });
  return out;
}

function asksAModel(
  node: ts.Node,
  file: string,
  methods: ReadonlySet<string>,
  depth = DEPTH,
  seen = new Set<ts.Node>()
): boolean {
  let asks = false;
  visit(node, (n) => {
    if (asks || !ts.isCallExpression(n)) return;
    const callee = bare(n.expression);
    const read = member(callee);
    if (read && methods.has(read.name)) {
      if (/client$/i.test(lastName(read.of) ?? "")) asks = true;
    } else if (ts.isIdentifier(callee) && depth > 0) {
      const target = find(file, callee.text);
      if (!target || seen.has(target[1])) return;
      seen.add(target[1]);
      asks = asksAModel(target[1], target[0], methods, depth - 1, seen);
    }
  });
  return asks;
}

/**
 * Every procedure `rootFile`'s `coreRouter` serves, by its path, and whether
 * it asks a model. `unread`: a router this could not follow.
 */
export function procedures(
  rootFile: string,
  methods: ReadonlySet<string>
): { all: string[]; model: string[]; unread: string[] } {
  const all: string[] = [];
  const model: string[] = [];
  const unread: string[] = [];
  const walk = (node: ts.Node, file: string, path: string): void => {
    if (ts.isIdentifier(node)) {
      const target = find(file, node.text);
      if (target) walk(target[1], target[0], path);
      else unread.push(path);
    } else if (
      ts.isCallExpression(node) &&
      /^(router|mergeRouters)$/.test(node.expression.getText())
    ) {
      for (const a of node.arguments) walk(a, file, path);
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        const name = p.name && `${path}${path && "."}${p.name.getText()}`;
        if (ts.isPropertyAssignment(p)) walk(p.initializer, file, name!);
        else if (ts.isShorthandPropertyAssignment(p)) walk(p.name, file, name!);
        else if (ts.isSpreadAssignment(p)) walk(p.expression, file, path);
        else unread.push(name ?? path);
      }
    } else {
      all.push(path);
      if (asksAModel(node, file, methods)) model.push(path);
    }
  };
  walk(ts.factory.createIdentifier("coreRouter"), rootFile, "");
  return { all, model, unread };
}

const CLIENT_CALL =
  /^(use|ensure|prefetch|fetch)?(Suspense|Infinite)?(mutat(e|eAsync|ion|ionOptions)|query|queryOptions|fetch|prefetch|ensureData)$/i;

/** Which of `refused` (`router.procedure`) this source calls. */
export function callsIn(
  key: string,
  code: string,
  refused: readonly string[],
  all: readonly string[]
): string[] {
  const source = sourceOf(key, code);
  // `const w = trpc.widgetDefinitions`: `w` stands for that name.
  const alias = new Map<string, string>();
  visit(source, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      const read = n.initializer && member(bare(n.initializer));
      if (read) alias.set(n.name.text, read.name);
    }
    if (ts.isBindingElement(n) && ts.isIdentifier(n.name))
      alias.set(n.name.text, boundName(n));
  });
  const named = (e: ts.Expression) =>
    ts.isIdentifier(e) ? (alias.get(e.text) ?? null) : lastName(e);
  const wanted = refused.map((path) => {
    const parts = path.split(".");
    const proc = parts.pop()!;
    const single = all.filter((p) => p.endsWith(`.${proc}`)).length === 1;
    return {
      path,
      proc,
      router: parts.pop()!,
      single,
      // A made-up word of one procedure only: reading it is calling it.
      own: single && /[a-z][A-Z]/.test(proc),
    };
  });
  const found = new Set<string>();
  visit(source, (n) => {
    const text =
      ts.isStringLiteralLike(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n)
        ? n.text
        : null;
    const read = member(n);
    const bound = ts.isBindingElement(n) ? boundName(n) : null;
    if (text === null && !read && bound === null) return;
    for (const { path, proc, router, single, own } of wanted) {
      if (text !== null) {
        if (text.includes(path) || (own && text === proc)) found.add(path);
        continue;
      }
      if (read?.name !== proc && bound !== proc) continue;
      if (own) found.add(path);
      else if (read) {
        if (named(read.of) === router) found.add(path);
        // `cap.structure.mutate(…)`, `cap` made in another file.
        const next = member(n.parent);
        if (
          single &&
          ts.isIdentifier(read.of) &&
          !alias.has(read.of.text) &&
          next &&
          CLIENT_CALL.test(next.name)
        )
          found.add(path);
      } else {
        const holder = n.parent.parent;
        const of = ts.isBindingElement(holder)
          ? boundName(holder)
          : ts.isVariableDeclaration(holder) && holder.initializer
            ? named(bare(holder.initializer))
            : null;
        if (of === router) found.add(path);
      }
    }
  });
  return [...found].sort();
}

/** An AI company's library, or the pod's own client of its AI service. */
const AI_LIBRARY =
  /^(@anthropic-ai\/|openai$|openai\/|@ai-sdk\/|ai$|ai\/|@google\/gen|@mistralai\/|@synap\/intelligence-client)/;
/** Where a model is asked over HTTP. */
const AI_ADDRESS = /\/v1\/(chat\/completions|messages|responses|completions)\b/;
/** Words that only make sense said to a model. */
const TO_A_MODEL = [
  /\byou are (an?|the) [^.\n]{0,60}\b(assistant|agent|expert|AI|model|bot|designer|writer|developer|engineer|analyst)\b/i,
  /\b(return|respond|reply|answer|output)( with)? only\b[^.\n]{0,60}\b(json|code|html|markdown|text|prose)\b/i,
  /\b(fenced|single) code block\b/i,
  /\bno prose (before|after|around)\b/i,
];
/** A name in code; a dotted key of a copy file is words for a person. */
const PROMPT_NAME = /^\w*prompt$/i;
const PROMPT_LENGTH = 80;

/** What in this source is a model asked directly, or words written for one. */
export function promptsIn(key: string, code: string): string[] {
  const found = new Set<string>();
  const words = (n: ts.Node): string | null => {
    if (ts.isStringLiteralLike(n)) return n.text;
    if (ts.isTemplateExpression(n))
      return [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join(
        " "
      );
    return null;
  };
  visit(sourceOf(key, code), (n) => {
    const text = words(n);
    if (text !== null) {
      const imported =
        ts.isImportDeclaration(n.parent) ||
        ts.isExportDeclaration(n.parent) ||
        (ts.isCallExpression(n.parent) &&
          n.parent.expression.kind === ts.SyntaxKind.ImportKeyword);
      if (imported && AI_LIBRARY.test(text)) found.add(`library ${text}`);
      if (AI_ADDRESS.test(text)) found.add("address of a model");
      if (TO_A_MODEL.some((re) => re.test(text))) found.add("prompt");
    }
    if (
      (ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) &&
      PROMPT_NAME.test(textOf(n.name) ?? n.name.getText()) &&
      n.initializer
    ) {
      let length = 0;
      visit(n.initializer, (x) => (length += words(x)?.length ?? 0));
      if (length >= PROMPT_LENGTH) found.add("prompt");
    }
  });
  return [...found].sort();
}

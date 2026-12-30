import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/**
 * Finds the writes that SAVE A ROW AND ONLY ECHO: a call to a repository
 * method that appends a repository echo (`emitCompleted`), made in a function
 * that owes no fact (`oweEvent`) and passes no echo receipt. The echo reaches
 * realtime, SSE and peer sync and no reactor, so no automation, webhook or
 * search job ever hears the write (docs/architecture/event-chain.md).
 *
 * Two derived halves, nothing hand-listed:
 *  - the ECHOING METHODS: every method, in a class of
 *    `packages/database/src/repositories`, whose body calls `emitCompleted` (or
 *    `emit<X>Completed`, or appends through `this.eventRepo`), and, inside its
 *    class, every method that calls one of those on `this`;
 *  - the CALL SITES: in a source file, a call `<x>.<method>(` where `<x>` is
 *    `new <Repo>(...)`, or a name bound in that file to one (`const r = new
 *    Repo(...)`, `this.r = new Repo(...)`, a parameter or variable typed
 *    `Repo` or `Pick<Repo, ...>`).
 * A site OWES when the OUTERMOST function around it (or the file, at top
 * level) calls `oweEvent`, `oweEvents`, `commitEntityWrite`,
 * `commitTrackWrite`, `echoAs`, any `owe*` function, a function named
 * `*Owing*`, `*FactReceipt` or `*Receipt`, or passes the call an argument
 * named like a receipt (`fact`, `receipt`, `echo`).
 *
 * NOT SEEN (stated): a repository reached through another name than the ones
 * above (a factory, a destructured field, an injected `deps.repo`), a name
 * bound twice to different classes in one file (the last binding wins), an
 * echoing method of a class outside `packages/database/src/repositories`, a
 * call through `.call`/`.apply`/an alias of the method, and which of several
 * writes in ONE function the owe belongs to (one owe excuses every site of its
 * outermost function). It also cannot tell a write that no person would hear
 * (a log, a cache, a sync mirror) from a product write: the named reasons do.
 */

/** Repository class -> its echoing methods. */
export type EchoingRepos = Record<string, ReadonlySet<string>>;

const FUNCTION_LIKE = (n: ts.Node): boolean =>
  ts.isFunctionDeclaration(n) ||
  ts.isFunctionExpression(n) ||
  ts.isArrowFunction(n) ||
  ts.isMethodDeclaration(n) ||
  ts.isConstructorDeclaration(n) ||
  ts.isGetAccessor(n) ||
  ts.isSetAccessor(n);

const parse = (code: string): ts.SourceFile =>
  ts.createSourceFile(
    "x.ts",
    code,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    ts.ScriptKind.TS
  );

/** A repository method that owes its fact itself. */
const OWES_INSIDE = /\b(oweEvent|oweEvents|insertOwing\w*)\s*\(/;
const EMITS = /\bemit\w*Completed\s*\(|\beventRepo\s*\.\s*append\s*\(/;

/** The echoing methods of every class in one repository source. */
export function echoingMethodsOf(code: string): EchoingRepos {
  const out: Record<string, Set<string>> = {};
  const sf = parse(code);
  const visit = (n: ts.Node) => {
    if (ts.isClassDeclaration(n) && n.name) {
      const direct = new Map<string, ts.MethodDeclaration>();
      for (const m of n.members) {
        if (ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.body) {
          direct.set(m.name.text, m);
        }
      }
      const echoing = new Set<string>();
      for (const [name, m] of direct) {
        const body = m.body!.getText(sf);
        // A method that owes its own fact (`insertOwingAttach`...) is not echo-only.
        if (EMITS.test(body) && !OWES_INSIDE.test(body)) echoing.add(name);
      }
      // A method that calls an echoing method of its own class echoes too.
      for (let grew = true; grew;) {
        grew = false;
        for (const [name, m] of direct) {
          if (echoing.has(name) || OWES_INSIDE.test(m.body!.getText(sf))) {
            continue;
          }
          const calls = [...echoing].some((e) =>
            new RegExp(`\\bthis\\s*\\.\\s*${e}\\s*\\(`).test(
              m.body!.getText(sf)
            )
          );
          if (calls) {
            echoing.add(name);
            grew = true;
          }
        }
      }
      if (echoing.size > 0) out[n.name.text] = echoing;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The echoing methods of every repository under `repositoriesDir` (tests skipped). */
export function readEchoingRepos(repositoriesDir: string): EchoingRepos {
  const out: Record<string, Set<string>> = {};
  for (const name of readdirSync(repositoriesDir)) {
    if (!name.endsWith(".ts") || /\.(test|spec)\.ts$/.test(name)) continue;
    const found = echoingMethodsOf(
      readFileSync(join(repositoriesDir, name), "utf8")
    );
    for (const [cls, methods] of Object.entries(found)) {
      out[cls] = new Set([...(out[cls] ?? []), ...methods]);
    }
  }
  return out;
}

const OWES_BY_NAME =
  /^(oweEvent|oweEvents|commitEntityWrite|commitTrackWrite|echoAs|owe[A-Z]\w*|recordLogOnly|\w*Owing\w*|\w*FactReceipt|\w*Receipt)$/;
const RECEIPT_ARG = /^(fact|receipt|echo|\w*Receipt)$/;

const unwrap = (e: ts.Expression): ts.Expression => {
  let cur = e;
  while (
    ts.isParenthesizedExpression(cur) ||
    ts.isAwaitExpression(cur) ||
    ts.isNonNullExpression(cur) ||
    ts.isAsExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
};

const newOf = (e: ts.Expression, repos: EchoingRepos): string | null => {
  const u = unwrap(e);
  if (
    ts.isNewExpression(u) &&
    ts.isIdentifier(u.expression) &&
    repos[u.expression.text]
  ) {
    return u.expression.text;
  }
  return null;
};

const typeOf = (t: ts.TypeNode | undefined, repos: EchoingRepos) => {
  if (!t || !ts.isTypeReferenceNode(t) || !ts.isIdentifier(t.typeName)) {
    return null;
  }
  if (repos[t.typeName.text]) return t.typeName.text;
  const first = t.typeArguments?.[0];
  if (
    t.typeName.text === "Pick" &&
    first &&
    ts.isTypeReferenceNode(first) &&
    ts.isIdentifier(first.typeName) &&
    repos[first.typeName.text]
  ) {
    return first.typeName.text;
  }
  return null;
};

/** How many calls to an echoing method sit in a function that owes nothing. */
export function echoOnlyWrites(code: string, repos: EchoingRepos): number {
  return echoOnlyWriteLines(code, repos).length;
}

/** The 1-based line of each such call. */
export function echoOnlyWriteLines(
  code: string,
  repos: EchoingRepos
): number[] {
  // Every site is reached from a class NAMED in the file (`new Repo(`, a type):
  // a source naming none has no site, and parsing all of them took 20 s.
  if (!Object.keys(repos).some((cls) => code.includes(cls))) return [];
  const sf = parse(code);
  const bound = new Map<string, string>();
  const bind = (name: string, cls: string | null) => {
    if (cls) bound.set(name, cls);
  };
  const collect = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      bind(
        n.name.text,
        (n.initializer && newOf(n.initializer, repos)) ?? typeOf(n.type, repos)
      );
    } else if (ts.isParameter(n) && ts.isIdentifier(n.name)) {
      bind(n.name.text, typeOf(n.type, repos));
    } else if (ts.isPropertyDeclaration(n) && ts.isIdentifier(n.name)) {
      bind(
        n.name.text,
        (n.initializer && newOf(n.initializer, repos)) ?? typeOf(n.type, repos)
      );
    } else if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(n.left)
    ) {
      bind(n.left.name.text, newOf(n.right, repos));
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);

  const outermostFunction = (n: ts.Node): ts.Node => {
    let found: ts.Node = sf;
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (FUNCTION_LIKE(p)) found = p;
    }
    return found;
  };
  const owesCache = new Map<ts.Node, boolean>();
  const scopeOwes = (scope: ts.Node): boolean => {
    const hit = owesCache.get(scope);
    if (hit !== undefined) return hit;
    let owes = false;
    const look = (n: ts.Node) => {
      if (owes) return;
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        const name = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : "";
        if (OWES_BY_NAME.test(name)) owes = true;
      }
      ts.forEachChild(n, look);
    };
    look(scope);
    owesCache.set(scope, owes);
    return owes;
  };

  const lines: number[] = [];
  const sites = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const { expression: target, name } = n.expression;
      const obj = unwrap(target);
      const cls =
        newOf(obj, repos) ??
        (ts.isIdentifier(obj) ? (bound.get(obj.text) ?? null) : null) ??
        (ts.isPropertyAccessExpression(obj)
          ? (bound.get(obj.name.text) ?? null)
          : null);
      if (cls && repos[cls]?.has(name.text)) {
        const passesReceipt = n.arguments.some(
          (a) => ts.isIdentifier(a) && RECEIPT_ARG.test(a.text)
        );
        if (!passesReceipt && !scopeOwes(outermostFunction(n))) {
          lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
        }
      }
    }
    ts.forEachChild(n, sites);
  };
  sites(sf);
  return lines;
}

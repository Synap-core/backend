/**
 * The side-effect reactors that exist, DERIVED from source (finding 89d03b7b).
 *
 * `fanOutSideEffects` (@synap/events) runs only the reactors registered in the
 * process that emits. A split pod runs two processes (SYNAP_PROCESS_ROLE=api
 * and =worker) and both emit, so every reactor must be registered in every
 * role. The set this module returns is what each role must hold: every
 * `registerReactor(<x>)` call in the source of every package under
 * `packages/` (a new package or file joins by existing), each resolved to the
 * `id` of the reactor object it registers and to the function that makes the
 * call (null for a call at module level).
 *
 * Read with TypeScript's parser, so a comment never counts. The argument
 * resolves to a `const` with a literal `id` in the same file, or in the file
 * it is imported from by a relative named import (ONE hop: the matcher's
 * reactor lives in its own file and `side-effects.ts` registers it in its
 * place). It does NOT see a reactor registered through an alias of
 * `registerReactor`, a re-export, a package import, or any other argument:
 * such a call is returned in `unresolved`, and the tripwire refuses it rather
 * than skipping.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

// Anchored on `packages/`, never on the repo root: CI's test selection
// (scripts/ci/import-graph.mjs) reads a walking test helper as reading every
// directory it evaluates, and a root would select its importers for EVERY
// change (scripts/ci-changes.tripwire.test.ts row 1 caught it).
const PACKAGES = resolve(__dirname, "../../../../../packages");
/** `packages/<path>`, as the reports name a file. */
const repoPath = (abs: string) => join("packages", relative(PACKAGES, abs));

export interface ReactorRegistration {
  /** The reactor's `id` (what `getReactors()` returns at runtime). */
  id: string;
  /** Repo-relative file of the call. */
  file: string;
  line: number;
  /** The named function whose body makes the call; null = module level. */
  registeredBy: string | null;
}

export interface ReactorScan {
  /** The `packages/<name>/src` directories read. */
  roots: string[];
  registrations: ReactorRegistration[];
  /** Calls the scan saw but could not resolve to a literal id. */
  unresolved: { file: string; line: number; text: string }[];
  /** Repo-relative files that define `fanOutSideEffects`. */
  fanOutHomes: string[];
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      if (["node_modules", "dist", "__tests__", "__tripwires__"].includes(e))
        continue;
      walk(p, out);
    } else if (
      p.endsWith(".ts") &&
      !p.endsWith(".d.ts") &&
      !/\.(test|spec)\.ts$/.test(p)
    ) {
      out.push(p);
    }
  }
  return out;
}

/** Every `packages/<name>/src` that exists, read from the filesystem. */
export function packageSourceRoots(): string[] {
  return readdirSync(PACKAGES)
    .map((name) => join(PACKAGES, name, "src"))
    .filter((p) => {
      try {
        return statSync(p).isDirectory();
      } catch {
        return false;
      }
    });
}

function unwrap(e: ts.Expression): ts.Expression {
  let cur = e;
  while (
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isParenthesizedExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

/** `const <name> = { id: "<literal>", … }` in this file → the literal. */
function literalIdOf(sf: ts.SourceFile, name: string): string | null {
  let found: string | null = null;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer
    ) {
      const init = unwrap(n.initializer);
      if (ts.isObjectLiteralExpression(init)) {
        for (const p of init.properties) {
          if (
            ts.isPropertyAssignment(p) &&
            ts.isIdentifier(p.name) &&
            p.name.text === "id" &&
            ts.isStringLiteralLike(p.initializer)
          ) {
            found = p.initializer.text;
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/**
 * `import { <exported> [as <name>] } from "./rel.js"` in this file → the
 * exported name and the relative specifier; null for anything else.
 */
function relativeImportOf(
  sf: ts.SourceFile,
  name: string
): { exported: string; specifier: string } | null {
  for (const st of sf.statements) {
    if (
      !ts.isImportDeclaration(st) ||
      !ts.isStringLiteral(st.moduleSpecifier) ||
      !st.moduleSpecifier.text.startsWith(".") ||
      st.importClause?.isTypeOnly
    )
      continue;
    const bindings = st.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      if (el.name.text === name && !el.isTypeOnly) {
        return {
          exported: (el.propertyName ?? el.name).text,
          specifier: st.moduleSpecifier.text,
        };
      }
    }
  }
  return null;
}

function enclosingFunctionName(n: ts.Node): string | null | undefined {
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p)) return p.name?.text;
    if (
      (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) &&
      ts.isVariableDeclaration(p.parent) &&
      ts.isIdentifier(p.parent.name)
    ) {
      return p.parent.name.text;
    }
    if (ts.isFunctionLike(p)) return undefined; // anonymous: unresolvable
  }
  return null; // module level
}

/** Scan `source` as if it were `file` (exported for the self-check). */
export function scanSource(
  source: string,
  file: string,
  /** The source of a relatively imported module (`./x.js`), or null. */
  readImported: (specifier: string) => string | null = () => null
): Pick<ReactorScan, "registrations" | "unresolved"> & { fanOut: boolean } {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const idOf = (name: string): string | null => {
    const local = literalIdOf(sf, name);
    if (local !== null) return local;
    const imp = relativeImportOf(sf, name);
    if (!imp) return null;
    const other = readImported(imp.specifier);
    if (other === null) return null;
    const osf = ts.createSourceFile(
      imp.specifier,
      other,
      ts.ScriptTarget.Latest,
      true
    );
    return literalIdOf(osf, imp.exported);
  };
  const registrations: ReactorRegistration[] = [];
  const unresolved: ReactorScan["unresolved"] = [];
  let fanOut = false;
  const visit = (n: ts.Node) => {
    if (
      ts.isFunctionDeclaration(n) &&
      n.name?.text === "fanOutSideEffects" &&
      n.body
    ) {
      fanOut = true;
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null;
      if (name === "registerReactor") {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        const arg = n.arguments[0];
        const id = arg && ts.isIdentifier(arg) ? idOf(arg.text) : null;
        const by = enclosingFunctionName(n);
        if (id === null || by === undefined) {
          unresolved.push({ file, line, text: n.getText(sf).slice(0, 120) });
        } else {
          registrations.push({ id, file, line, registeredBy: by });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { registrations, unresolved, fanOut };
}

/** Every reactor registration in every package's source. */
export function scanReactorRegistrations(): ReactorScan {
  const roots = packageSourceRoots();
  const scan: ReactorScan = {
    roots: roots.map(repoPath),
    registrations: [],
    unresolved: [],
    fanOutHomes: [],
  };
  for (const root of roots) {
    for (const abs of walk(root)) {
      const source = readFileSync(abs, "utf8");
      if (!source.includes("registerReactor") && !source.includes("fanOut"))
        continue;
      const file = repoPath(abs);
      const r = scanSource(source, file, (specifier) => {
        const target = resolve(dirname(abs), specifier.replace(/\.js$/, ".ts"));
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      });
      scan.registrations.push(...r.registrations);
      scan.unresolved.push(...r.unresolved);
      if (r.fanOut) scan.fanOutHomes.push(file);
    }
  }
  return scan;
}

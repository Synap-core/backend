import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { listSourceFiles, REPO } from "./source-scope.js";

/**
 * Finds the writes of one Drizzle table, parsed with the TypeScript compiler.
 *
 * Seen: `<x>.insert|update|delete(T)` where `T` is the table, `schema.T`, an
 * import alias, or a local `const`/destructured alias of it in the same file;
 * and SQL text (`INSERT INTO` / `UPDATE` / `DELETE FROM` by table name or
 * `${T}`) in a template or string literal.
 *
 * An UPDATE with no `.set(...)` chained on it is marked `unreadableSet`; a
 * guard that reads `sets` must treat that as "cannot tell", not "no values".
 * (An INSERT held in a variable whose `.onConflictDoUpdate` comes later is not
 * marked: it is NOT seen.)
 *
 * NOT seen: a table passed in as a parameter or re-exported under another name
 * from another module, `db[op](T)`, SQL assembled from separate strings,
 * migrations, and rows removed by a database cascade.
 */
export type WriteOp = "insert" | "update" | "delete";

export interface TableWrite {
  file: string;
  line: number;
  op: WriteOp;
  /** The nearest enclosing named method or function, if any. */
  within?: string;
  /** The values a write SETs (`.set(x)`, `.onConflictDoUpdate({ set })`). */
  sets: ts.Expression[];
  /**
   * An UPDATE whose `.set(...)` is not chained on the call (`const q =
   * tx.update(T); await q.set(x)`): its values could not be read, so `sets` is
   * empty and means "unknown", not "none".
   */
  unreadableSet?: boolean;
  /** Set for a SQL-text write: the text. */
  sql?: string;
}

export interface Table {
  /** The Drizzle export name, e.g. `projectTracks`. */
  name: string;
  /** The SQL name, e.g. `project_tracks`. */
  sqlName: string;
}

const OPS = new Set<string>(["insert", "update", "delete"]);

const sqlWrite = (t: Table) =>
  new RegExp(
    `\\b(insert\\s+into|update|delete\\s+from)\\s+(?:only\\s+)?(?:"?public"?\\.)?(?:"?${t.sqlName}"?(?![\\w])|\\$\\{\\s*(?:schema\\.)?${t.name}\\s*\\})`,
    "i"
  );

/** The `.set(x)` / `.onConflictDoUpdate({ set })` values chained on a write. */
function chainedSets(call: ts.CallExpression): {
  sets: ts.Expression[];
  sawSet: boolean;
} {
  const out: ts.Expression[] = [];
  let sawSet = false;
  let node: ts.Node = call;
  while (
    node.parent &&
    ts.isPropertyAccessExpression(node.parent) &&
    node.parent.parent &&
    ts.isCallExpression(node.parent.parent)
  ) {
    const method = node.parent.name.text;
    const next: ts.CallExpression = node.parent.parent;
    const arg = next.arguments[0];
    if (method === "set" && arg) {
      out.push(arg);
      sawSet = true;
    }
    if (method === "onConflictDoUpdate" && arg) {
      if (ts.isObjectLiteralExpression(arg)) {
        for (const p of arg.properties) {
          if (ts.isPropertyAssignment(p) && p.name.getText() === "set")
            out.push(p.initializer);
          if (ts.isShorthandPropertyAssignment(p) && p.name.text === "set")
            out.push(p.name);
        }
      } else out.push(arg);
    }
    node = next;
  }
  return { sets: out, sawSet };
}

function enclosingName(node: ts.Node): string | undefined {
  for (let n = node.parent; n; n = n.parent) {
    if ((ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name)
      return n.name.getText();
  }
  return undefined;
}

export function writesIn(
  file: string,
  text: string,
  table: Table
): TableWrite[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const aliases = new Set([table.name]);
  const out: TableWrite[] = [];
  const line = (node: ts.Node) =>
    sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const isTable = (e: ts.Expression | undefined): boolean =>
    !!e &&
    ((ts.isIdentifier(e) && aliases.has(e.text)) ||
      (ts.isPropertyAccessExpression(e) && e.name.text === table.name));
  const raw = sqlWrite(table);

  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportSpecifier(node) || ts.isBindingElement(node)) &&
      node.propertyName?.getText() === table.name &&
      ts.isIdentifier(node.name)
    )
      aliases.add(node.name.text);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      isTable(node.initializer)
    )
      aliases.add(node.name.text);
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      OPS.has(node.expression.name.text) &&
      isTable(node.arguments[0])
    ) {
      const op = node.expression.name.text as WriteOp;
      const { sets, sawSet } = chainedSets(node);
      out.push({
        file,
        line: line(node.expression.name),
        op,
        within: enclosingName(node),
        sets,
        ...(op === "update" && !sawSet ? { unreadableSet: true } : {}),
      });
    }
    if (
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node) ||
      ts.isStringLiteral(node)
    ) {
      const source = node.getText(sf);
      const hit = raw.exec(source);
      if (hit) {
        const verb = hit[1]!.toLowerCase();
        out.push({
          file,
          line: line(node),
          op: verb.startsWith("insert")
            ? "insert"
            : verb.startsWith("delete")
              ? "delete"
              : "update",
          within: enclosingName(node),
          sets: [],
          sql: source,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Every write of `table` in the scope, and how many files were walked. */
export function scanTableWrites(table: Table): {
  visited: number;
  writes: TableWrite[];
} {
  const files = listSourceFiles();
  const writes = files.flatMap((file) => {
    const text = readFileSync(join(REPO, file), "utf8");
    // A file that names neither cannot write it (see "NOT seen" above).
    if (!text.includes(table.name) && !text.includes(table.sqlName)) return [];
    return writesIn(file, text, table);
  });
  return { visited: files.length, writes };
}

export const at = (w: TableWrite) =>
  `${w.file}:${w.line} (${w.op}${w.sql ? ", SQL text" : ""})`;

/**
 * read-patterns.mjs — THE detector for three slow read patterns the pod-latency
 * wave (27 Nov 2026) fixed one by one. Each was proven slow on a live pod:
 *
 * 1. `events-unbounded`: a read of `events` with no constant LOWER time bound
 *    (`gte`/`gt`/`between` on `timestamp`; an upper bound alone, `lt`/`lte`, does
 *    not exclude the old chunks the planner would otherwise touch: rule
 *    read-performance). `events` is a
 *    TimescaleDB hypertable (weekly chunks, most compressed); a read with no
 *    constant `timestamp` predicate plans over every chunk (~75-110 ms of
 *    PLANNING per call on a 46-chunk pod). Fix: backend#1347
 *    (`countCloseEvents` in packages/jobs/src/utils/playbook-scorecard.ts).
 * 2. `key-cast-to-text`: a uuid primary key cast to text and compared with a
 *    VALUE (a JSONB `->>` extraction, a parameter, a subquery, a function):
 *    `ar.id::text = m ->> 'automationRunId'`. The cast is on the key, so the
 *    primary-key index cannot be used: every probe is a sequential scan (the
 *    session sweep: 21 s a tick, 32 ms after). Fix: backend#1341, cast the
 *    value instead with `uuidFromTextSql` (packages/database/src/utils/
 *    uuid-from-text.ts). A key compared with another COLUMN is flagged
 *    only when the key belongs to the JOINED table (`.innerJoin(s, …
 *    ${s.id}::text …)`, `JOIN ${s} ON ${s.id}::text = l.to_id`): that side is
 *    probed, so the cast key is a scan per probe (22 Dec 2026: 43 ms to
 *    0.1 ms). A cast on the driving table (`.from(s).innerJoin(l, …)`, or a
 *    correlated EXISTS over links) is a join-order choice the other side's
 *    index serves.
 * 3. `proposal-data-whole`: a list or aggregate read that selects the whole
 *    `proposals.data` JSONB (megabytes for a few thousand rows) when the code
 *    reads one key. Fix: backend#1345 projects
 *    `jsonb_build_object('dispositions', data -> 'dispositions')`.
 *    A single-row read (`.limit(1)`, `findFirst`, `eq(proposals.id, …)`) is
 *    not a list read and is not counted.
 *
 * 4. `document-working-state`: a read that loads the whole `documents` row.
 *    `documents.working_state` is the live Y.Doc of the document's room as
 *    base64 text (rewritten every 10 s by the realtime server), so it can be
 *    megabytes; a whole-row read drags it through the API's event loop for
 *    callers that never look at it (`documents.get` loaded it, then stripped
 *    it). A read names its columns (`.select({ id: documents.id, … })`,
 *    `documentReadColumns`) or leaves it out (`columns: { workingState: false }`).
 *    Seen: `.select()` / `select({ x: documents })` / `...getTableColumns(
 *    documents)` from or joining `documents`, `query.documents.findFirst|
 *    findMany` with no `columns` that leaves `workingState` out, a bare
 *    `.returning()` on an update/delete of `documents` (an insert's row is
 *    new: its state is null), and
 *    `SELECT * FROM documents`. The ONE code that needs the value (the
 *    realtime room load) carries `// read-guard: <reason>`.
 *    Not seen: `scopedDb(…).findFirst|findMany(documents, …)`, which leaves
 *    the column out itself (`withDefaultColumns`, unit-tested), and a
 *    relational `with: { document: … }`.
 *
 * 5. `subquery-unqualified-column`: a WRONG read, not a slow one. In a
 *    single-table select (no join) or a write's `.returning({…})`, drizzle
 *    prints each column placed DIRECTLY in a selected `sql` template bare
 *    (`${focusSessions.id}` becomes `"id"`: drizzle-orm 0.45 pg-core
 *    `buildSelection`, `isSingleTable`). Inside a subquery of that template a
 *    bare name resolves to the INNER table first (`pr.id`, `bl.id`), and
 *    `cm.channel_id = "channel_id"` is always true. It shipped twice (finding
 *    6046b8d0; fixed by backend#1791 in nobody-running.ts and owed-outputs.ts).
 *    Fix: spell the outer column qualified,
 *    `${focusSessions}.${drizzleSql.identifier(focusSessions.id.name)}`, or
 *    hard-code `"focus_sessions"."id"`. Seen: a `${<from table>.<col>}`
 *    placeholder inside `(SELECT …)` (also `EXISTS (SELECT`, `ARRAY(SELECT`)
 *    of a template that is a selected field, directly, through `.as()` /
 *    `.mapWith()`, or through a same-file `const` (one level).
 *    Not seen: a field object built in another module, a join added later to
 *    a `$dynamic()` query (it would make the select multi-table, so a site
 *    there is a false positive), a subquery spliced in from a nested template
 *    (a nested `sql` keeps its columns qualified: drizzle maps only the
 *    field's own chunks, so that form is correct and is not reported).
 *
 * Static analysis on the TypeScript AST (drizzle builder chains, the
 * relational `db.query.<table>.findMany` API, and SQL text in template and
 * string literals). Regex is used only on SQL TEXT, never to find the code
 * structure. The scanned set is DERIVED: every `.ts`/`.tsx` under
 * `packages/<pkg>/src` and `apps/<app>/src`, minus tests, declarations and
 * build output (`listScannedFiles`).
 *
 * A justified site carries `// read-guard: <reason>` on its line or in the
 * comment block directly above it (the line of `.from(events)`, of the
 * selected `proposals.data`, of a `findMany`, or the line a SQL template
 * starts on). An empty reason, or a marker that justifies no site, is
 * reported so the tripwire can fail on it.
 *
 * DOES NOT SEE (measured limits, see the tripwire's header for the rest):
 * - a query built across files (a `where` from a helper in another module,
 *   a select object exported from elsewhere); same-file `const` initializers
 *   and `<name>.push(…)` arguments ARE followed, one level deep;
 * - events: any LOWER-bound comparison (`gte`/`gt`/`between`) on `events.timestamp`
 *   in a drizzle chain counts as a bound, even one against another table's column (a correlated bound does
 *   not exclude chunks at plan time), except one on a single branch of a
 *   ternary whose other branch is `undefined`, `null` or `[]` (a bound whose
 *   condition holds an optional chain, `opts?.since ? …`, is still counted);
 *   in SQL text a bound against a bare
 *   `alias.column` or an imported table's column is NOT counted;
 * - events, the clock (measured 21 Dec 2026 with fixtures): in SQL TEXT a bound
 *   whose operand holds a clock read ANYWHERE (`now()`, `current_timestamp`,
 *   `localtimestamp`, `clock_timestamp()`, …, `'now'::timestamptz`), bare,
 *   nested in parentheses, wrapped in a function (`date_trunc('day', now())`,
 *   `greatest(x, now())`, `coalesce(${since}, now())`) or written backwards
 *   (`now() - interval '1 day' < e.timestamp`), is NOT a bound. It does NOT see
 *   a clock that reaches the bound some other way, and counts each as bounded:
 *   (a) a clock in a drizzle chain, `gte(events.timestamp, drizzleSql\`now() -
 *   …\`)` or `drizzleSql\`${events.timestamp} >= now() - …\``; (b) a clock
 *   held in a TS variable (`const cutoff = drizzleSql\`now() - …\``) and passed
 *   as `${cutoff}` or `gte(events.timestamp, cutoff)`: it reads as a parameter;
 *   (c) a clock from a SQL function or view the query only calls, or spelled
 *   `pg_catalog.now()` or `CAST('now' AS timestamptz)` (neither is in the clock
 *   pattern; the `'now'::` cast is); (d) a constant bound on one side of an
 *   `OR` (`e.timestamp >= ${since} OR e.type = 'x'`): the other branch plans
 *   every chunk. Each is pinned as counted-bounded in the tripwire test, so
 *   closing one turns that test red. A correlated
 *   bound written backwards (`fs.created_at <= e.timestamp`) or nested in
 *   parentheses (`>= ((fs.created_at))`) is still counted as a bound, the
 *   forward form without parentheses is not;
 * - key casts: only a column named `id` (the primary key), not foreign keys
 *   (`subject_entity_id::text`); a local alias of a subquery
 *   (`${lastMove.subjectId}`) reads as a value, not a column;
 * - proposals: raw SQL selecting `p.data` (none today; `SELECT * FROM
 *   proposals` IS seen), and whether the caller truly needs the whole value.
 *
 * Self-contained on purpose (node: imports and `typescript` only).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

export const PATTERNS = /** @type {const} */ ([
  "events-unbounded",
  "key-cast-to-text",
  "proposal-data-whole",
  "document-working-state",
  "subquery-unqualified-column",
]);

export const MARKER = "read-guard:";

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".git",
  "coverage",
  "worktrees",
  "__tests__",
  "__tripwires__",
  "__fixtures__",
  "__mocks__",
  "fixtures",
]);

const isScannedFile = (name) =>
  /\.tsx?$/.test(name) &&
  !name.endsWith(".d.ts") &&
  !/\.(test|spec|stories)\.tsx?$/.test(name);

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name), out);
    } else if (isScannedFile(e.name)) out.push(join(dir, e.name));
  }
  return out;
}

/** Every scanned source file: `packages/<pkg>/src/**` and `apps/<app>/src/**`, absolute, sorted. */
export function listScannedFiles(repoRoot) {
  const out = [];
  for (const top of ["packages", "apps"]) {
    let pkgs;
    try {
      pkgs = readdirSync(join(repoRoot, top), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const p of pkgs)
      if (p.isDirectory()) walk(join(repoRoot, top, p.name, "src"), out);
  }
  return out.sort();
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Local names bound to the drizzle table `table` (named imports, aliases, namespace imports) from a database/schema module. */
function tableBindings(sf, table) {
  const names = new Set();
  const namespaces = new Set();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause) continue;
    const spec = st.moduleSpecifier.text;
    if (!/database|schema/.test(spec)) continue;
    const nb = st.importClause.namedBindings;
    if (!nb) continue;
    if (ts.isNamespaceImport(nb)) namespaces.add(nb.name.text);
    else
      for (const el of nb.elements)
        if ((el.propertyName ?? el.name).text === table)
          names.add(el.name.text);
  }
  // The schema module itself declares the table.
  for (const st of sf.statements)
    if (ts.isVariableStatement(st))
      for (const d of st.declarationList.declarations)
        if (
          ts.isIdentifier(d.name) &&
          d.name.text === table &&
          d.initializer &&
          ts.isCallExpression(d.initializer) &&
          /Table$/.test(d.initializer.expression.getText(sf))
        )
          names.add(table);
  const spellings = [...names, ...[...namespaces].map((n) => `${n}.${table}`)];
  const isRef = (node) =>
    (ts.isIdentifier(node) && names.has(node.text)) ||
    (ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namespaces.has(node.expression.text) &&
      node.name.text === table);
  return { spellings, isRef };
}

/** Every name the file imports (any module): a `${name.col}` placeholder on one of them is a column. */
function importedNames(sf) {
  const out = new Set();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause) continue;
    if (st.importClause.name) out.add(st.importClause.name.text);
    const nb = st.importClause.namedBindings;
    if (!nb) continue;
    if (ts.isNamespaceImport(nb)) out.add(nb.name.text);
    else for (const el of nb.elements) out.add(el.name.text);
  }
  return out;
}

/** name → texts that build it in this file: `const name = …` initializers and `name.push(…)` arguments. */
function sameFileBuilders(sf) {
  const out = new Map();
  const add = (k, v) => out.set(k, [...(out.get(k) ?? []), v]);
  const visit = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer)
      add(n.name.text, n.initializer.getText(sf));
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === "push" &&
      ts.isIdentifier(n.expression.expression)
    )
      for (const a of n.arguments)
        add(n.expression.expression.text, a.getText(sf));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The calls of the method chain `c` sits in (`db.select(…).from(…).where(…)…`), lowest first. */
function chainOf(c) {
  const calls = [];
  let low = c;
  while (
    ts.isCallExpression(low) &&
    ts.isPropertyAccessExpression(low.expression) &&
    ts.isCallExpression(low.expression.expression)
  )
    low = low.expression.expression;
  let cur = low;
  for (;;) {
    calls.push(cur);
    const pa = cur.parent;
    if (
      pa &&
      ts.isPropertyAccessExpression(pa) &&
      pa.expression === cur &&
      pa.parent &&
      ts.isCallExpression(pa.parent) &&
      pa.parent.expression === pa
    )
      cur = pa.parent;
    else break;
  }
  return calls;
}

const methodOf = (call) =>
  ts.isPropertyAccessExpression(call.expression)
    ? call.expression.name.text
    : ts.isIdentifier(call.expression)
      ? call.expression.text
      : "";

/** The argument text of a chain, with same-file builders of every identifier in it appended (one level). */
function chainArgText(sf, calls, builders) {
  const parts = [];
  const seen = new Set();
  for (const call of calls)
    for (const a of call.arguments) {
      parts.push(a.getText(sf));
      const visit = (n) => {
        if (ts.isIdentifier(n) && !seen.has(n.text) && builders.has(n.text)) {
          seen.add(n.text);
          parts.push(...builders.get(n.text));
        }
        ts.forEachChild(n, visit);
      };
      visit(a);
    }
  return parts.join("\n");
}

const SELECT_ROOTS = new Set(["select", "selectDistinct", "selectDistinctOn"]);
const FROM_METHODS = new Set([
  "from",
  "innerJoin",
  "leftJoin",
  "rightJoin",
  "fullJoin",
  "crossJoin",
  "innerJoinLateral",
  "leftJoinLateral",
]);

const JOIN_METHODS = new Set([...FROM_METHODS].filter((m) => m !== "from"));
const WRITE_ROOTS = new Set(["insert", "update", "delete"]);
const FIELD_WRAPPERS = new Set(["as", "mapWith", "inlineParams"]);

const isSqlTag = (tag) => /(^|\.)(sql|drizzleSql|raw)$/i.test(tag);

/**
 * The SQL text of a literal: its own text with each `${expr}` kept as the
 * expression's source, except an expression that holds another literal
 * (scanned on its own, so never counted twice).
 */
function literalSqlText(sf, node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return node.text;
  let s = node.head.text;
  for (const span of node.templateSpans) {
    let nested = false;
    const visit = (n) => {
      if (
        ts.isStringLiteralLike(n) ||
        ts.isTemplateExpression(n) ||
        ts.isNoSubstitutionTemplateLiteral(n)
      )
        nested = true;
      else ts.forEachChild(n, visit);
    };
    visit(span.expression);
    s += "${" + (nested ? "__nested__" : span.expression.getText(sf)) + "}";
    s += span.literal.text;
  }
  return s;
}

/** Whether a literal is SQL: a `sql`/`drizzleSql` tag, a `sql.raw(…)` argument, or text that holds a SELECT. */
function isSqlLiteral(sf, node, text) {
  const p = node.parent;
  if (p && ts.isTaggedTemplateExpression(p) && isSqlTag(p.tag.getText(sf)))
    return true;
  if (p && ts.isCallExpression(p) && isSqlTag(p.expression.getText(sf)))
    return true;
  return /\bselect\b/i.test(text);
}

const SQL_KEYWORDS =
  "WHERE|JOIN|ON|LEFT|RIGHT|INNER|OUTER|FULL|CROSS|GROUP|ORDER|LIMIT|OFFSET|USING|WINDOW|UNION|AND|OR|HAVING|LATERAL|NATURAL|SET|RETURNING|FOR|AS";

/** A column operand: `a.col`, `"t"."col"`, or `${T.col}` on an imported name, not followed by a JSON or call operator. */
function columnOperandAtStart(text, imported) {
  const m = text.match(
    /^\s*\(?\s*(?:(\w+)\."?\w+"?|"\w+"\."\w+"|\$\{\s*(\w+)\.\w+\s*\})/
  );
  if (!m) return false;
  if (m[2] !== undefined && !imported.has(m[2])) return false;
  const after = text.slice(m[0].length);
  return !/^\s*(->|#>|\(|\.)/.test(after);
}

function columnOperandAtEnd(text, imported) {
  const m = text.match(
    /(?:(?<![\w."])(\w+)\."?\w+"?|"\w+"\."\w+"|\$\{\s*(\w+)\.\w+\s*\})\s*\)?\s*$/
  );
  if (!m) return false;
  if (m[2] !== undefined && !imported.has(m[2])) return false;
  const before = text.slice(0, m.index);
  return !/(->>?|#>>?)\s*$/.test(before);
}

const ID_REF = String.raw`(?:(?<![\w."])\w+\."?id"?|"\w+"\."id"|\$\{\s*[\w.]+\.id\s*\})`;
const KEY_CAST_RE = new RegExp(
  String.raw`(?:${ID_REF}\s*::\s*text\b|CAST\s*\(\s*${ID_REF}\s+AS\s+text\s*\))`,
  "gi"
);

/**
 * The tables whose key, cast to text on the JOINED side, is a finding. Scoped:
 * `focus_sessions` is the one measured slow (22 Dec 2026, 57k rows: 43 ms a
 * probe, 0.1 ms as a key probe; 15.6 s of statement time in 5 min). The same
 * check over every table also finds ~40 joins into small tables (tools,
 * skills, capabilities, projects, workspaces, users, entities); they are not
 * measured, so they are not in the ratchet. Add a table here once its sites
 * are fixed or measured into the allowlist.
 *
 * Not seen by the join check (reviewed 22 Dec 2026): `CAST(<key> AS text)`,
 * an aliased or namespaced joined table (`schema.focusSessions`, `fs`), and a
 * literal table name in raw SQL (`focus_sessions s … s.id::text`). A bad
 * `const` condition shared by two joins counts twice (still red).
 */
const JOINED_KEY_CAST_TABLES = new Set(["focusSessions"]);

/**
 * The initializer of the `const <name> = …` that `use` refers to: the nearest
 * enclosing block (or the file) that declares it directly. Undefined when the
 * name is a parameter, a `let`, or declared elsewhere.
 */
function constInitializerOf(use, name) {
  for (let s = use.parent; s; s = s.parent) {
    if (!ts.isBlock(s) && !ts.isSourceFile(s)) continue;
    for (const st of s.statements) {
      if (
        !ts.isVariableStatement(st) ||
        (st.declarationList.flags & ts.NodeFlags.Const) === 0
      )
        continue;
      for (const d of st.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.name.text === name)
          return d.initializer;
    }
  }
  return undefined;
}

/** `JOIN ${table} [alias] ON <condition up to the next clause>`, raw SQL. */
const RAW_JOIN_ON_RE =
  /\bJOIN\s+\$\{\s*(\w+)\s*\}(?:\s+(?:AS\s+)?\w+)?\s+ON\s+([^]*?)(?=\b(?:WHERE|JOIN|LEFT|INNER|GROUP|ORDER|LIMIT|UNION)\b|$)/gi;

/** Key casts in SQL text whose other side is a value, not a column. */
function keyCastSites(text, imported) {
  const out = [];
  for (const m of text.matchAll(KEY_CAST_RE)) {
    const after = text.slice(m.index + m[0].length);
    const before = text.slice(0, m.index);
    const op = after.match(/^\s*(=\s*ANY\s*\(|IN\s*\(|=(?!=)|<>|!=)/i);
    let valueSide;
    if (op) {
      const rest = after.slice(op[0].length);
      valueSide = /^(=\s*ANY|IN)/i.test(op[1].trim())
        ? true
        : !columnOperandAtStart(rest, imported);
    } else if (/(?<![<>!=])=\s*$/.test(before)) {
      valueSide = !columnOperandAtEnd(before.replace(/=\s*$/, ""), imported);
    } else continue;
    if (valueSide) out.push(m.index);
  }
  return out;
}

const EVENTS_FROM_RE = (evPlaceholders) =>
  new RegExp(
    String.raw`(?<!DELETE\s{1,20})\b(?:FROM|JOIN)\s+(?:ONLY\s+)?(?:(?:public\.)?"?events"?|\$\{\s*(?:${evPlaceholders})\s*\})(?![\w."])(?:\s+(?:AS\s+)?(?!(?:${SQL_KEYWORDS})\b)(\w+))?`,
    "gi"
  );

/**
 * A bound read from the clock (`now()`, `current_timestamp`, …) is no constant
 * to the planner: TimescaleDB plans EVERY chunk and drops them only when the
 * query starts (founder's pod, 19 Dec 2026: one subject's transition probe
 * planned in 176 ms with `now() - interval`, in 1.2 ms with the same instant
 * bound as a parameter; "Chunks excluded during startup: 51").
 */
const CLOCK_READ =
  /(?<![\w."])(?:now\s*\(|current_timestamp\b|current_date\b|localtimestamp\b|statement_timestamp\s*\(|transaction_timestamp\s*\(|clock_timestamp\s*\()|'(?:now|today|tomorrow|yesterday)'\s*::/i;

const OPERAND_STOP =
  /^(?:AND|OR|WHERE|ON|WHEN|THEN|ELSE|GROUP|ORDER|LIMIT|HAVING)\b/i;
const OPERAND_STOP_BEFORE =
  /(?:^|\s)(?:AND|OR|WHERE|ON|WHEN|THEN|ELSE|HAVING|LIMIT)$/i;

/**
 * SQL text with its comments (`-- …`, `/* … *\/`) blanked to spaces, quoted
 * text kept as is: an apostrophe inside a comment ("don't") would otherwise
 * break quote parity for the operand walks, and a `now()` inside a comment is
 * no clock read.
 */
function stripSqlComments(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      const end = close === -1 ? text.length : close + 1;
      out += text.slice(i, end);
      i = end - 1;
    } else if (c === "-" && text[i + 1] === "-") {
      const nl = text.indexOf("\n", i);
      const end = nl === -1 ? text.length : nl;
      out += " ".repeat(end - i);
      i = end - 1;
    } else if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close === -1 ? text.length : close + 2;
      out += text.slice(i, end).replace(/[^\n]/g, " ");
      i = end - 1;
    } else out += c;
  }
  return out;
}

/**
 * The SQL expression that starts at `from` and ends at the first `AND` / `OR` /
 * `,` / unmatched `)` at its own depth: `now() - interval '1 day'`, `((now()))`,
 * `date_trunc('day', now())`, `greatest(x, now())`. Quoted text is stepped over
 * but kept, so `'now'::timestamptz` still shows. A `CASE … END` is one
 * expression: its WHEN / THEN / ELSE do not end the operand.
 */
function operandAfter(text, from) {
  let depth = 0;
  let caseDepth = 0;
  let i = from;
  for (; i < text.length; i++) {
    const c = text[i];
    const wordStart = !/[\w.]/.test(text[i - 1] ?? " ");
    if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close === -1) return text.slice(from);
      i = close;
    } else if (c === "(") depth++;
    else if (c === ")") {
      if (depth === 0) break;
      depth--;
    } else if (
      depth === 0 &&
      wordStart &&
      /^CASE\b/i.test(text.slice(i, i + 5))
    )
      caseDepth++;
    else if (
      depth === 0 &&
      wordStart &&
      caseDepth > 0 &&
      /^END\b/i.test(text.slice(i, i + 4))
    )
      caseDepth--;
    else if (caseDepth > 0) continue;
    else if (c === "," && depth === 0) break;
    else if (
      depth === 0 &&
      /\s/.test(text[i - 1] ?? " ") &&
      OPERAND_STOP.test(text.slice(i))
    )
      break;
  }
  return text.slice(from, i);
}

/** Mirror of `operandAfter`: the expression that ends at `to` (the left side of a `<`). */
function operandBefore(text, to) {
  let depth = 0;
  let caseDepth = 0;
  let i = to - 1;
  for (; i >= 0; i--) {
    const c = text[i];
    const wordEnd = !/[\w.]/.test(text[i + 1] ?? " ");
    if (c === "'") {
      const open = text.lastIndexOf("'", i - 1);
      if (open === -1) return text.slice(0, to);
      i = open;
    } else if (c === ")") depth++;
    else if (c === "(") {
      if (depth === 0) break;
      depth--;
    } else if (
      depth === 0 &&
      wordEnd &&
      /(?<![\w.])END$/i.test(text.slice(0, i + 1))
    )
      caseDepth++;
    else if (
      depth === 0 &&
      wordEnd &&
      caseDepth > 0 &&
      /(?<![\w.])CASE$/i.test(text.slice(0, i + 1))
    )
      caseDepth--;
    else if (caseDepth > 0) continue;
    else if (c === "," && depth === 0) break;
    else if (
      depth === 0 &&
      /\s/.test(text[i] ?? "") &&
      OPERAND_STOP_BEFORE.test(text.slice(0, i))
    )
      break;
  }
  return text.slice(i + 1, to);
}

/** Whether SQL text bounds `alias`'s timestamp by a constant (a parameter or a literal; never the clock). */
function sqlTextBounded(rawText, alias, evSpellings, imported) {
  const text = stripSqlComments(rawText);
  const prefix = [
    String.raw`\b${esc(alias)}\.`,
    ...evSpellings.map((s) => String.raw`\$\{\s*${esc(s)}\.`),
    String.raw`(?<![\w."])`,
  ].join("|");
  const fwd = new RegExp(
    String.raw`(?:${prefix})"?timestamp"?\s*\}?\s*(?:>=|>|BETWEEN\b)\s*`,
    "gi"
  );
  for (const m of text.matchAll(fwd)) {
    const operand = text.slice(m.index + m[0].length);
    // A correlated bound (another row's column) does not exclude chunks at plan time.
    if (columnOperandAtStart(operand, imported)) continue;
    if (CLOCK_READ.test(operandAfter(text, m.index + m[0].length))) continue;
    return true;
  }
  const rev = new RegExp(
    String.raw`(?:<=|<)\s*(?:${prefix})"?timestamp"?\b`,
    "gi"
  );
  // `<clock> < e.timestamp` is the forward form written backwards: no bound.
  for (const m of text.matchAll(rev))
    if (!CLOCK_READ.test(operandBefore(text, m.index))) return true;
  return false;
}

/** Every pattern site in one file, with each marker's fate. */
export function findReadPatternSites(fileName, text) {
  const sf = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const lines = text.split("\n");
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const ev = tableBindings(sf, "events");
  const pr = tableBindings(sf, "proposals");
  const doc = tableBindings(sf, "documents");
  const imported = importedNames(sf);
  let builders;
  const getBuilders = () => (builders ??= sameFileBuilders(sf));

  /** @type {{pattern: string, line: number, what: string}[]} */
  const raw = [];
  const add = (pattern, line, what) => raw.push({ pattern, line, what });

  const evSpell = ev.spellings.map(esc).join("|");
  // A bound only on one branch (`since ? gte(events.timestamp, since) :
  // undefined`, or `? [bound] : []`) leaves the other branch unbounded: it
  // is no bound.
  const optionalEvBound = evSpell
    ? new RegExp(
        String.raw`\?\s*\[?\s*(?:gte|gt|lte|lt|between)\(\s*(?:${evSpell})\.timestamp\b[^?:]*:\s*(?:undefined|null|\[\s*\])`,
        "g"
      )
    : null;
  const drizzleEvBound = (text) => {
    const argText = optionalEvBound ? text.replace(optionalEvBound, "") : text;
    if (evSpell) {
      const a = new RegExp(
        String.raw`\b(?:gte|gt|between)\(\s*(?:${evSpell})\.timestamp\b`
      );
      const b = new RegExp(
        String.raw`\$\{\s*(?:${evSpell})\.timestamp\s*\}\s*(?:>=|>|BETWEEN\b)`,
        "i"
      );
      const c = new RegExp(
        String.raw`(?:<=|<)\s*\$\{\s*(?:${evSpell})\.timestamp\s*\}`
      );
      if (a.test(argText) || b.test(argText) || c.test(argText)) return true;
    }
    return /(?<![\w."])"?timestamp"?\s*(?:>=|>|BETWEEN\b)\s*(?:\$\{|\$\d|'(?!(?:now|today|tomorrow|yesterday)'))/i.test(
      argText
    );
  };

  const prSpell = pr.spellings.map(esc).join("|");
  const singleRow = (calls, argText) =>
    calls.some(
      (c) =>
        methodOf(c) === "limit" &&
        c.arguments.length === 1 &&
        c.arguments[0].getText(sf).trim() === "1"
    ) ||
    (prSpell !== "" &&
      new RegExp(String.raw`\beq\(\s*(?:${prSpell})\.id\s*,`).test(argText));

  const visit = (n) => {
    // ── drizzle builder chains ────────────────────────────────────────────
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      FROM_METHODS.has(n.expression.name.text) &&
      n.arguments.length >= 1
    ) {
      const target = n.arguments[0];
      const line = lineOf(n.expression.name.getStart(sf));
      if (ev.isRef(target)) {
        const calls = chainOf(n);
        if (SELECT_ROOTS.has(methodOf(calls[0]))) {
          const argText = chainArgText(sf, calls, getBuilders());
          if (!drizzleEvBound(argText))
            add("events-unbounded", line, `.${n.expression.name.text}(events)`);
        }
      }
      if (pr.isRef(target)) {
        const calls = chainOf(n);
        const root = calls[0];
        if (SELECT_ROOTS.has(methodOf(root))) {
          const argText = chainArgText(sf, calls, getBuilders());
          if (!singleRow(calls, argText)) {
            const sel =
              methodOf(root) === "selectDistinctOn"
                ? root.arguments[1]
                : root.arguments[0];
            if (!sel)
              add("proposal-data-whole", line, ".select() from proposals");
            else {
              let obj = sel;
              if (ts.isIdentifier(sel)) {
                const decl = findConstObject(sf, sel.text);
                if (decl) obj = decl;
              }
              if (ts.isObjectLiteralExpression(obj))
                for (const prop of obj.properties) {
                  if (
                    ts.isPropertyAssignment(prop) &&
                    pr.isRefData(prop.initializer)
                  )
                    add(
                      "proposal-data-whole",
                      lineOf(prop.getStart(sf)),
                      `${prop.name.getText(sf)}: ${prop.initializer.getText(sf)}`
                    );
                  if (
                    ts.isSpreadAssignment(prop) &&
                    ts.isCallExpression(prop.expression) &&
                    prop.expression.expression.getText(sf) ===
                      "getTableColumns" &&
                    prop.expression.arguments[0] &&
                    pr.isRef(prop.expression.arguments[0])
                  )
                    add(
                      "proposal-data-whole",
                      lineOf(prop.getStart(sf)),
                      "...getTableColumns(proposals)"
                    );
                }
            }
          }
        }
      }
    }
    // ── documents: a whole row loads working_state ────────────────────────
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      FROM_METHODS.has(n.expression.name.text) &&
      n.arguments.length >= 1 &&
      doc.isRef(n.arguments[0])
    ) {
      const root = chainOf(n)[0];
      if (SELECT_ROOTS.has(methodOf(root))) {
        const line = lineOf(n.expression.name.getStart(sf));
        const sel =
          methodOf(root) === "selectDistinctOn"
            ? root.arguments[1]
            : root.arguments[0];
        const isWholeTable = (e) =>
          doc.isRef(e) ||
          (ts.isCallExpression(e) &&
            e.expression.getText(sf) === "getTableColumns" &&
            e.arguments[0] &&
            doc.isRef(e.arguments[0]));
        if (!sel) add("document-working-state", line, ".select() of documents");
        else if (isWholeTable(sel))
          add(
            "document-working-state",
            line,
            "select(getTableColumns(documents))"
          );
        else {
          let obj = sel;
          if (ts.isIdentifier(sel)) obj = findConstObject(sf, sel.text) ?? sel;
          if (ts.isObjectLiteralExpression(obj))
            for (const prop of obj.properties) {
              if (ts.isPropertyAssignment(prop) && doc.isRef(prop.initializer))
                add(
                  "document-working-state",
                  lineOf(prop.getStart(sf)),
                  `${prop.name.getText(sf)}: documents`
                );
              if (ts.isSpreadAssignment(prop) && isWholeTable(prop.expression))
                add(
                  "document-working-state",
                  lineOf(prop.getStart(sf)),
                  "...getTableColumns(documents)"
                );
            }
        }
      }
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ["update", "delete"].includes(n.expression.name.text) &&
      n.arguments.length >= 1 &&
      doc.isRef(n.arguments[0])
    ) {
      for (const c of chainOf(n))
        if (methodOf(c) === "returning" && c.arguments.length === 0)
          add(
            "document-working-state",
            lineOf(c.expression.name.getStart(sf)),
            `${n.expression.name.text}(documents).returning()`
          );
    }
    // ── relational API: <db>.query.<table>.findMany(…) ────────────────────
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isPropertyAccessExpression(n.expression.expression) &&
      ts.isPropertyAccessExpression(n.expression.expression.expression) &&
      n.expression.expression.expression.name.text === "query"
    ) {
      const method = n.expression.name.text;
      const table = n.expression.expression.name.text;
      const line = lineOf(n.expression.name.getStart(sf));
      const arg = n.arguments[0];
      const argText = arg ? arg.getText(sf) : "";
      if (
        table === "events" &&
        (method === "findMany" || method === "findFirst") &&
        !/\b(?:gte|gt|between)\(\s*[\w.]*\btimestamp\b/.test(argText) &&
        !drizzleEvBound(argText)
      )
        add("events-unbounded", line, `query.events.${method}`);
      if (
        table === "documents" &&
        (method === "findMany" || method === "findFirst")
      ) {
        const cols =
          arg && ts.isObjectLiteralExpression(arg)
            ? arg.properties.find(
                (p) =>
                  ts.isPropertyAssignment(p) && p.name.getText(sf) === "columns"
              )
            : undefined;
        let whole = true;
        if (cols && ts.isObjectLiteralExpression(cols.initializer)) {
          const entries = cols.initializer.properties
            .filter(ts.isPropertyAssignment)
            .map((p) => [p.name.getText(sf), p.initializer.getText(sf)]);
          const ws = entries.find(([k]) => k === "workingState");
          const inclusive = entries.some(([, v]) => v === "true");
          whole = ws ? ws[1] === "true" : !inclusive;
        }
        if (whole)
          add("document-working-state", line, `query.documents.${method}`);
      }
      if (table === "proposals" && method === "findMany") {
        const cols =
          arg && ts.isObjectLiteralExpression(arg)
            ? arg.properties.find(
                (p) =>
                  ts.isPropertyAssignment(p) && p.name.getText(sf) === "columns"
              )
            : undefined;
        let whole = true;
        if (cols && ts.isObjectLiteralExpression(cols.initializer)) {
          const entries = cols.initializer.properties
            .filter(ts.isPropertyAssignment)
            .map((p) => [p.name.getText(sf), p.initializer.getText(sf)]);
          const data = entries.find(([k]) => k === "data");
          const inclusive = entries.some(([, v]) => v === "true");
          whole = data ? data[1] === "true" : !inclusive;
        }
        if (whole) add("proposal-data-whole", line, "query.proposals.findMany");
      }
    }
    // ── a single-table select prints a field's columns bare ───────────────
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      (n.expression.name.text === "from" ||
        n.expression.name.text === "returning") &&
      n.arguments.length >= 1
    ) {
      const calls = chainOf(n);
      const root = calls[0];
      const rootMethod = methodOf(root);
      const multiTable = calls.some(
        (c) =>
          JOIN_METHODS.has(methodOf(c)) ||
          (WRITE_ROOTS.has(rootMethod) && methodOf(c) === "from")
      );
      let sel;
      let outer;
      if (n.expression.name.text === "from" && SELECT_ROOTS.has(rootMethod)) {
        sel =
          rootMethod === "selectDistinctOn"
            ? root.arguments[1]
            : root.arguments[0];
        outer = n.arguments[0];
      } else if (
        n.expression.name.text === "returning" &&
        WRITE_ROOTS.has(rootMethod)
      ) {
        sel = n.arguments[0];
        outer = root.arguments[0];
      }
      if (sel && outer && !multiTable)
        // Reported on the line the template starts on (a marker goes above
        // it: inside the template it would be SQL text).
        for (const site of bareOuterColumnSites(sf, sel, outer.getText(sf)))
          add(
            "subquery-unqualified-column",
            lineOf(site.template.parent.getStart(sf)),
            `\${${site.column.getText(sf)}} inside a subquery of a single-table select prints bare`
          );
    }
    // ── a join that probes the JOINED table's key cast to text ────────────
    // `.from(links).innerJoin(focusSessions, eq(sql`${focusSessions.id}::text`,
    // links.toId))`: the joined table is the probed side, and its cast key
    // cannot use the primary-key index, so each probe scans the whole table
    // (founder's pod, 22 Dec 2026: the parent-session read, 332k calls at
    // 65 ms, 43 ms with a seq scan of 52,853 sessions, 0.1 ms as a key probe).
    // A cast on the DRIVING table (`.from(focusSessions).innerJoin(links, …
    // ${focusSessions.id}::text …)`) stays allowed: the other side is probed
    // by its own index.
    if (
      ts.isCallExpression(n) &&
      JOIN_METHODS.has(methodOf(n)) &&
      n.arguments.length >= 2 &&
      ts.isIdentifier(n.arguments[0]) &&
      JOINED_KEY_CAST_TABLES.has(n.arguments[0].text)
    ) {
      const joined = n.arguments[0].text;
      const castRe = new RegExp(
        String.raw`\$\{\s*${esc(joined)}\.id\s*\}\s*::\s*text\b`,
        "i"
      );
      const inCondition = (m) => {
        if (
          ts.isTemplateExpression(m) ||
          ts.isNoSubstitutionTemplateLiteral(m)
        ) {
          if (castRe.test(literalSqlText(sf, m)))
            add(
              "key-cast-to-text",
              lineOf(m.getStart(sf)),
              `join probes ${joined}.id::text`
            );
          return;
        }
        // `const join = eq(…)` then `.innerJoin(t, join)`: read the
        // condition where it is written (same file, `const` only).
        if (ts.isIdentifier(m) && !followed.has(m.text)) {
          followed.add(m.text);
          const init = constInitializerOf(m, m.text);
          if (init) inCondition(init);
          return;
        }
        ts.forEachChild(m, inCondition);
      };
      const followed = new Set();
      inCondition(n.arguments[1]);
    }
    // ── SQL text in literals ──────────────────────────────────────────────
    if (
      ts.isTemplateExpression(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isStringLiteral(n)
    ) {
      const sqlText = literalSqlText(sf, n);
      if (sqlText.length > 8 && isSqlLiteral(sf, n, sqlText)) {
        const line = lineOf(n.getStart(sf));
        const placeholders = ev.spellings.length
          ? ev.spellings.map(esc).join("|")
          : "events";
        for (const m of sqlText.matchAll(EVENTS_FROM_RE(placeholders))) {
          const alias = m[1] ?? "events";
          if (!sqlTextBounded(sqlText, alias, ev.spellings, imported))
            add("events-unbounded", line, m[0].replace(/\s+/g, " ").trim());
        }
        for (const _ of keyCastSites(sqlText, imported))
          add("key-cast-to-text", line, "pk::text compared with a value");
        // Raw SQL: `JOIN ${t} ON ${t.id}::text = …` probes the joined key cast.
        for (const m of sqlText.matchAll(RAW_JOIN_ON_RE)) {
          if (!JOINED_KEY_CAST_TABLES.has(m[1])) continue;
          const cast = new RegExp(
            String.raw`\$\{\s*${esc(m[1])}\.id\s*\}\s*::\s*text\b`,
            "i"
          );
          if (cast.test(m[2]))
            add("key-cast-to-text", line, `JOIN ${m[1]} ON ${m[1]}.id::text`);
        }
        if (/\bSELECT\s+\*\s+FROM\s+"?proposals"?(?![\w."])/i.test(sqlText))
          add("proposal-data-whole", line, "SELECT * FROM proposals");
        if (
          /\bSELECT\s+(?:\w+\.)?\*\s+FROM\s+(?:public\.)?"?documents"?(?![\w."])/i.test(
            sqlText
          )
        )
          add("document-working-state", line, "SELECT * FROM documents");
        // `eq(sql`${t.id}::text`, value)`: the template is the whole operand.
        const p = n.parent;
        if (
          new RegExp(String.raw`^\s*${ID_REF}\s*::\s*text\s*$`, "i").test(
            sqlText
          ) &&
          p &&
          ts.isTaggedTemplateExpression(p) &&
          p.parent &&
          ts.isCallExpression(p.parent) &&
          ["eq", "ne", "inArray"].includes(methodOf(p.parent))
        ) {
          const other = p.parent.arguments.find((a) => a !== p);
          const isColumn =
            other &&
            ts.isPropertyAccessExpression(other) &&
            ts.isIdentifier(other.expression) &&
            imported.has(other.expression.text);
          if (!isColumn || methodOf(p.parent) === "inArray")
            add("key-cast-to-text", line, "eq(pk::text, value)");
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  pr.isRefData = (node) =>
    ts.isPropertyAccessExpression(node) &&
    node.name.text === "data" &&
    pr.isRef(node.expression);
  visit(sf);

  // ── markers ─────────────────────────────────────────────────────────────
  const markerRe = new RegExp(String.raw`//\s*${esc(MARKER)}(.*)$`);
  const markerAt = (lineNo) => {
    const m = (lines[lineNo - 1] ?? "").match(markerRe);
    return m ? { line: lineNo, reason: m[1].trim() } : null;
  };
  const used = new Set();
  const sites = raw.map((s) => {
    let found = markerAt(s.line);
    for (let l = s.line - 1; !found && l >= 1; l--) {
      const t = (lines[l - 1] ?? "").trim();
      if (!/^(\/\/|\/\*|\*)/.test(t)) break;
      found = markerAt(l);
    }
    if (found) used.add(found.line);
    return {
      ...s,
      justified: Boolean(found && found.reason),
      reason: found?.reason ?? null,
    };
  });
  const emptyMarkers = [];
  const unusedMarkers = [];
  lines.forEach((l, i) => {
    const m = l.match(markerRe);
    if (!m) return;
    if (!m[1].trim()) emptyMarkers.push(i + 1);
    else if (!used.has(i + 1)) unusedMarkers.push(i + 1);
  });
  return { sites, emptyMarkers, unusedMarkers };
}

/** `const name = { … }` (optionally `as const`) in this file, the object literal. */
function findConstObject(sf, name) {
  let found;
  const visit = (n) => {
    if (found) return;
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer
    ) {
      let init = n.initializer;
      while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init))
        init = init.expression;
      if (ts.isObjectLiteralExpression(init)) found = init;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** Same-file variable initializers named `name` (every declaration, any scope). */
function findInitializers(sf, name) {
  const out = [];
  const visit = (n) => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer
    )
      out.push(n.initializer);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The `sql` templates a selected field evaluates to: direct, `.as()`/`.mapWith()`, a ternary, a same-file const (one level). */
function fieldTemplates(sf, expr, depth = 0) {
  let e = expr;
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isNonNullExpression(e)
    )
      e = e.expression;
    else if (
      ts.isCallExpression(e) &&
      ts.isPropertyAccessExpression(e.expression) &&
      FIELD_WRAPPERS.has(e.expression.name.text)
    )
      e = e.expression.expression;
    else break;
  }
  if (ts.isTaggedTemplateExpression(e))
    return isSqlTag(e.tag.getText(sf)) && ts.isTemplateExpression(e.template)
      ? [e.template]
      : [];
  if (ts.isConditionalExpression(e))
    return [
      ...fieldTemplates(sf, e.whenTrue, depth),
      ...fieldTemplates(sf, e.whenFalse, depth),
    ];
  if (ts.isIdentifier(e) && depth < 1)
    return findInitializers(sf, e.text).flatMap((i) =>
      fieldTemplates(sf, i, depth + 1)
    );
  return [];
}

const RELATION_RE =
  /\b(?:FROM|JOIN)\s+(?:ONLY\s+)?(?:\$\{@(\d+)\}|(?!LATERAL\b)([A-Za-z_][\w.]*)(?![\w.]|\s*\())/gi;

/**
 * The placeholders `${<outer>.<col>}` that sit inside a subquery of a
 * selected field's own template, where that subquery (or one around it, up to
 * the field) reads a TABLE: `FROM ${table}`, `FROM table alias`, `JOIN …`.
 * Only a table can hold a column of the same name; a subquery over a function
 * (`jsonb_array_elements(…) AS s(v)`, `unnest(…) AS x`) or a derived table
 * names its own columns, so a bare outer name there still reaches the outer
 * row and is not reported. Parentheses are counted on the literal text,
 * outside '…' strings; a `(` directly followed by SELECT opens a subquery.
 */
function bareOuterColumnSites(sf, sel, outerText) {
  let obj = sel;
  if (ts.isIdentifier(sel)) obj = findConstObject(sf, sel.text) ?? sel;
  if (!ts.isObjectLiteralExpression(obj)) return [];
  const sites = [];
  for (const prop of obj.properties) {
    const value = ts.isPropertyAssignment(prop)
      ? prop.initializer
      : ts.isShorthandPropertyAssignment(prop)
        ? prop.name
        : null;
    if (!value) continue;
    for (const tpl of fieldTemplates(sf, value)) {
      // The template as one text, each `${expr}` as `${@<i>}`.
      const spans = tpl.templateSpans.map((sp) => {
        let ex = sp.expression;
        while (ts.isParenthesizedExpression(ex)) ex = ex.expression;
        return ex;
      });
      let full = tpl.head.text;
      const at = [];
      tpl.templateSpans.forEach((sp, i) => {
        at.push(full.length);
        full += "${@" + i + "}" + sp.literal.text;
      });
      // Balanced parentheses outside strings; `select` marks a subquery.
      const pairs = [];
      const open = [];
      let inString = false;
      for (let i = 0; i < full.length; i++) {
        const ch = full[i];
        if (ch === "'") inString = !inString;
        else if (inString) continue;
        else if (ch === "(")
          open.push({
            open: i,
            select: /^\s*SELECT\b/i.test(full.slice(i + 1)),
          });
        else if (ch === ")" && open.length)
          pairs.push({ ...open.pop(), close: i });
      }
      const readsTable = (pr) => {
        let own = "";
        for (let i = pr.open + 1; i < pr.close; i++)
          if (
            !pairs.some(
              (q) =>
                q.open > pr.open &&
                q.close < pr.close &&
                i > q.open &&
                i < q.close
            )
          )
            own += full[i];
        for (const m of own.matchAll(RELATION_RE)) {
          if (m[2] !== undefined) return true;
          const ex = spans[Number(m[1])];
          if (ex && ts.isIdentifier(ex)) return true;
        }
        return false;
      };
      spans.forEach((ex, i) => {
        if (
          !ts.isPropertyAccessExpression(ex) ||
          ex.expression.getText(sf) !== outerText
        )
          return;
        const around = pairs.filter(
          (pr) => pr.select && pr.open < at[i] && at[i] < pr.close
        );
        if (around.some(readsTable)) sites.push({ column: ex, template: tpl });
      });
    }
  }
  return sites;
}

/**
 * A cheap text pre-check, so the AST is built only for files that could hold
 * a site: every trigger the detector reads (SQL text naming the tables, a
 * `::text` / `AS text` cast, a database or schema import beside the table
 * names, a marker). The tripwire asserts it admits every fixture site.
 */
export function mayHoldSite(text) {
  return (
    text.includes(MARKER) ||
    /::\s*text\b|\bAS\s+text\b/i.test(text) ||
    (/\(\s*SELECT\b/i.test(text) && /\.(?:from|returning)\(/.test(text)) ||
    /\b(?:FROM|JOIN)\s+(?:ONLY\s+)?(?:public\.)?"?(?:events|proposals|documents)"?(?![\w."])/i.test(
      text
    ) ||
    (/\b(?:events|proposals|documents)\b/.test(text) &&
      (/["'][^"'\n]*(?:database|schema)[^"'\n]*["']/.test(text) ||
        /\bpgTable\(/.test(text)))
  );
}

/** Unjustified sites per pattern per file key, every justified site, and every bad marker, over `files`. */
export function scanReadPatterns(files, keyOf) {
  /** @type {Record<string, Record<string, number>>} */
  const counts = Object.fromEntries(PATTERNS.map((p) => [p, {}]));
  const justified = [];
  const emptyMarkers = [];
  const unusedMarkers = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    if (!mayHoldSite(text)) continue;
    const k = keyOf(f);
    const r = findReadPatternSites(f, text);
    for (const s of r.sites) {
      if (s.justified)
        justified.push(`${k}:${s.line} [${s.pattern}] ${s.reason}`);
      else counts[s.pattern][k] = (counts[s.pattern][k] ?? 0) + 1;
    }
    for (const l of r.emptyMarkers) emptyMarkers.push(`${k}:${l}`);
    for (const l of r.unusedMarkers) unusedMarkers.push(`${k}:${l}`);
  }
  return { counts, justified, emptyMarkers, unusedMarkers };
}

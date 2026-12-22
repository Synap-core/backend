/**
 * The scanner behind `relations-reads-live.test.ts`: finds every READ of the
 * `relations` table in a source file, and says which ones carry a live filter
 * in their OWN statement.
 *
 * Why not a regex over the file (as `links-reads-live` does): a count per file
 * lets one filtered read cancel an unfiltered one beside it. Here a read is
 * grouped with the statement it sits in, and only a filter inside THAT
 * statement cancels it.
 *
 * A source file is first lexed (`lexSource`): comments are blanked, and a
 * second copy also blanks the text of every string and template literal, so
 * bracket depth and `;` / `,` are only ever read from real code.
 *
 * The statement of a read is:
 *  - Drizzle (`.from(relations)`, `.innerJoin(relations,`, `.query.relations.`,
 *    `scopedDb(a).findMany(relations, {…})`): from the read to the end of its
 *    chain: a `;` or `,` at the read's own depth, or the bracket that closes
 *    the call the read sits in. A `findMany(relations, …)` read ends at its
 *    own closing paren.
 *  - Raw SQL (`FROM relations`, `JOIN relations`, `from ${relations}`): the
 *    string or template literal that holds it.
 * Reads in the same statement share it: unfiltered = reads minus filters there,
 * floored at 0.
 *
 * A FILTER is `liveRelationWhere(`, an explicit `state = 'active'` in the
 * statement's own text, or `eq(relations.state, "active")`. A bare
 * `relations.state` (a writer's `.set({ state })`) is not one.
 *
 * What it does NOT see, measured: a table passed through a variable (the
 * access registry, `grant-read`, `webhook-delivery` register `relations` and
 * read it by hand), `relations` re-imported under another name or aliased with
 * `alias()`, a query built across statements (`const q = db.select().from(
 * relations); q.where(…)`: it reads as unfiltered, which is the safe side),
 * and a `state = 'active'` that belongs to ANOTHER table in the same
 * statement (it would cancel a read; every `relations` statement of today was
 * checked by hand for this).
 *
 * Two limits of the arithmetic, both on the safe side today (no filter exists
 * yet): a statement's reads and filters are only COUNTED, so one read carrying
 * two filters would cancel a second bare read in the same statement; and a
 * filter cannot be told apart from one aimed at another alias of the table.
 * W2 tightens both when the first filters land.
 *
 * `findBlindSpots` names the forms the scan cannot follow (an aliased import,
 * `alias(relations, …)`, `public.relations`, `USING relations`), so a new one
 * turns the tripwire red instead of slipping past it.
 */

export type Lexed = {
  /** The source with comments blanked (same length, same newlines). */
  code: string;
  /** `code` with the text of every string and template literal blanked too. */
  skeleton: string;
  /** Every string and template literal: index of its opening and closing delimiter. */
  literals: Array<{ start: number; end: number }>;
  /** False when a template literal was left open: the lexer lost its place. */
  balanced: boolean;
};

const REGEX_PRECEDERS = new Set([..."(,=:[!&|?{};+-*%<>~^"]);

function previousWord(src: string, at: number): string {
  let j = at - 1;
  while (j >= 0 && /\s/.test(src.charAt(j))) j--;
  const end = j + 1;
  while (j >= 0 && /\w/.test(src.charAt(j))) j--;
  return src.slice(j + 1, end);
}

export function lexSource(src: string): Lexed {
  const n = src.length;
  const code = src.split("");
  const skeleton = src.split("");
  const literals: Lexed["literals"] = [];
  // A frame is a template literal's text (`tpl`) or a `${ … }` inside one.
  const stack: Array<
    { t: "tpl"; start: number } | { t: "expr"; braces: number }
  > = [];
  const blank = (arr: string[], a: number, b: number) => {
    for (let k = a; k < b && k < n; k++) if (arr[k] !== "\n") arr[k] = " ";
  };
  let i = 0;
  let prev = "";
  while (i < n) {
    const c = src.charAt(i);
    const top = stack[stack.length - 1];
    if (top && top.t === "tpl") {
      if (c === "\\") {
        blank(skeleton, i, i + 2);
        i += 2;
        continue;
      }
      if (c === "`") {
        stack.pop();
        literals.push({ start: top.start, end: i });
        skeleton[i] = " ";
        i++;
        prev = "`";
        continue;
      }
      if (c === "$" && src.charAt(i + 1) === "{") {
        stack.push({ t: "expr", braces: 0 });
        skeleton[i] = " ";
        skeleton[i + 1] = " ";
        i += 2;
        prev = "{";
        continue;
      }
      blank(skeleton, i, i + 1);
      i++;
      continue;
    }
    if (c === "/" && src.charAt(i + 1) === "/") {
      let e = src.indexOf("\n", i);
      if (e < 0) e = n;
      blank(code, i, e);
      blank(skeleton, i, e);
      i = e;
      continue;
    }
    if (c === "/" && src.charAt(i + 1) === "*") {
      let e = src.indexOf("*/", i + 2);
      e = e < 0 ? n : e + 2;
      blank(code, i, e);
      blank(skeleton, i, e);
      i = e;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src.charAt(j) !== c && src.charAt(j) !== "\n") {
        if (src.charAt(j) === "\\") j++;
        j++;
      }
      literals.push({ start: i, end: j });
      blank(skeleton, i, j + 1);
      i = j + 1;
      prev = c;
      continue;
    }
    if (c === "`") {
      stack.push({ t: "tpl", start: i });
      skeleton[i] = " ";
      i++;
      continue;
    }
    if (
      c === "/" &&
      (prev === "" ||
        REGEX_PRECEDERS.has(prev) ||
        /^(return|typeof|case)$/.test(previousWord(src, i)))
    ) {
      // A regex literal: its quotes and backticks are not code.
      let j = i + 1;
      let inClass = false;
      while (j < n && src.charAt(j) !== "\n") {
        const d = src.charAt(j);
        if (d === "\\") {
          j += 2;
          continue;
        }
        if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "/" && !inClass) break;
        j++;
      }
      blank(skeleton, i, j + 1);
      i = j + 1;
      prev = "/";
      continue;
    }
    if (top && top.t === "expr") {
      if (c === "{") top.braces++;
      else if (c === "}") {
        if (top.braces === 0) {
          stack.pop();
          skeleton[i] = " ";
          i++;
          prev = "}";
          continue;
        }
        top.braces--;
      }
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return {
    code: code.join(""),
    skeleton: skeleton.join(""),
    literals,
    balanced: stack.length === 0,
  };
}

/** The four shapes a read takes; the tripwire proves each occurs in the tree. */
export type ReadShape = "drizzle" | "scopedDb" | "relationsInterp" | "rawSql";

type DrizzleRead = { re: RegExp; shape: ReadShape; depth: 0 | 1 };

const DRIZZLE_READS: DrizzleRead[] = [
  { re: /\.from\(\s*relations\s*\)/g, shape: "drizzle", depth: 0 },
  {
    re: /\.(?:inner|left|right|full|cross)?[Jj]oin\(\s*relations\s*,/g,
    shape: "drizzle",
    depth: 0,
  },
  { re: /\.query\.relations\./g, shape: "drizzle", depth: 0 },
  // `scopedDb(access).findMany<typeof relations.$inferSelect>(relations, {…})`:
  // the generic may span lines; the read ends at the call's own `)`.
  {
    re: /\bfind(?:Many|First)\s*(?:<[^()]*>)?\(\s*relations\s*[,)]/g,
    shape: "scopedDb",
    depth: 1,
  },
];

const SQL_READS: Array<{ re: RegExp; shape: ReadShape }> = [
  // `DELETE FROM relations` is a write, not a read.
  {
    re: /(?<!\bdelete\s+)\bfrom\s+(?:"relations"|relations)(?![\w.])/gi,
    shape: "rawSql",
  },
  { re: /\bjoin\s+(?:"relations"|relations)(?![\w.])/gi, shape: "rawSql" },
  {
    re: /(?<!\bdelete\s+)\b(?:from|join)\s+\$\{\s*relations\s*\}/gi,
    shape: "relationsInterp",
  },
];

const FILTERS: RegExp[] = [
  /\bliveRelationWhere\(/g,
  /\bstate\s*=\s*'active'/g,
  /\beq\(\s*relations\.state\s*,\s*["']active["']\s*\)/g,
];

const countMatches = (res: RegExp[], s: string) =>
  res.reduce((n, re) => n + [...s.matchAll(re)].length, 0);

/** Index where the statement that starts at `from` ends (see the header). */
function statementEnd(skeleton: string, from: number, depth: 0 | 1): number {
  let d: number = depth;
  for (let i = from; i < skeleton.length; i++) {
    const c = skeleton.charAt(i);
    if ("([{".includes(c)) d++;
    else if (")]}".includes(c)) {
      if (d === 0) return i;
      d--;
      if (depth === 1 && d === 0) return i + 1;
    } else if (d === 0 && (c === ";" || c === ",")) return i;
  }
  return skeleton.length;
}

export type StatementReport = {
  line: number;
  reads: number;
  filters: number;
  unfiltered: number;
  shapes: ReadShape[];
};

export type FileReport = {
  statements: StatementReport[];
  reads: number;
  unfiltered: number;
  shapeCounts: Record<ReadShape, number>;
  balanced: boolean;
};

export function scanRelationReads(src: string): FileReport {
  const { code, skeleton, literals, balanced } = lexSource(src);
  const groups = new Map<
    string,
    { reads: number; start: number; end: number; shapes: ReadShape[] }
  >();
  const add = (key: string, start: number, end: number, shape: ReadShape) => {
    const g = groups.get(key) ?? { reads: 0, start, end, shapes: [] };
    g.reads++;
    g.start = Math.min(g.start, start);
    g.shapes.push(shape);
    groups.set(key, g);
  };
  for (const { re, shape, depth } of DRIZZLE_READS) {
    for (const m of code.matchAll(re)) {
      const at = m.index ?? 0;
      const end = statementEnd(skeleton, at + m[0].length, depth);
      add(`d${end}`, at, end, shape);
    }
  }
  for (const { re, shape } of SQL_READS) {
    for (const m of code.matchAll(re)) {
      const at = m.index ?? 0;
      let lit: { start: number; end: number } | null = null;
      for (const l of literals) {
        if (l.start < at && at < l.end && (!lit || l.start > lit.start))
          lit = l;
      }
      if (!lit) continue; // not inside a literal: prose, not SQL
      add(`s${lit.start}`, lit.start, lit.end, shape);
    }
  }
  const shapeCounts: Record<ReadShape, number> = {
    drizzle: 0,
    scopedDb: 0,
    relationsInterp: 0,
    rawSql: 0,
  };
  const statements: StatementReport[] = [];
  let reads = 0;
  let unfiltered = 0;
  for (const g of groups.values()) {
    const filters = countMatches(FILTERS, code.slice(g.start, g.end));
    const u = Math.max(0, g.reads - filters);
    reads += g.reads;
    unfiltered += u;
    for (const s of g.shapes) shapeCounts[s]++;
    statements.push({
      line: src.slice(0, g.start).split("\n").length,
      reads: g.reads,
      filters,
      unfiltered: u,
      shapes: g.shapes,
    });
  }
  statements.sort((a, b) => a.line - b.line);
  return { statements, reads, unfiltered, shapeCounts, balanced };
}

const BLIND_SPOTS: Array<{ re: RegExp; what: string }> = [
  {
    re: /import\s*(?:type\s*)?\{[^}]*\brelations\s+as\s+\w+/g,
    what: "relations imported under another name",
  },
  { re: /\balias\(\s*relations\b/g, what: "alias(relations, …)" },
  { re: /\bschema\.relations\b/g, what: "schema.relations" },
  { re: /\bpublic\.relations\b/gi, what: "public.relations in SQL" },
  { re: /\busing\s+relations\b/gi, what: "USING relations in SQL" },
];

/** The forms of read this scan cannot follow, found in `src` (empty = none). */
export function findBlindSpots(src: string): string[] {
  const { code } = lexSource(src);
  return BLIND_SPOTS.filter(({ re }) => [...code.matchAll(re)].length > 0).map(
    ({ what }) => what
  );
}

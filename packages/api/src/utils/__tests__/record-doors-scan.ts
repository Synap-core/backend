/**
 * Reads a source file for its writes on `entities` (for `record-doors.tripwire.test.ts`).
 *
 * `named`: the table is named where it is written, by its own name or by the
 * one it was imported under. `unnamed`: the table is held by a variable, so
 * the text does not say which one it is; a person has to.
 */
export interface FoundWrites {
  named: number;
  unnamed: number;
}

const TABLE = "entities";
/** The shared steps that write on a record for their caller. */
const STEPS =
  /new EntityRepository\(|(?<!function )\b(?:unmergeEntities|mergeEntities|applyEntityMerge|purgeEntityForGood)\((?!\s*input\b[^)]*\{)/g;
/** `.update(x).set(`, `.delete(x).where(`, `.insert(x).values(`: Drizzle's own. */
const QUERY =
  /\.(?:update\(\s*([^()]+?)\s*\)\s*\.set|delete\(\s*([^()]+?)\s*\)\s*\.where|insert\(\s*([^()]+?)\s*\)\s*\.values)\(/g;
/** The same without its next step: enough when the table is `entities`. */
const BARE =
  /\.(?:update|delete|insert)\(\s*([\w.]+)\s*\)(?!\s*\.(?:set|where|values)\()/g;
const SQL =
  /\b(?:UPDATE|DELETE\s+FROM|INSERT\s+INTO)\s+(?:"?(\w+)"?(?=[\s(])|\$\{\s*((?:[^{}]|\{[^{}]*\})+?)\s*\})/g;

/** The names each imported or renamed table goes by in this file. */
function renames(code: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, from, to] of code.matchAll(/\b(\w+)\s+as\s+(\w+)\b/g))
    out.set(to!, from!);
  for (const [, body] of code.matchAll(/\b(?:const|let)\s*\{([^}]*)\}\s*=/g))
    for (const [, from, to] of body!.matchAll(/\b(\w+)\s*:\s*(\w+)\b/g))
      out.set(to!, from!);
  for (const [, to, from] of code.matchAll(
    /\b(?:const|let)\s+(\w+)\s*=\s*(?:\w+\.)?(\w+)\s*;/g
  ))
    out.set(to!, from!);
  return out;
}

export function writesIn(
  source: string,
  /** Every table the schema exports, by the name it exports. */
  tables: ReadonlySet<string>
): FoundWrites {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const names = renames(code);
  const found = { named: [...code.matchAll(STEPS)].length, unnamed: 0 };
  const read = (expression: string) => {
    const last = expression.trim().split(".").at(-1)!;
    const table = tables.has(last) ? last : (names.get(last) ?? last);
    if (table === TABLE) found.named += 1;
    else if (!tables.has(table)) found.unnamed += 1;
  };
  for (const m of code.matchAll(QUERY)) read((m[1] ?? m[2] ?? m[3])!);
  for (const m of code.matchAll(BARE)) {
    const last = m[1]!.split(".").at(-1)!;
    if ((names.get(last) ?? last) === TABLE) found.named += 1;
  }
  for (const m of code.matchAll(SQL)) {
    if (m[1] === TABLE) found.named += 1;
    else if (m[2]) read(m[2]);
  }
  return found;
}

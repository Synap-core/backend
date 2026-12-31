/**
 * TRIPWIRE `ask-one-door` — every question the person is asked is filed
 * through the ONE question door (`services/focus-sessions/file-ask.ts`, plan
 * b4e8769a §11.4 A3), so the checks before filing (A4) and the envelope's
 * refusals (A10) reach every producer at once.
 *
 * The door has two entrances (`file-ask.ts` says why): `fileAsk` for one
 * declared slot, whose writer is `blockExpectedOutput`; `fileAskList` for a
 * producer that writes a whole slot list under its own lock, naming its door
 * (`FILE_ASK_DOORS`).
 *
 * THE RULES, over every non-test source file of the api, the jobs and the api
 * app (derived by walking the trees; parsed with the TypeScript compiler, so a
 * string or a comment never counts):
 *   1. `stampAskProvenance` (who asked) is NAMED only by `file-ask-list.ts`
 *      (and its own module): any identifier counts, so a call, an import
 *      (aliased or not), a destructured dynamic import, a re-export, a
 *      `ns.stampAskProvenance` or passing it as a value all fail; so does an
 *      `export *` of its module.
 *   2. `blockExpectedOutput` (the writer): the same, named only by
 *      `file-ask.ts` (and its own module).
 *   3. The `door` of every `fileAskList(…)` call is one of `FILE_ASK_DOORS`,
 *      and every door is used at exactly one call: a new producer adds its
 *      door, and a door nobody uses is removed.
 *   4. A slot handed to the person is built where it is a literal
 *      `owner: "human"`. The files that build one are EXACTLY the allowance
 *      below (file and count), each with the door its slot reaches: a new
 *      producer fails until it is filed through a door and listed; a producer
 *      that stops building one must leave the list.
 *
 * WHAT IT DOES NOT SEE, stated:
 *   - a slot whose `owner` is computed (a variable, a spread of a client's
 *     list). Those come through the wire doors (`session_start`,
 *     `output_mutations`, `hub_patch`, `person_update*`), which rule 3 pins;
 *   - a writer reached by a computed name (`mod["blockExpectedOutput"]`, a
 *     name built at runtime) or through `export *` of a module that itself
 *     re-exports it under another name;
 *   - a door name in a variable (`fileAskList(a, b, opts)`): rule 3 fails it
 *     as "no literal door", it does not resolve it;
 *   - test files, `.d.ts`, and code outside the three roots.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const BACKEND_ROOT = join(import.meta.dirname, "../../../..");
const ROOTS = ["packages/api/src", "packages/jobs/src", "apps/api/src"];
const FOCUS = "packages/api/src/services/focus-sessions";
const DOOR_FILE = `${FOCUS}/file-ask.ts`;
const SLOTS_FILE = `${FOCUS}/file-ask-list.ts`;
/** Each guarded name, its own module, and the ONE file allowed to name it. */
const GUARDED: ReadonlyArray<{ name: string; home: string; door: string }> = [
  {
    name: "stampAskProvenance",
    home: `${FOCUS}/slot-asked-event.ts`,
    door: SLOTS_FILE,
  },
  {
    name: "blockExpectedOutput",
    home: `${FOCUS}/block-output.ts`,
    door: DOOR_FILE,
  },
];

/**
 * Rule 4's allowance: the files that build an `owner: "human"` literal, how
 * many, and where each slot goes. EXACT: it must equal what the scan finds.
 */
const HUMAN_SLOT_BUILDERS: Record<string, { count: number; reaches: string }> =
  {
    [`${FOCUS}/block-output.ts`]: {
      count: 3,
      reaches:
        "block (the writer behind fileAsk: its stamp, and the slot as stamped for the guidance)",
    },
    [`${FOCUS}/param-slots.ts`]: {
      count: 2,
      reaches:
        "session_start_playbook, follow_playbook, playbook_run, proposal_start, external_agent_param",
    },
    [`${FOCUS}/evaluations/record.ts`]: {
      count: 1,
      reaches: "criterion_grade, criterion_question",
    },
    [`${FOCUS}/start-orchestrator.ts`]: {
      count: 1,
      reaches: "session_start (createFocusSession)",
    },
    [`${FOCUS}/complete-session.ts`]: {
      count: 1,
      reaches: "output_mutations (updateFocusSession addOutput)",
    },
    "packages/api/src/routers/mcp/handlers/ask-person.ts": {
      count: 1,
      reaches:
        "output_mutations (updateFocusSession), session_start (createFocusSession)",
    },
    [`${FOCUS}/slotless-room-question.ts`]: {
      count: 1,
      reaches: "output_mutations (updateFocusSession)",
    },
    "packages/api/src/services/document-patch/ask-slots.ts": {
      count: 1,
      reaches: "output_mutations (updateFocusSession)",
    },
    "packages/api/src/services/decisions/decision-ask-reactor.ts": {
      count: 2,
      reaches: "decision_reactor",
    },
    "packages/api/src/services/agent-dispatch/poll-external-agents.ts": {
      count: 1,
      reaches: "external_agent_approval",
    },
    "packages/api/src/services/agent-templates/self-heal.ts": {
      count: 1,
      reaches: "agent_template",
    },
    "packages/api/src/services/pod-care/index.ts": {
      count: 1,
      reaches: "pod_care",
    },
    // Not producers: the literal is never written to a session.
    "packages/api/src/routers/mcp/handlers/session-write-echo.ts": {
      count: 1,
      reaches: "none: the reply's echo of a stored slot",
    },
    "packages/api/src/services/status/status-facts.ts": {
      count: 1,
      reaches: "none: a read projection of an owed slot",
    },
  };

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (
      name === "node_modules" ||
      name === "dist" ||
      name === "__tests__" ||
      name === "__tripwires__"
    )
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (
      p.endsWith(".ts") &&
      !p.endsWith(".test.ts") &&
      !p.endsWith(".d.ts")
    )
      out.push(p);
  }
  return out;
}

const parse = (file: string, src: string) =>
  ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);

function unwrap(e: ts.Expression): ts.Expression {
  let x = e;
  while (
    ts.isAsExpression(x) ||
    ts.isParenthesizedExpression(x) ||
    ts.isSatisfiesExpression(x)
  )
    x = x.expression;
  return x;
}

function visit(node: ts.Node, fn: (n: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (c) => visit(c, fn));
}

/** A property's name, quoted or not (`owner`, `"owner"`, `'owner'`). */
function propName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  return null;
}

/** `owner: "human"` (or `"owner": "human"`) property assignments. */
function humanOwnerLiterals(sf: ts.SourceFile): number {
  let n = 0;
  visit(sf, (node) => {
    if (
      ts.isPropertyAssignment(node) &&
      propName(node.name) === "owner" &&
      ts.isStringLiteralLike(unwrap(node.initializer)) &&
      (unwrap(node.initializer) as ts.StringLiteralLike).text === "human"
    )
      n++;
  });
  return n;
}

/** The callee name of each call to one of `names` (a plain or member call). */
function callsOf(sf: ts.SourceFile, name: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  visit(sf, (node) => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    const called = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : null;
    if (called === name) out.push(node);
  });
  return out;
}

/**
 * Every identifier spelled `name`: a call, an import or export specifier
 * (either side of an `as`), a destructured binding, a property access, a
 * value passed along. Its own declaration in `home` is not a use.
 */
function namesOf(sf: ts.SourceFile, name: string): number {
  let n = 0;
  visit(sf, (node) => {
    if (!ts.isIdentifier(node) || node.text !== name) return;
    const parent = node.parent;
    if (
      parent &&
      (ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) &&
      parent.name === node
    )
      return;
    n++;
  });
  return n;
}

/** `export * from "…/<module>"` statements re-exporting `home`'s module. */
function starExportsOf(sf: ts.SourceFile, home: string): number {
  const base = home.split("/").pop()!.replace(/\.ts$/, "");
  let n = 0;
  for (const st of sf.statements) {
    if (
      ts.isExportDeclaration(st) &&
      !st.exportClause &&
      st.moduleSpecifier &&
      ts.isStringLiteralLike(st.moduleSpecifier) &&
      st.moduleSpecifier.text.replace(/\.js$/, "").endsWith(`/${base}`)
    )
      n++;
  }
  return n;
}

/** The `door` a `fileAskList(before, after, { door })` call names, or null. */
function doorOf(call: ts.CallExpression): string | null {
  const opts = call.arguments[2];
  if (!opts || !ts.isObjectLiteralExpression(opts)) return null;
  for (const p of opts.properties) {
    if (
      ts.isPropertyAssignment(p) &&
      propName(p.name) === "door" &&
      ts.isStringLiteralLike(unwrap(p.initializer))
    )
      return (unwrap(p.initializer) as ts.StringLiteralLike).text;
  }
  return null;
}

/** `FILE_ASK_DOORS`, read from its source (the tripwire imports no service). */
function declaredDoors(): string[] {
  const file = join(BACKEND_ROOT, SLOTS_FILE);
  const sf = parse(file, readFileSync(file, "utf8"));
  const doors: string[] = [];
  visit(sf, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(sf) === "FILE_ASK_DOORS" &&
      node.initializer
    ) {
      const arr = unwrap(node.initializer);
      if (ts.isArrayLiteralExpression(arr))
        for (const el of arr.elements)
          if (ts.isStringLiteralLike(el)) doors.push(el.text);
    }
  });
  return doors;
}

interface Scanned {
  file: string;
  src: string;
  /** Parsed on first use, once: most files never spell a hunted name. */
  readonly sf: ts.SourceFile;
}

const scanned: Scanned[] = ROOTS.flatMap((root) =>
  walk(join(BACKEND_ROOT, root)).map((abs) => {
    const src = readFileSync(abs, "utf8");
    let sf: ts.SourceFile | undefined;
    return {
      file: relative(BACKEND_ROOT, abs).split("\\").join("/"),
      src,
      get sf() {
        return (sf ??= parse(abs, src));
      },
    };
  })
);

/**
 * The files whose source contains `text`. Every check below matches an
 * identifier, a property name, a string literal or a module path by its exact
 * text, so a file that never spells it cannot match: only these are walked
 * (walking every file's AST once per check was this suite's whole cost).
 */
const spelling = (text: string) => scanned.filter((s) => s.src.includes(text));

describe("ask-one-door — every question goes through one door", () => {
  it("the scan can still see what it hunts (self-check)", () => {
    const sf = parse(
      "x.ts",
      [
        'const a = { owner: "human" as const, label: "x" };',
        "const b = { owner: 'human' };",
        'if (s.owner === "human") {}',
        'const t = "owner: \\"human\\"";',
        'fileAskList(x, y, { door: "pod_care" });',
        "stampAskProvenance(x, y, {});",
        'const q = { "owner": "human" };',
      ].join("\n")
    );
    expect(humanOwnerLiterals(sf)).toBe(3);
    // Every way to reach the writer by name is a use.
    const aliased = parse(
      "y.ts",
      [
        'import { blockExpectedOutput as block } from "./block-output.js";',
        'const { blockExpectedOutput: b2 } = await import("./block-output.js");',
        'export { blockExpectedOutput } from "./block-output.js";',
        "run(mod.blockExpectedOutput);",
        "// blockExpectedOutput in a comment",
        'const s = "blockExpectedOutput";',
      ].join("\n")
    );
    expect(namesOf(aliased, "blockExpectedOutput")).toBe(4);
    const declared = parse(
      "z.ts",
      "export async function blockExpectedOutput() {}"
    );
    expect(namesOf(declared, "blockExpectedOutput")).toBe(0);
    const star = parse(
      "w.ts",
      'export * from "../focus-sessions/block-output.js";'
    );
    expect(starExportsOf(star, `${FOCUS}/block-output.ts`)).toBe(1);
    const [call] = callsOf(sf, "fileAskList");
    expect(call && doorOf(call)).toBe("pod_care");
    expect(callsOf(sf, "stampAskProvenance")).toHaveLength(1);
    expect(declaredDoors().length).toBeGreaterThanOrEqual(15);
    expect(scanned.length).toBeGreaterThan(500);
  });

  for (const g of GUARDED) {
    it(`only ${g.door.split("/").pop()} names ${g.name}`, () => {
      const naming = spelling(g.name)
        .filter((s) => s.file !== g.home && namesOf(s.sf, g.name) > 0)
        .map((s) => s.file);
      expect(naming).toEqual([g.door]);
      const callers = spelling(g.name).filter(
        (s) => callsOf(s.sf, g.name).length > 0 && s.file !== g.home
      );
      expect(callers.map((s) => s.file)).toEqual([g.door]);
      const stars = spelling(g.home.split("/").pop()!.replace(/\.ts$/, ""))
        .filter((s) => starExportsOf(s.sf, g.home) > 0)
        .map((s) => s.file);
      expect(stars, `an export * of ${g.home}`).toEqual([]);
    });
  }

  it("each fileAskList call names a declared door, used once", () => {
    const declared = declaredDoors();
    const used: Array<{ door: string | null; file: string }> = [];
    for (const s of spelling("fileAskList")) {
      if (s.file === SLOTS_FILE) continue;
      for (const call of callsOf(s.sf, "fileAskList"))
        used.push({ door: doorOf(call), file: s.file });
    }
    const unnamed = used.filter((u) => u.door === null).map((u) => u.file);
    expect(unnamed, "a fileAskList call with no literal door").toEqual([]);
    const unknown = used.filter((u) => !declared.includes(u.door!));
    expect(unknown, "a door FILE_ASK_DOORS does not declare").toEqual([]);
    const counts = new Map<string, number>();
    for (const u of used) counts.set(u.door!, (counts.get(u.door!) ?? 0) + 1);
    const twice = [...counts].filter(([, n]) => n > 1).map(([d]) => d);
    expect(twice, "a door used at two call sites").toEqual([]);
    const unused = declared.filter((d) => !counts.has(d));
    expect(unused, "a declared door nobody files through").toEqual([]);
  });

  it("the files building a person's slot are the allowance", () => {
    const found: Record<string, number> = {};
    // `owner: "human"`: the key, its colon, and the literal are all spelled.
    const OWNER_KEY = /owner["']?\s*:/;
    for (const s of spelling("human").filter((x) => OWNER_KEY.test(x.src))) {
      const n = humanOwnerLiterals(s.sf);
      if (n > 0) found[s.file] = n;
    }
    const allowed = Object.fromEntries(
      Object.entries(HUMAN_SLOT_BUILDERS).map(([f, a]) => [f, a.count])
    );
    expect(found).toEqual(allowed);
  });

  it("every allowance names where its slot goes", () => {
    const declared = new Set(declaredDoors());
    for (const [file, a] of Object.entries(HUMAN_SLOT_BUILDERS)) {
      if (a.reaches.startsWith("none:")) continue;
      // "door[ (note)], door[ (note)]…": every entry is a declared door.
      const entries = a.reaches
        .replace(/\([^)]*\)/g, "")
        .split(",")
        .map((e) => e.trim());
      expect(entries.length, `${file}: names no door`).toBeGreaterThan(0);
      const unknown = entries.filter((e) => !declared.has(e));
      expect(unknown, `${file}: "${a.reaches}"`).toEqual([]);
    }
  });
});

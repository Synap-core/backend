/**
 * TRIPWIRE `ask-one-door` — every question the person is asked is filed
 * through the ONE question door (`services/focus-sessions/file-ask.ts`, plan
 * b4e8769a §11.4 A3), so the checks before filing (A4) and the envelope's
 * refusals (A10) reach every producer at once.
 *
 * The door has two entrances (`file-ask.ts` says why): `fileAsk` for one
 * declared slot, whose writer is `blockExpectedOutput`; `fileAskSlots` for a
 * producer that writes a whole slot list under its own lock, naming its door
 * (`FILE_ASK_DOORS`).
 *
 * THE RULES, over every non-test source file of the api, the jobs and the api
 * app (derived by walking the trees; parsed with the TypeScript compiler, so a
 * string or a comment never counts):
 *   1. `stampAskProvenance(` (who asked) is called only by `file-ask-slots.ts`.
 *   2. `blockExpectedOutput(` (the writer) is called only by `file-ask.ts`.
 *   3. The `door` of every `fileAskSlots(…)` call is one of `FILE_ASK_DOORS`,
 *      and every door is used at exactly one call: a new producer adds its
 *      door, and a door nobody uses is removed.
 *   4. A slot handed to the person is built where it is a literal
 *      `owner: "human"`. The files that build one are EXACTLY the allowance
 *      below (file and count), each with the door its slot reaches: a new
 *      producer fails until it is filed through a door and listed; a producer
 *      that stops building one must leave the list.
 *
 * WHAT IT DOES NOT SEE, stated: a slot whose `owner` is computed (a variable,
 * a spread of a client's list). Those come through the wire doors
 * (`session_start`, `output_mutations`, `hub_patch`, `person_update*`),
 * which rule 3 pins.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const BACKEND_ROOT = join(import.meta.dirname, "../../../..");
const ROOTS = ["packages/api/src", "packages/jobs/src", "apps/api/src"];
const FOCUS = "packages/api/src/services/focus-sessions";
const DOOR_FILE = `${FOCUS}/file-ask.ts`;
const SLOTS_FILE = `${FOCUS}/file-ask-slots.ts`;

/**
 * Rule 4's allowance: the files that build an `owner: "human"` literal, how
 * many, and where each slot goes. EXACT: it must equal what the scan finds.
 */
const HUMAN_SLOT_BUILDERS: Record<string, { count: number; reaches: string }> =
  {
    [`${FOCUS}/block-output.ts`]: {
      count: 4,
      reaches:
        "the writer behind `fileAsk` (its stamp, and the slot as stamped for the push and the guidance)",
    },
    [`${FOCUS}/param-slots.ts`]: {
      count: 1,
      reaches:
        "session_start_playbook, follow_playbook, playbook_run, proposal_start, external_agent_param",
    },
    [`${FOCUS}/evaluations/record.ts`]: {
      count: 1,
      reaches: "criterion_grade, criterion_escalation",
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

/** `owner: "human"` property assignments. */
function humanOwnerLiterals(sf: ts.SourceFile): number {
  let n = 0;
  visit(sf, (node) => {
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText(sf) === "owner" &&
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

/** The `door` a `fileAskSlots(before, after, { door })` call names, or null. */
function doorOf(call: ts.CallExpression, sf: ts.SourceFile): string | null {
  const opts = call.arguments[2];
  if (!opts || !ts.isObjectLiteralExpression(opts)) return null;
  for (const p of opts.properties) {
    if (
      ts.isPropertyAssignment(p) &&
      p.name.getText(sf) === "door" &&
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
  sf: ts.SourceFile;
}

const scanned: Scanned[] = ROOTS.flatMap((root) =>
  walk(join(BACKEND_ROOT, root)).map((abs) => ({
    file: relative(BACKEND_ROOT, abs).split("\\").join("/"),
    sf: parse(abs, readFileSync(abs, "utf8")),
  }))
);

describe("ask-one-door — every question goes through one door", () => {
  it("the scan can still see what it hunts (self-check)", () => {
    const sf = parse(
      "x.ts",
      [
        'const a = { owner: "human" as const, label: "x" };',
        "const b = { owner: 'human' };",
        'if (s.owner === "human") {}',
        'const t = "owner: \\"human\\"";',
        'fileAskSlots(x, y, { door: "pod_care" });',
        "stampAskProvenance(x, y, {});",
      ].join("\n")
    );
    expect(humanOwnerLiterals(sf)).toBe(2);
    const [call] = callsOf(sf, "fileAskSlots");
    expect(call && doorOf(call, sf)).toBe("pod_care");
    expect(callsOf(sf, "stampAskProvenance")).toHaveLength(1);
    expect(declaredDoors().length).toBeGreaterThanOrEqual(15);
    expect(scanned.length).toBeGreaterThan(500);
  });

  it("only the door's step stamps who asked (stampAskProvenance)", () => {
    const callers = scanned
      .filter((s) => callsOf(s.sf, "stampAskProvenance").length > 0)
      .map((s) => s.file);
    expect(callers).toEqual([SLOTS_FILE]);
  });

  it("only the door calls its writer (blockExpectedOutput)", () => {
    const callers = scanned
      .filter((s) => callsOf(s.sf, "blockExpectedOutput").length > 0)
      .map((s) => s.file);
    expect(callers).toEqual([DOOR_FILE]);
  });

  it("each fileAskSlots call names a declared door, used once", () => {
    const declared = declaredDoors();
    const used: Array<{ door: string | null; file: string }> = [];
    for (const s of scanned) {
      if (s.file === SLOTS_FILE) continue;
      for (const call of callsOf(s.sf, "fileAskSlots"))
        used.push({ door: doorOf(call, s.sf), file: s.file });
    }
    const unnamed = used.filter((u) => u.door === null).map((u) => u.file);
    expect(unnamed, "a fileAskSlots call with no literal door").toEqual([]);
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
    for (const s of scanned) {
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
      if (a.reaches.startsWith("none:") || file.endsWith("block-output.ts"))
        continue;
      const named = a.reaches.match(/\b[a-z]+(?:_[a-z]+)+\b|\b[a-z]+\b/g) ?? [];
      expect(
        named.some((d) => declared.has(d)),
        `${file}: "${a.reaches}" names no door`
      ).toBe(true);
    }
  });
});

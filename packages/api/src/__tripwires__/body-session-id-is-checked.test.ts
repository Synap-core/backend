/**
 * A Hub route reads a body's `sessionId` through `sessionOfWrite`,
 * `requireOwnedSessionHandle` or `resolveVerifiedSessionId`: the person's own,
 * or none (the first two REFUSE one that is not).
 *
 * `requireOwnedSessionHandle` is a check, and the stricter one: a session that
 * asks for approval first can only hold a write if the session a request names
 * is never dropped, so a handle that is not the caller's, or names no session,
 * is refused in the same words either way (foreign and missing look alike).
 *
 * Reads the code of every Hub route file, whatever the body is called there,
 * and follows the body field by field. The files where another rule decides
 * stand in AS_SENT with their count and that rule.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A failure says HOW MANY and how to list them, never which: the list prints
 * only with `LIST_DOORS=1`.
 */
function expectNone(found: string[]): void {
  const message = process.env.LIST_DOORS
    ? found.join("\n")
    : `${found.length} found. Run this test with LIST_DOORS=1 to list them.`;
  expect(found.length, message).toBe(0);
}

const REST = join(__dirname, "../routers/hub-protocol/rest");

const AS_SENT: Record<string, [count: number, why: string]> = {
  "artifacts.ts": [
    4,
    "`assertMayRecordOutput` first: the people of the work may record there too; the gate is handed the session it judged",
  ],
  "capture.ts": [
    1,
    "the import analyze's reading step: `resolveImportSession` checks it",
  ],
  "events.ts": [1, "a label in the log of the caller's own agent run"],
  "memory.ts": [3, "a grouping label in the text of the caller's own notes"],
  "playbooks.ts": [
    1,
    "a playbook made from a session: `playbooks.promote` finds only the caller's own",
  ],
};

const CHECKS = new Set([
  "sessionOfWrite",
  "requireOwnedSessionHandle",
  "resolveVerifiedSessionId",
]);

/** The expression under its casts, awaits and parentheses. */
function bare(e: ts.Expression): ts.Expression {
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

/**
 * Every place a route uses the session id of its body without a check, as
 * `line: code`. Follows the body from where it is read (`c.req.json()`,
 * `c.req.valid("json")`, a `parse` of it) through its names, its `.data` and
 * its fields taken out by name, renamed or not. Asking only whether there is one
 * (`!body.sessionId`, `typeof`) is no use.
 */
function rawUses(source: string): string[] {
  const file = ts.createSourceFile(
    "route.ts",
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const out: string[] = [];
  const said = (n: ts.Node) => {
    const { line } = file.getLineAndCharacterOfPosition(n.getStart(file));
    out.push(`${line + 1}: ${file.text.split("\n")[line]!.trim()}`);
  };

  /** One function at a time: a name means what it means there. */
  const scan = (fn: ts.Node) => {
    const body = new Set<string>();
    const named = new Set<string>();

    const isBody = (raw: ts.Expression): boolean => {
      const e = bare(raw);
      if (ts.isIdentifier(e)) return body.has(e.text);
      if (ts.isPropertyAccessExpression(e))
        return e.name.text === "data" && isBody(e.expression);
      if (ts.isBinaryExpression(e)) return isBody(e.left) || isBody(e.right);
      if (ts.isConditionalExpression(e))
        return isBody(e.whenTrue) || isBody(e.whenFalse);
      if (!ts.isCallExpression(e)) return false;
      const callee = e.expression;
      if (!ts.isPropertyAccessExpression(callee)) return false;
      const method = callee.name.text;
      const on = callee.expression.getText(file);
      if (on.endsWith(".req") && method === "json") return true;
      if (on.endsWith(".req") && method === "valid")
        return e.arguments[0]?.getText(file) === '"json"';
      if (method === "parse" || method === "safeParse")
        return e.arguments.some(isBody);
      return (
        (method === "catch" || method === "then") && isBody(callee.expression)
      );
    };
    const take = (name: ts.BindingName) => {
      if (ts.isIdentifier(name)) body.add(name.text);
      else if (ts.isObjectBindingPattern(name))
        for (const el of name.elements) {
          const field = (el.propertyName ?? el.name).getText(file);
          if (el.dotDotDotToken || field === "data") take(el.name);
          else if (field === "sessionId" && ts.isIdentifier(el.name))
            named.add(el.name.text);
        }
    };
    const learn = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && n.initializer && isBody(n.initializer))
        take(n.name);
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(n.left) &&
        isBody(n.right)
      )
        body.add(n.left.text);
      ts.forEachChild(n, learn);
    };
    learn(fn);
    learn(fn);

    const harmless = (n: ts.Node): boolean => {
      if (
        ts.isTypeOfExpression(n.parent) ||
        ts.isPrefixUnaryExpression(n.parent) ||
        (ts.isConditionalExpression(n.parent) && n.parent.condition === n)
      )
        return true;
      let at = n;
      while (
        ts.isPropertyAccessExpression(at.parent) ||
        ts.isParenthesizedExpression(at.parent) ||
        ts.isBinaryExpression(at.parent) ||
        ts.isConditionalExpression(at.parent) ||
        ts.isAsExpression(at.parent) ||
        ts.isNonNullExpression(at.parent)
      )
        at = at.parent;
      return (
        ts.isCallExpression(at.parent) &&
        CHECKS.has(at.parent.expression.getText(file))
      );
    };
    const look = (n: ts.Node): void => {
      if (
        ts.isPropertyAccessExpression(n) &&
        n.name.text === "sessionId" &&
        isBody(n.expression) &&
        !harmless(n)
      )
        said(n);
      if (
        ts.isIdentifier(n) &&
        named.has(n.text) &&
        !ts.isBindingElement(n.parent) &&
        !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
        !harmless(n)
      )
        said(n);
      ts.forEachChild(n, look);
    };
    look(fn);
  };

  const routes = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      n.arguments.some(
        (a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)
      ) &&
      /^(app|hub|router)\.\w+$/.test(n.expression.getText(file))
    ) {
      scan(n);
      return;
    }
    if (
      ts.isFunctionDeclaration(n) &&
      !/^register\w*Routes?$/.test(n.name?.text ?? "")
    ) {
      scan(n);
      return;
    }
    ts.forEachChild(n, routes);
  };
  routes(file);
  return out;
}

const route = (code: string) => `app.post("/x", async (c) => { ${code} });`;

describe("a body's session id is checked before it is used", () => {
  const files = readdirSync(REST).filter(
    (f) => f.endsWith(".ts") && !f.includes(".test.")
  );
  const sourceOf = (f: string) => readFileSync(join(REST, f), "utf8");

  it("in every Hub route", () => {
    const wrong = files.flatMap((f) => {
      const uses = rawUses(sourceOf(f));
      const allowed = AS_SENT[f]?.[0] ?? 0;
      return uses.length === allowed
        ? []
        : [`${f}, ${allowed} allowed:\n  ${uses.join("\n  ")}`];
    });
    expectNone(wrong);
  });

  it("the doors that file into a session do check it", () => {
    const checked = files.filter((f) =>
      /(?:sessionOfWrite|requireOwnedSessionHandle|resolveVerifiedSessionId)\(/.test(
        sourceOf(f)
      )
    );
    expect(checked).toEqual(
      expect.arrayContaining([
        "capabilities-execute.ts",
        "capture.ts",
        "connectors.ts",
        "documents.ts",
        "entities.ts",
        "installations.ts",
        "proposals.ts",
      ])
    );
  });

  it.each([
    [
      "read off the body",
      `const body = await c.req.json(); f({ sessionId: body.sessionId ?? null });`,
    ],
    [
      "whatever the body is called",
      `const req = c.req.valid("json"); f({ sessionId: req.sessionId });`,
    ],
    [
      "renamed",
      `const { sessionId: named } = c.req.valid("json"); f({ sessionId: named });`,
    ],
    [
      "by its short name",
      `const { sessionId } = (await c.req.json()) as T; f({ sessionId });`,
    ],
    ["at once", `f(c.req.valid("json").sessionId);`],
    [
      "parsed first",
      `const p = S.safeParse(await c.req.json().catch(() => null)); f(p.data.sessionId);`,
    ],
    [
      "given its name later",
      `let raw; raw = await c.req.json(); const input = S.parse(raw); f(input.sessionId);`,
    ],
  ])("sees one used as sent, %s", (_how, code) => {
    expect(rawUses(route(code))).toHaveLength(1);
  });

  it.each([
    [
      "checked",
      `const b = c.req.valid("json"); f(await sessionOfWrite(c, b.sessionId));`,
    ],
    [
      "checked under another name",
      `const { sessionId: s } = c.req.valid("json"); f(await resolveVerifiedSessionId(u, null, s));`,
    ],
    [
      "checked, refusing one that is not the caller's",
      `const b = c.req.valid("json"); f(await requireOwnedSessionHandle(u, null, b.sessionId));`,
    ],
    [
      "only asked for",
      `const b = c.req.valid("json"); if (!b.sessionId) return; f();`,
    ],
    [
      "from elsewhere",
      `const q = c.req.valid("query"); f(q.sessionId, row.sessionId); // body.sessionId`,
    ],
  ])("lets one pass that is %s", (_how, code) => {
    expect(rawUses(route(code))).toEqual([]);
  });
});

/** Calls that judge the session a request names (the three checks, and the artifact door's own). */
const JUDGES = new Set([...CHECKS, "assertMayRecordOutput"]);
/** The governed writes a route reaches: each must be handed the session its door judged. */
const GATE_CALLS = new Set([
  "checkPermissionOrPropose",
  "governedDependencyLink",
  "setProjectWorkspaceMembershipGoverned",
]);

/**
 * Every governed write, in a route that judges a session, that is NOT handed one,
 * as `line: callee`. A door that checks the body's session once and passes it to
 * only some of its gates lets the others judge the write by the header alone (or
 * by none): each call carries it, or the rule of the session it names is lost.
 */
function gatesWithoutSession(source: string): string[] {
  const file = ts.createSourceFile(
    "route.ts",
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const out: string[] = [];
  const calleeOf = (n: ts.CallExpression): string => {
    const e = n.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    return "";
  };
  const scan = (fn: ts.Node) => {
    const calls: ts.CallExpression[] = [];
    const collect = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) calls.push(n);
      ts.forEachChild(n, collect);
    };
    collect(fn);
    if (!calls.some((n) => JUDGES.has(calleeOf(n)))) return;
    // The names the judged value is kept under (`const s = await judge(...)`),
    // and whether the judge is one that returns none (the body's own text
    // is then the value it judged).
    const judged = new Set<string>();
    const declare = (n: ts.Node): void => {
      if (
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer &&
        /\b(?:requireOwnedSessionHandle|sessionOfWrite|resolveVerifiedSessionId)\b/.test(
          n.initializer.getText(file)
        )
      ) {
        judged.add(n.name.text);
      }
      ts.forEachChild(n, declare);
    };
    declare(fn);
    const bodyJudged = calls.some(
      (n) => calleeOf(n) === "assertMayRecordOutput"
    );
    // The `sessionId` the call hands at ITS top level (never one inside `data`):
    // the value text of each, or the name of a shorthand.
    const handed = (arg: ts.Node | undefined): string[] => {
      const out: string[] = [];
      const walk = (n: ts.Node): void => {
        if (ts.isPropertyAssignment(n) && n.name.getText(file) === "data")
          return;
        if (
          ts.isPropertyAssignment(n) &&
          n.name.getText(file) === "sessionId"
        ) {
          out.push(n.initializer.getText(file));
        }
        if (
          ts.isShorthandPropertyAssignment(n) &&
          n.name.text === "sessionId"
        ) {
          out.push("sessionId");
        }
        ts.forEachChild(n, walk);
      };
      if (arg) walk(arg);
      return out;
    };
    const isJudgedValue = (text: string): boolean =>
      [...judged].some((name) => new RegExp(`\\b${name}\\b`).test(text)) ||
      (bodyJudged && /^body\.sessionId\b/.test(text));
    for (const n of calls) {
      if (!GATE_CALLS.has(calleeOf(n))) continue;
      if (handed(n.arguments[0]).some(isJudgedValue)) continue;
      const { line } = file.getLineAndCharacterOfPosition(n.getStart(file));
      out.push(`${line + 1}: ${calleeOf(n)}`);
    }
  };
  const routes = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      n.arguments.some(
        (a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)
      ) &&
      /^(app|hub|router)\.\w+$/.test(n.expression.getText(file))
    ) {
      scan(n);
      return;
    }
    ts.forEachChild(n, routes);
  };
  routes(file);
  return out;
}

describe("a door that judges a session hands it to EVERY governed write", () => {
  const files = readdirSync(REST).filter(
    (f) => f.endsWith(".ts") && !f.includes(".test.")
  );

  it("in every Hub route", () => {
    const wrong = files.flatMap((f) => {
      const bad = gatesWithoutSession(readFileSync(join(REST, f), "utf8"));
      return bad.length ? [`${f}:\n  ${bad.join("\n  ")}`] : [];
    });
    expectNone(wrong);
  });

  it.each([
    [
      "a gate reached without the session",
      `const s = await requireOwnedSessionHandle(u, null, b.sessionId); await checkPermissionOrPropose({ userId });`,
      1,
    ],
    [
      "one of two gates without it",
      `const s = await sessionOfWrite(c, b.sessionId); await governedDependencyLink({ sessionId: s }); await checkPermissionOrPropose({ userId });`,
      1,
    ],
    [
      "the session only inside the data",
      `const s = await requireOwnedSessionHandle(u, null, b.sessionId); await checkPermissionOrPropose({ userId, data: { sessionId: s } });`,
      1,
    ],
    [
      "the body's own text where the judge returned a value",
      `const s = await requireOwnedSessionHandle(u, null, b.sessionId); await checkPermissionOrPropose({ userId, sessionId: b.sessionId });`,
      1,
    ],
  ])("sees %s", (_how, code, n) => {
    expect(gatesWithoutSession(route(code))).toHaveLength(n);
  });

  it.each([
    [
      "every gate handed it",
      `const s = await sessionOfWrite(c, b.sessionId); await governedDependencyLink({ sessionId: s }); await checkPermissionOrPropose({ ...(s ? { sessionId: s } : {}), userId });`,
    ],
    [
      "a route that judges no session",
      `await checkPermissionOrPropose({ userId });`,
    ],
  ])("lets one pass that is %s", (_how, code) => {
    expect(gatesWithoutSession(route(code))).toEqual([]);
  });
});

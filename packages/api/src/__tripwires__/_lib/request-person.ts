/**
 * Who a request NAMES, and where that value goes, read from the syntax tree of
 * a hub-protocol file. Used by `hub-post-identity-contract.test.ts`.
 *
 * A person is NAMED by a property of the request body called one of
 * {@link PERSON_FIELD}: read as a member (`parsed.data.userId`), taken out of
 * it (`const { ownerUserId: owner } = body`) or by `c.req.query("userId")`.
 * It may go to one of the identity doors, or be tested (`!body.userId`,
 * `a === b`). A variable that holds it is followed: each use answers the same
 * question. Any other use is an ACT on what the request says.
 *
 * It follows a body through its parse, a copy, a branch and the items of a
 * list (`for (const m of body.items)`, `body.items.map((m) => …)`).
 *
 * It does not see: a whole body handed on (`create({ ...body })`); a person
 * under another name (`targetId`, `to`); a value that travels through a
 * function of its own; a person named in the path or in a header; a GET; a
 * route file outside `hub-protocol/rest`; an identity door whose refusal the
 * route ignores.
 */
import ts from "typescript";

export const PERSON_FIELD =
  /^(?:user_?id|owner_?user_?id|on_?behalf_?of_?user_?id|linked_?user_?id|operator_?user_?id|acting_?user_?id)$/i;

const IDENTITY_DOORS = new Set(["resolveActingContext", "actingUserIdFor"]);

/** What a request body is called, or is read with. */
const REQUEST_NAME = /^(?:body|parsed|raw|json|payload|input)$/;
const REQUEST_READ =
  /\bc\.req\.(?:json|text|valid|parseBody|formData)\b|\breadJsonBody\(/;

export interface PersonRead {
  /** `<method> <path>`, or the function it is read in. */
  where: string;
  line: number;
  code: string;
  /** False: it is used as the person, and no identity door was asked. */
  ok: boolean;
}

const nameOf = (n: ts.Node): string => n.getText().replace(/\s+/g, " ");

const isFunction = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isArrowFunction(n) ||
  ts.isFunctionExpression(n) ||
  ts.isFunctionDeclaration(n);

interface Enclosing {
  scope: ts.Node;
  where: string;
  get: boolean;
}

/** The outermost function of a route (or helper) `n` is in. */
function enclosing(n: ts.Node): Enclosing {
  for (let p: ts.Node = n; p.parent; p = p.parent) {
    if (!isFunction(p)) continue;
    const call = p.parent;
    if (
      ts.isCallExpression(call) &&
      ts.isPropertyAccessExpression(call.expression) &&
      call.expression.expression.getText() === "app"
    ) {
      const method = call.expression.name.text;
      const first = call.arguments[0]!;
      if (method !== "openapi") {
        const path = ts.isStringLiteralLike(first)
          ? first.text
          : first.getText();
        return { scope: p, where: `${method} ${path}`, get: method === "get" };
      }
      const route = ts.isIdentifier(first)
        ? routeNamed(n.getSourceFile(), first.text)
        : first.getText();
      const verb = /\bmethod:\s*["'](\w+)["']/.exec(route)?.[1] ?? "openapi";
      const path = /\bpath:\s*["'`]([^"'`]+)/.exec(route)?.[1] ?? "?";
      return { scope: p, where: `${verb} ${path}`, get: verb === "get" };
    }
    if (ts.isFunctionDeclaration(p) && !/^register/.test(p.name?.text ?? "")) {
      return { scope: p, where: p.name?.text ?? "function", get: false };
    }
    if (
      ts.isVariableDeclaration(call) &&
      ts.isIdentifier(call.name) &&
      !p.parameters.some((x) => /HubHono/.test(x.getText()))
    ) {
      return { scope: p, where: call.name.text, get: false };
    }
  }
  return { scope: n.getSourceFile(), where: "module", get: false };
}

/** The text of `const <name> = createRoute({ … })`. */
function routeNamed(sf: ts.SourceFile, name: string): string {
  let text = "";
  const look = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && n.name.getText() === name) {
      text = n.initializer?.getText() ?? "";
    }
    if (!text) ts.forEachChild(n, look);
  };
  look(sf);
  return text;
}

const PARSES = /\b(?:safeP|p)arse(?:Async)?$/;

/**
 * The values `e` may be: each branch, each side of `??`, each spread, what is
 * parsed.
 */
function valuesOf(e: ts.Expression): ts.Expression[] {
  if (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isAwaitExpression(e)
  ) {
    return valuesOf(e.expression);
  }
  if (ts.isConditionalExpression(e)) {
    return [...valuesOf(e.whenTrue), ...valuesOf(e.whenFalse)];
  }
  if (ts.isBinaryExpression(e)) return [e.left, e.right].flatMap(valuesOf);
  if (ts.isCallExpression(e) && PARSES.test(e.expression.getText())) {
    return e.arguments.slice(0, 1).flatMap(valuesOf);
  }
  if (ts.isObjectLiteralExpression(e)) {
    return e.properties.flatMap((p) =>
      ts.isSpreadAssignment(p) ? valuesOf(p.expression) : []
    );
  }
  return [e];
}

/** What a variable is given: its initializer, or the list it is an item of. */
function sourceOf(
  n: ts.VariableDeclaration | ts.ParameterDeclaration
): ts.Expression | undefined {
  if (n.initializer) return n.initializer;
  const over = n.parent.parent;
  if (ts.isVariableDeclaration(n)) {
    return ts.isForOfStatement(over) ? over.expression : undefined;
  }
  // `list.map((item) => …)`
  return ts.isCallExpression(over) &&
    ts.isPropertyAccessExpression(over.expression)
    ? over.expression.expression
    : undefined;
}

/** Does this name, or what is taken out under it, declare `name`? */
function declares(at: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(at)) return at.text === name;
  const parts: readonly ts.ArrayBindingElement[] = at.elements;
  return parts.some((x) => ts.isBindingElement(x) && declares(x.name, name));
}

/** Is `e` the request body, or part of it? */
function ofRequest(e: ts.Expression, scope: ts.Node, seen = 0): boolean {
  return valuesOf(e).some((v) => {
    if (REQUEST_READ.test(v.getText())) return true;
    let root: ts.Expression = v;
    while (
      ts.isPropertyAccessExpression(root) ||
      ts.isElementAccessExpression(root) ||
      ts.isNonNullExpression(root) ||
      ts.isParenthesizedExpression(root) ||
      ts.isAsExpression(root)
    ) {
      root = root.expression;
    }
    if (!ts.isIdentifier(root)) return false;
    if (REQUEST_NAME.test(root.text)) return true;
    const name = root.text;
    let found = false;
    const look = (n: ts.Node): void => {
      if (
        (ts.isVariableDeclaration(n) || ts.isParameter(n)) &&
        declares(n.name, name) &&
        seen < 5
      ) {
        const from = sourceOf(n);
        if (from && ofRequest(from, scope, seen + 1)) found = true;
      }
      if (!found) ts.forEachChild(n, look);
    };
    look(scope);
    return found;
  });
}

/** Every use of the variable `name` in `scope`, its declaration left out. */
function usesOf(name: string, scope: ts.Node, declared: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  const look = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n.text === name && n !== declared) {
      const p = n.parent;
      const isName =
        (ts.isPropertyAccessExpression(p) && p.name === n) ||
        (ts.isPropertyAssignment(p) && p.name === n) ||
        (ts.isBindingElement(p) && p.propertyName === n) ||
        ts.isPropertySignature(p);
      if (!isName) out.push(n);
    }
    ts.forEachChild(n, look);
  };
  look(scope);
  return out;
}

const COMPARES = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

/** Does this value go only to an identity door, or to a test? */
function goesToADoor(value: ts.Node, scope: ts.Node, depth = 0): boolean {
  if (depth > 4) return false;
  let n = value;
  for (;;) {
    const p: ts.Node = n.parent;
    if (ts.isCallExpression(p)) {
      return (
        p.arguments.includes(n as ts.Expression) &&
        IDENTITY_DOORS.has(nameOf(p.expression))
      );
    }
    if (ts.isPrefixUnaryExpression(p) || ts.isTypeOfExpression(p)) return true;
    if (ts.isBinaryExpression(p)) {
      if (COMPARES.has(p.operatorToken.kind)) return true;
      if (p.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (p.right !== n || !ts.isIdentifier(p.left)) return p.left === n;
        return usesOf(p.left.text, scope, p.left).every((u) =>
          goesToADoor(u, scope, depth + 1)
        );
      }
    } else if (ts.isIfStatement(p)) {
      return true;
    } else if (ts.isConditionalExpression(p)) {
      if (p.condition === n) return true;
    } else if (ts.isVariableDeclaration(p)) {
      return (
        p.initializer !== n ||
        (ts.isIdentifier(p.name) &&
          usesOf(p.name.text, scope, p.name).every((u) =>
            goesToADoor(u, scope, depth + 1)
          ))
      );
    } else if (
      !ts.isAsExpression(p) &&
      !ts.isParenthesizedExpression(p) &&
      !ts.isNonNullExpression(p) &&
      !ts.isPropertyAssignment(p) &&
      !ts.isShorthandPropertyAssignment(p) &&
      !ts.isObjectLiteralExpression(p) &&
      !ts.isSpreadAssignment(p)
    ) {
      return false;
    }
    n = p;
  }
}

interface Named {
  where: string;
  scope: ts.Node;
  line: number;
  code: string;
  /** Where the value is used: the read itself, or the variable it is in. */
  uses: ts.Node[];
}

/** Every field called `field` a request body gives, outside a GET. */
function namedBy(file: string, source: string, field: RegExp): Named[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const out: Named[] = [];
  const add = (n: ts.Node, uses: ts.Node[], scope: ts.Node, where: string) =>
    out.push({
      where,
      scope,
      line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
      code: nameOf(n),
      uses,
    });
  const visit = (n: ts.Node): void => {
    ts.forEachChild(n, visit);
    const member = ts.isPropertyAccessExpression(n)
      ? field.test(n.name.text) && n.expression
      : ts.isElementAccessExpression(n) &&
        ts.isStringLiteralLike(n.argumentExpression) &&
        field.test(n.argumentExpression.text) &&
        n.expression;
    const query =
      ts.isCallExpression(n) &&
      /^c\.req\.query$/.test(n.expression.getText()) &&
      n.arguments[0] !== undefined &&
      ts.isStringLiteralLike(n.arguments[0]) &&
      field.test(n.arguments[0].text);
    const from = ts.isBindingElement(n) ? n.parent.parent : undefined;
    const taken =
      ts.isBindingElement(n) &&
      field.test((n.propertyName ?? n.name).getText()) &&
      from !== undefined &&
      (ts.isVariableDeclaration(from) || ts.isParameter(from)) &&
      sourceOf(from);
    if (!member && !query && !taken) return;
    const { scope, where, get } = enclosing(n);
    if (get) return;
    if (member || taken) {
      if (!ofRequest((member || taken) as ts.Expression, scope)) return;
    }
    if (ts.isBindingElement(n)) {
      add(n, usesOf(n.name.getText(), scope, n.name), scope, where);
    } else add(n, [n], scope, where);
  };
  visit(sf);
  return out;
}

/** Every person a request names in this REST file, outside a GET. */
export function personsNamed(file: string, source: string): PersonRead[] {
  return namedBy(file, source, PERSON_FIELD).map(
    ({ where, scope, line, code, uses }) => ({
      where,
      line,
      code,
      ok: uses.every((u) => goesToADoor(u, scope)),
    })
  );
}

const AGENT_FIELD = /^agent_?user_?id$/i;

/** What says whose agent the one named is. */
const AGENT_DOORS = new Set([
  ...IDENTITY_DOORS,
  "resolveRowActingContext",
  "resolveActorId",
  "namedAgentRefusal",
  "writeAgentOf",
  "resolveWriteAgent",
  "hubActingAgent",
  "agentBelongsTo",
]);

/**
 * A hub procedure resolves the agent itself (`actingAgentUserId`, held by
 * `hub-acting-agent-from-context.test.ts`).
 */
const ofHubCaller = (call: ts.CallExpression, scope: ts.Node): boolean =>
  /^caller\./.test(nameOf(call.expression)) &&
  /\bgetCaller\(/.test(scope.getText());

/** Is this value, or a variable it is put in, handed to one of them? */
function asksWhose(value: ts.Node, scope: ts.Node, depth = 0): boolean {
  if (depth > 4) return false;
  for (let n = value; n.parent && n !== scope; n = n.parent) {
    const p = n.parent;
    if (ts.isCallExpression(p) && p.arguments.includes(n as ts.Expression)) {
      return AGENT_DOORS.has(nameOf(p.expression)) || ofHubCaller(p, scope);
    }
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) {
      return usesOf(p.name.text, scope, p.name).some((u) =>
        asksWhose(u, scope, depth + 1)
      );
    }
    if (ts.isStatement(p)) return false;
  }
  return false;
}

/** Each door of this REST file whose body names an agent: is it asked whose? */
export function doorsNamingAnAgent(
  file: string,
  source: string
): Array<{ where: string; asks: boolean }> {
  const doors = new Map<string, boolean>();
  for (const { where, scope, uses } of namedBy(file, source, AGENT_FIELD)) {
    const asks = uses.some((u) => asksWhose(u, scope));
    doors.set(where, asks || (doors.get(where) ?? false));
  }
  return [...doors].map(([where, asks]) => ({ where, asks }));
}

export interface Procedure {
  name: string;
  /** It asks `assertMayActAs`. */
  asks: boolean;
  /** It reads the person its input names. */
  reads: boolean;
}

/** Every procedure of a hub tRPC router whose input may name a person. */
export function proceduresNamingAPerson(
  file: string,
  source: string
): Procedure[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const out: Procedure[] = [];
  const visit = (n: ts.Node): void => {
    const handler = ts.isCallExpression(n) && n.arguments[0];
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      /^(?:query|mutation)$/.test(n.expression.name.text) &&
      handler &&
      isFunction(handler) &&
      /\buserId\s*:/.test(n.expression.expression.getText())
    ) {
      let p: ts.Node = n;
      while (p.parent && !ts.isPropertyAssignment(p)) p = p.parent;
      let reads = false;
      const look = (x: ts.Node): void => {
        if (
          ts.isPropertyAccessExpression(x) &&
          x.name.text === "userId" &&
          /^input\b/.test(x.expression.getText())
        ) {
          reads = true;
        }
        if (
          ts.isVariableDeclaration(x) &&
          ts.isObjectBindingPattern(x.name) &&
          x.initializer &&
          /^input\b/.test(x.initializer.getText()) &&
          x.name.elements.some(
            (e) => (e.propertyName ?? e.name).getText() === "userId"
          )
        ) {
          reads = true;
        }
        ts.forEachChild(x, look);
      };
      look(handler);
      out.push({
        name: ts.isPropertyAssignment(p) ? p.name.getText() : "?",
        asks: /\bassertMayActAs\(/.test(handler.getText()),
        reads,
      });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

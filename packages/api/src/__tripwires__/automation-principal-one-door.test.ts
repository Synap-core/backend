import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * TRIPWIRE — whose rights judge an automation run is decided in ONE place
 * (`resolveAutomationPrincipal`, `packages/database/src/utils/
 * automation-principal.ts`; 0466, finding 97b7ecb9).
 *
 * The bug it guards: the executor read `automation.agentUserId` and handed it
 * to governance as `actorAgentUserId`, so an automation its person APPROVED
 * was judged by the agent's rules forever. A second raw read anywhere would
 * re-open it for that path. Three checks, over every production `.ts` file of
 * `packages/{api,jobs,database}/src` (derived by walking the tree), with the
 * TypeScript AST (comments and strings are not code):
 *
 *  A. No read of `agentUserId` off an automation ROW (an expression whose
 *     last name contains "automation": `automation.agentUserId`,
 *     `childAutomation?.agentUserId`, `row["agentUserId"]` on such a name, or
 *     `const { agentUserId } = automation`) outside the resolver. The drizzle
 *     TABLE `automations` (a column in a query) and the run's `automationRun`
 *     / `automationContext` (already resolved) are not rows.
 *  B. In `packages/jobs/src`, where `actorAgentUserId` always means "the
 *     agent an automation run's writes are judged as", every
 *     `actorAgentUserId:` reads an already-resolved field
 *     (`.actorAgentUserId`, `.authorAgentUserId`, `principal.governedAgentUserId`)
 *     — never a row, never a shorthand of a local.
 *  C. The approval columns (`approvedByUserId`, `approvedDefinitionHash`)
 *     are WRITTEN (an object property of that name) only by the insert door
 *     (`insertAutomation`), the automations router's person-only update /
 *     activate, and the move door (`services/move-to-space.ts`), which
 *     re-stamps an approval that held only when the OWNER moves it and no
 *     agent asks (B-D1); no MCP tool's input schema names them: an agent can
 *     never supply them.
 *
 * WHAT IT DOES NOT SEE (measured): A is by NAME — a row held in a variable
 * whose name lacks "automation" (`existing.agentUserId` in the automations
 * router's archive, which reads authorship, not a run's governance) is not
 * scanned; B covers jobs only (in api `actorAgentUserId` also names an app or
 * upload caller, a different meaning); C sees object-literal writes and the
 * MCP manifest, not a raw SQL `UPDATE ... SET approved_by_user_id` (none
 * exists; the SQL name appears only in the migration and the schema), and is
 * by name too: the files that write a same-named column of another table
 * (`OTHER_TABLES_SAME_NAME`) are not read for automation writes.
 */

const here = fileURLToPath(new URL(".", import.meta.url));
const PACKAGES = resolve(here, "../../..");
const SCANNED = ["api/src", "jobs/src", "database/src"];

const RESOLVER = "database/src/utils/automation-principal.ts";
/**
 * Other tables with a column of the same name (a device's or a key
 * request's approver, a person's own act): not the automation columns.
 * Exact both ways.
 */
const OTHER_TABLES_SAME_NAME = new Set<string>([
  "api/src/services/machine-connect.ts",
  "api/src/services/key-requests.ts",
  "database/src/schema/key-requests.ts",
  "database/src/schema/device-auth-requests.ts",
]);
const APPROVAL_WRITERS = new Set<string>([
  "database/src/utils/insert-automation.ts",
  "api/src/routers/automations.ts",
  // The owner's own move carries their approval to the new space (B-D1).
  "api/src/services/move-to-space.ts",
  // The column definitions themselves.
  "database/src/schema/automations.ts",
]);

function tsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) tsFiles(p, acc);
    else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".d.ts")
    )
      acc.push(p);
  }
  return acc;
}

const FILES = SCANNED.flatMap((d) => tsFiles(join(PACKAGES, d))).map((f) => ({
  rel: relative(PACKAGES, f),
  src: readFileSync(f, "utf8"),
}));

/**
 * Only files that SPELL a hunted name are parsed: each check below matches an
 * identifier, property name or string literal by its exact text, so a file
 * whose source never contains that text cannot hold a match. Parsing all
 * ~2.5k files once per check was this suite's whole cost (CI: ~17 s).
 */
const spelling = (re: RegExp) => FILES.filter((f) => re.test(f.src));

/** The last name of an expression: `a.b.automation` → `automation`. */
function lastName(expr: ts.Expression): string | null {
  let e: ts.Expression = expr;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isAsExpression(e)
  )
    e = e.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return null;
}

/** A name that holds an automation ROW (not the table, not the run). */
function isAutomationRowName(name: string | null): boolean {
  if (!name || !/automation/i.test(name)) return false;
  if (name === "automations") return false; // the drizzle table: a query column
  return !/(Run|Runs|Context|Claim|Claims|Step|Steps)$/.test(name);
}

function parse(rel: string, src: string): ts.SourceFile {
  return ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true);
}

/** Check A: raw reads of an automation row's agent. */
function rawAutomationAgentReads(rel: string, src: string): string[] {
  const out: string[] = [];
  const sf = parse(rel, src);
  const at = (n: ts.Node) =>
    `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const visit = (n: ts.Node) => {
    if (
      ts.isPropertyAccessExpression(n) &&
      n.name.text === "agentUserId" &&
      isAutomationRowName(lastName(n.expression))
    )
      out.push(at(n));
    else if (
      ts.isElementAccessExpression(n) &&
      ts.isStringLiteralLike(n.argumentExpression) &&
      n.argumentExpression.text === "agentUserId" &&
      isAutomationRowName(lastName(n.expression))
    )
      out.push(at(n));
    else if (
      ts.isVariableDeclaration(n) &&
      n.initializer &&
      ts.isObjectBindingPattern(n.name) &&
      isAutomationRowName(lastName(n.initializer)) &&
      n.name.elements.some(
        (el) =>
          (el.propertyName && ts.isIdentifier(el.propertyName)
            ? el.propertyName.text
            : ts.isIdentifier(el.name)
              ? el.name.text
              : null) === "agentUserId"
      )
    )
      out.push(at(n));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const RESOLVED_FIELD =
  /\.(actorAgentUserId|authorAgentUserId)\b|\bprincipal\.governedAgentUserId\b/;

/** Check B: `actorAgentUserId:` built from anything but a resolved field. */
function unresolvedActorAssignments(rel: string, src: string): string[] {
  const out: string[] = [];
  const sf = parse(rel, src);
  const at = (n: ts.Node) =>
    `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const visit = (n: ts.Node) => {
    if (
      ts.isShorthandPropertyAssignment(n) &&
      n.name.text === "actorAgentUserId"
    )
      out.push(at(n));
    else if (
      ts.isPropertyAssignment(n) &&
      (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) &&
      n.name.text === "actorAgentUserId"
    ) {
      const init = n.initializer.getText(sf);
      if (!RESOLVED_FIELD.test(init) || /\.agentUserId\b/.test(init))
        out.push(at(n));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const APPROVAL_KEYS = new Set(["approvedByUserId", "approvedDefinitionHash"]);

/** Check C: an object property that writes an approval column. */
function approvalColumnWrites(rel: string, src: string): string[] {
  const out: string[] = [];
  const sf = parse(rel, src);
  const at = (n: ts.Node) =>
    `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const visit = (n: ts.Node) => {
    if (
      (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) &&
      (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) &&
      APPROVAL_KEYS.has(n.name.text)
    )
      out.push(at(n));
    // `updates.approvedByUserId = …` (an assignment to a patch object).
    else if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(n.left) &&
      APPROVAL_KEYS.has(n.left.name.text)
    )
      out.push(at(n));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("tripwire: one resolver decides whose rights judge an automation run", () => {
  it("scans the production sources (non-vacuity)", () => {
    expect(FILES.length).toBeGreaterThan(500);
    const resolver = FILES.find((f) => f.rel === RESOLVER);
    expect(resolver, "the resolver moved: update RESOLVER").toBeDefined();
    // The resolver itself is the one place that reads it.
    expect(rawAutomationAgentReads(resolver!.rel, resolver!.src)).toHaveLength(
      1
    );
    // The executor still builds the run's context from the resolver.
    const executor = FILES.find(
      (f) => f.rel === "jobs/src/workers/automation-executor.ts"
    )!;
    expect(executor.src).toMatch(/resolveAutomationPrincipal\(db,/);
    // ...and runs the flow as an automation run: no step inside it can stand
    // for a person's approval (`approvesNoDefinition`, security review A).
    // The owner's team roles narrow what it reads (0597): the person grant
    // is entered inside the run (`withPersonGrantOf`), around the flow.
    expect(executor.src).toMatch(
      /runInsideAutomationRun\(\(\) =>\s*(?:\/\/[^\n]*\s*)*(?:withPersonGrantOf\(db, automation\.createdBy, \(\) =>\s*)?executeAutomationFlow\(/
    );
  });

  it("A: no automation row's agent is read outside the resolver", () => {
    // A flagged read is `agentUserId` off a name that contains "automation".
    const offenders = spelling(/agentUserId/)
      .filter((f) => f.rel !== RESOLVER && /automation/i.test(f.src))
      .flatMap((f) => rawAutomationAgentReads(f.rel, f.src));
    expect(
      offenders,
      "Read whose rights judge a run through `resolveAutomationPrincipal` (@synap/database), never `automation.agentUserId`."
    ).toEqual([]);
  });

  it("B: every actorAgentUserId in the run engine comes from the resolver", () => {
    const jobs = FILES.filter((f) => f.rel.startsWith("jobs/src/"));
    // Non-vacuity: the governance call sites (output steps, lifecycle move,
    // the executor's own context) are all seen.
    const seen = jobs.filter((f) => /actorAgentUserId:/.test(f.src));
    expect(seen.length).toBeGreaterThanOrEqual(4);
    const offenders = jobs
      .filter((f) => /actorAgentUserId/.test(f.src))
      .flatMap((f) => unresolvedActorAssignments(f.rel, f.src));
    expect(
      offenders,
      "`actorAgentUserId` is the resolver's `governedAgentUserId`, threaded through `automationContext`; never a row's `agentUserId`."
    ).toEqual([]);
  });

  it("C: only the person-only doors write the approval columns", () => {
    const all = new Set(
      spelling(/approvedByUserId|approvedDefinitionHash/).flatMap((f) =>
        approvalColumnWrites(f.rel, f.src).map(() => f.rel)
      )
    );
    const stale = [...OTHER_TABLES_SAME_NAME].filter((rel) => !all.has(rel));
    expect(stale, "remove it from OTHER_TABLES_SAME_NAME").toEqual([]);
    const writers = [...all].filter((rel) => !OTHER_TABLES_SAME_NAME.has(rel));
    // Non-vacuity: the insert door and the router's update + activate write.
    expect(new Set(writers)).toEqual(
      new Set([
        "database/src/utils/insert-automation.ts",
        "api/src/routers/automations.ts",
        "api/src/services/move-to-space.ts",
        "database/src/schema/automations.ts",
      ])
    );
    expect(
      [...new Set(writers)].filter((rel) => !APPROVAL_WRITERS.has(rel))
    ).toEqual([]);
  });

  it("C: no MCP tool takes the approval columns as input", () => {
    const manifest = readFileSync(
      join(PACKAGES, "api/src/routers/mcp/tools/mcp-tools.manifest.json"),
      "utf8"
    );
    // Non-vacuity: the manifest is the tool list (create_automation is in it).
    expect(manifest).toContain("synap_create_automation");
    expect(manifest).not.toMatch(
      /approvedByUserId|approvedDefinitionHash|approved_by_user_id|approved_definition_hash/
    );
  });

  it("self-check: the scans still see what they hunt", () => {
    // The pre-0466 executor line.
    expect(
      rawAutomationAgentReads(
        "x.ts",
        "const actorAgentUserId = automation.agentUserId ?? null;"
      )
    ).toEqual(["x.ts:1"]);
    expect(
      rawAutomationAgentReads("x.ts", "f(childAutomation?.agentUserId);")
    ).toHaveLength(1);
    expect(
      rawAutomationAgentReads("x.ts", 'f(automation["agentUserId"]);')
    ).toHaveLength(1);
    expect(
      rawAutomationAgentReads("x.ts", "const { agentUserId } = automation;")
    ).toHaveLength(1);
    // Not rows: the table in a query, the resolved run, a comment.
    expect(
      rawAutomationAgentReads(
        "x.ts",
        "q.where(eq(automations.agentUserId, a)); f(ctx.automationRun?.agentUserId);\n// automation.agentUserId"
      )
    ).toEqual([]);
    expect(
      unresolvedActorAssignments(
        "x.ts",
        "const c = { ...p, actorAgentUserId };\ng({ actorAgentUserId: automation.agentUserId });\ng({ actorAgentUserId: run.agentUserId ?? null });"
      )
    ).toHaveLength(3);
    expect(
      unresolvedActorAssignments(
        "x.ts",
        "g({ actorAgentUserId: automationContext.actorAgentUserId });\ng({ actorAgentUserId: principal.governedAgentUserId });\ng({ actorAgentUserId: ctx.authorAgentUserId ?? ctx.actorAgentUserId });"
      )
    ).toEqual([]);
    expect(
      approvalColumnWrites(
        "x.ts",
        "z.object({ approvedByUserId: z.string() }); updates.approvedDefinitionHash = h; f({ approvedDefinitionHash });"
      )
    ).toHaveLength(3);
    expect(
      approvalColumnWrites("x.ts", "if (row.approvedByUserId === id) f();")
    ).toEqual([]);
  });
});

/**
 * Every top-level key of a request that an approval, an undo or a decision
 * READS is placed: its author's to revise (`request-content.ts`), said once
 * when it is filed, or the pod's own record. The keys are derived from the
 * code; one that is read tomorrow and placed nowhere turns this red.
 *
 * The scan sees a property read off `<row>.data` (through a cast, `??`, a
 * parenthesis, a local variable or a one-argument record helper), and a key
 * named in SQL on `proposals.data`. The keys read another way are placed by
 * hand. What no list names, a revision does not set.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  BESIDE_THE_CHANGE,
  FILED_BESIDE_THE_CHANGE,
  FLAT_CONTENT,
} from "../services/proposals/request-content.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The pod's record of how a request was filed, decided, applied, undone. */
const KEPT_BY_THE_POD = [
  "_autoApprove",
  "approvedInApp",
  "autoApply",
  "byItem",
  "closedByMessageId",
  "connectionSync",
  "deferredOutcomes",
  // What an agent was held from writing: filed and added to by the gate alone,
  // and replayed as it was held (`REVISABLE_FIELDS_BY_TYPE`: nothing).
  "deferredWrites",
  "dispositions",
  "expiredByCleanupPack",
  "failure",
  "filedBecause",
  "held",
  "materialized",
  "outcomes",
  "previousData",
  "previousLoserSnapshot",
  "previousWinnerSnapshot",
  "progress",
  "proposedIdentityResolutionByRef",
  "quality",
  "receipt",
  "revertedAt",
  "revertedMaterialized",
  "sentResult",
  "sourceFile",
  "supersededBy",
  "withdrawReason",
];

/**
 * The pod's own too, placed by hand because the scan cannot name them.
 * `duplicateCheck`: `twinsShownOnCard(proposal.data)` reads it, a function the
 * payload is handed to whole. `appliedMove`: `readAppliedMove` reads it by a
 * constant (`APPLIED_MOVE_KEY`), a computed key.
 */
const PLACED_BY_HAND = ["duplicateCheck", "appliedMove"];

/** Which thing, whom, where: said when it is filed, the same ever after. */
const SAID_AT_FILING = [
  "accountHint",
  "accountId",
  "agentUserId",
  "authMethod",
  "automationId",
  "axis",
  "baseUrlOverride",
  "bindings",
  "blockedReason",
  "capabilityId",
  "capabilityKind",
  "channelId",
  "clusterSize",
  "connectionSelector",
  "delivery",
  "digests",
  "entityId",
  "expectedKey",
  "expectedLabel",
  "expiresInDays",
  "facetId",
  "findings",
  "fromStage",
  "grant",
  "graphSource",
  "hubId",
  "id",
  "idempotencyKey",
  "intentRequest",
  "items",
  "keyName",
  "kind",
  "listingSha256",
  "loserId",
  "method",
  "note",
  "op",
  "origin",
  "ownerUserId",
  "partId",
  "partType",
  "path",
  "personalities",
  "platform",
  "playbookId",
  "projectId",
  "projectName",
  "proposedLimit",
  "provider",
  "rejectRate",
  "reopens",
  "runId",
  "schema",
  "scope",
  "scopeKind",
  "skillId",
  "skillIds",
  "slug",
  "stageKey",
  "store",
  "suggestion",
  "targetKind",
  "targetPattern",
  "targetProfile",
  "targetUserId",
  "threadId",
  "toVersion",
  "toolIds",
  "verbId",
  "version",
  "winnerId",
];

const sourcesIn = (dir: string): string[] =>
  readdirSync(join(SRC, dir), { recursive: true, encoding: "utf8" })
    .filter(
      (f) =>
        f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.includes("__tests__")
    )
    .map((f) => join(SRC, dir, f));

const FILES = [
  ...[
    "routers/proposals",
    "services/proposals",
    "services/reversibility",
    "services/pod-hygiene",
  ].flatMap(sourcesIn),
  ...[
    "routers/proposals.ts",
    "services/entities/delete-pack.ts",
    "services/governance/deferred-writes.ts",
    "services/channels/held-sends.ts",
  ].map((f) => join(SRC, f)),
];

const ROW =
  /^(proposal|row|existing|receipt|p|r|pending|draft|current|fresh|(args|ctx|input)\.proposal)$/;
const RECORD_HELPER = /^(rec|bag|object|asRecord|record)$/;
const IN_SQL = [
  /proposals\.data\}\s*(?:->>?|#>>?)\s*'\{?([A-Za-z_]+)/g,
  /proposals\.data\}[^`]*?\|\|\s*jsonb_build_object\(\s*'([A-Za-z_]+)'/g,
  /jsonb_set\([^`]*?proposals\.data\}[^`]*?'\{([A-Za-z_]+)/g,
];

/** The top-level keys of `proposals.data` this source names. */
function keysNamed(text: string): string[] {
  const file = ts.createSourceFile("f.ts", text, ts.ScriptTarget.Latest, true);
  const keys: string[] = [];
  const bare = (e: ts.Expression): ts.Expression => {
    if (
      ts.isAwaitExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isParenthesizedExpression(e) ||
      ts.isNonNullExpression(e)
    )
      return bare(e.expression);
    return ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ? bare(e.left)
      : e;
  };
  /** What a local name was first given, in the scopes around it. */
  const givenTo = (from: ts.Node, name: string): ts.Expression | undefined => {
    for (let at = from.parent; at; at = at.parent) {
      if (!ts.isBlock(at) && !ts.isSourceFile(at)) continue;
      for (const statement of at.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const d of statement.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer)
            return d.initializer;
      }
    }
    return undefined;
  };
  const isPayload = (raw: ts.Expression, depth = 0): boolean => {
    const e = bare(raw);
    if (depth > 4) return false;
    if (ts.isPropertyAccessExpression(e))
      return e.name.text === "data" && ROW.test(e.expression.getText(file));
    if (ts.isIdentifier(e)) {
      const given = givenTo(e, e.text);
      if (!given) return false;
      const value = bare(given);
      return isPayload(
        ts.isConditionalExpression(value) ? value.whenTrue : value,
        depth + 1
      );
    }
    // The payload an approval works on (`steps-landed.ts`).
    if (
      ts.isCallExpression(e) &&
      e.expression.getText(file) === "withStepsItLanded"
    )
      return true;
    return (
      ts.isCallExpression(e) &&
      e.arguments.length > 0 &&
      RECORD_HELPER.test(e.expression.getText(file)) &&
      isPayload(e.arguments[0]!, depth + 1)
    );
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && isPayload(node.expression))
      keys.push(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const pattern of IN_SQL)
    for (const match of text.matchAll(pattern)) keys.push(match[1]!);
  return keys;
}

const read = new Map<string, string>();
for (const path of FILES)
  for (const key of keysNamed(readFileSync(path, "utf8")))
    if (!read.has(key)) read.set(key, relative(SRC, path));

const REVISED = new Set([...BESIDE_THE_CHANGE, ...FLAT_CONTENT]);
const PLACED = new Set([
  ...REVISED,
  ...FILED_BESIDE_THE_CHANGE,
  ...KEPT_BY_THE_POD,
  ...SAID_AT_FILING,
]);

describe("what is read of a request is placed", () => {
  it("the scan sees each way a key is named", () => {
    expect(
      keysNamed(`
        const data = (proposal.data ?? {}) as { one?: string };
        use(data.one, (row.data as { two?: 1 } | null)?.two, rec(p.data)?.three);
        const x = sql\`\${proposals.data} -> 'four'\`;
        const y = sql\`COALESCE(\${proposals.data}, '{}') || jsonb_build_object('five', 1)\`;
        const payload = (await withStepsItLanded(proposal, by)) as P;
        use(payload.seven, other.data.six);
      `).sort()
    ).toEqual(["five", "four", "one", "seven", "three", "two"]);
    // The ones an undo and an approval act on are in reach of it.
    for (const key of [
      "materialized",
      "dispositions",
      "previousData",
      "outcomes",
      "filedBecause",
      "operations",
    ])
      expect(read.has(key), key).toBe(true);
  });

  it("every key read has its place: revised, said at filing, or the pod's own", () => {
    const unplaced = [...read].filter(([key]) => !PLACED.has(key));
    expect(
      unplaced,
      "say whose it is: `request-content.ts` when its author revises it, else a list here"
    ).toEqual([]);
  });

  it("none of the pod's own, and nothing said at filing, may be revised or filed beside a change", () => {
    const open = [
      ...KEPT_BY_THE_POD,
      ...PLACED_BY_HAND,
      ...SAID_AT_FILING,
    ].filter(
      (key) => REVISED.has(key) || FILED_BESIDE_THE_CHANGE.includes(key)
    );
    expect(open).toEqual([]);
  });

  it("the ones placed by hand are read by a function or a computed key", () => {
    expect(PLACED_BY_HAND.filter((key) => read.has(key))).toEqual([]);
  });

  it("both lists hold only keys that are read", () => {
    const gone = [...KEPT_BY_THE_POD, ...SAID_AT_FILING].filter(
      (key) => !read.has(key)
    );
    expect(gone).toEqual([]);
  });
});

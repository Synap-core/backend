/**
 * TRIPWIRE — a needs-you card always has something to do (decision ff90e1a7:
 * "a need you card with nothing to do is not a need you card, it should not
 * even be creatable").
 *
 *  a. every kind has a rule (`NEEDS_YOU_ACTION_RULES`: a `Record` in the
 *     union's own source, so a new kind without one fails to compile);
 *  b. one row of each needs-you kind through the union carries an action;
 *  c. no row literal is built outside the one exit (`built`, which makes the
 *     card through `needsYouCard`).
 *
 * NO DATABASE: the union is pure over the rows the router fetches.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isNeedsYouDoor } from "@synap-core/types/needs-you";
import {
  NEEDS_YOU_ACTION_RULES,
  NOTIFICATION_DOOR_RULES,
  SIGNAL_KINDS,
  signalFromNotification,
  unionNeedsYou,
  type SignalKind,
} from "../needs-you-union.js";
import {
  NOTIFICATION_REGISTRY,
  needsYouRole,
} from "../../../notifications/registry.js";
import type { ProposalCluster } from "../../proposals/fingerprint.js";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const AT = new Date("2026-12-20T10:00:00.000Z");

const rows = unionNeedsYou({
  clusters: [
    {
      fingerprint: "fp",
      proposalType: "update",
      targetType: "entity",
      targetLabel: "Thing",
      count: 1,
      latestAt: AT,
      sampleProposalIds: ["p-1"],
      class: "objectWork",
      lifetimeHours: null,
      reviewLater: false,
    } as unknown as ProposalCluster,
  ],
  notifications: [
    {
      id: "n-1",
      title: "Weekly digest ready",
      category: "data",
      sourceType: "entity",
      sourceId: "e-1",
      createdAt: AT,
    },
  ],
  owedSlots: [
    { sessionId: "s-owed", label: "Stripe key", owedSince: AT.toISOString() },
  ],
  reviewSessions: [
    { id: "s-review", title: "Ship", goal: null, updatedAt: AT },
  ],
  permissionSessions: [
    {
      id: "s-perm",
      title: "Run",
      goal: null,
      runnerState: "needs_permission",
      since: AT,
    },
  ],
  unfinishedCaptures: [
    {
      sessionId: "s-cap",
      title: "Capture",
      goal: null,
      updatedAt: AT,
      status: "needs_answer",
    },
  ],
  accessRequests: {
    issuers: [
      {
        id: "i-1",
        displayName: "Acme",
        issuerUrl: "https://acme.test",
        createdAt: AT,
      },
    ],
    applications: [],
  },
  spaceInvites: [
    {
      id: "inv-1",
      token: "t",
      type: "workspace",
      role: "editor",
      workspaceId: "w-1",
      spaceName: "Ops",
      createdAt: AT,
      expiresAt: new Date("2026-12-30T00:00:00.000Z"),
    },
  ],
  convertibleGoals: {
    rows: [
      {
        entityId: "g-1",
        title: "Grow",
        kind: "goal",
        spaceName: null,
        projectIds: [],
      },
    ],
    truncated: false,
    newestAt: AT,
  },
  now: NOW,
});

describe("needs-you: no card without an action", () => {
  it("every kind has a rule", () => {
    expect(Object.keys(NEEDS_YOU_ACTION_RULES).sort()).toEqual(
      [...SIGNAL_KINDS].sort()
    );
  });

  it("one row of every needs-you kind carries an action", () => {
    const expected = SIGNAL_KINDS.filter(
      (k: SignalKind) => NEEDS_YOU_ACTION_RULES[k] !== "not-needs-you"
    );
    expect(rows.map((r) => r.kind).sort()).toEqual([...expected].sort());
    for (const row of rows) {
      const action = row.action;
      if (action.kind === "answer") {
        expect(action.answers.length).toBeGreaterThan(0);
      } else {
        expect(isNeedsYouDoor(action.door)).toBe(true);
      }
    }
  });

  it("every notification type that reaches needs-you has a door, or says why it is a status", () => {
    const reaching = NOTIFICATION_REGISTRY.map((d) => d.type).filter((type) =>
      ["item", "from_system", "session-pointer"].includes(needsYouRole(type))
    );
    expect(reaching.length).toBeGreaterThan(20); // non-vacuity
    expect(Object.keys(NOTIFICATION_DOOR_RULES).sort()).toEqual(
      [...reaching].sort()
    );
    for (const rule of Object.values(NOTIFICATION_DOOR_RULES)) {
      if (typeof rule !== "object") continue;
      if ("door" in rule) expect(isNeedsYouDoor(rule.door)).toBe(true);
      if ("status" in rule) expect(rule.status.length).toBeGreaterThan(20);
    }
  });

  it("a row about no object opens the page its own link names, in this pod only", () => {
    const row = (workspaceUrl: string | null) =>
      signalFromNotification({
        id: "n1",
        type: "space.update_waiting",
        title: "3 spaces have an update waiting",
        category: "system",
        sourceType: "pod",
        sourceId: null,
        createdAt: new Date(),
        workspaceUrl,
      });
    const own = row("https://pod.example/open/update/crm?space=s1");
    expect(own.link).toBe("/open/update/crm?space=s1");
    expect(own.action).toMatchObject({ kind: "door", door: "link:open" });
    for (const other of [
      null,
      "https://pod.example/login",
      "javascript:alert(1)",
      "https://pod.example/open/../login",
    ]) {
      expect(row(other).link).toBeUndefined();
      expect(row(other).action ?? null).toBeNull();
    }
  });

  it("no row literal is built outside the one exit", () => {
    const file = fileURLToPath(
      new URL("../needs-you-union.ts", import.meta.url)
    );
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true
    );
    const kinds = new Set<string>(SIGNAL_KINDS);
    // A ROW carries `groupKey`: a `target` literal can share a kind's name
    // (`access-request`) and is not one.
    const isRowLiteral = (node: ts.ObjectLiteralExpression) =>
      node.properties.some((p) => p.name?.getText() === "groupKey") &&
      node.properties.some((p) => {
        if (!ts.isPropertyAssignment(p) || p.name.getText() !== "kind") {
          return false;
        }
        const value = ts.isAsExpression(p.initializer)
          ? p.initializer.expression
          : p.initializer;
        return ts.isStringLiteral(value) && kinds.has(value.text);
      });
    // A literal is fine as `built`'s argument, directly or through the
    // `const signal` handed to it.
    const builtNames = new Set<string>();
    const literals: ts.ObjectLiteralExpression[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText() === "built" &&
        node.arguments[0] &&
        ts.isIdentifier(node.arguments[0])
      ) {
        builtNames.add(`${enclosing(node)}:${node.arguments[0].text}`);
      }
      if (ts.isObjectLiteralExpression(node) && isRowLiteral(node)) {
        literals.push(node);
      }
      ts.forEachChild(node, visit);
    };
    const enclosing = (node: ts.Node): number => {
      let n: ts.Node = node;
      while (n.parent && !ts.isFunctionDeclaration(n)) n = n.parent;
      return n.pos;
    };
    visit(source);
    expect(literals.length).toBeGreaterThanOrEqual(10); // non-vacuity
    const stray = literals.filter((node) => {
      const parent = node.parent;
      if (
        ts.isCallExpression(parent) &&
        parent.expression.getText() === "built"
      ) {
        return false;
      }
      return !(
        ts.isVariableDeclaration(parent) &&
        builtNames.has(`${enclosing(node)}:${parent.name.getText()}`)
      );
    });
    expect(
      stray.map(
        (n) => source.getLineAndCharacterOfPosition(n.getStart()).line + 1
      )
    ).toEqual([]);
  });
});

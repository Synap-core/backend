/**
 * Tripwire (durable-events plan E2, switch-over prerequisite 3): an `events`
 * row the outbox SWEEP appends reaches the event hooks (Hub SSE, the realtime
 * bridge, status events, sync push) exactly as an inline dispatch's does.
 *
 * The sweep (`lifecycle-transition-sweeper`, its pg-boss worker and its cron)
 * runs in the WORKER side of the pod (`background-starters.ts`: `all` or
 * `worker`), which is this same entry point. The hooks are registered on the
 * shared `eventRepository` by `setupEventBroadcasting`; in the `worker` role
 * hook 1 RELAYS each event to the API (`utils/event-stream-relay.ts`, a
 * NOTIFY the API's listener broadcasts), since the SSE connections live
 * there. So three things must hold, and this file pins them from source
 * (TypeScript's parser):
 *  1. index.ts calls `setupEventBroadcasting` at MODULE LEVEL, unconditionally
 *     (never inside a role branch or a function), before any `startBackground`:
 *     every role, the worker's included, has the hooks before its first job;
 *  2. the worker role's stream is the relay;
 *  3. both outbox dispatchers append through the shared `eventRepository`
 *     singleton from `@synap/database` (the instance the hooks are on), never
 *     a fresh `new EventRepository(...)`, whose hook list is empty.
 * Non-vacuity: each check is run on a sample that breaks it.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "..");
const INDEX = join(SRC, "index.ts");
const EVENTS_SRC = resolve(SRC, "../../../packages/events/src");
const DISPATCHERS = [
  join(EVENTS_SRC, "owed-events.ts"),
  join(EVENTS_SRC, "lifecycle-transition.ts"),
];

interface HookSetup {
  /** The call is a top-level statement of the module. */
  topLevel: boolean;
  /** Its offset, and the first `startBackground(` call's (or -1). */
  at: number;
  firstStart: number;
  /** The call's argument text. */
  args: string;
}

function hookSetup(source: string): HookSetup | null {
  const sf = ts.createSourceFile("x.ts", source, ts.ScriptTarget.Latest, true);
  const setups: HookSetup[] = [];
  const starts: number[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const name = n.expression.text;
      if (name === "startBackground") starts.push(n.getStart(sf));
      if (name === "setupEventBroadcasting") {
        const st = n.parent;
        setups.push({
          topLevel: ts.isExpressionStatement(st) && st.parent === sf,
          at: n.getStart(sf),
          firstStart: -1,
          args: n.arguments.map((a) => a.getText(sf)).join(", "),
        });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const first = setups[0];
  if (!first) return null;
  return {
    ...first,
    firstStart: starts.length ? Math.min(...starts) : -1,
  };
}

/** The problems with an entry point's hook setup ([] = all three hold). */
function hookProblems(source: string): string[] {
  const s = hookSetup(source);
  if (!s) return ["no setupEventBroadcasting call"];
  const out: string[] = [];
  if (!s.topLevel) out.push("not a module-level statement");
  if (s.firstStart !== -1 && s.firstStart < s.at)
    out.push("after a startBackground call");
  if (!/processRole\s*===\s*"worker"\s*\?\s*"relay"/.test(s.args))
    out.push("the worker role does not relay");
  return out;
}

/** The problems with a dispatcher's append ([] = through the singleton). */
function appendProblems(source: string): string[] {
  const out: string[] = [];
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  if (/new\s+EventRepository\s*\(/.test(code))
    out.push("a fresh EventRepository");
  if (!/eventRepository\.append\(/.test(code))
    out.push("no eventRepository.append");
  const imports = /import\s*\{([^}]*)\}\s*from\s*"@synap\/database"/.exec(code);
  if (!imports || !/\beventRepository\b/.test(imports[1]!))
    out.push("eventRepository not imported from @synap/database");
  return out;
}

describe("the sweep's events reach the event hooks", () => {
  it("the checks see each breakage (non-vacuity)", () => {
    const good = [
      'setupEventBroadcasting({ stream: processRole === "worker" ? "relay" : "local" });',
      'void startBackground(ctx, "boot");',
    ].join("\n");
    expect(hookProblems(good)).toEqual([]);
    expect(
      hookProblems(
        [
          'if (processRole !== "worker") {',
          '  setupEventBroadcasting({ stream: processRole === "worker" ? "relay" : "local" });',
          "}",
        ].join("\n")
      )
    ).toEqual(["not a module-level statement"]);
    expect(
      hookProblems(
        [
          'void startBackground(ctx, "boot");',
          'setupEventBroadcasting({ stream: processRole === "worker" ? "relay" : "local" });',
        ].join("\n")
      )
    ).toEqual(["after a startBackground call"]);
    expect(hookProblems("setupEventBroadcasting();")).toEqual([
      "the worker role does not relay",
    ]);
    expect(hookProblems("const x = 1;")).toEqual([
      "no setupEventBroadcasting call",
    ]);

    expect(
      appendProblems(
        'import { db, eventRepository } from "@synap/database";\nawait eventRepository.append(e);'
      )
    ).toEqual([]);
    expect(
      appendProblems(
        'import { db, EventRepository } from "@synap/database";\nconst eventRepository = new EventRepository(sql);\nawait eventRepository.append(e);'
      )
    ).toEqual([
      "a fresh EventRepository",
      "eventRepository not imported from @synap/database",
    ]);
  });

  it("1-2: index.ts registers the hooks at module level, before any starter, relaying in the worker", () => {
    expect(hookProblems(readFileSync(INDEX, "utf8"))).toEqual([]);
  });

  it("3: both outbox dispatchers append through the shared eventRepository", () => {
    for (const file of DISPATCHERS) {
      expect({
        file,
        problems: appendProblems(readFileSync(file, "utf8")),
      }).toEqual({
        file,
        problems: [],
      });
    }
  });
});

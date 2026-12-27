import { describe, it, expect } from "vitest";
import { join } from "path";
import { fileURLToPath } from "url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { OperationalEventTypes } from "@synap/events/event-types";
import { scanDisk, type Matcher } from "./ratchet-base.js";

/**
 * TRIPWIRE: a fact is owed, and nothing else announces one.
 *
 * `oweEvent(tx, fact)` in the write's own transaction, delivered from
 * `event_outbox` (events `owed-events.ts`), is the one door; a record nobody
 * reacts to is `recordLogOnly` (events `log-only.ts`). Every other way to reach
 * a reactor or the event log is refused, per file, in non-test source (every
 * `.ts` under `apps/` and `packages/`, comments stripped):
 *   - the old emits, by name, a definition included;
 *   - `fanOutSideEffects(`: a fan-out by hand;
 *   - an `events` row written by hand: `<…event…>.append(`
 *     (`eventRepository`, `new EventRepository(sql)`…), `.insert(events)`,
 *     `createSynapEvent(`;
 *   - `recordLogOnly` handed a type the catalog fans out: it would silence that
 *     type's listeners.
 *
 * `DOORS` names the files that ARE a door, what each may hold and why. It is
 * exact: a file that is not there holds none, and a door that lost a call is
 * taken off it. A new product write is never a door: owe its fact.
 *
 * NOT seen: a call through an alias (`const append = repo.append`), and where in
 * a door's file a call sits.
 *
 * Negative control: add one `eventRepository.append(` to any other file and the
 * scan names it.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");

const FORMS: ReadonlyArray<[string, RegExp]> = [
  // Gone: the name itself is refused, so none comes back.
  ["old emit", /\b(?:emitSideEffects|recordDomainMutation|logEvent)\b/g],
  [
    "old emit",
    /\b(?:Workspace|WorkspaceMember|View|UserPreferences|Entity|Relation)Events\s*\.\s*\w+\s*\(/g,
  ],
  ["fan-out", /\bfanOutSideEffects\s*\(/g],
  // Any repository, whatever its variable is called, or built on the spot
  // (`new EventRepository(sql).append(`).
  [
    "events row",
    /(?:\b\w*[eE]vent\w*|\bnew\s+EventRepository\s*\([^()]*\))\s*\.\s*append\s*\(/g,
  ],
  ["events row", /\.insert\(\s*events\s*\)/g],
  ["events row", /\bcreateSynapEvent\s*\(/g],
];

const DOORS: Record<string, { holds: Record<string, number>; why: string }> = {
  "packages/events/src/owed-events.ts": {
    holds: { "events row": 1, "fan-out": 1 },
    why: "the delivery of an owed fact: its one row, then its reactors",
  },
  "packages/events/src/lifecycle-transition.ts": {
    holds: { "events row": 1, "fan-out": 1 },
    why: "the delivery of a stored status move",
  },
  "packages/events/src/inbound-delivery.ts": {
    holds: { "fan-out": 1 },
    why: "the delivery of a stored inbound webhook, which is no fact of the log",
  },
  "packages/events/src/log-only.ts": {
    holds: { "events row": 1 },
    why: "the log-only door's own insert",
  },
  "packages/api/src/utils/audit-log.ts": {
    holds: { "events row": 1 },
    why: "the log row of a governed write, and the one of a fact a door owes under the same id",
  },
  "packages/database/src/repositories/base-repository.ts": {
    holds: { "events row": 1 },
    why: "the repository echo: open pages, the event stream and peer sync hear a write through it",
  },
  "packages/database/src/repositories/channel-repository.ts": {
    holds: { "events row": 1 },
    why: "the same echo, for a repository that extends no base",
  },
  "packages/database/src/repositories/project-member-repository.ts": {
    holds: { "events row": 3 },
    why: "the same echo, for a repository that extends no base",
  },
  "packages/database/src/repositories/workspace-member-repository.ts": {
    holds: { "events row": 3 },
    why: "the same echo, for a repository that extends no base",
  },
  "packages/database/src/services/lifecycle/reaction-log.ts": {
    holds: { "events row": 1 },
    why: "what a built-in rule did: history that must reach no rule",
  },
  "packages/database/src/utils/sync-materializer.ts": {
    holds: { "events row": 1 },
    why: "a peer's rows, kept under the peer's ids and times",
  },
  "packages/api/src/services/presence/gate.ts": {
    holds: { "events row": 1 },
    why: "the security log of a proof of presence, asked or missing",
  },
  "packages/api/src/services/presence/mode.ts": {
    holds: { "events row": 1 },
    why: "the security log of the pod's presence setting",
  },
  "packages/api/src/services/presence/sensitivity-change.ts": {
    holds: { "events row": 1 },
    why: "the security log of the pod's presence setting",
  },
  "packages/api/src/services/pod-app-approval.ts": {
    holds: { "events row": 1 },
    why: "the security log of an app's trust",
  },
  "apps/api/src/routers/account-recovery-deps.ts": {
    holds: { "events row": 1 },
    why: "the security log of an account recovery, which happened outside the pod's tables",
  },
};

/** The types somebody hears: the log-only door must never be handed one. */
const HEARD: ReadonlySet<string> = new Set(
  Object.values(
    OperationalEventTypes as Record<string, { type: string; reach: string }>
  )
    .filter((e) => e.reach === "fan-out")
    .map((e) => e.type)
);

/** `recordLogOnly(…, { type: "<a heard type>", … })` calls in one source. */
function heardTypesLoggedOnly(code: string): number {
  let n = 0;
  for (const m of code.matchAll(
    /\brecordLogOnly\s*\([^;]*?\btype:\s*["'`]([A-Za-z_.]+)["'`]/g
  ))
    if (HEARD.has(m[1]!)) n++;
  return n;
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__fixtures__",
  "__tripwires__",
  "__mocks__",
  "tests",
  "test-e2e",
]);

/** What one stripped source holds (a function's own definition is no call). */
function countForms(code: string): Record<string, number> {
  const out: Record<string, number> = {};
  const misused = heardTypesLoggedOnly(code);
  if (misused > 0) out["heard type logged only"] = misused;
  for (const [name, re] of FORMS) {
    for (const m of code.matchAll(re)) {
      const before = code.slice(Math.max(0, m.index! - 40), m.index!);
      if (name !== "old emit" && /\bfunction\s*\*?\s*$/.test(before)) continue;
      out[name] = (out[name] ?? 0) + 1;
    }
  }
  return out;
}

/** A repo-relative path the scan counts (every directory and the file). */
function scannedPath(path: string): boolean {
  const parts = path.split("/");
  const file = parts.pop()!;
  return (
    (parts[0] === "apps" || parts[0] === "packages") &&
    parts.every((d) => !d.startsWith(".") && !SKIP_DIRS.has(d)) &&
    !file.startsWith(".") &&
    /\.(ts|tsx|mts)$/.test(file) &&
    !/\.(test|spec)\.(ts|tsx|mts)$/.test(file) &&
    !file.endsWith(".d.ts")
  );
}

const matcher: Matcher = { scannedPath, countForms, prefilter: [] };

describe("a fact is owed, and nothing else announces one", () => {
  const found = scanDisk(REPO, matcher);

  it("the walk visited the source files (non-vacuous)", () => {
    expect(found.visited).toBeGreaterThan(1000);
  });

  it("sees each form, never a comment (non-vacuous)", () => {
    const of = (line: string) => countForms(stripComments(line, "ts"));
    for (const line of [
      "await emitSideEffects({ subjectType: 'x' });",
      "export async function emitSideEffects(p) {}",
      'export { emitSideEffects } from "./side-effects.js";',
      "await recordDomainMutation({ subjectType: 'entity' });",
      "void logEvent(userId, 'entity.create.completed', {});",
      "void EntityEvents.created(userId, {});",
    ])
      expect(of(line), line).toEqual({ "old emit": 1 });
    expect(of("await fanOutSideEffects(payload, skip);")).toEqual({
      "fan-out": 1,
    });
    for (const line of [
      "await this.eventRepository.append(event);",
      "await eventRepository .append(event);",
      "await ctx.eventRepo.append(event);",
      "await new EventRepository(sql).append({ id });",
      "await tx.insert(events).values(row);",
      "const event = createSynapEvent({ type: 'x' });",
    ])
      expect(of(line), line).toEqual({ "events row": 1 });
    for (const line of [
      "// emitSideEffects({ a }) in prose",
      "/* logEvent(userId, 'x') */",
      "formData.append('x', y);",
      "await oweEvent(tx, fact);",
      "export async function fanOutSideEffects(p) {}",
      'await recordLogOnly(db, { subjectType: "x", type: "file.sent" });',
    ])
      expect(of(line), line).toEqual({});
    expect(HEARD.size).toBeGreaterThan(50);
    expect(
      of(
        'await recordLogOnly(db, { subjectType: "x", type: "entity.create.completed" });'
      )
    ).toEqual({ "heard type logged only": 1 });
  });

  it("only a named door holds one, and each holds what it says", () => {
    expect(
      Object.fromEntries(found.counts),
      "Owe the fact instead: oweEvent(tx, fact) in the write's transaction, then dispatchOwed (skills/synap/backbone.md)."
    ).toEqual(
      Object.fromEntries(
        Object.entries(DOORS).map(([file, door]) => [file, door.holds])
      )
    );
  });
});

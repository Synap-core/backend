/**
 * TRIPWIRE `emitted-types-catalogued` — every event type a door writes is in
 * the fact catalog (`OperationalEventTypes`), so the gap stays zero.
 *
 * (Lives in `packages/api`, not `packages/events`: a tripwire of `events` costs
 * every PR selection a measured package's per-file seconds, and the small-selection
 * budget in `scripts/ci-changes.tripwire.test.ts` has 1 s of margin.)
 *
 * WHY. The durable-events plan (lane E3, decision 04c6d6df) makes the outbox
 * door REFUSE an uncatalogued type (step P2b). Before this test, 37 of the 58
 * literal types passed to `emitSideEffects` had no entry, and the logged ones
 * were never counted. A type added tomorrow without an entry would be refused
 * at runtime on the day the door starts refusing; this test makes it fail the
 * build instead.
 *
 * WHAT IT SCANS (derived: every `.ts` under `apps/` and `packages/`, tests and
 * fixtures excluded, comments stripped), each door's own argument:
 *   - `emitSideEffects`, `recordDomainMutation`, `fanOutSideEffects` (the FAN-OUT doors):
 *     `${subjectType}.${action}.completed`;
 *   - `auditLog`, `createUnifiedEvent`: `${subjectType}.${action}.${phase}`;
 *   - `logEvent(userId, <type>, …)`: its second argument;
 *   - `createSynapEvent`, `emitMessageEvent`, `<event…>.append({ type })`,
 *     `.insert(events).values({ type })`: their `type`;
 *   - `oweEvent(tx, fact)` / `oweEvents(tx, [fact, …])` (THE durable door,
 *     durable-events plan E2): each fact's `${subjectType}.${action}.completed`.
 *     An owed fact is delivered through the fan-out, so it counts as a
 *     fan-out door. The door's own file (`OWED_EVENT_DOOR`) is exempt by
 *     name: its dispatcher appends and fans out the type of the row a door
 *     OWED, already resolved here at the owe site, and `oweEvent` calls
 *     `oweEvents` with a variable list.
 * A value is resolved when it is a string literal, a ternary of literals, an
 * `UPPER_CASE` constant declared anywhere scanned (`const X = "…"`, or a
 * template of such constants: `focus_session.closed.completed` is built that
 * way), or `OperationalEventTypes.KEY.type`.
 *
 * WHAT IS REQUIRED. Every resolved type is catalogued, except the governance
 * phases of the naming grammar (`EVENT_PHASES` minus `completed`: requested,
 * validated, denied): those rows are the proposal spine, not facts. A type
 * found at a fan-out door must also be catalogued `reach: "fan-out"`.
 *
 * MATCHER REACH. A fan-out type whose every door emits it with no
 * `workspaceId` never reaches the automation matcher
 * (`side-effects.ts`, `automation-trigger-match`: a workspace-scoped event, a
 * pod-wide `external_message`, a pod-wide role attach), so its entry must say
 * `reachesMatcher: false` and no picker offers it (`getEventCatalog`); the
 * reverse holds too. The same condition 2 of
 * `api/src/__tripwires__/trigger-subject-has-producer.test.ts`.
 * A PAYLOAD BUILDER (`function f(…): SideEffectPayload { return { … } }`
 * fanned out by `fanOutSideEffects(f(…))`) is a producer too.
 *
 * WHAT IT DOES NOT SEE, measured and stated (see `UNRESOLVED_CEILING`):
 *   - a call whose subject, action or type is a VARIABLE (`opts.channel`, a
 *     function parameter, a local `const action = …`), each
 *     listed in the failure message when the count grows (55 today). The ceiling may
 *     only go down; a new door with a variable type should take a constant.
 *   - the `BaseRepository.emitCompleted` echo (`${config.subjectType}…`,
 *     plural subjects): KNOWN DEBT, not catalogued. Its `append(synapEvent)`
 *     is one of the unresolved `event.append` sites the ceiling counts, and
 *     a case below names it; wave W-c retires it (plan decision E3);
 *   - connector dispatch families `<provider>.send.completed` /
 *     `<scheme>.action.completed` (`recordExternalAction`): one type per
 *     provider, not enumerable from source.
 *
 * Negative control: delete one entry from `event-types.ts` (e.g.
 * `FOCUS_SESSION_CLOSED`) and the catalogued case for that type goes red;
 * flip a fan-out entry to `reach: "log"` and the reach case goes red.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_PHASES } from "@synap-core/types/events";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
// Sub-path: `@synap/events` is mocked wholesale by many suites; `event-types` is pure.
import { OperationalEventTypes } from "@synap/events/event-types";

/** `src/__tripwires__` → src → api → packages → synap-backend. */
const BACKEND_ROOT = join(import.meta.dirname, "../../../..");
const ROOTS = ["apps", "packages"];
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__fixtures__",
  "__tripwires__",
  "tests",
  "test-e2e",
]);

/** The doors that hand an event to `emitSideEffects` (reactions, automations). */
const FAN_OUT_DOORS = new Set([
  "emitSideEffects",
  "recordDomainMutation",
  // A payload BUILDER fanned out by `fanOutSideEffects(build(…))` (an outbox
  // fans out from a stored row: `events/inbound-delivery.ts`).
  "fanOutSideEffects",
  // THE durable door (`events/owed-events.ts`): an owed fact is appended and
  // fanned out by its dispatcher.
  "oweEvent",
]);

/**
 * The durable door's own file: its dispatcher appends (and fans out) the type
 * of the row a door owed, a variable by construction, resolved at the owe
 * site instead; and `oweEvent` hands its one fact to `oweEvents` as a
 * variable list. Exempt BY NAME, as the BaseRepository echo is counted by
 * name: a case below goes red if the file stops holding those sites.
 */
const OWED_EVENT_DOOR = "packages/events/src/owed-events.ts";

/**
 * The types the automation matcher takes WITHOUT a workspace
 * (`automation-trigger-match` in `side-effects.ts`: a workspace-scoped event,
 * a pod-wide `external_message`, a pod-wide role attach). Every other fan-out
 * type reaches the matcher only when a door emits it with a `workspaceId`.
 */
const MATCHER_WITHOUT_WORKSPACE = (type: string) =>
  type.startsWith("external_message.") ||
  type === "entity_facet.attach.completed";

/**
 * Call sites whose type the scan cannot resolve, per door, at the time this
 * test was written. May only go DOWN: lower it when a site takes a constant.
 */
const UNRESOLVED_CEILING: Record<string, number> = {
  emitSideEffects: 7,
  recordDomainMutation: 5,
  // `fanOutSideEffects(payload, skip)` in lifecycle-transition.ts and
  // side-effects.ts: a variable payload. A call with a payload BUILDER
  // (`inbound-delivery.ts`) is read by the builder pass, not counted here.
  fanOutSideEffects: 2,
  auditLog: 14,
  createUnifiedEvent: 3,
  logEvent: 1,
  createSynapEvent: 5,
  emitMessageEvent: 1,
  "event.append": 16,
  "insert(events)": 3,
};

/** Rows of the proposal spine, not facts (`EVENT_PHASES` minus `completed`). */
const GOVERNANCE_PHASES = new Set<string>(
  EVENT_PHASES.filter((p) => p !== "completed")
);

const CATALOG = OperationalEventTypes as Record<
  string,
  { type: string; reach: string }
>;
const CATALOG_BY_TYPE = new Map(Object.values(CATALOG).map((e) => [e.type, e]));

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (
      name.endsWith(".ts") &&
      !name.endsWith(".d.ts") &&
      !name.includes(".test.") &&
      !name.includes(".spec.")
    )
      out.push(full);
  }
  return out;
}

/** Index just past the bracket matching the one at `open` (strings skipped). */
function matchingClose(src: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return src.length;
}

/** The top-level parts of a bracketed list `src[open..close)`, split at commas. */
function topLevelParts(src: string, open: number, close: number): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = open + 1;
  for (let i = open + 1; i < close - 1; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(src.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(src.slice(start, close - 1));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** `key: value` (or shorthand `key`) pairs of the object literal at `open`. */
function objectKeys(src: string, open: number): Map<string, string> {
  const keys = new Map<string, string>();
  for (const part of topLevelParts(src, open, matchingClose(src, open))) {
    const m = /^([A-Za-z_$][\w$]*)\s*(?::([\s\S]*))?$/.exec(part);
    if (m && !keys.has(m[1]!)) keys.set(m[1]!, (m[2] ?? m[1]!).trim());
  }
  return keys;
}

/** Every `UPPER_CASE` string constant declared in the scanned sources. */
function collectConstants(sources: string[]): Map<string, Set<string>> {
  const consts = new Map<string, Set<string>>();
  const add = (name: string, value: string) => {
    if (!consts.has(name)) consts.set(name, new Set());
    consts.get(name)!.add(value);
  };
  for (const src of sources)
    for (const m of src.matchAll(
      /\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*["']([A-Za-z_.]+)["']/g
    ))
      add(m[1]!, m[2]!);
  // An object of string constants (`const WAIT_EVENT_TYPES = { created:
  // "wait.created", … } as const`): each member reads as `NAME.key`.
  for (const src of sources)
    for (const m of src.matchAll(
      /\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*\{([^{}]*)\}\s*(?:as\s+const)?/g
    ))
      for (const member of m[2]!.matchAll(
        /\b([A-Za-z_]\w*)\s*:\s*["']([A-Za-z_.]+)["']\s*(?:,|$)/g
      ))
        add(`${m[1]}.${member[1]}`, member[2]!);
  // Templates of constants (`${SUBJECT}.${ACTION}.completed`), two passes so
  // a template of a template resolves too.
  for (let pass = 0; pass < 2; pass++)
    for (const src of sources)
      for (const m of src.matchAll(
        /\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*`((?:\$\{[A-Z][A-Z0-9_]*\}|[A-Za-z_.])+)`/g
      )) {
        let values = [""];
        let ok = true;
        for (const piece of m[2]!.split(/(\$\{[A-Z][A-Z0-9_]*\})/)) {
          if (!piece.startsWith("${")) {
            values = values.map((v) => v + piece);
            continue;
          }
          const known = consts.get(piece.slice(2, -1));
          if (!known || known.size !== 1) {
            ok = false;
            break;
          }
          const [only] = [...known];
          values = values.map((v) => v + only);
        }
        if (ok) for (const v of values) add(m[1]!, v);
      }
  return consts;
}

function resolver(consts: Map<string, Set<string>>) {
  const resolve = (raw: string | undefined): string[] | null => {
    if (raw === undefined) return null;
    const v = raw.replace(/\s+as\s+const$/, "").trim();
    const literal = /^["'`]([A-Za-z_.]+)["'`]$/.exec(v);
    if (literal) return [literal[1]!];
    if (/^[A-Z][A-Z0-9_]*(?:\.[A-Za-z_]\w*)?$/.test(v)) {
      const known = consts.get(v);
      return known ? [...known] : null;
    }
    const catalogRef = /^OperationalEventTypes\.([A-Z][A-Z0-9_]*)\.type$/.exec(
      v
    );
    if (catalogRef) {
      const entry = CATALOG[catalogRef[1]!];
      return entry ? [entry.type] : null;
    }
    // A conditional (`a ? X : b ? Y : Z`) resolves when EVERY branch does.
    // The branches are the segment after each `?`, and the segment after a
    // `:` that is not itself the condition of the next `?`. Optional chaining
    // and `??` are not conditionals: refused rather than misread.
    if (v.includes("?") && !/\?\.|\?\?/.test(v) && !/[()]/.test(v)) {
      const pieces = v.split(/([?:])/);
      const branches: string[] = [];
      for (let i = 1; i < pieces.length; i += 2) {
        const segment = pieces[i + 1] ?? "";
        const isCondition = pieces[i + 2] === "?";
        if (pieces[i] === "?" || !isCondition) branches.push(segment);
      }
      const values = branches.map((b) => resolve(b));
      if (values.length > 0 && values.every((x) => x && x.length > 0))
        return values.flatMap((x) => x!);
    }
    return null;
  };
  return resolve;
}

interface Scan {
  sites: Map<string, number>;
  unresolved: Map<string, string[]>;
  /** type → the doors it was found at. */
  types: Map<string, Set<string>>;
  /** type → its fan-out emit sites that pass a workspace, and those that do not. */
  workspaced: Map<string, { with: number; without: number }>;
  /** See `unresolvedActionSubjects` in `scan`. */
  unresolvedActionSubjects: Set<string>;
  /** Door sites inside `OWED_EVENT_DOOR`, exempt by name: `door@file:line`. */
  doorInternal: string[];
}

function scan(): Scan {
  const files = ROOTS.flatMap((r) => walk(join(BACKEND_ROOT, r)));
  const sources = files.map((f) =>
    stripComments(readFileSync(f, "utf8"), "ts")
  );
  const resolve = resolver(collectConstants(sources));
  const sites = new Map<string, number>();
  const unresolved = new Map<string, string[]>();
  const types = new Map<string, Set<string>>();
  const workspaced = new Map<string, { with: number; without: number }>();
  /**
   * Subjects of fan-out sites whose ACTION the scan cannot resolve
   * (`emitFacetSideEffects` passes `action: opts.action`): such a site may emit
   * any verb of its subject, with or without a workspace, so no verb of that
   * subject is ever judged "emitted with no workspace anywhere".
   */
  const unresolvedActionSubjects = new Set<string>();
  const doorInternal: string[] = [];
  /** Does the payload object pass a workspace (a key that is not a literal null)? */
  const noteWorkspace = (
    values: string[] | null,
    keys: Map<string, string> | null
  ) => {
    if (!values || !keys) return;
    const w = keys.get("workspaceId");
    const passes = w !== undefined && !/^(?:null|undefined)$/.test(w);
    for (const t of values) {
      const n = workspaced.get(t) ?? { with: 0, without: 0 };
      if (passes) n.with++;
      else n.without++;
      workspaced.set(t, n);
    }
  };

  const found = (door: string, values: string[] | null, where: string) => {
    sites.set(door, (sites.get(door) ?? 0) + 1);
    if (!values || values.length === 0) {
      if (!unresolved.has(door)) unresolved.set(door, []);
      unresolved.get(door)!.push(where);
      return;
    }
    for (const t of values) {
      if (!types.has(t)) types.set(t, new Set());
      types.get(t)!.add(door);
    }
  };

  files.forEach((file, idx) => {
    const src = sources[idx]!;
    const rel = relative(BACKEND_ROOT, file);
    const at = (i: number) => `${rel}:${src.slice(0, i).split("\n").length}`;
    const firstObject = (paren: number): number | null => {
      const m = /^\(\s*\{/.exec(src.slice(paren, paren + 64));
      return m ? paren + m[0].length - 1 : null;
    };
    const isDefinition = (i: number) =>
      /function\s*$|\.\s*$/.test(src.slice(Math.max(0, i - 30), i));

    const builderNames = [
      ...src.matchAll(
        /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*SideEffectPayload\b/g
      ),
    ].map((b) => b[1]!);

    for (const door of [
      "emitSideEffects",
      "recordDomainMutation",
      "fanOutSideEffects",
      "auditLog",
      "createUnifiedEvent",
    ]) {
      const withPhase = door === "auditLog" || door === "createUnifiedEvent";
      for (const m of src.matchAll(new RegExp(`\\b${door}\\(`, "g"))) {
        if (isDefinition(m.index!)) continue;
        // `fanOutSideEffects(build(row))` hands a stored row's payload BUILDER
        // (`function build(…): SideEffectPayload`): the builder pass below
        // reads its type, so this call is not an unresolved site.
        if (
          FAN_OUT_DOORS.has(door) &&
          builderNames.some((n) =>
            new RegExp(`^\\(\\s*${n}\\s*\\(`).test(
              src.slice(m.index! + door.length, m.index! + door.length + 80)
            )
          )
        )
          continue;
        const obj = firstObject(m.index! + door.length);
        let values: string[] | null = null;
        if (obj !== null) {
          const keys = objectKeys(src, obj);
          const subjects = resolve(keys.get("subjectType"));
          const actions = resolve(keys.get("action"));
          const phases = withPhase ? resolve(keys.get("phase")) : ["completed"];
          if (FAN_OUT_DOORS.has(door) && subjects && !actions)
            for (const sub of subjects) unresolvedActionSubjects.add(sub);
          if (subjects && actions && phases)
            values = subjects.flatMap((s) =>
              actions.flatMap((a) => phases.map((p) => `${s}.${a}.${p}`))
            );
        }
        found(door, values, at(m.index!));
        if (FAN_OUT_DOORS.has(door))
          noteWorkspace(values, obj === null ? null : objectKeys(src, obj));
      }
    }

    // A payload BUILDER: `function f(…): SideEffectPayload { return { … } }`
    // whose result this file fans out (`fanOutSideEffects(f(…))` or
    // `emitSideEffects(f(…))`). A builder nothing fans out is not a producer.
    for (const b of src.matchAll(
      /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*SideEffectPayload\s*\{\s*return\s*(?=\{)/g
    )) {
      const fannedOut = new RegExp(
        `\\b(?:fanOutSideEffects|emitSideEffects)\\s*\\(\\s*${b[1]}\\s*\\(`
      ).test(src);
      if (!fannedOut) continue;
      const open = b.index! + b[0].length;
      const keys = objectKeys(src, open);
      const subjects = resolve(keys.get("subjectType"));
      const actions = resolve(keys.get("action"));
      const values =
        subjects && actions
          ? subjects.flatMap((s) => actions.map((a) => `${s}.${a}.completed`))
          : null;
      found("fanOutSideEffects", values, at(b.index!));
      noteWorkspace(values, keys);
    }

    for (const door of ["createSynapEvent", "emitMessageEvent"]) {
      for (const m of src.matchAll(new RegExp(`\\b${door}\\(`, "g"))) {
        if (isDefinition(m.index!)) continue;
        const obj = firstObject(m.index! + door.length);
        found(
          door,
          obj === null ? null : resolve(objectKeys(src, obj).get("type")),
          at(m.index!)
        );
      }
    }

    // THE durable door: `oweEvent(tx, { subjectType, action, … })` and
    // `oweEvents(tx, [{ … }, …])`. Each fact resolves to
    // `${subjectType}.${action}.completed`; a fact that is not an object
    // literal (a variable, a spread) is an unresolved site.
    for (const m of src.matchAll(/\b(oweEvents?)\(/g)) {
      if (isDefinition(m.index!)) continue;
      if (rel === OWED_EVENT_DOOR) {
        doorInternal.push(`${m[1]}@${at(m.index!)}`);
        continue;
      }
      const open = m.index! + m[1]!.length;
      const close = matchingClose(src, open);
      const args = topLevelParts(src, open, close);
      // The fact (or the list) is the second argument: locate it in `src`.
      let factsAt: number[] | null = null;
      const second = args[1];
      if (second !== undefined) {
        const from = src.indexOf(second, open);
        if (m[1] === "oweEvent" && second.startsWith("{")) factsAt = [from];
        if (m[1] === "oweEvents" && second.startsWith("[")) {
          const listClose = matchingClose(src, from);
          const items = topLevelParts(src, from, listClose);
          factsAt = items.every((i) => i.startsWith("{"))
            ? items.map((i) => src.indexOf(i, from))
            : null;
        }
      }
      if (!factsAt || factsAt.length === 0) {
        found("oweEvent", null, at(m.index!));
        continue;
      }
      for (const objAt of factsAt) {
        const keys = objectKeys(src, objAt);
        const subjects = resolve(keys.get("subjectType"));
        const actions = resolve(keys.get("action"));
        if (subjects && !actions)
          for (const sub of subjects) unresolvedActionSubjects.add(sub);
        const values =
          subjects && actions
            ? subjects.flatMap((s2) =>
                actions.map((a) => `${s2}.${a}.completed`)
              )
            : null;
        found("oweEvent", values, at(m.index!));
        noteWorkspace(values, keys);
      }
    }

    // `eventRepository.append({ type })`, `eventRepo.append(…)`, `this.eventRepo…`
    for (const m of src.matchAll(/\b[eE]vent\w*\.append\(/g)) {
      if (rel === OWED_EVENT_DOOR) {
        doorInternal.push(`event.append@${at(m.index!)}`);
        continue;
      }
      const obj = firstObject(m.index! + m[0].length - 1);
      found(
        "event.append",
        obj === null ? null : resolve(objectKeys(src, obj).get("type")),
        at(m.index!)
      );
    }

    for (const m of src.matchAll(/\.insert\(\s*events\s*\)\s*\.values\(/g)) {
      const obj = firstObject(m.index! + m[0].length - 1);
      found(
        "insert(events)",
        obj === null ? null : resolve(objectKeys(src, obj).get("type")),
        at(m.index!)
      );
    }

    for (const m of src.matchAll(/\blogEvent\(/g)) {
      if (isDefinition(m.index!)) continue;
      const open = m.index! + "logEvent".length;
      const args = topLevelParts(src, open, matchingClose(src, open));
      found("logEvent", resolve(args[1]), at(m.index!));
    }
  });

  return {
    sites,
    unresolved,
    types,
    workspaced,
    unresolvedActionSubjects,
    doorInternal,
  };
}

const result = scan();
const required = [...result.types.entries()]
  .filter(([t]) => !GOVERNANCE_PHASES.has(t.split(".").pop()!))
  .sort(([a], [b]) => a.localeCompare(b));

describe("emitted-types-catalogued: every type a door writes is in the fact catalog", () => {
  it("scanned the doors (non-vacuous)", () => {
    // Floors well under today's counts (emitSideEffects 116, auditLog 172,
    // logEvent 48, append 26): a moved door or a broken walk fails here.
    expect(result.sites.get("emitSideEffects") ?? 0).toBeGreaterThan(80);
    expect(result.sites.get("recordDomainMutation") ?? 0).toBeGreaterThan(15);
    expect(result.sites.get("auditLog") ?? 0).toBeGreaterThan(120);
    expect(result.sites.get("logEvent") ?? 0).toBeGreaterThan(30);
    expect(result.sites.get("event.append") ?? 0).toBeGreaterThan(15);
    // The durable door: today the close, the answer and the stage move.
    expect(result.sites.get("oweEvent") ?? 0).toBeGreaterThanOrEqual(3);
    expect(required.length).toBeGreaterThan(100);
  });

  it("can still see one sample of each resolution path", () => {
    const at = (t: string) => [...(result.types.get(t) ?? [])].sort();
    // A literal pair at the fan-out door.
    expect(at("entity.create.completed")).toContain("emitSideEffects");
    // A template of constants (`close-event.ts`), at a log door.
    expect(at("focus_session.closed.completed")).toContain("logEvent");
    // A ternary of literals (`messaging-account-service.ts`).
    expect(at("messaging_account.reconnection_required.completed")).toContain(
      "emitSideEffects"
    );
    // An `auditLog` with its phase.
    expect(at("workspaceMember.add.completed")).toContain("auditLog");
    // A payload BUILDER fanned out from a stored row (`inbound-delivery.ts`).
    expect(at("external_webhook.received.completed")).toContain(
      "fanOutSideEffects"
    );
    // A fan-out emit with no `workspaceId` is seen as such (`key-grant-change.ts`).
    expect(result.workspaced.get("apiKey.update.completed")).toEqual({
      with: 0,
      without: 1,
    });
    // ...and one that passes it (the n8n item's builder, `inbound-delivery.ts`).
    expect(
      result.workspaced.get("inbox_item.received.completed")?.with
    ).toBeGreaterThan(0);
    // A member of a constants object (`WAIT_EVENT_TYPES.fired`) at an
    // `insert(events)` (the Wait door, one literal type per insert).
    expect(at("wait.fired")).toContain("insert(events)");
    // The durable door (`oweEvent`): a literal pair (`advance-stage.ts`) and
    // a pair of constants (`complete-session.ts`), each owing with a space.
    expect(at("focus_session.stage_changed.completed")).toContain("oweEvent");
    expect(at("focus_session.closed.completed")).toContain("oweEvent");
    expect(
      result.workspaced.get("focus_session.stage_changed.completed")?.with
    ).toBeGreaterThan(0);
    // A governance phase is found, and then not required.
    expect(result.types.has("entity.update.requested")).toBe(true);
    expect(required.some(([t]) => t === "entity.update.requested")).toBe(false);
  });

  it.each(required.map(([t, doors]) => [t, [...doors].sort().join(", ")]))(
    "%s (written by %s) is catalogued",
    (type) => {
      expect(
        CATALOG_BY_TYPE.has(type),
        `"${type}" is written by an emit or log door but has no entry in OperationalEventTypes. Add one to packages/events/src/event-types.ts (it reaches emitSideEffects) or logged-event-types.ts (logged only), with its subject, payload schema (@synap-core/types/fact-catalog), source, class, reach and waitable.`
      ).toBe(true);
    }
  );

  it.each(
    required
      .filter(([, doors]) => [...doors].some((d) => FAN_OUT_DOORS.has(d)))
      .map(([t]) => [t])
  )("%s reaches the fan-out, and the catalog says so", (type) => {
    expect(
      CATALOG_BY_TYPE.get(type)?.reach,
      `"${type}" is passed to emitSideEffects / recordDomainMutation, so reactions and automations receive it: its entry must say reach: "fan-out".`
    ).toBe("fan-out");
  });

  // MATCHER REACH. `automation-trigger-match` takes a workspace-scoped event, a
  // pod-wide external message and a pod-wide role attach, nothing else: a
  // fan-out type every door emits with no workspace never fires a trigger, so
  // its entry says `reachesMatcher: false` and no picker offers it. A type with
  // ONE workspace-passing site reaches the matcher from that site (kept).
  const neverMatched = [...result.workspaced.entries()]
    .filter(
      ([t, n]) =>
        n.with === 0 &&
        n.without > 0 &&
        !MATCHER_WITHOUT_WORKSPACE(t) &&
        !result.unresolvedActionSubjects.has(t.split(".")[0]!) &&
        CATALOG_BY_TYPE.has(t)
    )
    .map(([t]) => t)
    .sort();

  it.each(neverMatched.map((t) => [t]))(
    "%s is emitted with no workspace anywhere, so it never reaches the matcher",
    (type) => {
      expect(
        (CATALOG_BY_TYPE.get(type) as { reachesMatcher?: false })
          .reachesMatcher,
        `"${type}" is emitted at the fan-out by doors that all omit workspaceId, so automation-trigger-match drops it. Add reachesMatcher: false to its entry (no picker offers it), or pass a workspaceId at its door.`
      ).toBe(false);
    }
  );

  it.each(
    Object.values(CATALOG)
      .filter((e) => (e as { reachesMatcher?: false }).reachesMatcher === false)
      .map((e) => [e.type])
  )("%s says reachesMatcher: false, and no door passes a workspace", (type) => {
    expect(
      neverMatched,
      `"${type}" has a door that passes a workspaceId`
    ).toContain(type);
  });

  it("`workspace.create` passes the new space as its workspace at EVERY door, so a trigger fires for every space", () => {
    // The router (`routers/workspaces.ts`) used to omit it: the trigger fired
    // for template-made spaces only. Kept in the picker; this keeps it honest.
    const sites = result.workspaced.get("workspace.create.completed");
    expect(sites?.without).toBe(0);
    // The router and the template door.
    expect(sites?.with).toBeGreaterThanOrEqual(2);
  });

  it("never flags a type whose subject has a fan-out site with an unresolved action (entity_facet)", () => {
    // `emitFacetSideEffects` passes `action: opts.action` with a workspace: it
    // may emit `detach`, so `entity_facet.detach` reaches the matcher.
    expect(result.unresolvedActionSubjects.has("entity_facet")).toBe(true);
    expect(neverMatched).not.toContain("entity_facet.detach.completed");
    expect(
      (
        CATALOG_BY_TYPE.get("entity_facet.detach.completed") as {
          reachesMatcher?: false;
        }
      ).reachesMatcher
    ).toBeUndefined();
  });

  it("counts the BaseRepository echo as known debt (retired in wave W-c)", () => {
    // Its type is `${config.subjectType}.${action}.completed` (plural
    // subjects), so the scan cannot resolve it and nothing catalogues it.
    // When W-c retires the echo this case goes red: delete it and lower the
    // `event.append` ceiling by one.
    expect(
      (result.unresolved.get("event.append") ?? []).some((w) =>
        w.startsWith("packages/database/src/repositories/base-repository.ts:")
      ),
      "The BaseRepository echo is gone: delete this case and lower UNRESOLVED_CEILING['event.append'] by one."
    ).toBe(true);
  });

  it("exempts the durable door's own file by name, and only its own sites", () => {
    // `OWED_EVENT_DOOR`: the dispatcher's append (the owed row's type) and
    // `oweEvent`'s inner `oweEvents` call. When the door moves or stops
    // relaying, this goes red: update OWED_EVENT_DOOR or delete the exemption.
    const internal = result.doorInternal.map((d) => d.split("@")[0]);
    expect(internal).toContain("event.append");
    expect(internal).toContain("oweEvents");
    for (const d of result.doorInternal)
      expect(d.split("@")[1]!.startsWith(`${OWED_EVENT_DOOR}:`)).toBe(true);
    // ...and no owe site outside it is unresolved.
    expect(result.unresolved.get("oweEvent") ?? []).toEqual([]);
  });

  it("unresolved call sites do not grow (ceiling per door)", () => {
    for (const [door, list] of result.unresolved) {
      const ceiling = UNRESOLVED_CEILING[door] ?? 0;
      expect(
        list.length,
        `${door}: ${list.length} call sites pass a type this scan cannot resolve (ceiling ${ceiling}). Use a literal or an UPPER_CASE constant at a new site, or catalogue its types and raise the ceiling with the reason. Sites:\n${list.join("\n")}`
      ).toBeLessThanOrEqual(ceiling);
    }
  });
});

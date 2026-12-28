/**
 * TRIPWIRE `emitted-types-catalogued` — every event type a door writes is in
 * the fact catalog (`OperationalEventTypes`), so the gap stays zero.
 *
 * (Lives in `packages/api`, not `packages/events`: a tripwire of `events` costs
 * every PR selection a measured package's per-file seconds, and the small-selection
 * budget in `scripts/ci-changes.tripwire.test.ts` has 1 s of margin.)
 *
 * WHY. The durable-events plan (lane E3, decision 04c6d6df) makes the outbox
 * door REFUSE an uncatalogued type (step P2b). A type added tomorrow without an entry would be refused
 * at runtime on the day the door starts refusing; this test makes it fail the
 * build instead.
 *
 * WHAT IT SCANS (derived: every `.ts` under `apps/` and `packages/`, tests and
 * fixtures excluded, comments stripped), each door's own argument:
 *   - `fanOutSideEffects` (the delivery of a stored row):
 *     `${subjectType}.${action}.completed`;
 *   - `auditLog`, `createUnifiedEvent`: `${subjectType}.${action}.${phase}`;
 *   - `recordLogOnly(on, { type })` (events `log-only.ts`), the door of a record
 *     nobody reacts to: a type the catalog does not bind to `reach: "log"` is
 *     refused here, by the compiler and at run time;
 *   - `createSynapEvent`, `<event…>.append({ type })`,
 *     `.insert(events).values({ type })`: their `type`;
 *   - the DURABLE door, `oweEvent(tx, fact)` / `oweEvents(tx, [fact, …])`
 *     (events `owed-events.ts`): each fact's
 *     `${subjectType}.${action}.completed`, or its explicit `type` (a
 *     catalogued type that predates the naming grammar: `message.sent`). An
 *     owed fact is delivered through the fan-out after commit, so it is a
 *     fan-out door (`oweEvent` below); one owed `delivery: "log"` reaches no
 *     reactor, so it is a log door (`oweEvent(log)`). The message writers'
 *     `oweMessageEvent` (@synap/database) is not a door of its own: its type
 *     is the union `MessageFactType`, owed at ONE site (`MESSAGE_FACT_DOOR`,
 *     events `owed-events.ts`), read here like any owe site.
 * A value is resolved when it is a string literal, a ternary of literals, an
 * `UPPER_CASE` constant declared anywhere scanned (`const X = "…"`, or a
 * template of such constants: `focus_session.closed.completed` is built that
 * way), or `OperationalEventTypes.KEY.type`. A template whose only hole is its
 * first word (`${channel}.send.completed`) is that catalogued FAMILY
 * (`*.send.completed`).
 *
 * WHAT IS REQUIRED. Every resolved type is catalogued, except the governance
 * phases of the naming grammar (`EVENT_PHASES` minus `completed`: requested,
 * validated, denied): those rows are the proposal spine, not facts. A type
 * found at a fan-out door must also be catalogued `reach: "fan-out"`.
 *
 * MATCHER REACH. A fan-out type whose every door emits it with no
 * `workspaceId` never reaches the automation matcher
 * (`automation-trigger-match-reactor.ts`: a workspace-scoped event, a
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
 *   - the sites named in `EXEMPT_SITES`, by file AND enclosing function,
 *     whose variable type is resolved at another door: the durable event
 *     dispatcher (`emitOwedEvent`) appends the type of the row a door OWED,
 *     and every owe site is read at the `oweEvent` door. A second variable
 *     site in the same function still counts; a case below sees each one;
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
 * flip a fan-out entry to `reach: "log"` and the reach case goes red; owe a
 * fact of an uncatalogued verb (`advance-stage.ts`'s `action`) and its
 * catalogued case goes red; give an owe site a variable `action` and the
 * ceiling case goes red (`oweEvent: 0`).
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { EVENT_PHASES, validateEventPattern } from "@synap-core/types/events";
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

/** The doors that hand an event to the reactors (rules, automations, webhooks). */
const FAN_OUT_DOORS = new Set([
  // A payload BUILDER fanned out by `fanOutSideEffects(build(…))` (an outbox
  // fans out from a stored row: `events/inbound-delivery.ts`).
  "fanOutSideEffects",
  // The durable door (`oweEvent` / `oweEvents`): its row is delivered by
  // `fanOutSideEffects` after commit (events `owed-events.ts`).
  "oweEvent",
]);

/**
 * The types the automation matcher takes WITHOUT a workspace
 * (`automation-trigger-match-reactor.ts`: a workspace-scoped event,
 * a pod-wide `external_message`, a pod-wide role attach). Every other fan-out
 * type reaches the matcher only when a door emits it with a `workspaceId`.
 */
const MATCHER_WITHOUT_WORKSPACE = (type: string) =>
  type.startsWith("external_message.") ||
  type === "entity_facet.attach.completed";

/** May a trigger name this type (a family: one of its members)? */
function nameableAsTrigger(type: string): boolean {
  try {
    validateEventPattern(type.replace(/^\*/, "linkedin"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Call sites whose type the scan cannot resolve, per door, at the time this
 * test was written. May only go DOWN: lower it when a site takes a constant.
 */
const UNRESOLVED_CEILING: Record<string, number> = {
  // `fanOutSideEffects(payload, skip)` in lifecycle-transition.ts: a variable
  // payload. A call with a payload BUILDER
  // (`inbound-delivery.ts`) is read by the builder pass, not counted here.
  fanOutSideEffects: 1,
  auditLog: 14,
  createUnifiedEvent: 3,
  createSynapEvent: 4,
  "event.append": 15,
  "insert(events)": 3,
  // `logRequested` (a proposal's `.requested` line, typed so) and a hub
  // insight's line (a request, or refused by the door): both write a type
  // their caller names. No third.
  recordLogOnly: 2,
  // Every owe site names its subject and verb (a literal or a constant): the
  // door's own delegation (`oweEvent` → `oweEvents`) is in `EXEMPT_SITES`.
  oweEvent: 0,
};

/**
 * Sites whose type is a variable here because it is resolved at ANOTHER door,
 * named by file and enclosing function (never by file alone). Each must be
 * seen exactly once (a case below): when one takes a constant, delete it.
 */
const EXEMPT_SITES: ReadonlyArray<{
  door: string;
  file: string;
  fn: string;
}> = [
  // The durable event dispatcher appends the type of the row a door OWED;
  // each owe site is read at the `oweEvent` door (durable-events plan E2).
  {
    door: "event.append",
    file: "packages/events/src/owed-events.ts",
    fn: "emitOwedEvent",
  },
  // The one-fact door hands its own argument to `oweEvents`.
  {
    door: "oweEvent",
    file: "packages/events/src/owed-events.ts",
    fn: "oweEvent",
  },
  // The observation door's one owe site (plan c9b5b7ac D5a): its type is one
  // fact of a catalogued observation FAMILY (`dev.*`, `ci.*`), an open set
  // the door validated (`ObservationTypeSchema`); the owe door takes it only
  // under a family entry (`isObservationFactType`, the P2b floor).
  {
    door: "oweEvent",
    file: "packages/api/src/services/observations/record-observation.ts",
    fn: "oweObservation",
  },
];
type ExemptSite = (typeof EXEMPT_SITES)[number];
const exemptKey = (e: ExemptSite) => `${e.door} ${e.file}#${e.fn}`;

/** Rows of the proposal spine, not facts (`EVENT_PHASES` minus `completed`). */
const GOVERNANCE_PHASES = new Set<string>(
  EVENT_PHASES.filter((p) => p !== "completed")
);

const CATALOG = OperationalEventTypes as Record<
  string,
  { type: string; reach: string; class?: string }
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

/**
 * `[start, end)` of `function <name>(…) {…}`'s body in `src`, or null. (A
 * return type holding `{` would end the signature early: none of the named
 * functions has one.)
 */
function functionBody(src: string, name: string): [number, number] | null {
  const m = new RegExp(`\\bfunction\\s+${name}\\s*\\(`).exec(src);
  if (!m) return null;
  const params = matchingClose(src, m.index + m[0].length - 1);
  const open = src.indexOf("{", params);
  if (open < 0) return null;
  return [open, matchingClose(src, open)];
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

/**
 * The keys of a fact, with those of a shared head spread into it
 * (`{ ...base, subjectType: … }`): the nearest `const base = { … }` written
 * above the site. The fact's own keys win. A spread of anything else (a
 * parameter, a call) adds no key.
 */
function factKeys(fact: string, above: string): Map<string, string> {
  const keys = objectKeys(fact, 0);
  for (const part of topLevelParts(fact, 0, matchingClose(fact, 0))) {
    const name = /^\.\.\.([A-Za-z_$][\w$]*)$/.exec(part)?.[1];
    if (!name) continue;
    const head = [
      ...above.matchAll(
        new RegExp(
          `\\bconst\\s+${name.replace(/\$/g, "\\$&")}\\s*=\\s*(?=\\{)`,
          "g"
        )
      ),
    ].pop();
    if (!head) continue;
    for (const [k, v] of objectKeys(above, head.index! + head[0].length))
      if (!keys.has(k)) keys.set(k, v);
  }
  return keys;
}

/**
 * A mapped fact in an owed array (`...ids.map((id): OwedFact => ({ … }))`):
 * the object literal its callback returns is the site, one per fact shape.
 * Any other part is returned as it is.
 */
function mappedFact(part: string): string {
  if (!part.startsWith("...")) return part;
  const m = /=>\s*\(\s*\{/.exec(part);
  if (!m) return part;
  const open = m.index + m[0].length - 1;
  return part.slice(open, matchingClose(part, open));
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
    const family = /^`\$\{[\w.]+\}(\.[a-z_.]+)`$/.exec(v);
    if (family) return [`*${family[1]}`];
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
  /** `exemptKey` → the unresolved sites it exempted. */
  exempted: Map<string, string[]>;
  /** type → each owe site's `delivery` literal, with where it is. */
  owed: Map<string, Array<{ delivery: string; where: string }>>;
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
   * (`action: opts.action`): such a site may emit
   * any verb of its subject, with or without a workspace, so no verb of that
   * subject is ever judged "emitted with no workspace anywhere".
   */
  const unresolvedActionSubjects = new Set<string>();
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

  const exempted = new Map<string, string[]>();
  const owed = new Map<string, Array<{ delivery: string; where: string }>>();

  const found = (
    door: string,
    values: string[] | null,
    where: string,
    exemption: ExemptSite | null = null
  ) => {
    sites.set(door, (sites.get(door) ?? 0) + 1);
    if ((!values || values.length === 0) && exemption) {
      const key = exemptKey(exemption);
      exempted.set(key, [...(exempted.get(key) ?? []), where]);
      return;
    }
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
    /** The `EXEMPT_SITES` entry naming the site at `i` of this door, if any. */
    const exemptionAt = (door: string, i: number): ExemptSite | null => {
      for (const e of EXEMPT_SITES) {
        if (e.door !== door || e.file !== rel) continue;
        const body = functionBody(src, e.fn);
        if (body && i >= body[0] && i < body[1]) return e;
      }
      return null;
    };

    const builderNames = [
      ...src.matchAll(
        /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*SideEffectPayload\b/g
      ),
    ].map((b) => b[1]!);

    for (const door of [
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
    // whose result this file fans out (`fanOutSideEffects(f(…))`). A builder nothing fans out is not a producer.
    for (const b of src.matchAll(
      /\bfunction\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*SideEffectPayload\s*\{\s*return\s*(?=\{)/g
    )) {
      const fannedOut = new RegExp(
        `\\bfanOutSideEffects\\s*\\(\\s*${b[1]}\\s*\\(`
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

    for (const door of ["createSynapEvent"]) {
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

    // `eventRepository.append({ type })`, `eventRepo.append(…)`, `this.eventRepo…`
    for (const m of src.matchAll(/\b[eE]vent\w*\.append\(/g)) {
      const obj = firstObject(m.index! + m[0].length - 1);
      found(
        "event.append",
        obj === null ? null : resolve(objectKeys(src, obj).get("type")),
        at(m.index!),
        exemptionAt("event.append", m.index!)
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

    for (const m of src.matchAll(/\brecordLogOnly\(/g)) {
      if (isDefinition(m.index!)) continue;
      const open = m.index! + "recordLogOnly".length;
      const record = topLevelParts(src, open, matchingClose(src, open))[1];
      const keys = record?.startsWith("{") ? objectKeys(record, 0) : null;
      found(
        "recordLogOnly",
        keys ? resolve(keys.get("type")) : null,
        at(m.index!)
      );
    }

    // The DURABLE door: `oweEvent(tx, { subjectType, action, … })` and
    // `oweEvents(tx, [{ … }, …])` (a mapped `...ids.map((id) => ({ … }))`
    // reads as its literal), one site per fact. A fact that is not an object
    // literal (a variable, a mapped array) is unresolved. A fact naming its `type` outright (a catalogued type that
    // predates the naming grammar, `MESSAGE_FACT_DOOR`) is that type.
    for (const m of src.matchAll(/\boweEvents?\(/g)) {
      if (isDefinition(m.index!)) continue;
      const open = m.index! + m[0].length - 1;
      const arg = topLevelParts(src, open, matchingClose(src, open))[1];
      const facts =
        arg === undefined
          ? [undefined]
          : arg.startsWith("[")
            ? topLevelParts(arg, 0, matchingClose(arg, 0)).map(mappedFact)
            : [arg];
      for (const fact of facts) {
        const keys = fact?.startsWith("{")
          ? factKeys(fact, src.slice(0, m.index!))
          : null;
        const subjects = keys ? resolve(keys.get("subjectType")) : null;
        const actions = keys ? resolve(keys.get("action")) : null;
        const explicit =
          keys && keys.has("type") ? resolve(keys.get("type")) : null;
        if (keys?.has("type") && !explicit) {
          // A `type` the scan cannot read: unresolved, never its grammar's.
          found("oweEvent", null, at(m.index!));
          continue;
        }
        if (!explicit && subjects && !actions)
          for (const sub of subjects) unresolvedActionSubjects.add(sub);
        const values =
          explicit ??
          (subjects && actions
            ? subjects.flatMap((s) => actions.map((a) => `${s}.${a}.completed`))
            : null);
        // Its delivery: a LOGGED fact (`delivery: "log"`) reaches no reactor,
        // so its site is a log door, not a fan-out one.
        const delivery =
          /^["']([a-z]+)["'](?:\s+as\s+const)?$/.exec(
            keys?.get("delivery")?.trim() ?? ""
          )?.[1] ?? "?";
        const door = delivery === "log" ? "oweEvent(log)" : "oweEvent";
        found(door, values, at(m.index!), exemptionAt("oweEvent", m.index!));
        for (const t of values ?? []) {
          if (!owed.has(t)) owed.set(t, []);
          owed.get(t)!.push({ delivery, where: at(m.index!) });
        }
        if (door === "oweEvent") noteWorkspace(values, keys);
      }
    }
  });

  return {
    sites,
    unresolved,
    types,
    workspaced,
    unresolvedActionSubjects,
    exempted,
    owed,
  };
}

const result = scan();
const required = [...result.types.entries()]
  .filter(([t]) => !GOVERNANCE_PHASES.has(t.split(".").pop()!))
  .sort(([a], [b]) => a.localeCompare(b));

describe("emitted-types-catalogued: every type a door writes is in the fact catalog", () => {
  it("scanned the doors (non-vacuous)", () => {
    // Floors well under today's counts (auditLog 200, oweEvent 125): a moved
    // door or a broken walk fails here.
    expect(result.sites.get("auditLog") ?? 0).toBeGreaterThan(120);
    expect(result.sites.get("oweEvent") ?? 0).toBeGreaterThanOrEqual(90);
    expect(required.length).toBeGreaterThan(100);
  });

  it("can still see one sample of each resolution path", () => {
    const at = (t: string) => [...(result.types.get(t) ?? [])].sort();
    // A literal pair at the durable door.
    expect(at("entity.create.completed")).toContain("oweEvent");
    // A pair of constants (`lifecycle-events.ts`), at the durable door: the
    // session facts are owed since the emit waves (no log door spells one).
    expect(at("focus_session.triage_accepted.completed")).toContain("oweEvent");
    // A pair of constants (`close-event.ts`), at the durable door: since the
    // switch to FULL delivery the close is owed, never logged beside it.
    expect(at("focus_session.closed.completed")).toContain("oweEvent");
    expect(at("focus_session.closed.completed")).not.toContain("recordLogOnly");
    // A literal and a constant at the log-only door.
    for (const t of ["accessLogs.create", "file.sent"])
      expect(at(t)).toEqual(["recordLogOnly"]);
    // A family (a template with the provider first), owed in full.
    for (const t of ["*.send.completed", "*.action.completed"])
      expect(result.owed.get(t)?.map((o) => o.delivery)).toEqual(["full"]);
    // A projection signal is owed `signal` (`connection-sync.ts`, W-b): the
    // delivery check below reads it.
    expect(
      result.owed
        .get("connection_sync.progress.completed")
        ?.map((o) => o.delivery)
    ).toEqual(["signal"]);
    // An explicit `type` at the durable door, owed "log" (`MESSAGE_FACT_DOOR`,
    // the message writers' door, W-b): a ternary of literals.
    for (const t of ["message.received", "message.sent"]) {
      expect(at(t)).toContain("oweEvent(log)");
      expect(result.owed.get(t)?.map((o) => o.delivery)).toEqual(["log"]);
    }
    // A ternary of literals (`messaging-account-service.ts`), owed since W-b.
    expect(at("messaging_account.reconnection_required.completed")).toContain(
      "oweEvent"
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
    // ...and one that passes it (the stored delivery's builder, `inbound-delivery.ts`).
    expect(
      result.workspaced.get("external_webhook.received.completed")?.with
    ).toBeGreaterThan(0);
    // A member of a constants object (`WAIT_EVENT_TYPES.fired`) at the
    // durable door (`WAIT_FACT_DOOR`).
    expect(at("wait.fired")).toContain("oweEvent(log)");
    // A literal pair at the durable door (`advance-stage.ts`)...
    expect(at("focus_session.stage_changed.completed")).toContain("oweEvent");
    // ...and constants (`complete-session.ts`, `answer-slot.ts`).
    expect(at("focus_session.closed.completed")).toContain("oweEvent");
    expect(at("focus_session.slot_answered.completed")).toContain("oweEvent");
    // ...and on a transaction held in an object (`w.tx`, `tracks-service.ts`).
    expect(at("track.stage_changed.completed")).toContain("oweEvent");
    // A head shared by several facts (`...base`): its delivery and its space are
    // read (`entity-merge.ts`, `revert-creations.ts`).
    expect(
      result.owed.get("entity.delete.completed")?.map((o) => o.delivery)
    ).not.toContain("?");
    expect(
      result.workspaced.get("playbook.update.completed")?.with
    ).toBeGreaterThan(0);
    // A conditional of constants at the durable door (`session-conversion.ts`).
    expect(at("focus_session.spawned_project.completed")).toContain("oweEvent");
    expect(at("focus_session.promoted_playbook.completed")).toContain(
      "oweEvent"
    );
    // ...each owed with its space (the matcher's reach is counted there too).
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
        `"${type}" is written by an emit or log door but has no entry in OperationalEventTypes. Add one to packages/events/src/event-types.ts (it reaches the fan-out) or logged-event-types.ts (logged only), with its subject, payload schema (@synap-core/types/fact-catalog), source, class, reach and waitable.`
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
      `"${type}" is fanned out, so reactions and automations receive it: its entry must say reach: "fan-out".`
    ).toBe("fan-out");
  });

  // The log-only door is for records nobody reacts to: a heard type written
  // there would reach no rule and no webhook.
  it.each(
    required.filter(([, doors]) => doors.has("recordLogOnly")).map(([t]) => [t])
  )("%s is written log-only, and the catalog says so", (type) => {
    expect(
      CATALOG_BY_TYPE.get(type)?.reach,
      `"${type}" is written by recordLogOnly but somebody hears it: owe it (oweEvent) in its write's transaction.`
    ).toBe("log");
  });

  // THE CATALOG DECIDES THE DELIVERY (W-b, lead decision 15 Dec 2026): a
  // `reach: "log"` type is owed `log` (its ONE events row, no reactor), a
  // projection signal `signal` (merged per minute, no events row), a fan-out
  // fact `full` or `shadow`. A log type owed "full" would start firing
  // automations and webhooks; a fact owed "log" would silently stop them.
  // The door refuses the same pairs at run time (`deliveryMismatch`).
  const catalogDelivery = (type: string): string[] => {
    const e = CATALOG_BY_TYPE.get(type);
    if (e?.class === "projection-signal") return ["signal"];
    if (e?.reach === "log") return ["log"];
    return ["full", "shadow"];
  };
  it.each(
    [...result.owed.entries()]
      .filter(([t]) => CATALOG_BY_TYPE.has(t))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([t, sites]) => [t, sites])
  )("%s is owed with the delivery its catalog entry binds", (type, sites) => {
    const wrong = (sites as Array<{ delivery: string; where: string }>).filter(
      (site) => !catalogDelivery(type as string).includes(site.delivery)
    );
    expect(
      wrong,
      `"${type}" must be owed with delivery ${catalogDelivery(type as string).join(" or ")} (its catalog entry's reach and class). Sites: ${wrong.map((w) => `${w.where} (${w.delivery})`).join(", ")}`
    ).toEqual([]);
  });

  // P2b (the owe door REFUSES an uncatalogued type, events
  // `owed-events.ts` `uncataloguedFactRefusal`): the proof that no site in
  // the source is refused at run time. Every fact given to `oweEvent` or
  // `oweEvents` names a catalogued type, and no owe site passes one this scan cannot read (bar the door's own delegations,
  // `EXEMPT_SITES`): a variable type would reach the refusal unproven.
  it("P2b: every type owed at the durable door is catalogued, and every owe site is read", () => {
    // Non-vacuous: today's owe sites name well over 15 types (sessions,
    // links, goals, messages, sync progress); a broken owe pass finds none.
    expect(result.owed.size).toBeGreaterThan(15);
    expect(result.owed.has("link.release.completed")).toBe(true);
    expect(result.owed.has("message.sent")).toBe(true);
    const uncatalogued = [...result.owed.entries()]
      .filter(([t]) => !CATALOG_BY_TYPE.has(t))
      .map(([t, sites]) => `${t} (${sites.map((s) => s.where).join(", ")})`);
    expect(
      uncatalogued,
      "the owe door refuses these at run time: catalogue each in packages/events/src/event-types.ts (or logged-event-types.ts) before owing it"
    ).toEqual([]);
    const unread = [
      ...(result.unresolved.get("oweEvent") ?? []),
      ...(result.unresolved.get("oweEvent(log)") ?? []),
    ];
    expect(
      unread,
      "an owe site whose type this scan cannot read is a type the door may refuse unproven: name its subjectType and action (or type) as literals or UPPER_CASE constants"
    ).toEqual([]);
  });

  // MATCHER REACH. `automation-trigger-match` takes a workspace-scoped event, a
  // pod-wide external message and a pod-wide role attach, nothing else: a
  // fan-out type every door emits with no workspace never fires a trigger, so
  // its entry says `reachesMatcher: false` and no picker offers it. A type with
  // ONE workspace-passing site reaches the matcher from that site (kept).
  // An act outside the pod (`*.send.completed`) never fires one either, with a
  // space or not: the authoring gate refuses every provider's name.
  const neverMatched = [...result.workspaced.entries()]
    .filter(
      ([t, n]) =>
        CATALOG_BY_TYPE.has(t) &&
        (!nameableAsTrigger(t) ||
          (n.with === 0 &&
            n.without > 0 &&
            !MATCHER_WITHOUT_WORKSPACE(t) &&
            !result.unresolvedActionSubjects.has(t.split(".")[0]!)))
    )
    .map(([t]) => t)
    .sort();

  it.each(neverMatched.map((t) => [t]))(
    "%s is emitted with no workspace anywhere, or no trigger may name it, so it fires none",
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
  )(
    "%s says reachesMatcher: false, and no trigger on it could fire",
    (type) => {
      expect(
        neverMatched,
        `"${type}" has a door that passes a workspaceId`
      ).toContain(type);
    }
  );

  it("`workspace.create` passes the new space as its workspace at EVERY door, so a trigger fires for every space", () => {
    // The router (`routers/workspaces.ts`) used to omit it: the trigger fired
    // for template-made spaces only. Kept in the picker; this keeps it honest.
    const sites = result.workspaced.get("workspace.create.completed");
    expect(sites?.without).toBe(0);
    // The router and the template door.
    expect(sites?.with).toBeGreaterThanOrEqual(2);
  });

  it("a role taken off names its space, so a rule on it can fire (entity_facet)", () => {
    // `oweFacetFacts` spells its verbs and passes the space.
    expect(
      result.workspaced.get("entity_facet.detach.completed")?.with
    ).toBeGreaterThan(0);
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

  it.each(EXEMPT_SITES.map((e) => [exemptKey(e)]))(
    "exempts %s, its one named site and nothing else",
    (key) => {
      // None: its type took a constant, or the function moved; delete the
      // entry. Two: the second is a variable type this entry must not hide.
      expect(
        result.exempted.get(key) ?? [],
        `${key}: an EXEMPT_SITES entry names exactly one unresolved site. None: delete the entry. More: give the new site a literal or a constant.`
      ).toHaveLength(1);
    }
  );

  it("unresolved call sites do not grow (ceiling per door)", () => {
    // Soft: every door over its ceiling is reported, not only the first.
    for (const [door, list] of result.unresolved) {
      const ceiling = UNRESOLVED_CEILING[door] ?? 0;
      expect
        .soft(
          list.length,
          `${door}: ${list.length} call sites pass a type this scan cannot resolve (ceiling ${ceiling}). Use a literal or an UPPER_CASE constant at a new site, or catalogue its types and raise the ceiling with the reason. Sites:\n${list.join("\n")}`
        )
        .toBeLessThanOrEqual(ceiling);
    }
  });
});

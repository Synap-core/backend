/**
 * TRIPWIRE: a built-in rule only listens to facts that are really recorded.
 *
 * A rule on a type no door records is authorable, listed to the person as on,
 * and never fires. Nothing errors. For each fact trigger of each built-in:
 *   - the type is in the fact catalog, a `fact` (not a projection signal) that
 *     reaches the `fan-out` (not log-only);
 *   - some door OWES it (the reactions job is queued on the owed fact's id);
 *   - every `where` key is declared in its payload schema, with those values,
 *     and written by a door that owes it.
 *
 * Neighbours, not repeated here: `emitted-types-catalogued` checks the other
 * direction (every emitted type is catalogued, with a matching reach) and
 * `entity-emits-carry-declared-filter-keys` the automation filters.
 *
 * An outside fact (`dev.*`, `ci.*`) is a FAMILY: its one owe site names each
 * type outright (`oweObservation`, an open set the door validates), and only a
 * reactor that opts in (`observations: true`) receives it. Both are checked.
 *
 * WHAT IT CANNOT SEE:
 *   - an owe site is found by text: a file that owes something and holds
 *     `action: <verb>` near `subjectType: <subject>` (literals or UPPER_CASE
 *     constants), or a `<subject>.${x}.completed` template with the verb. A
 *     site built from variables is missed, and reads as "nothing records it";
 *   - a `where` key is matched as `key:` near the owe, not as part of its
 *     `data`; the values a door writes are not checked;
 *   - MOVE triggers: their subject type and filters are typed, and whether a
 *     door owes the transition is not checked here;
 *   - declared rules (a relation's roll-up): they are data, not source.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { OperationalEventTypes } from "@synap/events/event-types";
import {
  factPayloadJsonSchema,
  TrackUpdatedPayload,
  type FactPayloadSchema,
} from "@synap-core/types/fact-catalog";
import { BUILT_IN_REACTIONS, isFactWhen } from "@synap/jobs/utils/reactions.js";

const BACKEND_ROOT = join(import.meta.dirname, "../../../..");
const SKIP = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__fixtures__",
  "__tripwires__",
  "tests",
  "test-e2e",
]);

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.ts$/.test(name) && !/\.(d|test|spec)\.ts$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** path -> stripped source; the catalog and the rules themselves excluded. */
type Sources = ReadonlyMap<string, string>;
const SOURCES: Sources = new Map(
  ["apps", "packages"]
    .flatMap((r) => walk(join(BACKEND_ROOT, r)))
    .map((f) => [relative(BACKEND_ROOT, f), f] as const)
    .filter(([p]) => !/event-types\.ts$|utils\/reactions\/built-ins\//.test(p))
    .map(([p, f]) => [p, stripComments(readFileSync(f, "utf8"), "ts")])
);

/** Every `const UPPER = "word"`: word -> names. */
const CONSTANTS = (() => {
  const out = new Map<string, string[]>();
  for (const src of SOURCES.values()) {
    for (const m of src.matchAll(
      /\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*"([a-z_]+)"/g
    )) {
      out.set(m[2]!, [...(out.get(m[2]!) ?? []), m[1]!]);
    }
  }
  return out;
})();

/** A value written as its literal or as a constant holding it. */
const written = (word: string, constants: ReadonlyMap<string, string[]>) =>
  [`"${word}"`, ...(constants.get(word) ?? []).map((c) => `${c}\\b`)].join("|");

const OWES =
  /\boweEvents?\s*\(|\boweAndDispatch\s*\(|\beventOutbox\b|\bevent_outbox\b/;

/** The one owe site of the observation families, by the door's own name. */
const OWES_OBSERVATION =
  /\bfunction\s+oweObservation\([^{]*\{\s*type:\s*string\s*\}[^{]*\{\s*return\s+oweEvent\(\s*tx,\s*\{[^{}]*\bdelivery:\s*"full"/;
/** The rules' reactor takes outside facts. */
const RULES_HEAR_OBSERVATIONS =
  /\bid:\s*"reactions"[^{}]*\bobservations:\s*true\b/;

/**
 * `data: name` read through: the literal `const name = { … }` of the file, its
 * shorthand keys (`toStage,`) spelled out.
 */
function dataLiteral(near: string, src: string): string {
  const name = /\bdata:\s*([a-z]\w*)\s*,/.exec(near)?.[1];
  if (!name) return "";
  const literal = new RegExp(`\\bconst\\s+${name}\\s*=\\s*\\{[^{}]*\\}`).exec(
    src
  )?.[0];
  return (literal ?? "").replace(/([{,]\s*)([a-z]\w*)(?=\s*[,}])/g, "$1$2: $2");
}

/** The stretches of the owing files that build a fact of this type. */
function oweSites(
  type: string,
  sources: Sources,
  constants: ReadonlyMap<string, string[]>
): Array<{ file: string; near: string }> {
  const [subject, verb] = type.split(".") as [string, string];
  if (verb === "*") {
    const heard = [...sources.values()].some((s) =>
      RULES_HEAR_OBSERVATIONS.test(s)
    );
    return heard
      ? [...sources]
          .filter(([, src]) => OWES_OBSERVATION.test(src))
          .map(([file, src]) => ({ file, near: src }))
      : [];
  }
  const action = new RegExp(
    `\\baction:\\s*(?:${written(verb, constants)})`,
    "g"
  );
  const about = new RegExp(
    `\\bsubjectType:\\s*(?:${written(subject, constants)})`
  );
  const template = new RegExp(`\`${subject}\\.\\$\\{\\w+\\}\\.completed\``);
  const out: Array<{ file: string; near: string }> = [];
  for (const [file, src] of sources) {
    if (!OWES.test(src)) continue;
    for (const m of src.matchAll(action)) {
      const near = src.slice(Math.max(0, m.index! - 300), m.index! + 900);
      if (!about.test(near.slice(0, 600))) continue;
      out.push({ file, near: near + dataLiteral(near, src) });
    }
    if (template.test(src) && src.includes(`"${verb}"`)) {
      out.push({ file, near: src });
    }
  }
  return out;
}

type Catalog = ReadonlyArray<{
  type: string;
  class: string;
  reach: string;
  payload: FactPayloadSchema;
}>;
const CATALOG = Object.values(OperationalEventTypes) as unknown as Catalog;

interface Trigger {
  type: string;
  where: Readonly<Record<string, readonly string[]>>;
}

/** What the payload schema says of a filter: null when it allows it. */
function undeclared(
  payload: FactPayloadSchema,
  key: string,
  values: readonly string[]
): string | null {
  const properties = (factPayloadJsonSchema(payload).properties ??
    {}) as Record<string, { enum?: unknown[] }>;
  const declared = properties[key];
  if (!declared) return `\`where.${key}\` is not declared in its payload`;
  const never = values.filter(
    (v) => declared.enum && !declared.enum.includes(v)
  );
  return never.length > 0
    ? `\`where.${key}\` is never ${never.join(", ")}`
    : null;
}

/** Why a rule listening to this would never (or only partly) fire. */
function problems(
  t: Trigger,
  catalog: Catalog,
  sources: Sources,
  constants: ReadonlyMap<string, string[]>
): string[] {
  const entry = catalog.find((e) => e.type === t.type);
  if (!entry) return ["not in the fact catalog"];
  if (entry.class !== "fact") return ["a projection signal, not a fact"];
  if (entry.reach !== "fan-out")
    return ["logged only: no reaction receives it"];
  const sites = oweSites(t.type, sources, constants);
  if (sites.length === 0) return ["no door owes it, so nothing records it"];
  const loose = Object.entries(t.where).flatMap(
    ([key, values]) => undeclared(entry.payload, key, values) ?? []
  );
  const missing = Object.keys(t.where)
    .filter(
      (key) => !sites.some((s) => new RegExp(`\\b${key}\\s*:`).test(s.near))
    )
    .map((key) => `\`where.${key}\` is written by no door that owes it`);
  return [...loose, ...missing];
}

const TRIGGERS = BUILT_IN_REACTIONS.flatMap((r) => {
  const w = r.when;
  if (!isFactWhen(w)) return [];
  return w.type.map((type) => ({
    rule: r.id,
    type,
    where: w.where ?? {},
  }));
});

describe("a built-in rule only listens to facts that are really recorded", () => {
  it("finds the rules and the sources (an empty scan is a blind guard)", () => {
    expect(TRIGGERS.length).toBeGreaterThanOrEqual(10);
    expect(SOURCES.size).toBeGreaterThan(1000);
  });

  it("every fact trigger is catalogued, delivered, owed and filterable", () => {
    const bad = TRIGGERS.flatMap((t) =>
      problems(t, CATALOG, SOURCES, CONSTANTS).map(
        (why) => `${t.rule} on ${t.type}: ${why}`
      )
    );
    expect(
      bad,
      'A rule listens to a fact it will not receive. Owe it in the write\'s own transaction (oweEvent(tx, fact), delivery "full"), catalogue it as a fan-out fact, and put every `where` key in its data.'
    ).toEqual([]);
  });

  it("refuses each way of being deaf (synthetic)", () => {
    const payload = TrackUpdatedPayload;
    const catalog: Catalog = [
      { type: "thing.made.completed", class: "fact", reach: "fan-out" },
      { type: "thing.lost.completed", class: "fact", reach: "fan-out" },
      { type: "thing.seen.completed", class: "fact", reach: "log" },
      { type: "thing.tick.completed", class: "signal", reach: "fan-out" },
    ].map((e) => ({ ...e, payload }));
    const constants = new Map([["thing", ["THING"]]]);
    const sources: Sources = new Map([
      [
        "a.ts",
        'oweEvent(tx, { subjectType: THING, action: "made", data: { recounted: "open" } });',
      ],
    ]);
    const of = (type: string, where: Trigger["where"] = {}) =>
      problems({ type, where }, catalog, sources, constants);
    expect(of("thing.gone.completed")).toEqual(["not in the fact catalog"]);
    expect(of("thing.seen.completed")[0]).toContain("logged only");
    expect(of("thing.tick.completed")[0]).toContain("projection signal");
    expect(of("thing.lost.completed")[0]).toContain("no door owes it");
    expect(
      of("thing.made.completed", {
        recounted: ["open", "shut"],
        colour: ["red"],
      })
    ).toEqual([
      "`where.recounted` is never shut",
      "`where.colour` is not declared in its payload",
      "`where.colour` is written by no door that owes it",
    ]);

    // `data` built above the owe is read, shorthand keys included.
    const above: Sources = new Map([
      [
        "a.ts",
        'const d = { id: 1, recounted, }; oweEvent(tx, { subjectType: THING, action: "made", data: d, });',
      ],
    ]);
    const made = (key: string) =>
      problems(
        { type: "thing.made.completed", where: { [key]: ["open"] } },
        catalog,
        above,
        constants
      );
    expect(made("recounted")).toEqual([]);
    expect(made("colour")).toHaveLength(2);

    // A family is recorded by its own door, and only if the rules hear it.
    const family: Catalog = [
      { type: "dev.*", class: "fact", reach: "fan-out", payload },
    ];
    const door =
      'function oweObservation(tx: X, fact: Y & { type: string }): Z { return oweEvent(tx, { ...fact, delivery: "full" }); }';
    const heard = 'const r = { id: "reactions", observations: true, }';
    const outside = (...src: string[]) =>
      problems(
        { type: "dev.*", where: {} },
        family,
        new Map(src.map((text, i) => [`${i}.ts`, text])),
        constants
      );
    expect(outside(door, heard)).toEqual([]);
    expect(outside(door)[0]).toContain("no door owes it");
    expect(outside(heard)[0]).toContain("no door owes it");
  });
});

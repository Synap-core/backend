import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  NEEDED_SYSTEM_CHOICES,
  WRITTEN_SYSTEM_FIELDS_BY_CODE,
  NEEDED_SYSTEM_STATES,
} from "../../../database/src/utils/system-needs.js";
import { KNOWLEDGE_FORMS } from "../../../database/src/utils/knowledge-contract.js";

/**
 * TRIPWIRE — what Synap's own code writes or tests on a built-in type is on
 * the list of what Synap NEEDS (`system-needs.ts`).
 *
 * A start puts a needed state or field back, and the normal doors refuse to
 * remove or re-key one. A service that starts writing a state or a field that
 * is not on the list would be relying on something a person may take away, and
 * the first one who does breaks it.
 *
 * Derived, not hand-listed: the scanned set is every non-test `.ts` source of
 * api, jobs and database (minus the seed files that DECLARE the states), and
 * the checked set is every literal a source puts after one of the lifecycle
 * fields of a built-in type (`decisionStatus: "accepted"`, `=== "proposed"`).
 * The decision answer services are also read for the decision fields they
 * touch (`properties.x`, `props.x`, `properties["x"]`, and the string members
 * of their `*_FIELDS` constant arrays), and the app fields `appType` /
 * `madeBy` for the choices code writes. Comments are stripped first.
 *
 * What this does NOT see, measured: a choice written through a constant
 * (the knowledge forms: pinned by their own test below, by name); a state or choice built from a variable
 * or a template string; a field written through a helper or an object spread
 * (`...relayFields(answer)`) that names it nowhere in these files (the spread's
 * own file is scanned, a spread from another package is not); a constant that
 * is not an array of string literals; a state typed only by a union
 * (`DecisionStatus`) and never written as a literal; and the generic `status`
 * of a task (too common a key to scan: its states stay the person's until a
 * service of its own is listed here). The lists were also read by hand once
 * from the code, which is the part this test cannot re-do.
 */
const SRC = join(__dirname, "../../..");
const ROOTS = ["api/src", "jobs/src", "database/src"];
const SKIP_DIR = new Set([
  "node_modules",
  "dist",
  "__tests__",
  "__tripwires__",
]);
const SKIP_FILE =
  /(\.test\.ts|\.d\.ts|ensure-system-lifecycles\.ts|ensure-system-profiles\.ts|system-needs\.ts)$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (!SKIP_DIR.has(name)) walk(p, out);
    } else if (name.endsWith(".ts") && !SKIP_FILE.test(name)) out.push(p);
  }
  return out;
}
const strip = (t: string) =>
  t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const FIELD_TO_PROFILE = new Map(
  Object.entries(NEEDED_SYSTEM_STATES).map(([profile, n]) => [n.field, profile])
);
// The lifecycle fields of built-in types no service writes yet are scanned too.
for (const [field, profile] of [
  ["issueStatus", "issue"],
  ["snippetStatus", "snippet"],
] as const)
  if (!FIELD_TO_PROFILE.has(field)) FIELD_TO_PROFILE.set(field, profile);

describe("what Synap's code writes on a built-in type is on the needed list", () => {
  const files = ROOTS.flatMap((r) => walk(join(SRC, r)));

  it("scans real sources (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it("every state a service writes or tests on a built-in type is listed", () => {
    const missing: string[] = [];
    let seen = 0;
    for (const f of files) {
      const text = strip(readFileSync(f, "utf8"));
      for (const [field, profile] of FIELD_TO_PROFILE) {
        const re = new RegExp(
          `\\b${field}\\b["']?\\]?\\s*(?::|=|===|!==|==)\\s*["']([a-z_-]+)["']`,
          "g"
        );
        for (const m of text.matchAll(re)) {
          if (m[1] === "string") continue;
          seen++;
          const listed = NEEDED_SYSTEM_STATES[profile]?.keys ?? [];
          if (!listed.includes(m[1]!))
            missing.push(
              `${f.replace(SRC, "")}: ${profile}.${field} = "${m[1]}"`
            );
        }
      }
    }
    expect(seen).toBeGreaterThan(5);
    expect(missing, missing.join("\n")).toEqual([]);
  });

  it("every decision field the decision services touch is listed", () => {
    const dir = join(SRC, "api/src/services/decisions");
    const listed = new Set([
      ...WRITTEN_SYSTEM_FIELDS_BY_CODE.decision!,
      "decisionStatus",
    ]);
    const missing: string[] = [];
    let seen = 0;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
      const text = strip(readFileSync(join(dir, name), "utf8"));
      for (const re of [
        /\bproperties\.(\w+)/g,
        /\bproperties\[\s*["'](\w+)["']\s*\]/g,
        /\bprops\.(\w+)/g,
      ])
        for (const m of text.matchAll(re)) {
          seen++;
          if (!listed.has(m[1]!)) missing.push(`${name}: ${m[1]}`);
        }
    }
    expect(seen).toBeGreaterThan(10);
    expect(missing, missing.join("\n")).toEqual([]);
  });

  it("every app choice a service writes is listed", () => {
    const missing: string[] = [];
    let seen = 0;
    for (const f of files) {
      const text = strip(readFileSync(f, "utf8"));
      for (const field of ["appType", "madeBy"]) {
        const re = new RegExp(
          `\\b${field}\\b["']?\\]?\\s*(?::|=|===|!==|==)\\s*["']([a-z_-]+)["']`,
          "g"
        );
        for (const m of text.matchAll(re)) {
          if (m[1] === "string") continue;
          seen++;
          if (!(NEEDED_SYSTEM_CHOICES[`app.${field}`] ?? []).includes(m[1]!))
            missing.push(`${f.replace(SRC, "")}: app.${field} = "${m[1]}"`);
        }
      }
    }
    expect(seen).toBeGreaterThan(1);
    expect(missing, missing.join("\n")).toEqual([]);
  });

  it("every form the knowledge door writes is listed (a constant, not a literal)", () => {
    // The door normalises a write to one of KNOWLEDGE_FORMS and never writes the
    // literal beside `knowledgeForm`, so the literal scan above cannot see it:
    // that is how an old pod (list still insight/caution) was missed.
    expect(KNOWLEDGE_FORMS.length).toBeGreaterThan(2);
    expect(
      KNOWLEDGE_FORMS.filter(
        (k) =>
          !(NEEDED_SYSTEM_CHOICES["knowledge.knowledgeForm"] ?? []).includes(k)
      )
    ).toEqual([]);
  });

  it("every member of a decision `*_FIELDS` constant is listed", () => {
    const dir = join(SRC, "api/src/services/decisions");
    const listed = new Set([
      ...WRITTEN_SYSTEM_FIELDS_BY_CODE.decision!,
      "decisionStatus",
    ]);
    const missing: string[] = [];
    let seen = 0;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
      const text = strip(readFileSync(join(dir, name), "utf8"));
      for (const arr of text.matchAll(
        /const\s+[A-Z_]*FIELDS[A-Z_]*\s*=\s*\[([^\]]*)\]/g
      ))
        for (const m of arr[1]!.matchAll(/["'](\w+)["']/g)) {
          seen++;
          if (!listed.has(m[1]!)) missing.push(`${name}: ${m[1]}`);
        }
    }
    expect(seen).toBeGreaterThan(2);
    expect(missing, missing.join("\n")).toEqual([]);
  });
});

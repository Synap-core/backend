/**
 * TRIPWIRE — rung 2.5 (the destructive floor) has ONE yield, and the raw
 * "Crazy mode" opt-in it replaced never comes back.
 *
 * Until 17 Dec 2026 rung 2.5 proposed every destructive action unless a
 * caller passed `allowDestructiveAutoApprove: true`, a flag no production
 * caller set (this file guarded that). The archive split (founder, 17 Dec
 * 2026) replaced it with ONE typed yield: the optimistic pod's `@internal`
 * row (`floorsYield.internal`) yields 2.5 for a soft delete or an archive
 * (`isSoftDestroyWrite`: typed reach `destroy-soft`), never for a purge, a
 * merge or a hard delete. The flag was deleted from the engine.
 *
 * Two guards:
 *   1. BEHAVIOURAL, DERIVED: every gate door whose action is destructive
 *      (`isDestructiveAction`, over `GATE_WRITE_DOORS`), under every widening
 *      lever at once (an `auto` rule naming it, ownership, every floor switch
 *      on), applies ONLY when it is a soft delete and the `@internal` yield is
 *      on; with that yield off, none applies.
 *   2. SOURCE: no non-test source file under `packages/<pkg>/src` or
 *      `apps/<app>` mentions the retired flag (comments stripped), so a second
 *      raw bypass cannot be re-added quietly.
 *
 * WHAT IT CANNOT SEE: a bypass under another name (guard 1 still catches its
 * effect on every gate door, not on a direct proposal door), a key built at
 * runtime, or a door outside `GATE_WRITE_DOORS`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripComments } from "../../../scripts/strip-comments.mjs";
import {
  GATE_WRITE_DOORS,
  decideAgentPolicy,
  isDestructiveAction,
  isSoftDestroyWrite,
  type AgentPolicyInput,
} from "./index.js";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const TOKEN = "allowDestructiveAutoApprove";
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  ".turbo",
  "build",
  "coverage",
  "__tests__",
  "__tripwires__",
  "__fixtures__",
]);
const SOURCE = /\.(ts|tsx|mts|mjs|js)$/;
const TEST = /\.(test|spec)\.[a-z]+$|\.d\.ts$/;

function walk(dir: string, acc: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, acc);
    else if (SOURCE.test(entry.name) && !TEST.test(entry.name)) acc.push(p);
  }
  return acc;
}

function sourceFiles(): string[] {
  const roots: string[] = [];
  for (const pkg of readdirSync(join(ROOT, "packages"))) {
    roots.push(join(ROOT, "packages", pkg, "src"));
  }
  for (const app of readdirSync(join(ROOT, "apps"))) {
    roots.push(join(ROOT, "apps", app));
  }
  return roots.flatMap((r) => walk(r));
}

function mentions(): Array<{ file: string; line: string }> {
  const out: Array<{ file: string; line: string }> = [];
  for (const file of sourceFiles()) {
    const raw = readFileSync(file, "utf8");
    if (!raw.includes(TOKEN)) continue;
    const text = stripComments(raw, "ts") as string;
    for (const line of text.split("\n")) {
      if (line.includes(TOKEN)) {
        out.push({ file: relative(ROOT, file), line: line.trim() });
      }
    }
  }
  return out;
}

const DESTRUCTIVE_DOORS = (Object.keys(GATE_WRITE_DOORS) as string[]).filter(
  (door) => isDestructiveAction(door.slice(door.indexOf("/") + 1))
);

/** Every widening lever at once, the `@internal` yield as asked. */
function widest(door: string, internal: boolean): AgentPolicyInput {
  const slash = door.indexOf("/");
  return {
    subjectType: door.slice(0, slash),
    action: door.slice(slash + 1),
    isAgentOwnedWorkspace: true,
    writesRequireProposal: false,
    governanceRuleVerdict: "auto",
    governanceRuleNamesWrite: true,
    floorsYield: {
      agentDefinesKinds: true,
      agentBuildsStructure: true,
      internal,
    },
  };
}

describe("tripwire: rung 2.5 has ONE yield, for a soft delete on an optimistic pod", () => {
  it("non-vacuity: the scan sees soft and hard destructive doors", () => {
    expect(DESTRUCTIVE_DOORS.length).toBeGreaterThan(15);
    const soft = DESTRUCTIVE_DOORS.filter((d) =>
      isSoftDestroyWrite(d.replace("/", "."))
    );
    expect(soft).toContain("entity/delete");
    expect(soft.length).toBeGreaterThanOrEqual(3);
    expect(DESTRUCTIVE_DOORS.length - soft.length).toBeGreaterThan(10);
  });

  it("with the yield on, only a soft delete or archive applies", () => {
    const wrong = DESTRUCTIVE_DOORS.filter((door) => {
      const applied =
        decideAgentPolicy(widest(door, true)).verdict === "execute";
      return applied !== isSoftDestroyWrite(door.replace("/", "."));
    });
    expect(wrong).toEqual([]);
  });

  it("with the yield off, no destructive door applies, whatever else is on", () => {
    const applied = DESTRUCTIVE_DOORS.filter(
      (door) => decideAgentPolicy(widest(door, false)).verdict === "execute"
    );
    expect(applied).toEqual([]);
  });
});

describe("tripwire: the retired Crazy-mode flag never comes back", () => {
  it("self-check: the scan finds the token in a line", () => {
    expect(`{ ${TOKEN}: true }`.includes(TOKEN)).toBe(true);
    expect(sourceFiles().length).toBeGreaterThan(500);
    expect(sourceFiles()).toContain(
      join(ROOT, "packages/governance-policy/src/index.ts")
    );
  });

  it("no production source mentions it", () => {
    expect(mentions().map((m) => `${m.file}: ${m.line}`)).toEqual([]);
  });
});

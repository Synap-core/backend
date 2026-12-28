import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PlaybookParam } from "@synap/playbooks";
import { resolveGoalOverride } from "../focus-sessions/param-slots.js";

/**
 * The goal text a run reads, with or without a caller's OVERRIDE, has ONE rule:
 * `resolveGoalOverride`. Two doors used to copy its nested ternary
 * (`instantiateSession` in playbook-lifecycle.ts, `executeGenerateRun` in
 * generate-run.ts); each is also driven end to end elsewhere
 * (playbook-params.test.ts, playbooks.generate-run.pglite.test.ts). This file
 * pins the rule itself and that no door re-derives it.
 */

const declared = [
  { name: "audience", type: "text", required: true },
  { name: "count", type: "number" },
] as unknown as PlaybookParam[];

const render = (text: string) =>
  text.replace("{audience}", "founders").replace("{count}", "25");

describe("resolveGoalOverride", () => {
  it("no override: the template is rendered", () => {
    expect(
      resolveGoalOverride(
        undefined,
        "List {audience}: {count}",
        declared,
        render,
      ),
    ).toBe("List founders: 25");
    expect(resolveGoalOverride(null, "List {audience}", declared, render)).toBe(
      "List founders",
    );
  });

  it("an override still reading a declared {param} or @{arg:param} is rendered", () => {
    expect(resolveGoalOverride("Pick {audience}", "T", declared, render)).toBe(
      "Pick founders",
    );
    expect(
      resolveGoalOverride("Pick @{arg:audience}", "T", declared, (t) =>
        t.replace("@{arg:audience}", "founders"),
      ),
    ).toBe("Pick founders");
  });

  it("an override naming no declared param, or written {{mustache}}, is kept byte for byte", () => {
    expect(
      resolveGoalOverride("Sweep {notAParam}", "T", declared, render),
    ).toBe("Sweep {notAParam}");
    expect(
      resolveGoalOverride("Sweep {{audience}}", "T", declared, render),
    ).toBe("Sweep {{audience}}");
  });

  it("an EMPTY-string override is an override, not 'no override'", () => {
    expect(resolveGoalOverride("", "List {audience}", declared, render)).toBe(
      "",
    );
  });
});

describe("no door re-derives the override rule", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const sources: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== "node_modules" && name !== "__tests__") walk(full);
      } else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) {
        sources.push(full);
      }
    }
  };
  walk(root);

  it("every service file that reads `goalOverride` calls the helper, and none keeps its own `unfilledPlaceholders([…goalOverride…` ternary", () => {
    // Non-vacuity: the scan sees the real tree and both known doors.
    expect(sources.length).toBeGreaterThan(100);
    const readers = sources.filter((f) =>
      /input\.goalOverride/.test(readFileSync(f, "utf8")),
    );
    expect(readers.map((f) => f.split("/").pop()).sort()).toEqual(
      expect.arrayContaining(["generate-run.ts", "playbook-lifecycle.ts"]),
    );
    for (const f of readers) {
      const text = readFileSync(f, "utf8");
      expect(text, f).toMatch(/resolveGoalOverride\(/);
      expect(text, f).not.toMatch(
        /unfilledPlaceholders\(\s*\[\s*input\.goalOverride/,
      );
    }
  });
});

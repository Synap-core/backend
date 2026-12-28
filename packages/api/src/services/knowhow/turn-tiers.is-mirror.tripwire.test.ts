/**
 * TRIPWIRE: what the reach read says lands in an agent's turn is what the
 * intelligence service actually puts there.
 *
 * `turn-tiers.ts` is the backend's ONE mirror of the IS instruction-skill
 * block (`dynamic-skill-loader.ts`) and of its personality loader (the IS
 * pins a published types package and cannot share code). If the IS changes a
 * tier rule and this mirror does not, Know-how tells a person "Always" about
 * a rule the model never reads.
 *
 * Three parts, like the IS's own `dynamic-skill-loader.budget-mirror` tripwire:
 *  1. BEHAVIOUR of the mirror, on fixtures chosen where a wrong rule and the
 *     right one DISAGREE (a rule over the tier alone vs one with no room left;
 *     a skipped rule that must not evict the older ones after it; a draft rule;
 *     a demoted space skill; a personality naming a skill by its name).
 *  2. The PINNED rule text each mirrored function holds, in THIS repo's mirror
 *     source: catches a drift that starts here.
 *  3. The SAME rule text in the IS source, read by path when the sibling
 *     checkout is present (`../synap-intelligence-service`, or
 *     `SYNAP_IS_DIR`): the only part that catches a drift STARTING IN THE IS.
 *     It SKIPS, never fails, when the IS is absent — which is the case in this
 *     repo's CI and in a devbox backend tree (measured: neither lays the IS
 *     out). Its strong half belongs in the IS (a twin reading this file).
 *
 *  4. ONE RENDERER: the STANDING RULES text (its header and a rule's line) is
 *     written in `turn-tiers.ts` and nowhere else in the backend's sources,
 *     so the standing read served to agents the pod does not run
 *     (`standing-for-agent.ts`, K2) is these bytes, never a second copy.
 *
 * NOT covered: the IS's env budget overrides, the catalog's unlisted overflow
 * and the system-skill loader's own budget (named in `turn-tiers.ts`). Part 4
 * sees a copy of the header or of the rule-line template; it does not see a
 * renderer written with other words (the parity test in
 * `agent-reach.pglite.test.ts` checks the served bytes against the IS's).
 */

import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  TURN_SKILL_BLOCK_TOKENS,
  PERSONALITY_MAX_SKILLS,
  placeTurnSkills,
  type TurnSkillRow,
} from "./turn-tiers.js";
import { TURN_SKILLS_READ } from "./agent-reach.js";
import {
  EVERY_TURN_SKILL_MAX_TOKENS,
  everyTurnSkillFits,
} from "@synap-core/types/space-brief";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const MIRROR_SRC = readFileSync(join(HERE, "turn-tiers.ts"), "utf8");
// src/services/knowhow -> backend root (packages/api/src/services/knowhow)
const BACKEND_ROOT = resolve(HERE, "..", "..", "..", "..", "..");
const IS_DIR =
  process.env.SYNAP_IS_DIR ??
  resolve(BACKEND_ROOT, "..", "synap-intelligence-service");
const IS_LOADER = join(
  IS_DIR,
  "apps/intelligence-hub/src/tools/dynamic-skill-loader.ts"
);
const IS_PERSONALITY = join(
  IS_DIR,
  "apps/intelligence-hub/src/agents/base/stored-personality.ts"
);
const IS_PRESENT = existsSync(IS_LOADER) && existsSync(IS_PERSONALITY);

let seq = 0;
function row(p: Partial<TurnSkillRow> & { name: string }): TurnSkillRow {
  seq += 1;
  return {
    id: p.id ?? `row-${seq}`,
    kind: "instruction",
    createdAt: `2026-12-${String(10 - (seq % 9)).padStart(2, "0")}T00:00:00.000Z`,
    ...p,
  };
}
const words = (tokens: number) => "x".repeat(tokens * 4);

describe("1. the mirror places rows as the IS does", () => {
  it("a built-in reaction row is in no tier; a behaviour a person wrote stays", () => {
    const reaction = row({
      name: "A closed job frees those waiting",
      category: "rule",
      metadata: {
        rule: { intent: "Frees", reaction: { id: "builtin:job-closed" } },
      },
    });
    const behaviour = row({
      name: "Late invoice",
      category: "rule",
      metadata: { rule: { intent: "Tell me", behaviours: [{}] } },
    });
    const t = placeTurnSkills({ rows: [reaction, behaviour] });
    expect(t.placed.has(reaction.id)).toBe(false);
    expect(t.sections.index).not.toContain(reaction.name);
    expect(t.standingText).not.toContain("Frees");
    expect(t.placed.get(behaviour.id)).toEqual({ tier: "rule", how: "always" });
  });

  it("a prose rule is a standing rule; a draft rule is a catalog line", () => {
    const prose = row({
      name: "Shared tree",
      category: "rule",
      body: "Never stash.",
    });
    const draft = row({
      name: "Tag leads",
      category: "rule",
      metadata: { rule: { intent: "Tag leads", draft: true } },
    });
    const t = placeTurnSkills({ rows: [prose, draft] });
    expect(t.placed.get(prose.id)).toEqual({ tier: "rule", how: "always" });
    expect(t.placed.get(draft.id)).toEqual({
      tier: "catalog",
      how: "when-it-fits",
    });
  });

  it("too-long alone vs no room left, and a skip never evicts the older rules", () => {
    const at = (d: string) => `2026-12-${d}T00:00:00.000Z`;
    const huge = row({
      name: "huge",
      category: "rule",
      body: words(TURN_SKILL_BLOCK_TOKENS.RULES + 50),
      createdAt: at("09"),
    });
    const big = row({
      name: "big",
      category: "rule",
      body: words(1_500),
      createdAt: at("08"),
    });
    const second = row({
      name: "second",
      category: "rule",
      body: words(800),
      createdAt: at("07"),
    });
    const small = row({
      name: "small",
      category: "rule",
      body: words(100),
      createdAt: at("06"),
    });
    const t = placeTurnSkills({ rows: [small, second, big, huge] });
    expect(t.placed.get(huge.id)?.skipped).toBe("too-long");
    expect(t.placed.get(big.id)).toEqual({ tier: "rule", how: "always" });
    // Fits alone (800 < 2000), but 1500 + 800 does not: no room.
    expect(t.placed.get(second.id)?.skipped).toBe("no-room");
    // Older and smaller: still in, the skips above did not evict it.
    expect(t.placed.get(small.id)).toEqual({ tier: "rule", how: "always" });
  });

  it("agent types, the space's always skills, core DNA, system rows", () => {
    const scoped = row({ name: "Deploy runbook", agentTypes: ["coder"] });
    const space = row({
      name: "Creative director",
      slug: "system/synap/creative-director",
      body: "be bold",
    });
    const fat = row({
      name: "Brand book",
      slug: "brand-book",
      body: words(2_100),
    });
    const core = row({
      name: "Where the work is",
      metadata: { autoLoad: true },
      body: "here",
    });
    const sys = row({
      name: "Reflexes",
      slug: "system/synap/reflexes",
      alwaysOn: true,
    });
    const sysLine = row({ name: "Writes", slug: "system/synap/writes" });
    const t = placeTurnSkills({
      rows: [scoped, space, fat, core, sys, sysLine],
      agentType: "assistant",
      spaceAlwaysSlugs: ["synap/creative-director", "brand-book"],
    });
    expect(t.otherAgentTypes.has(scoped.id)).toBe(true);
    expect(t.placed.has(scoped.id)).toBe(false);
    expect(t.placed.get(space.id)).toEqual({ tier: "space", how: "always" });
    expect(t.placed.get(fat.id)).toEqual({
      tier: "catalog",
      how: "when-it-fits",
      demoted: true,
    });
    expect(t.placed.get(core.id)).toEqual({ tier: "core", how: "always" });
    expect(t.placed.get(sys.id)).toEqual({ tier: "system", how: "always" });
    expect(t.placed.get(sysLine.id)?.how).toBe("when-it-fits");

    // The same scoped row reaches its own agent type.
    expect(
      placeTurnSkills({ rows: [scoped], agentType: "coder" }).placed.get(
        scoped.id
      )?.how
    ).toBe("when-it-fits");
  });

  it("the STANDING RULES text: the header, then the kept rules newest first, a skipped one left out", () => {
    const at = (d: string) => `2026-12-${d}T00:00:00.000Z`;
    const older = row({
      name: "Shared tree",
      category: "rule",
      body: "Never stash.",
      createdAt: at("01"),
    });
    const newer = row({
      name: "Tone",
      category: "rule",
      body: "Tone: write short.",
      createdAt: at("03"),
    });
    const huge = row({
      name: "huge",
      category: "rule",
      body: words(TURN_SKILL_BLOCK_TOKENS.RULES + 50),
      createdAt: at("02"),
    });
    expect(placeTurnSkills({ rows: [older, huge, newer] }).standingText).toBe(
      "## STANDING RULES — the user's own rules, always in effect\n" +
        "Follow these on every turn unless the user says otherwise.\n\n" +
        "- Tone: write short.\n" +
        "- **Shared tree** — Never stash."
    );
    expect(placeTurnSkills({ rows: [huge] }).standingText).toBe("");
  });

  it("a personality loads a skill named by its name, case-insensitively, any kind", () => {
    const code = row({ name: "Invoice Follow-up", kind: "code" });
    const t = placeTurnSkills({
      rows: [code],
      personality: { slug: "commercial", skills: ["invoice follow-up"] },
    });
    expect(t.placed.get(code.id)).toEqual({
      tier: "personality",
      how: "always",
    });
    expect(t.personality.get(code.id)).toBe("commercial");
  });
});

/** Each mirrored rule, as text both sides must hold (one line each). */
const RULE_TEXT: Array<{ name: string; mirror: RegExp; is: RegExp }> = [
  {
    name: "a rule: category or metadata.rule",
    mirror:
      /return row\.category === "rule" \|\| row\.metadata\?\.rule != null;/,
    is: /return skill\.category === "rule" \|\| skill\.metadata\?\.rule != null;/,
  },
  {
    name: "a standing rule: not a draft",
    mirror: /return isRuleRow\(row\) && meta\?\.draft !== true;/,
    is: /return isRule\(skill\) && meta\?\.draft !== true;/,
  },
  {
    name: "agentTypes: none = every agent",
    mirror:
      /if \(!Array\.isArray\(types\) \|\| types\.length === 0\) return true;\s*return agentType !== undefined && types\.includes\(agentType\);/,
    is: /if \(!Array\.isArray\(types\) \|\| types\.length === 0\) return true;\s*return agentType !== undefined && types\.includes\(agentType\);/,
  },
  {
    name: "core DNA: metadata.autoLoad === true",
    mirror: /row\.metadata\?\.autoLoad === true/,
    is: /return m\?\.autoLoad === true;/,
  },
  {
    name: "a rule's line: name only when the intent does not start with it",
    mirror:
      /\? `- \*\*\$\{row\.name\}\*\* — \$\{intent\}`\s*: `- \$\{intent\}`/,
    is: /\? `- \*\*\$\{skill\.name\}\*\* — \$\{intent\}`\s*: `- \$\{intent\}`/,
  },
  {
    name: "rules newest first",
    mirror: /ruleCreatedAt\(b\)\.localeCompare\(ruleCreatedAt\(a\)\)/,
    is: /ruleCreatedAt\(b\)\.localeCompare\(ruleCreatedAt\(a\)\)/,
  },
  {
    name: "a rule over what is left is skipped alone",
    mirror: /if \(rulesSpent \+ t > T\.RULES\) \{/,
    is: /if \(rulesSpent \+ t > rulesBudget\) \{/,
  },
  {
    name: "bodies admitted smallest first, each under its cap",
    mirror:
      /if \(c\.tokens > perItemCap \|\| spent \+ c\.tokens > budget\) continue;/,
    is: /if \(c\.tokens > perItemCap \|\| spent \+ c\.tokens > budget\) continue;/,
  },
  {
    name: "core budget: what is left after the catalog floor",
    mirror: /T\.TOTAL - rulesSpent - spaceTier\.spent - T\.CATALOG_FLOOR/,
    is: /total - rulesSpent - spaceTier\.spent - skillBlockTokens\("CATALOG_FLOOR"\)/,
  },
  {
    name: "a personality's skill: slug, id or name, exact first",
    mirror:
      /\(s\) => s\.slug === wanted \|\| s\.id === wanted \|\| s\.name === wanted/,
    is: /\(s\) => s\.slug === wanted \|\| s\.id === wanted \|\| s\.name === wanted/,
  },
  {
    name: "the STANDING RULES header, word for word",
    mirror:
      /"## STANDING RULES — the user's own rules, always in effect\\n" \+\s*"Follow these on every turn unless the user says otherwise\.\\n\\n"/,
    is: /"## STANDING RULES — the user's own rules, always in effect\\n" \+\s*"Follow these on every turn unless the user says otherwise\.\\n\\n"/,
  },
  {
    name: "the kept rule lines, one per line under the header",
    mirror: /STANDING_RULES_HEADER \+ keptRules\.join\("\\n"\)/,
    is: /"Follow these on every turn unless the user says otherwise\.\\n\\n" \+\s*keptRules\.join\("\\n"\)/,
  },
];

RULE_TEXT.push({
  name: "a built-in reaction row is left out of the block",
  mirror: /isInstructionRow\(r\) && !isReactionRow\(r\)/,
  is: /!isReaction\(s\)/,
});

describe("2. the mirror's own source holds each pinned rule", () => {
  it("non-vacuity: the pins see a literal sample", () => {
    expect(RULE_TEXT.length).toBeGreaterThanOrEqual(10);
    expect("if (rulesSpent + t > T.RULES) {").toMatch(RULE_TEXT[6]!.mirror);
  });
  for (const r of RULE_TEXT) {
    it(r.name, () => expect(MIRROR_SRC).toMatch(r.mirror));
  }
  it("the budgets: the mirrored literals", () => {
    expect(TURN_SKILL_BLOCK_TOKENS).toEqual({
      TOTAL: 6_000,
      RULES: 2_000,
      SPACE_ALWAYS: 3_000,
      SPACE_ALWAYS_EACH: 2_000,
      CATALOG_FLOOR: 1_000,
    });
    expect(PERSONALITY_MAX_SKILLS).toBe(20);
    // The read the reach makes is the one the IS makes.
    expect(TURN_SKILLS_READ).toEqual({ status: "active", approved: true });
  });
});

describe.skipIf(!IS_PRESENT)("3. the IS source holds the same rules", () => {
  const loader = IS_PRESENT ? readFileSync(IS_LOADER, "utf8") : "";
  const personality = IS_PRESENT ? readFileSync(IS_PERSONALITY, "utf8") : "";
  for (const r of RULE_TEXT) {
    it(r.name, () => expect(loader).toMatch(r.is));
  }
  it("the budgets", () => {
    const block = loader.match(
      /DEFAULT_SKILL_BLOCK_TOKENS = \{([\s\S]*?)\} as const;/
    )?.[1];
    expect(block, "DEFAULT_SKILL_BLOCK_TOKENS not found").toBeTruthy();
    const read = (k: string) =>
      Number(
        block!.match(new RegExp(`\\b${k}: ([\\d_]+),`))?.[1]?.replace(/_/g, "")
      );
    for (const [k, v] of Object.entries(TURN_SKILL_BLOCK_TOKENS))
      expect(read(k), k).toBe(v);
  });
  it("the turn's row read: active and approved", () => {
    expect(loader).toMatch(/status: "active",\s*approved: true,/);
  });
  it("a personality loads at most PERSONALITY_MAX_LIST skills", () => {
    expect(personality).toMatch(
      new RegExp(`PERSONALITY_MAX_LIST = ${PERSONALITY_MAX_SKILLS};`)
    );
  });
});

describe("4. one renderer of the STANDING RULES text", () => {
  // packages/api/src: every non-test TypeScript source, found by walking.
  const SRC = resolve(HERE, "..", "..");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
        files.push(p);
    }
  };
  walk(SRC);
  /** The header's first words, or the rule-line template of `renderRule`. */
  const RENDERS = /STANDING RULES —|`- \*\*\$\{[\w.]+\}\*\* — \$\{intent\}`/;
  const renderers = files
    .filter((f) => RENDERS.test(readFileSync(f, "utf8")))
    .map((f) => relative(SRC, f));

  it("non-vacuity: the walk sees the sources, the pattern sees a sample", () => {
    expect(files.length).toBeGreaterThan(500);
    expect("`- **${row.name}** — ${intent}`").toMatch(RENDERS);
    expect('"## STANDING RULES — the user').toMatch(RENDERS);
  });

  it("only turn-tiers.ts writes it", () => {
    expect(renderers).toEqual(["services/knowhow/turn-tiers.ts"]);
  });

  it("the pack and the standing read serve the placement's text, not their own", () => {
    const pack = readFileSync(join(HERE, "instruction-pack.ts"), "utf8");
    expect(pack).toMatch(/placeTurnSkills\(\{/);
    expect(pack).toMatch(/\["rules", tiers\.standingText\]/);
    const standing = readFileSync(join(HERE, "standing-for-agent.ts"), "utf8");
    // Every `text` written there: the field's type, and the pack's bytes.
    expect(
      [...standing.matchAll(/\btext\b\s*[:=]\s*(.+?)[,;]?$/gm)].map((m) => m[1])
    ).toEqual(["string", 'packSection(pack, "rules")']);
  });
});

describe("the 'every turn' ceiling doors and screens use", () => {
  it("is the block less the catalog floor, and placement agrees on both sides", () => {
    const { TOTAL, CATALOG_FLOOR } = TURN_SKILL_BLOCK_TOKENS;
    expect(EVERY_TURN_SKILL_MAX_TOKENS).toBe(TOTAL - CATALOG_FLOOR);
    const how = (chars: number) => {
      const skill = {
        id: "s",
        name: "S",
        kind: "instruction",
        body: "x".repeat(chars),
        metadata: { autoLoad: true },
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      return {
        fits: everyTurnSkillFits(skill),
        how: placeTurnSkills({ rows: [skill] }).placed.get("s")?.how,
      };
    };
    expect(how(19_000)).toEqual({ fits: true, how: "always" });
    expect(how(21_000)).toEqual({ fits: false, how: "when-it-fits" });
  });
});

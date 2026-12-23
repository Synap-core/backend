/**
 * TRIPWIRE — the teaching says what the one question door does (Q-β, T1).
 *
 * Every door that files a question for the person (`synap_ask_person`,
 * `update_session` outcomes, a room question, a `:::synap-ask` block) goes
 * through the same checks (#2027): each reply says what asking cost
 * (`askCost`, the soft caps `ASK_OPEN_PER_SESSION_CAP` and
 * `ASK_PER_AGENT_PER_DAY_CAP`), a routine question past a cap is folded, and
 * once `ASK_ESCALATION_STOP_AFTER` of an agent's questions in a session were
 * declined or lapsed its next one there is refused (P11), a commitment
 * excepted. A question an event answers names it in `resolvesWhen` and closes
 * by itself. An agent that never read this asks a fourth time and is refused
 * with no idea why.
 *
 * WHAT IT HOLDS: the asks skill (and its assembled SKILL.md) states each of
 * those, with the numbers read from the code, never copied; the
 * `synap_ask_person` description names the one door, `resolvesWhen`,
 * `askCost` and the stop; the pod-health row for `work.holds_without_wait`
 * does not tell an agent to add an `until` (those holds already carry one:
 * it is their Wait that is missing).
 *
 * WHAT IT CANNOT SEE: a paraphrase that keeps the words but says something
 * else, and the IS and CLI mirrors (sibling repos).
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ASK_ESCALATION_STOP_AFTER,
  ASK_OPEN_PER_SESSION_CAP,
  ASK_PER_AGENT_PER_DAY_CAP,
} from "@synap-core/types/ask/envelope";
import { buildAskWireSchema } from "../routers/mcp/tools/ask-wire-schema.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILLS = resolve(HERE, "../../../../skills/synap");
const TOOLS = resolve(HERE, "../routers/mcp/tools/index.ts");

const read = (p: string) => readFileSync(p, "utf8");

/** The `synap_ask_person` description, as its source string. */
function askPersonDescription(): string {
  const src = read(TOOLS);
  const start = src.indexOf('"Put ONE thing in front of the PERSON');
  expect(start, "the synap_ask_person description moved").toBeGreaterThan(0);
  return src.slice(start, src.indexOf("input: z.object", start));
}

/** The paragraph that teaches what asking costs. */
function costParagraph(text: string): string {
  const m = /\*\*What asking costs\.\*\*[^\n]*/.exec(text);
  return m?.[0] ?? "";
}

describe("tripwire: the teaching says what the one question door does", () => {
  for (const file of ["asks.md", "SKILL.md"]) {
    it(`${file} teaches the cost, the fold and the stop, with the code's numbers`, () => {
      const para = costParagraph(read(resolve(SKILLS, file)));
      expect(para, `${file} lost "What asking costs"`).not.toBe("");
      expect(para).toContain("`askCost`");
      expect(para).toContain(
        `\`openPerSessionCap\` (${ASK_OPEN_PER_SESSION_CAP})`
      );
      expect(para).toContain(
        `\`perAgentPerDayCap\` (${ASK_PER_AGENT_PER_DAY_CAP})`
      );
      expect(para).toMatch(/folded/);
      expect(para).toContain(
        `Once ${ASK_ESCALATION_STOP_AFTER} of your questions in a session were declined or lapsed`
      );
      expect(para).toMatch(/post ONE summary in the session's room/);
      expect(para).toMatch(/A commitment is never folded, parked or stopped/);
    });

    it(`${file} teaches how an act could be automated next time`, () => {
      const act = /^\*\*act\*\*[^\n]*/m.exec(read(resolve(SKILLS, file)))?.[0];
      expect(act, `${file} lost the act paragraph`).toBeDefined();
      expect(act).toContain(
        "Always say how it could be automated next time: `nextTime"
      );
      expect(act).toContain("`proposalId`");
      expect(act).toContain(
        "Attach a proposal only for a step that will repeat"
      );
    });

    it(`${file} says the ask doors are one door`, () => {
      expect(read(resolve(SKILLS, file))).toMatch(
        /One door: each files the same owed question, through the same checks/
      );
    });
  }

  it("synap_ask_person names the one door, resolvesWhen, askCost and the stop", () => {
    const d = askPersonDescription();
    expect(d).toMatch(/one door/);
    expect(d).toMatch(/`resolvesWhen`: it closes by itself/);
    expect(d).toContain("`askCost`");
    expect(d).toContain(
      `${ASK_ESCALATION_STOP_AFTER} of yours declined or lapsed in a session stop your asking there, a commitment excepted`
    );
    expect(d).toContain("`system/synap/asks`");
  });

  it("every ask door advertises an act's nextTime", () => {
    const { properties } = buildAskWireSchema() as {
      properties: Record<string, { description?: string }>;
    };
    expect(properties.nextTime?.description).toMatch(
      /^act: how to automate it: \{line, proposalId\?\}/
    );
  });

  it("pod-health does not tell an agent to add an until to a hold that has one", () => {
    const row = read(resolve(SKILLS, "pod-health.md"))
      .split("\n")
      .find((l) => l.includes("`work.holds_without_wait`"));
    expect(row, "the holds_without_wait row moved").toBeDefined();
    expect(row).not.toMatch(/give each one an `until`/);
    expect(row).toMatch(/bound to no Wait/);
  });
});

/**
 * `pod_hygiene.propose_pack` declares its input TWICE: the hand-written JSON
 * schema in `SYNAP_CORE_DEFINITION` (what an agent reads, what
 * `checkVerbParameters` checks before a self-gated run) and the zod schema the
 * handler parses (`BUILTIN_VERB_PARAM_SCHEMAS`). This pins them together at
 * every boundary they declare: the action list (equal to the model's
 * `CLEANUP_PACK_ACTIONS`), the verdicts, the claim's length and the item cap.
 *
 * NOT covered: a constraint one side adds that the other does not mention
 * (a new field) — this checks the boundaries both declare today.
 */

import { describe, it, expect } from "vitest";
import type { ZodTypeAny } from "zod";
import {
  CLEANUP_PACK_ACTIONS,
  MAX_ANALYSIS_CLAIM_CHARS,
} from "@synap-core/types/pod-hygiene";
import { BUILTIN_VERB_PARAM_SCHEMAS } from "./builtin-verbs.js";
import { SYNAP_CORE_DEFINITION } from "./ensure-synap-core.js";
import { MAX_PROPOSE_CANDIDATES } from "../pod-hygiene/propose-pack.js";

const zod = BUILTIN_VERB_PARAM_SCHEMAS[
  "pod_hygiene.propose_pack"
] as unknown as ZodTypeAny | undefined;

type Json = {
  required?: string[];
  properties: Record<string, any>;
};
const declared = (
  SYNAP_CORE_DEFINITION.skills as Array<{ name: string; parameters?: unknown }>
).find((s) => s.name === "pod_hygiene.propose_pack")?.parameters as
  Json | undefined;

const itemSchema = () => declared!.properties.items as any;
const item = (over: Record<string, unknown> = {}) => ({
  action: "close_session",
  subjectId: "s1",
  analysis: { verdict: "evidence", claim: "Idle since August." },
  ...over,
});

describe("pod_hygiene.propose_pack: the declared JSON schema and the parsed zod schema agree", () => {
  it("both exist", () => {
    expect(zod).toBeTruthy();
    expect(declared).toBeTruthy();
  });

  it("the action enum is the model's action list, and zod takes exactly it", () => {
    const actions = itemSchema().items.properties.action.enum as string[];
    expect(actions).toEqual([...CLEANUP_PACK_ACTIONS]);
    for (const action of actions) {
      expect(
        zod!.safeParse({ items: [item({ action })] }).success,
        action
      ).toBe(true);
    }
    expect(
      zod!.safeParse({ items: [item({ action: "delete_everything" })] }).success
    ).toBe(false);
  });

  it("the verdicts agree", () => {
    const verdicts = itemSchema().items.properties.analysis.properties.verdict
      .enum as string[];
    expect(verdicts.sort()).toEqual(["evidence", "inconclusive"]);
    for (const verdict of verdicts) {
      expect(
        zod!.safeParse({
          items: [item({ analysis: { verdict, claim: "x" } })],
        }).success
      ).toBe(true);
    }
    expect(
      zod!.safeParse({
        items: [item({ analysis: { verdict: "maybe", claim: "x" } })],
      }).success
    ).toBe(false);
  });

  it("the claim's length bound is the same on both sides", () => {
    const max = itemSchema().items.properties.analysis.properties.claim
      .maxLength as number;
    expect(max).toBe(MAX_ANALYSIS_CLAIM_CHARS);
    const claim = (n: number) => ({
      items: [
        item({ analysis: { verdict: "evidence", claim: "a".repeat(n) } }),
      ],
    });
    expect(zod!.safeParse(claim(max)).success).toBe(true);
    expect(zod!.safeParse(claim(max + 1)).success).toBe(false);
  });

  it("the item cap is the same on both sides, and the door's", () => {
    const max = itemSchema().maxItems as number;
    expect(max).toBe(MAX_PROPOSE_CANDIDATES);
    const many = (n: number) => ({
      items: Array.from({ length: n }, (_, i) => item({ subjectId: `s${i}` })),
    });
    expect(zod!.safeParse(many(max)).success).toBe(true);
    expect(zod!.safeParse(many(max + 1)).success).toBe(false);
    expect(zod!.safeParse({ items: [] }).success).toBe(false);
  });

  it("the required fields agree", () => {
    expect(declared!.required).toEqual(["items"]);
    expect(itemSchema().items.required.sort()).toEqual(
      ["action", "analysis", "subjectId"].sort()
    );
    const { analysis: _a, ...noAnalysis } = item();
    expect(zod!.safeParse({ items: [noAnalysis] }).success).toBe(false);
  });
});

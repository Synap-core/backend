/**
 * A builtin verb's REFUSAL (`VerbRefusal`) through the shared post-gate
 * runner (`runResolvedSkill`, TIER 0): the sentence is the message, the class
 * is `errorClass`, and the verb's own code rides as `reasonCode`, never
 * written into the sentence (the PDF export read it back with a regex before).
 *
 * Its own file: a builtin run reads no database before its handler, so this
 * runs without one (the TIER 2 cases of `execute-capability.test.ts` read the
 * `links` table).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("./execute-provider-verb.js", () => ({
  executeProviderVerb: vi.fn(),
}));
vi.mock("../skills/run-skill.js", () => ({ runSkill: vi.fn() }));

import {
  runResolvedSkill,
  type ResolvedSkillRow,
} from "./execute-capability.js";
import { BUILTIN_VERBS } from "./builtin-verbs.js";
import { VerbRefusal } from "./verb-refusal.js";

const row: ResolvedSkillRow = {
  id: "s1",
  name: "test.refuses",
  kind: "builtin",
  providerSpec: null,
  metadata: null,
  parameters: null,
  executionMode: "sync",
  intent: null,
  inputMap: null,
  liveSource: false,
};

describe("a builtin refusal's code is a field", () => {
  it('kind:"error" carries reasonCode beside the untouched sentence', async () => {
    BUILTIN_VERBS["test.refuses"] = vi.fn(async () => {
      throw new VerbRefusal(
        "The PDF engine is off on this pod, so nothing ran.",
        "provider",
        "PDF_ENGINE_OFF"
      );
    });
    try {
      const out = await runResolvedSkill(
        row,
        {},
        {
          userId: "u1",
          workspaceId: null,
        }
      );
      expect(out).toEqual({
        kind: "error",
        message: "The PDF engine is off on this pod, so nothing ran.",
        errorClass: "provider",
        reasonCode: "PDF_ENGINE_OFF",
      });
    } finally {
      delete BUILTIN_VERBS["test.refuses"];
    }
  });

  it("a refusal with no code carries no reasonCode", async () => {
    BUILTIN_VERBS["test.refuses"] = vi.fn(async () => {
      throw new VerbRefusal("Not today.", "validation");
    });
    try {
      const out = await runResolvedSkill(
        row,
        {},
        {
          userId: "u1",
          workspaceId: null,
        }
      );
      expect(out).toEqual({
        kind: "error",
        message: "Not today.",
        errorClass: "validation",
      });
    } finally {
      delete BUILTIN_VERBS["test.refuses"];
    }
  });
});

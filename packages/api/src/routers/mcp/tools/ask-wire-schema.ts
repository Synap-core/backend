/**
 * The `ask` as it is ADVERTISED on the wire: ONE small, loose object shared by
 * every tool that carries an ask (start/update_session, create/update_playbook,
 * ask_person, post_message). Loose on the wire, STRICT on the server: the real
 * contract stays `AskSchema` (@synap-core/types/ask), which every handler still
 * parses with, so a wrong shape is refused there, with a message that names the
 * `system/synap/asks` skill (`ASK_SKILL_HINT`). The full shapes and examples
 * are taught on demand by that skill, not pushed into every tool definition
 * (founder, 7 Nov 2026: tool definitions target 2K tokens).
 *
 * Every ask that `AskSchema` accepts also validates here (the schema declares
 * no `required` beyond `mode` and no `additionalProperties:false`): see
 * ask-wire-schema.test.ts.
 */
import { z } from "zod";
import {
  ASK_CHOOSE_PRESENTATIONS,
  ASK_RISK_LEVELS,
  ASK_STAKES,
  ASK_URGENCIES,
} from "@synap-core/types/ask";
import { wireInputSchema } from "../tool-input.js";

export const ASK_SKILL_REF = "system/synap/asks";

/** Appended to a server refusal of an ask so the agent knows where the shapes are. */
export const ASK_SKILL_HINT = ` Shapes and examples: synap_load_skill("${ASK_SKILL_REF}").`;

const OBJ = z.record(z.string(), z.unknown());

export const ASK_WIRE_DESCRIPTION =
  `HOW the person answers (shapes: synap_load_skill("${ASK_SKILL_REF}")). mode: ` +
  "confirm {prompt, yes?, no?} | choose {options 1-8, at most one recommended} | " +
  "form {form:{fields}} | act {steps, url?} | provide {provide:{kind: connection|file|secret}}.";

/** An act's `nextTime`, taught where every ask door advertises it. */
export const ASK_NEXT_TIME_WIRE =
  "act: how to automate it: {line, proposalId?}";

export const ASK_INPUT = z
  .looseObject({
    mode: z.enum(["confirm", "choose", "form", "act", "provide"]),
    // `prompt`, `url`, `steps`: ASK_WIRE_DESCRIPTION says which mode takes
    // them (the token ratchet: a tool definition never grows).
    prompt: z.string().optional(),
    yes: OBJ.optional().describe(
      "confirm: {label?, description?, recommended?}"
    ),
    no: OBJ.optional().describe(
      "confirm: {label?, description?, recommended?}"
    ),
    options: z
      .array(OBJ)
      .optional()
      .describe(
        "choose: [{label, value?, description?, recommended?, caution?, followUp?, media?}]"
      ),
    allowOther: z.boolean().optional(),
    presentation: z
      .enum(ASK_CHOOSE_PRESENTATIONS)
      .optional()
      .describe("choose: lead with the recommended one"),
    form: OBJ.optional().describe(
      "form: {fields:[{key,label,type}], title?, note?}"
    ),
    url: z.string().optional(),
    steps: z.array(z.string()).optional(),
    nextTime: OBJ.optional().describe(ASK_NEXT_TIME_WIRE),
    provide: OBJ.optional().describe(
      "provide: {kind:'connection',service} | {kind:'file',accept?} | {kind:'secret',name}"
    ),
    risk: z.enum(ASK_RISK_LEVELS).optional(),
    stakes: z.enum(ASK_STAKES).optional(),
    urgency: z.enum(ASK_URGENCIES).optional(),
    answerBy: z.string().optional().describe("ISO-8601 with offset"),
    consequence: z.string().optional().describe("what the answer will DO"),
    reversible: z.boolean().optional(),
    dedupeKey: z.string().optional(),
    lookedAt: z.array(OBJ).optional().describe("[{kind, id}], up to 8"),
    // The hand-back (decision 79eb0b7b): taught in system/synap/asks, not
    // here (the token ratchet: a tool definition never grows).
    did: z.string().optional(),
    show: z.array(OBJ).optional(),
  })
  .describe(ASK_WIRE_DESCRIPTION);

/** The ask as the wire carries it (JSON Schema). */
export function buildAskWireSchema(): Record<string, unknown> {
  return wireInputSchema(ASK_INPUT);
}

/**
 * A question's `resolvesWhen` on an agent door (plan b4e8769a A7): the event
 * that answers it without the person. One loose object on the wire (the token
 * budget ratchet: the grammar is taught on demand in `system/synap/asks`);
 * the door checks it strictly with the ONE rule (`vetAskResolvesWhen`).
 * The doors take it `.nullable()`: `null` is an explicit "none" (nothing is
 * derived).
 */
export const RESOLVES_WHEN_INPUT = z
  .looseObject({})
  .describe(`Closes it when this happens (${ASK_SKILL_REF}).`);

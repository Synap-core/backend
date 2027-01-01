/**
 * The rule of a built-in reaction's effect (`access/door-rule.ts`), by effect
 * name: listed by `access/door-inventory.ts` (`effectDoors`). An effect with
 * none stays in `doors-without-rule.json`, which only shrinks; a NEW effect
 * states its rule here and never joins the list.
 *
 * Nothing counts effects at run time yet (no report mode for them, unlike
 * `access/step-door-report.ts` for steps): this is the inventory's rule only.
 *
 * Types only, so the inventory reads it without loading the jobs package.
 */
import type { BuiltInReaction } from "@synap/jobs/utils/reactions.js";
import type { DoorRule } from "../../access/door-rule.js";

export type ReactionEffectName = BuiltInReaction["do"]["effect"];

export const REACTION_EFFECT_DOORS: Partial<
  Record<ReactionEffectName, DoorRule>
> = {
  // Switches off the starts of a playbook that left `active`, as its owner
  // (`applyPlaybookActivators`, `retireOnly`): a change to that playbook.
  retire_playbook_starts: {
    class: "governed",
    act: "record.change",
    target: { on: "row", table: "playbooks", field: "playbookId" },
  },
};

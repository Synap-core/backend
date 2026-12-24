/**
 * The imports area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop).
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { closeDeclinedImportRunEffect } from "../../import/import-run-declined-reactor.js";

export const IMPORTS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // W1 S2: an import run whose every proposal was declined closes, or
  // commits when another was applied (`builtin:declined-import-run-closes`).
  // Was a hand-wired reactor.
  closeDeclinedImportRunEffect,
];

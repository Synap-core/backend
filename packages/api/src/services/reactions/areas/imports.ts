/**
 * The imports area's reaction effects: registered at boot by apps/api
 * (`REACTION_AREA_EFFECTS`, one loop).
 */
import type { ReactionEffect } from "@synap/jobs/utils/reaction-effects.js";
import { closeDeclinedImportRunEffect } from "../close-declined-import-run-effect.js";
import { keepConnectionSyncingReactionEffect } from "../keep-connection-syncing-effect.js";
import { welcomeImportReactionEffect } from "../welcome-import-effect.js";

export const IMPORTS_REACTION_EFFECTS: readonly ReactionEffect[] = [
  // An import run whose every proposal was declined closes, or commits when
  // another was applied.
  closeDeclinedImportRunEffect,
  // A connection's import approved with "keep syncing" on earns its rule.
  keepConnectionSyncingReactionEffect,
  // A reviewed import is summed up in the person's chat.
  welcomeImportReactionEffect,
];

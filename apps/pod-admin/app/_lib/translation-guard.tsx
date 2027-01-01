"use client";

import { installTranslationGuard } from "../../lib/translation-guard";

// At module scope on purpose: it must be in place before React hydrates.
installTranslationGuard();

/** Mounted once, in the root layout, so every page has it. Renders nothing. */
export function TranslationGuard() {
  return null;
}

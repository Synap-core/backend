/**
 * THE rule for which declared output kinds name RECORDS (entities) at all.
 * Home's "made" read (`services/lifecycle/homes.ts`) and the space-relevance
 * rule (`services/automations/space-relevance.ts`) both fold a space's
 * declared kinds through it, so they never disagree on an artifact word.
 */
import { OBJECT_KINDS } from "@synap-core/types/vocabulary";

/**
 * Artifact words a playbook slot may name that the registry does not hold
 * (`pull_request` lives in GitHub and in a session's outcomes, not as an
 * entity): never a record kind, so never a declared kind of a space. Kept in
 * THIS door so every reader folds them the same way.
 */
const ARTIFACT_WORDS_OUTSIDE_REGISTRY: ReadonlySet<string> = new Set([
  "pull_request",
]);

/**
 * A playbook slot's kind may be an artifact word (`document`, `view`,
 * `automation`, `pull_request`…): those objects live in their own stores, so
 * counting entities of that slug would report a false 0. THE object-identity
 * registry (`OBJECT_KINDS`) says which family each known kind belongs to; a
 * slug it does not know (a space's own kind, `soiree`) is a profile slug,
 * i.e. records.
 */
export function isMadeRecordKind(slug: string): boolean {
  if (ARTIFACT_WORDS_OUTSIDE_REGISTRY.has(slug)) return false;
  const def = Object.hasOwn(OBJECT_KINDS, slug)
    ? OBJECT_KINDS[slug]
    : undefined;
  return def === undefined || def.category === "entity";
}

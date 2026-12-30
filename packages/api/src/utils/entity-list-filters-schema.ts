/**
 * The `filters` INPUT shape of an entity-list door, alone: the view filter
 * grammar, capped. Pure (zod and `@synap-core/types` only), so a write door
 * that stores filters (a goal's counted check, `measure-check.ts`) refuses a
 * bad one without loading the database. The compile, and the unknown and
 * secret property checks, stay in `entity-list-filters.ts`.
 */

import { ViewFiltersSchema } from "@synap-core/types";

/** At most this many filter clauses per list request. */
export const ENTITY_LIST_MAX_FILTERS = 10;

/** The `filters` input of a list door: the view grammar, capped. */
export const EntityListFiltersSchema = ViewFiltersSchema.max(
  ENTITY_LIST_MAX_FILTERS,
  `At most ${ENTITY_LIST_MAX_FILTERS} filters per request`
);

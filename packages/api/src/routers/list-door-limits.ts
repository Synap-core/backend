/**
 * The bounds of the lean list doors, in a module of their own: the routers
 * that enforce them are mocked whole by many tests, and a constant read from a
 * mocked router module is `undefined` there.
 */

/** At most this many source things in one `relations.list({ sourceIds })`. */
export const RELATIONS_LIST_MAX_SOURCE_IDS = 200;

/** At most this many kinds or roles in one entity count (`countEntities`). */
export const COUNT_MAX_PROFILE_SLUGS = 20;

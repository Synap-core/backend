/**
 * `/start/apps`: caps the list `apps.podApproved` returns. An EMPTY list and
 * a FAILED read are different facts: the page draws an invitation for the
 * first and an error with Retry for the second.
 */

/** How many apps show before "Show all". */
export const APP_ROW_CAP = 5;

/** The apps to draw, and how many wait behind "Show all". */
export function visibleApps<T>(
  apps: readonly T[],
  showAll: boolean,
  cap: number = APP_ROW_CAP
): { shown: T[]; hidden: number } {
  if (showAll || apps.length <= cap) return { shown: [...apps], hidden: 0 };
  return { shown: apps.slice(0, cap), hidden: apps.length - cap };
}

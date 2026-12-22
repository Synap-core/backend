/**
 * `/start/apps` — "The apps you can use now": the applications this pod has
 * already approved (`apps.podApproved`, the same read "Apps your company
 * uses" draws), shown as doors.
 *
 * Pure. The read is the pod's; this only caps the list. An EMPTY list and a
 * FAILED read are different facts: the page draws the first as an invitation
 * (what an approved app is, and where to add one) and the second as an error
 * with Retry.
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

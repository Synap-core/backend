/**
 * What a scan guard found, as a COUNT: the message says how many and how to list
 * them on one's own machine, and the names stay out of a shared log.
 */
import { expect } from "vitest";

export function expectNoneFound(found: readonly string[], what: string): void {
  if (found.length > 0 && process.env.SCAN_NAMES && !process.env.CI)
    console.log(found.join("\n"));
  expect(
    found.length,
    `${found.length} ${what}. To list them, run this file on your machine with SCAN_NAMES=1.`
  ).toBe(0);
}

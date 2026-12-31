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

/** The names two sets (or two name-to-count tables) do not share, or count differently. */
export function offBy(
  actual: Readonly<Record<string, number>> | Iterable<string>,
  expected: Readonly<Record<string, number>> | Iterable<string>
): string[] {
  const table = (x: Readonly<Record<string, number>> | Iterable<string>) =>
    Symbol.iterator in Object(x)
      ? new Map([...(x as Iterable<string>)].map((k) => [k, 1] as const))
      : new Map(Object.entries(x as Record<string, number>));
  const a = table(actual);
  const b = table(expected);
  return [...new Set([...a.keys(), ...b.keys()])].filter(
    (k) => a.get(k) !== b.get(k)
  );
}

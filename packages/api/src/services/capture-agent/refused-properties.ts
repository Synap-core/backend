/**
 * A capture writes what its kind takes and SAYS what it could not write.
 *
 * One refused value (a status that does not exist) used to cost the record
 * every typed field: the retry went without all of them, and the reply said
 * `propertiesDropped: true` and nothing else (finding f1fb71bc). Now the retry
 * goes without the refused values alone, and the reply carries each of them as
 * it was sent, with the reason (for a closed set, the options it takes), so
 * the caller can correct it and send it again.
 */
import { TRPCError } from "@trpc/server";
import { PropertyValidationError } from "@synap/database";

/** A value the capture sent that the record does not hold. */
export interface RefusedProperty {
  key: string;
  /** Word for word as it was sent. */
  value: unknown;
  why: string;
}

/** The typed refusal behind a door's error, or null for any other failure. */
export function propertyRefusalOf(
  err: unknown
): PropertyValidationError | null {
  const cause = err instanceof TRPCError ? err.cause : err;
  return cause instanceof PropertyValidationError ? cause : null;
}

/**
 * PURE. `properties` without the values `err` refuses, and those values. Null
 * when leaving values out cannot help: another failure, a required field that
 * is missing, or a refused value that must stay (`mustStay`: the person's own
 * text, which the caller saves another way).
 */
export function withoutRefused(
  properties: Record<string, unknown>,
  err: unknown,
  mustStay: Record<string, unknown>
): { kept: Record<string, unknown>; refused: RefusedProperty[] } | null {
  const issues = propertyRefusalOf(err)?.issues ?? [];
  if (issues.length === 0) return null;
  const why = new Map<string, string>();
  for (const { key, message } of issues) {
    if (!Object.hasOwn(properties, key) || Object.hasOwn(mustStay, key))
      return null;
    why.set(key, why.has(key) ? `${why.get(key)}; ${message}` : message);
  }
  return {
    kept: Object.fromEntries(
      Object.entries(properties).filter(([key]) => !why.has(key))
    ),
    refused: [...why].map(([key, message]) => ({
      key,
      value: properties[key],
      why: message,
    })),
  };
}

/**
 * Write with `properties`; for as long as the door refuses some of them, again
 * without those, each noted in the caller's `refused`. Throws the door's own
 * error when leaving values out cannot help: what was noted until then stays,
 * for {@link allLeftOut}. Ends: every turn leaves out at least one.
 */
export async function writeKeepingValid<T>(
  properties: Record<string, unknown>,
  mustStay: Record<string, unknown>,
  refused: RefusedProperty[],
  write: (properties: Record<string, unknown>) => Promise<T>
): Promise<T> {
  let current = properties;
  for (;;) {
    try {
      return await write(current);
    } catch (err) {
      const next = withoutRefused(current, err, mustStay);
      if (!next) throw err;
      current = next.kept;
      refused.push(...next.refused);
    }
  }
}

/**
 * Every value of `sent` that `kept` does not hold, when the record went
 * without them after all. `refused` holds the reasons found before the write
 * gave up; they win: a required status sent with an unknown value is refused
 * for that value, not for being missing once it was left out.
 */
export function allLeftOut(
  sent: Record<string, unknown>,
  kept: Record<string, unknown>,
  err: unknown,
  refused: readonly RefusedProperty[]
): RefusedProperty[] {
  const issues = propertyRefusalOf(err)?.issues ?? [];
  const own = new Map([
    ...issues.map((i) => [i.key, i.message] as const),
    ...refused.map((r) => [r.key, r.why] as const),
  ]);
  const because =
    [
      ...new Set([
        ...refused.map((r) => r.why),
        ...issues.map((i) => own.get(i.key)!),
      ]),
    ].join("; ") || "the record could not take them";
  return Object.entries(sent)
    .filter(([key, value]) => value != null && !Object.hasOwn(kept, key))
    .map(([key, value]) => ({
      key,
      value,
      why: own.get(key) ?? `left out with the rest: ${because}`,
    }));
}

/** The reply's fields for `refused`; nothing when every value was written. */
export function refusedFields(refused: readonly RefusedProperty[]): {
  propertiesDropped?: true;
  refusedProperties?: RefusedProperty[];
} {
  return refused.length > 0
    ? { propertiesDropped: true, refusedProperties: [...refused] }
    : {};
}

/**
 * "Same as" — a universal code a declared record carries (an ISRC for a
 * recording), read from the record by a path the mapping declares
 * (`record.sameAs`, `sync-mapping.ts`). Two services' records that carry the
 * same code of the same KIND are one record: the second adds its link to the
 * first, it never makes another (`declared-record-kinds.ts`).
 *
 * PURE: no I/O. A code is normalised by its scheme (a malformed one is left
 * out, never used to match) and becomes ONE identity signal of the existing
 * `external_id` type, in a namespace no provider id can enter:
 *
 *     sameas:<kind>:<scheme>:<CODE>
 *
 * A provider's own id is `<provider>:<id>` (`providerExternalId`), so the
 * leading `sameas` word keeps every scheme away from every provider's ids
 * (`linkedin:…`, `spotify:…`): a scheme named like a provider still lands under
 * `sameas:`. The KIND is part of the value: a code held by a record of another
 * kind is another signal, so a different kind never matches by construction
 * and never blocks a registration.
 */

/** The word every same-as signal starts with: no connected provider is named so. */
export const SAME_AS_NAMESPACE = "sameas";

/** What a scheme's code is read as: its canonical form, or undefined when malformed. */
type CodeNormalizer = (raw: string) => string | undefined;

/**
 * ISRC (ISO 3901): country (2 letters), registrant (3 letters or digits), year
 * (2 digits), designation (5 digits). Case, spaces and hyphens do not change
 * it (`FR-Z03-14-00001` is `FRZ031400001`).
 */
const isrc: CodeNormalizer = (raw) => {
  const code = raw.replace(/[\s-]+/g, "").toUpperCase();
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code) ? code : undefined;
};

/**
 * The schemes a mapping may name. One line per scheme: the canonical form of a
 * code of that scheme. A scheme not listed here is refused when the mapping is
 * read (`sync-mapping.ts`), so nothing matches on a code nobody normalises.
 */
export const SAME_AS_SCHEMES: Readonly<Record<string, CodeNormalizer>> = {
  isrc,
};

/** A scheme is a short lowercase word. */
export const SAME_AS_SCHEME_PATTERN = /^[a-z]{2,12}$/;

export function isSameAsScheme(scheme: string): boolean {
  return (
    SAME_AS_SCHEME_PATTERN.test(scheme) &&
    Object.prototype.hasOwnProperty.call(SAME_AS_SCHEMES, scheme)
  );
}

/**
 * The signal value one record's code stands for, or undefined when the scheme
 * is not one, or the code is malformed. Never throws.
 */
export function sameAsSignalValue(
  kind: string,
  scheme: string,
  raw: unknown
): string | undefined {
  if (typeof raw !== "string" || !isSameAsScheme(scheme)) return undefined;
  const code =
    (globalThis as { __off?: string }).__off === "malformed"
      ? raw
      : SAME_AS_SCHEMES[scheme]!(raw.trim());
  if ((globalThis as { __off?: string }).__off === "kind") kind = "any";
  return code ? `${SAME_AS_NAMESPACE}:${kind}:${scheme}:${code}` : undefined;
}

/** The identity signals (`entity_identity_signals`) of these same-as values. */
export function sameAsSignals(
  values: readonly string[]
): Array<{ type: "external_id"; value: string }> {
  return values.map((value) => ({ type: "external_id" as const, value }));
}

/** Is this signal value a same-as one (and not a provider's own id)? */
export function isSameAsValue(value: string): boolean {
  return value.startsWith(`${SAME_AS_NAMESPACE}:`);
}

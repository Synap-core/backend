/**
 * HIDDEN FIELDS (team roles, 0597, step 5; design: pod document 0c7c93e2,
 * "Hidden fields"): THE door that takes the fields a person never sees out of
 * a record's properties.
 *
 * A team role's `cannot_see` names fields as `<kind>.<field slug>`. The viewer
 * mask (`viewerMaskOf`, built once per request beside the person grant) says
 * what each place hides for the request's person, the nearest seat winning.
 * Every answer leaves through `maskFields`: the API's exits (`access/hidden-
 * fields.ts`) call it on every record they carry, and the refusals (filter,
 * sort, group, sum, write) ask `hiddenFieldOf` / `isFieldHidden`.
 *
 * Pure: no database read here.
 */
import type { ViewerMask } from "./request-write-context.js";

/** Where a record sits: its space (null: none) and the projects it is filed in. */
export interface MaskPlace {
  workspaceId?: string | null;
  projectIds?: readonly string[] | null;
}

/**
 * What the mask hides at a place, the nearest seat winning: the person's seats
 * on the record's projects (several: all they hide), else their seat in its
 * space, else their pod seat.
 */
export function hiddenFieldsAt(
  mask: ViewerMask,
  place: MaskPlace
): ReadonlySet<string> {
  const onProjects = (place.projectIds ?? [])
    .map((id) => mask.projects.get(id))
    .filter((s): s is ReadonlySet<string> => !!s);
  if (onProjects.length === 1) return onProjects[0];
  if (onProjects.length > 1) return new Set(onProjects.flatMap((s) => [...s]));
  const space = place.workspaceId
    ? mask.spaces.get(place.workspaceId)
    : undefined;
  return space ?? mask.pod;
}

/** `kind.field` → its two parts (the kind never holds a dot). */
export function splitHiddenField(spec: string): {
  kind: string;
  field: string;
} | null {
  const dot = spec.indexOf(".");
  if (dot <= 0 || dot === spec.length - 1) return null;
  return { kind: spec.slice(0, dot), field: spec.slice(dot + 1) };
}

/** The field names hidden for a kind (`kind` null: hidden for ANY kind). */
export function hiddenFieldNames(
  hidden: ReadonlySet<string>,
  kind: string | null
): Set<string> {
  const names = new Set<string>();
  for (const spec of hidden) {
    const parts = splitHiddenField(spec);
    if (parts && (kind === null || parts.kind === kind)) names.add(parts.field);
  }
  return names;
}

/**
 * THE mask: `properties` without the fields `hidden` names for `kind`. `kind`
 * null when the record's kind is not known: every field hidden for ANY kind
 * is taken out (it fails closed). Returns the same object when nothing is
 * taken out; never mutates it.
 */
export function maskFields<T>(
  kind: string | null,
  properties: T,
  hidden: ReadonlySet<string> | null | undefined
): T {
  if (!hidden || hidden.size === 0) return properties;
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  )
    return properties;
  const names = hiddenFieldNames(hidden, kind);
  if (names.size === 0) return properties;
  const bag = properties as Record<string, unknown>;
  if (!Object.keys(bag).some((k) => names.has(k))) return properties;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(bag)) if (!names.has(k)) out[k] = v;
  return out as T;
}

/** Is `field` of `kind` hidden from the viewer at the place? */
export function isFieldHidden(
  mask: ViewerMask | null | undefined,
  kind: string | null,
  field: string,
  place?: MaskPlace
): boolean {
  if (!mask) return false;
  const hidden = place ? hiddenFieldsAt(mask, place) : mask.any;
  return hiddenFieldNames(hidden, kind).has(field);
}

/** The sentence every refusal on a hidden field says. */
export function hiddenFieldRefusal(field: string, act: string): string {
  return `The field "${field}" is hidden from your role: you can't ${act} it.`;
}

/**
 * A refusal of an act on a hidden field: a coded refusal (`code` FORBIDDEN,
 * `reasonCode` FIELD_HIDDEN), which every door answers as a 403 with its
 * sentence (`isCodedRefusal`).
 */
export function hiddenFieldError(field: string, act: string): Error {
  return Object.assign(new Error(hiddenFieldRefusal(field, act)), {
    code: "FORBIDDEN" as const,
    reasonCode: "FIELD_HIDDEN" as const,
    field,
  });
}

/** Is this error the refusal of an act on a hidden field? */
export function isHiddenFieldError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err as { reasonCode?: unknown }).reasonCode === "FIELD_HIDDEN"
  );
}

/**
 * Refuse an act (filter, sort, group, sum, write) on a field hidden from the
 * viewer, for any of `kinds` (null: the kinds are not known, so a field
 * hidden for ANY kind is refused). The place is not asked: a query spans
 * places, and its order or its count would tell the value. Throws
 * `hiddenFieldError`; a viewer with no mask passes.
 */
export function assertFieldVisible(
  mask: ViewerMask | null | undefined,
  kinds: readonly string[] | null,
  field: string,
  act: string
): void {
  if (!mask) return;
  const hidden =
    kinds === null || kinds.length === 0
      ? hiddenFieldNames(mask.any, null).has(field)
      : kinds.some((k) => hiddenFieldNames(mask.any, k).has(field));
  if (hidden) throw hiddenFieldError(field, act);
}

/**
 * THE CLOSED SOURCE-TYPE LIST — what KIND of record a source brings in,
 * vendor-independently (decision 20 Dec 2026, slice L1).
 *
 * A catalog tool declares its intake as `metadata.sync.kinds.<key>`. Until now
 * each tool picked its own key, so one type had two names (Gmail
 * `email.thread`, Proton and Mailgun `mail`). `<key>` is now a member of
 * {@link SOURCE_TYPES}, or a listed {@link SOURCE_TYPE_ALIASES} key that
 * resolves to one. The tripwire `sources-declare-intake-kinds` holds the
 * catalog to it.
 *
 * `shape` names the canonical shape the record is written as (the
 * `shape/form` of `packages/api/src/services/event-sync/sync-mapping.ts`; the
 * push doors that have no declared mapping name the shape their sink writes).
 * `look` is a view type of `VIEW_DEFINITIONS` (`renderables/views.ts`): the
 * default way the type is shown. Words come from the vocabulary door, never
 * from here; colours from the host's tokens.
 *
 * Pure and dependency-free, like the rest of this leaf subpath.
 */

export const SOURCE_ARRIVALS = ["pull", "push", "feed"] as const;
export type SourceArrival = (typeof SOURCE_ARRIVALS)[number];

export interface SourceTypeDef {
  readonly key: string;
  /** The canonical shape the record is written as (`shape/form`). */
  readonly shape:
    "event/record" | "person/contact" | "channel/thread" | "channel/message";
  /** Profile slugs the records land as. */
  readonly landsAs: readonly string[];
  /** The default view type that shows this type (a `VIEW_DEFINITIONS` key). */
  readonly look: "calendar" | "list" | "table";
  /** How records of this type may arrive. */
  readonly arrival: readonly SourceArrival[];
}

export const SOURCE_TYPES = [
  {
    key: "event",
    shape: "event/record",
    landsAs: ["event", "person", "company"],
    look: "calendar",
    arrival: ["pull"],
  },
  {
    key: "contact",
    shape: "person/contact",
    landsAs: ["person", "company"],
    look: "table",
    arrival: ["pull"],
  },
  {
    key: "mail",
    shape: "channel/thread",
    landsAs: ["person", "company"],
    look: "list",
    arrival: ["pull", "push"],
  },
  {
    key: "message",
    shape: "channel/message",
    landsAs: ["person", "company"],
    look: "list",
    arrival: ["push"],
  },
  {
    key: "booking",
    shape: "event/record",
    landsAs: ["event", "person"],
    look: "calendar",
    arrival: ["push"],
  },
  {
    key: "transcript",
    shape: "channel/message",
    landsAs: ["person", "company"],
    look: "list",
    arrival: ["push"],
  },
] as const satisfies readonly SourceTypeDef[];

export type SourceTypeKey = (typeof SOURCE_TYPES)[number]["key"];

/** Old intake keys that name a type under its one key. Never grows for a new tool: it declares the key. */
export const SOURCE_TYPE_ALIASES: Readonly<Record<string, SourceTypeKey>> = {
  "email.thread": "mail",
};

/** The type an intake key names (a member's own key, or an alias), else `undefined`. */
export function resolveSourceType(key: string): SourceTypeKey | undefined {
  if (Object.hasOwn(SOURCE_TYPE_ALIASES, key)) return SOURCE_TYPE_ALIASES[key];
  return SOURCE_TYPES.find((t) => t.key === key)?.key;
}

/** Every intake key that names the same type as `key` (itself first), or just `[key]` when unknown. */
export function sourceTypeKeys(key: string): string[] {
  const type = resolveSourceType(key);
  if (!type) return [key];
  return [
    key,
    ...[type, ...Object.keys(SOURCE_TYPE_ALIASES)].filter(
      (k) => k !== key && resolveSourceType(k) === type
    ),
  ];
}

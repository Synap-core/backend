/**
 * THE CLOSED INTAKE-TYPE LIST — what KIND of record a source brings in,
 * vendor-independently (decision 20 Dec 2026, slice L1).
 *
 * A catalog tool declares its intake as `metadata.sync.kinds.<key>`. Until now
 * each tool picked its own key, so one type had two names (Gmail
 * `email.thread`, Proton and Mailgun `mail`). `<key>` is now a member of
 * {@link INTAKE_TYPES}, or a listed {@link INTAKE_TYPE_ALIASES} key that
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
 * Two axes, never a bare "type" (agreed with the trust-model lane, brief
 * 57a47ef8): the INTAKE type is what comes in (this list, "What comes in" on
 * screen); the PROVIDER is who sends it and picks the verifier (github,
 * vercel, stripe…). A source's declared write scope lists the intake types
 * it may write.
 *
 * Pure and dependency-free, like the rest of this leaf subpath.
 */

export const INTAKE_ARRIVALS = ["pull", "push", "feed"] as const;
export type IntakeArrival = (typeof INTAKE_ARRIVALS)[number];

export interface IntakeTypeDef {
  readonly key: string;
  /** The canonical shape the record is written as (`shape/form`). */
  readonly shape:
    | "event/record"
    | "person/contact"
    | "channel/thread"
    | "channel/message"
    /** Any kind a declaration names, by field paths (`sync-mapping.ts`, `declared`). */
    | "record/declared"
    /** A fact about something outside the pod, written to the event log. */
    | "observation/fact";
  /**
   * Profile slugs the records land as; none for an `observation/fact` and none
   * for a `record/declared` (its kind is DATA on the declaration, never a list
   * member per kind).
   */
  readonly landsAs: readonly string[];
  /** The default view type that shows this type (a `VIEW_DEFINITIONS` key). */
  readonly look: "calendar" | "list" | "table";
  /** How records of this type may arrive. */
  readonly arrival: readonly IntakeArrival[];
}

export const INTAKE_TYPES = [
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
    landsAs: ["mail", "person", "company"],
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
  {
    key: "record",
    shape: "record/declared",
    landsAs: [],
    look: "table",
    arrival: ["pull"],
  },
  {
    key: "code-activity",
    shape: "observation/fact",
    landsAs: [],
    look: "list",
    arrival: ["pull", "push"],
  },
] as const satisfies readonly IntakeTypeDef[];

export type IntakeTypeKey = (typeof INTAKE_TYPES)[number]["key"];

/** Old intake keys that name a type under its one key. Never grows for a new tool: it declares the key. */
export const INTAKE_TYPE_ALIASES: Readonly<Record<string, IntakeTypeKey>> = {
  "email.thread": "mail",
};

/**
 * A declared record is keyed `record.<kind slug>` (`metadata.sync.kinds`): the
 * type is `record`, the target kind is the slug after the dot, so "who brings
 * kind X" is read from the keys alone. A tool brings several kinds with one key
 * each; the closed list gains no member per kind (D1).
 */
export const RECORD_INTAKE_PREFIX = "record.";
const RECORD_KIND_SLUG = /^[a-z][a-z0-9_-]{0,63}$/;

export function recordIntakeKey(kindSlug: string): string {
  return `${RECORD_INTAKE_PREFIX}${kindSlug}`;
}

/** The kind slug a `record.<slug>` key names, else `undefined`. */
export function recordKindOfIntakeKey(key: string): string | undefined {
  if (!key.startsWith(RECORD_INTAKE_PREFIX)) return undefined;
  const slug = key.slice(RECORD_INTAKE_PREFIX.length);
  return RECORD_KIND_SLUG.test(slug) ? slug : undefined;
}

/** The kinds a tool's declared intake keys bring in as records (order kept, no repeats). */
export function declaredRecordKinds(keys: Iterable<string>): string[] {
  const out: string[] = [];
  for (const key of keys) {
    const slug = recordKindOfIntakeKey(key);
    if (slug && !out.includes(slug)) out.push(slug);
  }
  return out;
}

/** The type an intake key names (a member's own key, or an alias), else `undefined`. */
export function resolveIntakeType(key: string): IntakeTypeKey | undefined {
  if (recordKindOfIntakeKey(key) !== undefined) return "record";
  if (Object.hasOwn(INTAKE_TYPE_ALIASES, key)) return INTAKE_TYPE_ALIASES[key];
  return INTAKE_TYPES.find((t) => t.key === key)?.key;
}

/** Every intake key that names the same type as `key` (itself first), or just `[key]` when unknown. */
export function intakeTypeKeys(key: string): string[] {
  // A record key names ONE kind: it shares no row with another record key.
  if (recordKindOfIntakeKey(key) !== undefined) return [key];
  const type = resolveIntakeType(key);
  if (!type) return [key];
  return [
    key,
    ...[type, ...Object.keys(INTAKE_TYPE_ALIASES)].filter(
      (k) => k !== key && resolveIntakeType(k) === type
    ),
  ];
}

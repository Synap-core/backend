/**
 * The fact catalog as an AI reads it: `synap_load_skill("event-catalog")`.
 *
 * Durable-events plan, lane E3: AI authors Waits and reactions by reading the
 * catalog, so it is served through the existing teaching door instead of a new
 * tool (a tool costs every connection its definition on every session; a
 * `load_skill` ref costs nothing until it is read). One line per event type:
 * what it is about, where it goes today, whether a Wait may key on it, what a
 * trigger can filter on and the keys of its payload. `event-catalog/<prefix>`
 * narrows to the types that start with the prefix (`event-catalog/focus_session`).
 *
 * Read from `getFactCatalog()` (the code), never from a stored copy, so it
 * cannot drift from what the pod emits.
 */

// Sub-path: `@synap/events` is mocked wholesale by many suites (see
// `routers/automations.ts`); `event-types` is pure.
import {
  getFactCatalog,
  type ServedEventDefinition,
} from "@synap/events/event-types";

export const EVENT_CATALOG_REF = "event-catalog";

/** `event-catalog` or `event-catalog/<prefix>`; null for any other ref. */
export function eventCatalogPrefix(ref: string): string | null {
  if (ref === EVENT_CATALOG_REF) return "";
  if (ref.startsWith(`${EVENT_CATALOG_REF}/`))
    return ref.slice(EVENT_CATALOG_REF.length + 1);
  return null;
}

/** `key`, `key?` (optional), from a payload's JSON Schema; `…` when open. */
function payloadKeys(e: ServedEventDefinition): string {
  const schema = e.payloadSchema as {
    properties?: Record<string, unknown>;
    required?: string[];
    additionalProperties?: unknown;
  };
  const required = new Set(schema.required ?? []);
  const keys = Object.keys(schema.properties ?? {}).map((k) =>
    required.has(k) ? k : `${k}?`
  );
  const open = schema.additionalProperties !== false;
  if (keys.length === 0) return open ? "not read yet (any keys)" : "none";
  return open ? `${keys.join(", ")}, …` : keys.join(", ");
}

function line(e: ServedEventDefinition): string {
  const marks = [
    e.class,
    e.reach === "fan-out" ? "fires reactions" : "logged only",
    ...(e.waitable ? ["waitable"] : []),
  ].join(", ");
  const filter = e.filterKeys.length
    ? ` · filter: ${e.filterKeys.join(", ")}`
    : "";
  return `- \`${e.type}\` — ${e.label} [${marks}] · subject ${e.subject.type} (${e.subject.id}) · source ${e.source}${filter} · payload: ${payloadKeys(e)}`;
}

export function renderEventCatalog(prefix: string): string {
  const all = getFactCatalog().filter((e) => e.type.startsWith(prefix));
  if (all.length === 0)
    return `No event type starts with "${prefix}". Load "${EVENT_CATALOG_REF}" for all of them.`;
  const byDomain = new Map<string, ServedEventDefinition[]>();
  for (const e of all) {
    if (!byDomain.has(e.domain)) byDomain.set(e.domain, []);
    byDomain.get(e.domain)!.push(e);
  }
  const head = [
    `# Event catalog${prefix ? ` (${prefix}…)` : ""}: ${all.length} event types`,
    "",
    'Every event type the pod emits or logs. "fires reactions": automations, reactions and webhooks receive it, so a trigger can name it; "logged only": it is in the history and nothing receives it yet. "waitable": a Wait may key on it. Filter keys are the `data` keys a trigger\'s `filters` can narrow on.',
  ];
  const body = [...byDomain.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([domain, list]) =>
        `## ${domain}\n${list
          .sort((a, b) => a.type.localeCompare(b.type))
          .map(line)
          .join("\n")}`
    );
  return [...head, "", ...body].join("\n");
}

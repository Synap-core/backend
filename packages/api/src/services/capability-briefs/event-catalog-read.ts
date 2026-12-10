/**
 * The fact catalog as an AI reads it: `synap_load_skill("event-catalog")`.
 *
 * Durable-events plan, lane E3: AI authors Waits and reactions by reading the
 * catalog, so it is served through the existing teaching door instead of a new
 * tool (a tool costs every connection its definition on every session; a
 * `load_skill` ref costs nothing until it is read). One line per event type:
 * what it is about, where it goes today, whether it is reserved for event-keyed
 * Waits, what a trigger can filter on and the keys of its payload. The bare
 * ref is only the INDEX (a domain list with counts, ~1k tokens: the whole
 * catalog is ~11k); `event-catalog/<prefix>` gives the lines of the types that
 * start with the prefix (`event-catalog/focus_session`).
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
    e.reach === "fan-out"
      ? e.reachesMatcher
        ? "fires reactions"
        : "reactions only, no trigger"
      : "logged only",
    ...(e.waitable ? ["waitable"] : []),
  ].join(", ");
  const filter = e.filterKeys.length
    ? ` · filter: ${e.filterKeys.join(", ")}`
    : "";
  return `- \`${e.type}\` — ${e.label} [${marks}] · subject ${e.subject.type} (${e.subject.id}) · source ${e.source}${filter} · payload: ${payloadKeys(e)}`;
}

const LEGEND =
  'Every event type the pod emits or logs. "fires reactions": automations, reactions and webhooks receive it, so a trigger can name it; "reactions only, no trigger": reactions receive it but every door emits it with no space, so no trigger can match it; "logged only": it is in the history and nothing receives it yet. "waitable": reserved for event-keyed Waits (a Wait keys on a status move, a fact a producer posts, an answer or a proposal today). Filter keys are the `data` keys a trigger\'s `filters` can narrow on.';

/** The first segment of a type: the subject it is about (`focus_session`). */
const prefixOf = (type: string) => type.split(".")[0]!;

/** The bare ref: domains, each with its type prefixes and counts, and how to read one. */
function renderIndex(all: ServedEventDefinition[]): string {
  const byDomain = new Map<string, Map<string, number>>();
  for (const e of all) {
    const prefixes = byDomain.get(e.domain) ?? new Map<string, number>();
    prefixes.set(prefixOf(e.type), (prefixes.get(prefixOf(e.type)) ?? 0) + 1);
    byDomain.set(e.domain, prefixes);
  }
  const rows = [...byDomain.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([domain, prefixes]) => {
      const total = [...prefixes.values()].reduce((a, b) => a + b, 0);
      const list = [...prefixes.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([p, n]) => `${p} (${n})`)
        .join(", ");
      return `- **${domain}** (${total}): ${list}`;
    });
  return [
    `# Event catalog: ${all.length} event types`,
    "",
    LEGEND,
    "",
    `Load \`${EVENT_CATALOG_REF}/<prefix>\` for the lines of one prefix (\`${EVENT_CATALOG_REF}/focus_session\`): each type with its subject, where it goes, filter keys and payload keys.`,
    "",
    ...rows,
  ].join("\n");
}

export function renderEventCatalog(prefix: string): string {
  const all = getFactCatalog().filter((e) => e.type.startsWith(prefix));
  if (all.length === 0)
    return `No event type starts with "${prefix}". Load "${EVENT_CATALOG_REF}" for the index.`;
  if (prefix === "") return renderIndex(all);
  const byDomain = new Map<string, ServedEventDefinition[]>();
  for (const e of all) {
    if (!byDomain.has(e.domain)) byDomain.set(e.domain, []);
    byDomain.get(e.domain)!.push(e);
  }
  const head = [
    `# Event catalog (${prefix}…): ${all.length} event types`,
    "",
    LEGEND,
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

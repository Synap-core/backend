/**
 * WEBHOOK EVENT FILTER — which deliveries of its source start a webhook
 * automation (pollers-vs-push plan b14ac588, G1; decision D8).
 *
 * Before it, every delivery of a source started EVERY automation bound to it
 * (`match: () => true`): on the founder's pod each GitHub `check_run`,
 * `workflow_job`, `status`, `push`… started a run that ended at its first
 * switch (~220k runs on two automations), and the executor walks runs one at
 * a time, so those no-ops delayed real work.
 *
 * `triggerConfig` of a `webhook` automation, both optional:
 *   - `webhookEvents`  the sender's event types it answers to (the header
 *                      the ingress forwards: `X-GitHub-Event`, `X-Synap-Event`),
 *                      e.g. `["pull_request", "check_suite"]`;
 *   - `webhookActions` per listed event, the body `action`s it answers to,
 *                      e.g. `{ "pull_request": ["opened", "closed"] }`. An
 *                      event listed without actions answers to any action.
 * Neither set: every delivery (the behaviour before, kept for back-compat; a
 * pod-health finding names such an automation, D8). A filter set: a delivery
 * that names no event, an event not listed, or (for an event with actions)
 * an action not listed starts nothing. Checked BEFORE any run row or job.
 *
 * ONE reader for both sides: the create/update doors refuse what it cannot
 * read, and the trigger matcher (`@synap/jobs`) reads with it, so the door
 * never stores a filter the matcher would read differently.
 *
 * Pure + zero-dep.
 */

export const WEBHOOK_EVENTS_KEY = "webhookEvents" as const;
export const WEBHOOK_ACTIONS_KEY = "webhookActions" as const;
/** A filter is a short list; a longer one is a mistake, not a need. */
export const WEBHOOK_FILTER_MAX = 50;

export interface WebhookFilter {
  events: readonly string[];
  /** Per event: the actions it answers to. An event absent here: any. */
  actions: Readonly<Record<string, readonly string[]>>;
}

export type WebhookFilterRead =
  { ok: true; filter: WebhookFilter | null } | { ok: false; error: string };

const NAME_RE = /^[A-Za-z0-9_.:-]{1,100}$/;

function readNames(raw: unknown, what: string): string[] | string {
  if (!Array.isArray(raw) || raw.length === 0)
    return `${what} must be a non-empty list of names.`;
  if (raw.length > WEBHOOK_FILTER_MAX)
    return `${what} lists at most ${WEBHOOK_FILTER_MAX} names.`;
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" || !NAME_RE.test(v.trim()))
      return `${what}: ${JSON.stringify(v)} is not a name (letters, digits, _ . : -).`;
    const name = v.trim();
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * The filter of a trigger config: `null` = none set (every delivery), or the
 * reason it cannot be read. Never throws.
 */
export function readWebhookFilter(triggerConfig: unknown): WebhookFilterRead {
  const config =
    triggerConfig && typeof triggerConfig === "object"
      ? (triggerConfig as Record<string, unknown>)
      : {};
  const rawEvents = config[WEBHOOK_EVENTS_KEY];
  const rawActions = config[WEBHOOK_ACTIONS_KEY];
  if (rawEvents === undefined || rawEvents === null) {
    if (rawActions === undefined || rawActions === null)
      return { ok: true, filter: null };
    return {
      ok: false,
      error: `triggerConfig.${WEBHOOK_ACTIONS_KEY} needs triggerConfig.${WEBHOOK_EVENTS_KEY}: list the events first, e.g. ["pull_request"].`,
    };
  }
  const events = readNames(rawEvents, `triggerConfig.${WEBHOOK_EVENTS_KEY}`);
  if (typeof events === "string") return { ok: false, error: events };
  const actions: Record<string, string[]> = {};
  if (rawActions !== undefined && rawActions !== null) {
    if (typeof rawActions !== "object" || Array.isArray(rawActions))
      return {
        ok: false,
        error: `triggerConfig.${WEBHOOK_ACTIONS_KEY} must map an event to its actions, e.g. {"pull_request": ["opened", "closed"]}.`,
      };
    for (const [event, list] of Object.entries(rawActions)) {
      if (!events.includes(event))
        return {
          ok: false,
          error: `triggerConfig.${WEBHOOK_ACTIONS_KEY} names "${event}", which ${WEBHOOK_EVENTS_KEY} does not list: its actions could never match.`,
        };
      const names = readNames(
        list,
        `triggerConfig.${WEBHOOK_ACTIONS_KEY}.${event}`
      );
      if (typeof names === "string") return { ok: false, error: names };
      actions[event] = names;
    }
  }
  return { ok: true, filter: { events, actions } };
}

/** The `action` a webhook body carries (GitHub's shape), or null. */
export function webhookActionOf(body: unknown): string | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const action = (body as Record<string, unknown>).action;
  return typeof action === "string" && action.trim() ? action.trim() : null;
}

/** Whether a delivery passes the filter. No filter: every delivery does. */
export function webhookDeliveryMatches(
  filter: WebhookFilter | null,
  delivery: { event?: string | null; action?: string | null }
): boolean {
  if (!filter) return true;
  const event = delivery.event?.trim();
  if (!event || !filter.events.includes(event)) return false;
  const actions = filter.actions[event];
  if (!actions) return true;
  const action = delivery.action?.trim();
  return Boolean(action && actions.includes(action));
}

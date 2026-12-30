/**
 * WHAT ON THIS POD USES a tool: ONE derivation, read by the capability update
 * ("what breaks if this action goes", `package-updates/capability-actions`)
 * and by the setup offers ("what could this tool I just connected switch on",
 * `capabilities/setup-offers`), so the two can never disagree on who a user is.
 *
 * A user is, among the non-archived rows:
 *   - an automation whose flow has a node with `data.verbId` = one of `verbs`;
 *   - a playbook that lists one of `verbs` in its `tools` or a stage's `tools`;
 *   - a playbook that `requires` one of `capabilityKeys` (its own `requires`,
 *     or a stage's), the keys the runner's computer must have.
 *
 * One read per table, bounded by the verbs and keys. `floor` is the caller's
 * visibility predicate per table (the capability update reads pod-wide and
 * passes none; a person's read passes theirs): it is ANDed in, never replaces
 * the match.
 */

import { and, db, drizzleSql, eq, ne, or } from "@synap/database";
import { automations, playbooks } from "@synap/database/schema";
import {
  matchFilters,
  matchPattern,
} from "@synap/jobs/workers/automation-trigger-matcher.js";

type Sql = ReturnType<typeof drizzleSql>;

/**
 * What linked a user to the tool: a verb it calls, a capability key it
 * requires, or (a source rather than a tool) the arrival it is triggered by:
 * `feed` or `webhook`.
 */
export interface ProcessUserVia {
  type: "verb" | "requires" | "arrival";
  value: string;
}

export interface ProcessUser {
  kind: "automation" | "playbook";
  id: string;
  name: string;
  description: string | null;
  /** The row's own lifecycle status (never `archived`: those are skipped). */
  status: string;
  /** Every link found, a user may be linked by several. */
  via: ProcessUserVia[];
  /**
   * EVERY verb it calls (not only the asked-for ones), and whether it holds a
   * step this reader cannot classify (`opaque`: any automation node that is
   * neither inert nor a verb call, and ANY playbook: a playbook is an agent
   * run whose pod writes are not bounded by its tools list). What "does it
   * only read" is judged on.
   */
  calls: { verbs: string[]; opaque: boolean };
}

/** Automation node types that do nothing to the world by themselves. */
const INERT_NODE_TYPES = new Set(["trigger", "condition", "delay"]);

function automationCalls(flow: unknown): ProcessUser["calls"] {
  const nodes = (flow as { nodes?: unknown })?.nodes;
  const verbs = new Set<string>();
  let opaque = !Array.isArray(nodes);
  for (const n of Array.isArray(nodes) ? nodes : []) {
    const node = n as { type?: unknown; data?: { verbId?: unknown } } | null;
    const verbId = node?.data?.verbId;
    if (typeof verbId === "string" && verbId) verbs.add(verbId);
    else if (!INERT_NODE_TYPES.has(String(node?.type))) opaque = true;
  }
  return { verbs: [...verbs], opaque };
}

export interface ProcessUsersFloor {
  automations?: Sql;
  playbooks?: Sql;
}

const stringsOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export async function findProcessUsers(input: {
  verbs: string[];
  capabilityKeys?: string[];
  floor?: ProcessUsersFloor;
}): Promise<ProcessUser[]> {
  const verbs = [...new Set(input.verbs)];
  const keys = [...new Set(input.capabilityKeys ?? [])];
  if (verbs.length === 0 && keys.length === 0) return [];

  const [autos, books] = await Promise.all([
    verbs.length === 0
      ? []
      : db
          .select({
            id: automations.id,
            name: automations.name,
            description: automations.description,
            status: automations.status,
            flow: automations.flowDefinition,
          })
          .from(automations)
          .where(
            and(
              ne(automations.status, "archived"),
              input.floor?.automations,
              or(
                ...verbs.map(
                  (n) =>
                    drizzleSql`${automations.flowDefinition} @> ${JSON.stringify({ nodes: [{ data: { verbId: n } }] })}::jsonb`
                )
              )
            )
          ),
    db
      .select({
        id: playbooks.id,
        name: playbooks.name,
        description: playbooks.description,
        status: playbooks.status,
        tools: playbooks.tools,
        requires: playbooks.requires,
        stages: playbooks.stages,
      })
      .from(playbooks)
      .where(
        and(
          ne(playbooks.status, "archived"),
          input.floor?.playbooks,
          or(
            ...verbs.flatMap((n) => [
              drizzleSql`${playbooks.tools} @> ${JSON.stringify([n])}::jsonb`,
              drizzleSql`${playbooks.stages} @> ${JSON.stringify([{ tools: [n] }])}::jsonb`,
            ]),
            ...keys.flatMap((k) => [
              drizzleSql`${playbooks.requires} @> ${JSON.stringify([k])}::jsonb`,
              drizzleSql`${playbooks.stages} @> ${JSON.stringify([{ requires: [k] }])}::jsonb`,
            ])
          )
        )
      ),
  ]);

  const out: ProcessUser[] = [];
  for (const a of autos) {
    const nodes = (a.flow as { nodes?: Array<{ data?: { verbId?: unknown } }> })
      ?.nodes;
    const via = verbs
      .filter((n) => (nodes ?? []).some((node) => node?.data?.verbId === n))
      .map((value): ProcessUserVia => ({ type: "verb", value }));
    if (via.length > 0)
      out.push({
        kind: "automation",
        id: a.id,
        name: a.name,
        description: a.description ?? null,
        status: a.status,
        via,
        calls: automationCalls(a.flow),
      });
  }
  for (const p of books) {
    const stages = Array.isArray(p.stages)
      ? (p.stages as Array<{ tools?: unknown; requires?: unknown }>)
      : [];
    const tools = stringsOf(p.tools);
    const requires = stringsOf(p.requires);
    const via: ProcessUserVia[] = [
      ...verbs
        .filter(
          (n) =>
            tools.includes(n) ||
            stages.some((s) => stringsOf(s?.tools).includes(n))
        )
        .map((value): ProcessUserVia => ({ type: "verb", value })),
      ...keys
        .filter(
          (k) =>
            requires.includes(k) ||
            stages.some((s) => stringsOf(s?.requires).includes(k))
        )
        .map((value): ProcessUserVia => ({ type: "requires", value })),
    ];
    if (via.length > 0)
      out.push({
        kind: "playbook",
        id: p.id,
        name: p.name,
        description: p.description ?? null,
        status: p.status,
        via,
        calls: {
          verbs: [
            ...new Set([
              ...tools,
              ...stages.flatMap((s) => stringsOf(s?.tools)),
            ]),
          ],
          opaque: true,
        },
      });
  }
  return out;
}

/** A source whose arrivals trigger automations: a followed feed, or an incoming webhook. */
export type ArrivalSource =
  | {
      kind: "feed";
      /** The caller's subscriptions to the source (what a feed event names). */
      subscriptions: ReadonlyArray<{ id: string; feedId: string }>;
    }
  | { kind: "webhook"; webhookSourceId: string };

/** The event a fetched feed item writes (`entity-extract-worker`). */
const FEED_ARRIVAL_EVENT = "feed.new_item.completed";

/** The filter keys that say WHICH feed an arrival came from. */
const FEED_SOURCE_FILTER_KEYS = ["subscriptionId", "feedId"] as const;

/**
 * Whether an event automation's filters admit an arrival from THIS feed. Only
 * the keys that name a feed are judged against the source's own subscriptions
 * (the matcher's own `matchFilters`): a filter on the item (its topic, its
 * score) narrows the arrivals but leaves them this source's. No such key = a
 * rule for any feed, which this source's arrivals trigger too.
 */
function feedFiltersAdmit(
  filters: Record<string, unknown> | undefined,
  subscriptions: ReadonlyArray<{ id: string; feedId: string }>
): boolean {
  const named = Object.fromEntries(
    Object.entries(filters ?? {}).filter(([k]) =>
      (FEED_SOURCE_FILTER_KEYS as readonly string[]).includes(k)
    )
  );
  if (Object.keys(named).length === 0) return true;
  return subscriptions.some((s) =>
    matchFilters({ subscriptionId: s.id, feedId: s.feedId }, named)
  );
}

/**
 * WHAT IS TRIGGERED BY a source's arrivals: the automations (not archived)
 * whose trigger is an arrival from THIS source or from this kind of source.
 * The sibling of {@link findProcessUsers} (same `ProcessUser` shape, same
 * `floor`), so the setup offers read both through one derivation.
 *
 *   webhook  a `webhook` trigger bound to the source (`webhookSubscriptionId`,
 *            what the doors set from a declared `webhookSource` name);
 *   feed     an `event` trigger whose pattern covers `feed.new_item.completed`
 *            and names the `feed` family (a bare `*` is not a feed rule), whose
 *            filters do not exclude this source's subscriptions.
 *
 * A playbook has no trigger of its own: only automations are found here.
 */
export async function findArrivalUsers(input: {
  source: ArrivalSource;
  floor?: ProcessUsersFloor;
}): Promise<ProcessUser[]> {
  const { source } = input;
  const bySource =
    source.kind === "webhook"
      ? and(
          eq(automations.triggerType, "webhook"),
          drizzleSql`${automations.triggerConfig}->>'webhookSubscriptionId' = ${source.webhookSourceId}`
        )
      : and(
          eq(automations.triggerType, "event"),
          drizzleSql`${automations.triggerConfig}->>'eventPattern' like 'feed.%'`
        );
  const rows = await db
    .select({
      id: automations.id,
      name: automations.name,
      description: automations.description,
      status: automations.status,
      flow: automations.flowDefinition,
      triggerConfig: automations.triggerConfig,
    })
    .from(automations)
    .where(
      and(
        ne(automations.status, "archived"),
        input.floor?.automations,
        bySource
      )
    );
  const value = source.kind === "webhook" ? "webhook" : "feed";
  return rows
    .filter(
      (a) =>
        source.kind === "webhook" ||
        (matchPattern(FEED_ARRIVAL_EVENT, a.triggerConfig?.eventPattern) &&
          feedFiltersAdmit(a.triggerConfig?.filters, source.subscriptions))
    )
    .map((a): ProcessUser => ({
      kind: "automation",
      id: a.id,
      name: a.name,
      description: a.description ?? null,
      status: a.status,
      via: [{ type: "arrival", value }],
      calls: automationCalls(a.flow),
    }));
}

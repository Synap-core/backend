/**
 * The values the pod itself adds to an automation when it stores it. A
 * definition leaves them out, so a stored row that differs from its definition
 * only by them was not edited by anyone. THE one list, for every "did a person
 * change this automation?" reader:
 *
 *   triggerConfig.timezone               its owner's zone, on a config that
 *                                        names none (`withCronTimezone`)
 *   triggerConfig.webhookSubscriptionId  the space's source of the declared
 *                                        `webhookSource.name`
 *                                        (`bindWebhookSourceDeclaration`, and
 *                                        `bindDeclaringAutomations` later)
 *   a skill node's skillId               its `skillName`, resolved at save
 *   a playbook_run node's playbookId     its `playbookName`, resolved at save
 *
 * Each counts only while the definition leaves it out. A value a person set
 * there reads as the pod's too, and is still safe: the update door keeps the
 * row's zone, and rebinds a declared source by its name.
 */
import { deepEqual } from "../capabilities/market-source.js";

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : null;

/**
 * `live` without `key`, when `defined` leaves that key out. A key set to
 * `undefined` is left out: a compiled schedule with no zone carries one
 * (`toBackendTrigger`), and it is never stored.
 */
function drop(live: Bag, defined: Bag, key: string): Bag {
  if (defined[key] !== undefined || !(key in live)) return live;
  const { [key]: _podDerived, ...rest } = live;
  return rest;
}

function sameTriggerConfig(live: unknown, defined: unknown): boolean {
  const l = bag(live);
  const d = bag(defined);
  if (!l || !d) return deepEqual(live, defined);
  let rest = drop(l, d, "timezone");
  if (d.webhookSource) rest = drop(rest, d, "webhookSubscriptionId");
  return deepEqual(rest, d);
}

/** node type → [the name a definition writes, the id the pod adds]. */
const RESOLVED_BY_NAME: Readonly<Record<string, readonly [string, string]>> = {
  skill: ["skillName", "skillId"],
  playbook_run: ["playbookName", "playbookId"],
};

function sameFlow(live: unknown, defined: unknown): boolean {
  const l = bag(live);
  const d = bag(defined);
  if (!l || !d || !Array.isArray(l.nodes) || !Array.isArray(d.nodes)) {
    return deepEqual(live, defined);
  }
  const definedNodes = d.nodes as unknown[];
  const nodes = (l.nodes as unknown[]).map((node, i) => {
    const n = bag(node);
    const data = bag(n?.data);
    const definedData = bag(bag(definedNodes[i])?.data);
    const keys = RESOLVED_BY_NAME[String(n?.type)];
    if (!n || !data || !definedData || !keys || !definedData[keys[0]]) {
      return node;
    }
    return { ...n, data: drop(data, definedData, keys[1]) };
  });
  return deepEqual({ ...l, nodes }, d);
}

/** Is this stored field its definition's, but for what the pod adds itself? */
export function sameAutomationField(
  field: string,
  live: unknown,
  defined: unknown
): boolean {
  if (field === "triggerConfig") return sameTriggerConfig(live, defined);
  if (field === "flowDefinition") return sameFlow(live, defined);
  return deepEqual(live, defined);
}

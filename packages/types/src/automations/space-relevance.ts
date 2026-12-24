/**
 * Whether a reaction (an automation) is USED IN a space — THE one rule a
 * space's own views (its map's `automations.list`, the Process read's
 * "automations outside any process") list automations by. The pod view (pod
 * admin's `/automations`, Hub `GET /automations`, `synap_list_automations`)
 * lists every automation and does not read it; the trigger matcher does not
 * read it either (a pod-wide rule fires in every space it may, whether or not
 * a space's views show it).
 *
 * "Used" means the space DECLARES what the reaction acts on, never that a
 * kind is merely usable there (founder decision abed5847, 9 Dec 2026: every
 * pod kind is usable in every space, which is why a space's map filled with
 * unrelated pod-level automations). The rule, in order:
 *
 *   home   the automation's own space is this space: always used.
 *   kind   a POD-LEVEL one (no space) whose trigger WATCHES one of the
 *          space's declared kinds (`SpaceFacts.declaredKinds`).
 *   scope  a POD-LEVEL one whose trigger is scoped to a project, an entity or
 *          a channel homed in this space.
 *
 * Anything else — a cron, a manual or a webhook rule with no kind, a rule
 * watching a kind the space does not declare, an archived pod-level rule, or
 * another space's own rule — is not used here: it belongs to the pod view.
 *
 * It reads ONLY what the trigger declares (`triggerConfig`, or the flow's own
 * `flowDefinition.triggerConfig`, as `automationTriggerSummary` reads the
 * pattern): `filters.profileSlug` (a literal, `$eq` or `$in`, the grammar of
 * `./filter-operators.ts`; any other operator watches no fixed kind), the
 * capture filter `profileSlug`, and the rule scope `projectId` / `entityId` /
 * `channelId`. It never walks the flow's steps.
 *
 * Two legs of the final state wait for what they need and are NOT read yet:
 *   (b) a reaction that STARTS a playbook of the space waits for the typed
 *       `effect` column (decision db0b1049): `SpaceFacts.playbookIds`;
 *   (d) a reaction that writes a store the space declares waits for the data
 *       contract on every flow (decision 4af79841): `SpaceFacts.storeKeys`.
 * The facts take them as optional inputs so their readers can fill them
 * first; until a leg is written here, filling them changes nothing.
 *
 * Pure and dependency-free: the server reads the facts once per space
 * (`@synap/api` `services/automations/space-relevance.ts`), and any reader of
 * an automation row can ask the same question.
 */
import { isTriggerFilterOperatorObject } from "./filter-operators.js";

/** What a reaction declares about where it acts: its row, never its steps. */
export interface ReactionDecl {
  /** Its own space; null = a pod-level automation. */
  workspaceId: string | null;
  status?: string | null;
  triggerType?: string | null;
  triggerConfig?: unknown;
  /** `flowDefinition.triggerConfig` ONLY (an event rule may keep its trigger there). */
  flowTriggerConfig?: unknown;
}

/** What a space declares, read once per space. */
export interface SpaceFacts {
  workspaceId: string;
  /**
   * The kinds the space declares: its `intent.produces`, the kinds homed in
   * it, and the subject and output kinds of the playbooks homed in or shared
   * with it (never a pod-wide one's). Never "every kind usable here".
   */
  declaredKinds: ReadonlySet<string>;
  /** Of the scope ids the reactions name, those homed in this space. */
  homedProjectIds: ReadonlySet<string>;
  homedEntityIds: ReadonlySet<string>;
  homedChannelIds: ReadonlySet<string>;
  /** Leg (b), not read yet: the playbooks homed in or shared with the space. */
  playbookIds?: ReadonlySet<string>;
  /** Leg (d), not read yet: the stores the space declares. */
  storeKeys?: ReadonlySet<string>;
}

/** Why a reaction is used in a space. */
export type ReactionUse = "home" | "kind" | "scope";

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

/** The trigger configs a reaction declares: its own, then its flow's. */
function triggerConfigs(decl: ReactionDecl): Record<string, unknown>[] {
  return [recordOf(decl.triggerConfig), recordOf(decl.flowTriggerConfig)];
}

/**
 * The kinds a filter value names: a literal string, `{ $eq }` or `{ $in }`
 * (only those keys). Anything else names no fixed kind.
 */
function kindsNamed(value: unknown): string[] {
  if (typeof value === "string") return value ? [value] : [];
  if (!isTriggerFilterOperatorObject(value)) return [];
  const ops = value as Record<string, unknown>;
  if (Object.keys(ops).some((k) => k !== "$eq" && k !== "$in")) return [];
  const out: string[] = [];
  if (typeof ops.$eq === "string" && ops.$eq) out.push(ops.$eq);
  if (Array.isArray(ops.$in))
    for (const v of ops.$in) if (typeof v === "string" && v) out.push(v);
  return out;
}

/** The kinds a reaction's trigger watches (`filters.profileSlug`, the capture `profileSlug`). */
export function reactionWatchedKinds(decl: ReactionDecl): string[] {
  const out = new Set<string>();
  for (const config of triggerConfigs(decl)) {
    for (const k of kindsNamed(recordOf(config.filters).profileSlug))
      out.add(k);
    for (const k of kindsNamed(config.profileSlug)) out.add(k);
  }
  return [...out];
}

/** The rule scope a reaction's trigger declares (`projectId`, `entityId`, `channelId`). */
export function reactionScopeIds(decl: ReactionDecl): {
  projectIds: string[];
  entityIds: string[];
  channelIds: string[];
} {
  const pick = (key: string) => [
    ...new Set(
      triggerConfigs(decl).flatMap((c) =>
        typeof c[key] === "string" && c[key] ? [c[key] as string] : []
      )
    ),
  ];
  return {
    projectIds: pick("projectId"),
    entityIds: pick("entityId"),
    channelIds: pick("channelId"),
  };
}

/** Why `decl` is used in the space `facts` describe; null = it is not. */
export function reactionUsedIn(
  decl: ReactionDecl,
  facts: SpaceFacts
): ReactionUse | null {
  if (decl.workspaceId !== null) {
    return decl.workspaceId === facts.workspaceId ? "home" : null;
  }
  if (decl.status === "archived") return null;
  if (reactionWatchedKinds(decl).some((k) => facts.declaredKinds.has(k)))
    return "kind";
  const scope = reactionScopeIds(decl);
  if (
    scope.projectIds.some((id) => facts.homedProjectIds.has(id)) ||
    scope.entityIds.some((id) => facts.homedEntityIds.has(id)) ||
    scope.channelIds.some((id) => facts.homedChannelIds.has(id))
  )
    return "scope";
  return null;
}

/**
 * EVERY SERVED DOOR WITH ITS RULE ("one decision point", step 1), read from
 * the served app, never from a text search. Read by the generator of
 * `docs/reference/doors.json` and by the tripwire `doors-have-a-rule`; no
 * request path imports it.
 *
 * A door's rule is the one written beside it (`door-rule.ts`), else a DERIVED
 * default. A default is given only when what exists today proves the whole
 * rule, the target included; every other door has `rule: null` and sits on the
 * shrink-only list. What is known about it is still reported (`class`, `key`,
 * `base`, `governs`), so whoever writes the rule starts from it.
 *
 * Why these facts are NOT enough for a default, each read in the code:
 *  - `workspaceProcedure` proves a seat in the space, not that the action acts
 *    on the space: `notifCenter.getPrefs` reads the caller's own row there;
 *  - `credentialProcedure` proves a recent sign-in, not a person: a request
 *    with no device session passes it (`assertFreshAuthentication`);
 *  - an admin action that takes an input may name a record, and an admin
 *    mutation may act on something smaller than the pod
 *    (`onboarding.startFirstSession`);
 *  - `PERSON(…)` bounds a key, not the target: `GET /personalities` also
 *    returns the pod-wide ones;
 *  - `brief.governance` names the gate's subject and action, not the input
 *    that holds the record's id.
 */

import { BUILT_IN_REACTIONS } from "@synap/jobs/utils/reactions.js";
import { READ_ONLY_NODE_TYPES } from "@synap/jobs/workers/node-effects.js";
import {
  apiKeyMiddleware,
  apiKeyProcedure,
} from "../middleware/api-key-auth.js";
import { coreRouter } from "../root.js";
import { hubAuthSkipped } from "../routers/hub-protocol/_middleware/auth-skip.js";
import { hubProtocolRouter } from "../routers/hub-protocol/index.js";
import { toOpenApiPath } from "../routers/hub-protocol/rest/_codecs/_register.js";
import { hubProtocolRestApp } from "../routers/hub-protocol-rest.js";
import {
  definedToolNames,
  toolDefinition,
  type ToolDefinition,
} from "../routers/mcp/define-tool.js";
import { REACTION_EFFECT_DOORS } from "../services/reactions/effect-doors.js";
import {
  FLOW_NODE_TYPES,
  FLOW_OUTPUT_TYPES,
  OUTPUT_STEP_DOORS,
} from "../services/automations/validate-flow.js";
import {
  credentialProcedure,
  podAdminProcedure,
  podProcedure,
  protectedProcedure,
  publicProcedure,
  workspaceMutationProcedure,
  workspaceProcedure,
} from "../trpc.js";
import {
  hubDoorOf,
  type DoorClass,
  type DoorKey,
  type DoorRule,
} from "./door-rule.js";
import {
  GRANT_SAFE_TRPC_QUERIES,
  TRPC_KEY_MUTATION_DOORS,
  hubRouteClass,
} from "./grant-door-fence.js";

/** `hub action`: a tRPC action of the Hub's own router (`/api/hub/trpc`). */
export const DOOR_KINDS = [
  "app action",
  "hub action",
  "hub route",
  "ai tool",
  "automation step",
  "reaction effect",
] as const;
export type DoorKind = (typeof DOOR_KINDS)[number];

export interface Door {
  kind: DoorKind;
  name: string;
  /** Null: no rule yet, so the door is on the list. */
  rule: DoorRule | null;
  /** Written beside the door, or derived. Null with no rule. */
  from: "written" | "derived" | null;
  // ── What is known without a rule ──
  /** Null: a step or an effect, which no key calls. */
  key: DoorKey | null;
  class?: DoorClass;
  /** An app action's base procedure. */
  base?: string;
  /** The governed act a tool names today (`brief.governance`). */
  governs?: string;
}

function door(
  facts: Omit<Door, "rule" | "from">,
  written: DoorRule | undefined,
  derived: DoorRule | null
): Door {
  const rule = written ?? derived;
  return {
    ...facts,
    ...(rule ? { class: rule.class } : {}),
    rule,
    from: written ? "written" : derived ? "derived" : null,
  };
}

// ── App actions ─────────────────────────────────────────────────────────────

interface ProcedureDef {
  type?: string;
  middlewares: readonly unknown[];
  meta?: { door?: DoorRule };
}
const defOf = (p: unknown) => (p as { _def: ProcedureDef })._def;

const BASES = {
  publicProcedure,
  protectedProcedure,
  credentialProcedure,
  podProcedure,
  podAdminProcedure,
  workspaceProcedure,
  workspaceMutationProcedure,
  apiKeyProcedure,
};

/** The most specific base whose whole chain the procedure starts with. */
function baseOf(def: ProcedureDef): { name: string; length: number } | null {
  let best: { name: string; length: number } | null = null;
  for (const [name, base] of Object.entries(BASES)) {
    const chain = defOf(base).middlewares;
    if (
      chain.length > (best?.length ?? 0) &&
      chain.every((m, i) => def.middlewares[i] === m)
    )
      best = { name, length: chain.length };
  }
  return best;
}

const KEY_MIDDLEWARES = (
  apiKeyMiddleware as unknown as { _middlewares: unknown[] }
)._middlewares;

function actionKey(path: string, def: ProcedureDef): DoorKey {
  if (!def.middlewares.some((m) => KEY_MIDDLEWARES.includes(m))) return "none";
  if (def.type === "query")
    return GRANT_SAFE_TRPC_QUERIES.has(path) ? "seamed" : "refused";
  return TRPC_KEY_MUTATION_DOORS[path]?.bound ?? "refused";
}

/** Every action of a served router. */
export function actionDoors(
  router: unknown,
  kind: "app action" | "hub action"
): Door[] {
  const { procedures } = (
    router as { _def: { procedures: Record<string, unknown> } }
  )._def;
  return Object.entries(procedures).map(([name, p]) => {
    const def = defOf(p);
    const base = baseOf(def);
    // The base, then the resolver: no input names a record, nothing else is
    // checked on the way.
    const bare = def.middlewares.length === (base?.length ?? 0) + 1;
    const isQuery = def.type === "query";
    const admin = base?.name === "podAdminProcedure";
    return door(
      {
        kind,
        name,
        key: actionKey(name, def),
        ...(base ? { base: base.name } : {}),
        ...(admin
          ? { class: "admin" as const }
          : isQuery
            ? { class: "read" as const }
            : {}),
      },
      def.meta?.door,
      admin && isQuery && bare
        ? { class: "admin", target: { on: "pod" }, asksFirst: "go ahead" }
        : null
    );
  });
}

// ── Hub routes ──────────────────────────────────────────────────────────────

/** Swagger UI: mounted late and outside production only, not an API route. */
const DEV_ONLY = new Set(["GET /docs"]);

/** Every route of a Hub app (middleware and wildcards are not doors). */
export function hubRouteDoors(app: {
  routes: ReadonlyArray<{ method: string; path: string; handler: unknown }>;
}): Door[] {
  const written = new Map<string, DoorRule | undefined>();
  const routes = new Map<string, { method: string; path: string }>();
  for (const { method, path, handler } of app.routes) {
    if (method === "ALL" || path.includes("*")) continue;
    const name = `${method} ${toOpenApiPath(path)}`;
    if (DEV_ONLY.has(name)) continue;
    routes.set(name, { method, path: toOpenApiPath(path) });
    written.set(name, hubDoorOf(handler) ?? written.get(name));
  }
  return [...routes].map(([name, { method, path }]) => {
    const params = path.match(/\{[^}]+\}/g) ?? [];
    const concrete = path.replace(/\{[^}]+\}/g, "x");
    // No credential is read there: `open` needs its reason, which is written.
    // The calendar feed's token read is skipped by its `.ics` ending, which
    // only an address that ends in a parameter can take.
    const ends = path.endsWith("}") ? ["", ".ics"] : [""];
    const signedIn = !ends.some((end) =>
      hubAuthSkipped(`/api/hub${concrete}${end}`)
    );
    const cls = hubRouteClass(method, concrete);
    const known: DoorClass | undefined = !signedIn
      ? undefined
      : cls === "read"
        ? "read"
        : cls === "destructive"
          ? "person-only"
          : undefined;
    // The address names one thing, a space; a POST read may name more in its
    // body.
    const spaceOnly =
      params.length === 1 &&
      params[0] === "{workspaceId}" &&
      (method === "GET" || cls === "destructive");
    return door(
      {
        kind: "hub route",
        name,
        key: signedIn ? cls : "none",
        ...(known ? { class: known } : {}),
      },
      written.get(name),
      spaceOnly && (known === "read" || known === "person-only")
        ? { class: known, target: { on: "space", field: "workspaceId" } }
        : null
    );
  });
}

// ── AI tools ────────────────────────────────────────────────────────────────

export function toolDoor(
  def: Pick<
    ToolDefinition,
    "name" | "access" | "annotations" | "brief" | "door"
  >
): Door {
  const governs = def.brief?.governance;
  return door(
    {
      kind: "ai tool",
      name: def.name,
      key: def.access.bound,
      ...(def.annotations?.readOnlyHint === true
        ? { class: "read" as const }
        : governs
          ? { class: "governed" as const }
          : {}),
      ...(governs
        ? { governs: `${governs.subjectType}.${governs.action}` }
        : {}),
    },
    def.door,
    null
  );
}

// ── Automation steps and built-in reactions ─────────────────────────────────

/** Every step kind; an `output` step is one door per thing it writes. */
function stepDoors(): Door[] {
  const step = (name: string, rule?: DoorRule) =>
    door(
      {
        kind: "automation step",
        name,
        key: null,
        ...(READ_ONLY_NODE_TYPES.has(name) ? { class: "read" as const } : {}),
      },
      rule,
      null
    );
  return [
    ...FLOW_NODE_TYPES.filter((t) => t !== "output").map((t) => step(t)),
    ...FLOW_OUTPUT_TYPES.map((t) => step(`output:${t}`, OUTPUT_STEP_DOORS[t])),
  ];
}

/** `rules` and `effects` are the served ones unless a test passes its own. */
export function effectDoors(
  rules: Partial<Record<string, DoorRule>> = REACTION_EFFECT_DOORS,
  effects: readonly string[] = BUILT_IN_REACTIONS.map((r) => r.do.effect)
): Door[] {
  return [...new Set(effects)].map((name) =>
    door({ kind: "reaction effect", name, key: null }, rules[name], null)
  );
}

/** Every door the pod serves, by kind, then by name. */
export function servedDoors(): Door[] {
  const byName = (a: Door, b: Door) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  return [
    actionDoors(coreRouter, "app action"),
    actionDoors(hubProtocolRouter, "hub action"),
    hubRouteDoors(hubProtocolRestApp),
    definedToolNames().map((n) => toolDoor(toolDefinition(n)!)),
    stepDoors(),
    effectDoors(),
  ].flatMap((doors) => doors.sort(byName));
}

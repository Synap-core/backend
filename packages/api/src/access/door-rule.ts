/**
 * WHAT A DOOR DECLARES: which record it acts on, and what kind of act it is
 * ("one decision point", step 1). A door is an app action, a Hub route, an AI
 * tool, an automation step kind or a built-in reaction's effect.
 *
 * It refuses nothing: an inventory (`door-inventory.ts`,
 * `docs/reference/doors.json`), and what `door-report.ts` counts at run time
 * (`decide-door.ts`). It is not `door.ts`, which answers "may this principal
 * read / write this target".
 *
 * The rule is written BESIDE its door:
 *  - an app action:  `podProcedure.meta(doorMeta({ … })).mutation(…)`
 *  - a Hub route:    `app.post("/x/:id", hubDoor({ … }), handler)`
 *  - an AI tool:     `defineTool({ door: { … }, access, … })`
 *  - an output step: `OUTPUT_STEP_DOORS` (`services/automations/validate-flow.ts`)
 *
 * This file imports types only, so any router can import it.
 */

import type { MiddlewareHandler } from "hono";
import type {
  HubRouteClass,
  McpToolDoor,
  TrpcWriteDoor,
} from "./grant-door-fence.js";

/** What kind of act a door does. The words of the roles table; no new ones. */
export type DoorAct =
  | "record.change"
  | "record.delete"
  | "message.post"
  | "comment.create"
  | "session.start"
  | "ask.answer"
  | "proposal.approve"
  | "space.manage";

/** What a door acts on. `field` is the input (or path parameter) naming it. */
export type DoorTarget =
  /** One stored row of `table`; `list` when `field` holds many ids. */
  | { on: "row"; table: string; field: string; list?: true }
  /** One stored row of the kind the input `kindField` names. */
  | { on: "row"; kindField: string; field: string }
  | { on: "space"; field: string }
  /** The caller's own: their key, their settings. */
  | { on: "own" }
  | { on: "pod" };

/** What the door does in a session that asks first. */
export type DoorAsksFirst = "propose" | "refuse" | "go ahead";

/** A rule as it is written beside a door. */
export type DoorRule = {
  target: DoorTarget;
  /** Only where the door differs from its class ({@link asksFirstOf}). */
  asksFirst?: DoorAsksFirst;
} & (
  | {
      /**
       * `bookkeeping`: a run's own progress. `person-only`: an AI or a key is
       * refused. `admin`: a pod admin.
       */
      class: "read" | "bookkeeping" | "person-only" | "admin";
      act?: DoorAct;
    }
  /** Goes through the approval gate; may become a request. */
  | { class: "governed"; act: DoorAct }
  /** No sign-in, with its reason (a signed webhook, a public form). */
  | { class: "open"; reason: string; act?: DoorAct }
);

export type DoorClass = DoorRule["class"];

/**
 * The key class a door has today, in the words of the fence that rules on it
 * (`grant-door-fence.ts`). `none`: no key reaches it. Derived, never written.
 */
export type DoorKey =
  "none" | HubRouteClass | TrpcWriteDoor["bound"] | McpToolDoor["bound"];

/** In a session that asks first: the rule's own word, else its class's. */
export function asksFirstOf(rule: DoorRule): DoorAsksFirst {
  if (rule.asksFirst) return rule.asksFirst;
  if (rule.class === "governed") return "propose";
  return rule.class === "read" || rule.class === "bookkeeping"
    ? "go ahead"
    : "refuse";
}

/**
 * An app action's rule, for `.meta(…)`. The router's meta type stays tRPC's
 * own `object`: typing it there would rewrite every action's generated type.
 */
export const doorMeta = (door: DoorRule): { door: DoorRule } => ({ door });

const HUB_DOOR = Symbol("hubDoor");

/** A Hub route's rule: a handler that only carries it, before the route's own. */
export function hubDoor(rule: DoorRule): MiddlewareHandler {
  const carrier: MiddlewareHandler = (_c, next) => next();
  return Object.defineProperty(carrier, HUB_DOOR, { value: rule });
}

/** The rule a registered Hub handler carries, if it is a {@link hubDoor}. */
export function hubDoorOf(handler: unknown): DoorRule | undefined {
  return (handler as Record<symbol, DoorRule | undefined> | null)?.[HUB_DOOR];
}

/**
 * Which diagnose modes a key the grant FENCES may use, and what it is told
 * when it asks one it may not. ONE table, derived from the two grammars the
 * service answers (`CLASS_VALUES`, `FlowType`); the test
 * (`fenced-modes.test.ts`) fails when a class or flow
 * type is missing from it, so a new mode forces a decision here.
 *
 * A mode is `allowed` only when EVERY query in it goes through the key's
 * grant (`grantReadPredicate`, `sessionReadableWhere`), never on the person's
 * `userVisibleWhere` floor alone. `subject` is the grant subject that mode
 * reads: a key that holds no `<subject>.read` is told the answer is WITHHELD,
 * never given a count of 0 (an empty read and an unreadable one differ).
 *
 * Hub `POST /diagnose` and MCP `synap_diagnose` both call `diagnoseRouter`
 * and nothing else of the diagnose service, so they cannot differ.
 */
import type { KeyGrant } from "@synap/database";
import { HEALTH_READ_PERMISSION } from "../access-requests/decider.js";
import { covers } from "@synap-core/types/grants";
import type { DiagnoseClass } from "./types.js";
import type { FlowType } from "../runs/types.js";

export type FencedMode =
  | { readonly allowed: true; readonly subject: string | null }
  | {
      readonly allowed: false;
      readonly reads: string;
      /**
       * The NAMED permission that opens this mode to a fenced key that holds
       * it (Approvals v2 wave 1: a refusal names a permission an agent can
       * ask for). Absent = no permission opens it yet.
       */
      readonly permission?: string;
    };

export const FENCED_CLASS_MODES: Record<DiagnoseClass, FencedMode> = {
  proposal: { allowed: true, subject: "proposal" },
  session: { allowed: true, subject: "session" },
  // Reads nothing: it answers that an entity is diagnosed by id.
  entity: { allowed: true, subject: null },
  agent: {
    allowed: false,
    reads:
      "the agent roster and each agent's whole record (a partial scorecard would read as the agent's quality)",
  },
  capability: {
    allowed: false,
    reads: "the pod's capability posture, which no grant bounds",
  },
  run: {
    allowed: false,
    reads: "the footprint of every automation and playbook run on the pod",
  },
  workspace: {
    allowed: false,
    reads: "every workspace on the pod (the landscape)",
  },
  usage: {
    allowed: false,
    reads: "API usage per key and client across the pod",
  },
  // Pod health sections (plan 8e355eba W1, Q8 default): every metric reads
  // the whole pod.
  // Opened by the named permission `health.read` (Approvals v2 wave 1),
  // read through `holdsHealthRead`; the floor stays the pod admin.
  work: {
    allowed: false,
    reads: "pod-wide health numbers, which no grant bounds yet",
    permission: HEALTH_READ_PERMISSION,
  },
  reactions: {
    allowed: false,
    reads: "pod-wide health numbers, which no grant bounds yet",
    permission: HEALTH_READ_PERMISSION,
  },
};

export const FENCED_FLOW_TYPES: Record<FlowType, FencedMode> = {
  session: { allowed: true, subject: "session" },
  playbook: { allowed: true, subject: "playbook" },
  automation: {
    allowed: false,
    reads: "automation runs, which are not bounded by a grant yet",
  },
  capture: { allowed: false, reads: "capture runs across the pod" },
  capability: { allowed: false, reads: "capability runs across the pod" },
  chat: { allowed: false, reads: "chat turns across the pod" },
  agent_write: { allowed: false, reads: "every agent's writes across the pod" },
};

/**
 * Does this grant hold the named permission `health.read` (Approvals v2
 * wave 1: a health section is opened by a permission an agent can ASK for,
 * never by "full access")? Only a pattern that NAMES the subject counts
 * (`health.read`, `health`), never a bare `*`: a key pinned to one space with
 * `*` was never asked about pod-wide numbers (the same reading as a door's
 * named permission, `namedPermissionPermits`). The numbers are pod-wide, so a
 * scope's space pin does not narrow it; the floor stays the pod admin.
 */
export function holdsHealthRead(grant: KeyGrant): boolean {
  return grant.scopes.some((scope) =>
    scope.permissions.some((p) => {
      if (p.split(".")[0] !== "health") return false;
      try {
        return covers(p, HEALTH_READ_PERMISSION);
      } catch {
        return false;
      }
    })
  );
}

/** What a fenced key CAN diagnose, derived from the two tables. */
export function fencedAvailable(): string[] {
  const names = (rec: Record<string, FencedMode>) =>
    Object.entries(rec)
      .filter(([, m]) => m.allowed)
      .map(([k]) => k);
  return [
    "a space its grant names (pass its id)",
    ...names(FENCED_CLASS_MODES).map((t) => `type "${t}"`),
    ...names(FENCED_FLOW_TYPES).map((f) => `flowType "${f}"`),
    "no arguments (a summary over what the key reads)",
  ];
}

/**
 * The refusal for a mode the key may not use: which mode, why, what it may,
 * and the named permission to ask for when one opens it.
 */
export function diagnoseModeRefusal(
  mode: string,
  reads: string,
  permission?: string
): string {
  const ask = permission
    ? ` A key that holds '${permission}' reads it: ask the person for '${permission}' (one approval widens this same key).`
    : "";
  return `Diagnose ${mode} reads ${reads}; a scoped key's grant cannot bound it.${ask} Your key can diagnose: ${fencedAvailable().join(", ")}.`;
}

const known = (rec: object, v: unknown): v is string =>
  typeof v === "string" && Object.hasOwn(rec, v);

/** A caller-supplied value as a short, safe label for a message. */
const show = (v: unknown): string =>
  typeof v === "string"
    ? JSON.stringify(v.slice(0, 40))
    : `of type ${typeof v}`;

/** A value that names no diagnose mode at all (an unknown or malformed argument). */
export function diagnoseUnknownMode(label: string, value: unknown): string {
  return `Diagnose ${label} ${show(value)} is not a mode this key can use. Your key can diagnose: ${fencedAvailable().join(", ")}.`;
}

/**
 * The refusal for a class or flow type, or null ONLY when the value is a known,
 * allowed mode. A value that is not a string, or not an own key of the table
 * (`constructor`, `__proto__`, an array that coerces to a key), is refused.
 */
export function refusalForClass(
  type: unknown,
  /** The key's grant: a mode its named permission opens is not refused. */
  grant?: KeyGrant | null
): string | null {
  if (!known(FENCED_CLASS_MODES, type))
    return diagnoseUnknownMode("type", type);
  const m = FENCED_CLASS_MODES[type as DiagnoseClass];
  if (m.allowed) return null;
  if (
    m.permission === HEALTH_READ_PERMISSION &&
    grant &&
    holdsHealthRead(grant)
  )
    return null;
  return diagnoseModeRefusal(`type "${type}"`, m.reads, m.permission);
}
export function refusalForFlowType(flowType: unknown): string | null {
  if (!known(FENCED_FLOW_TYPES, flowType))
    return diagnoseUnknownMode("flowType", flowType);
  const m = FENCED_FLOW_TYPES[flowType as FlowType];
  return m.allowed
    ? null
    : diagnoseModeRefusal(`flowType "${flowType}"`, m.reads);
}
/**
 * What a fenced key is told for a bare id that is not a space its grant
 * names. A scoped key diagnoses by id ONLY such a space (`diagnoseGrantedSpace`):
 * the object explainer reads on the person's whole floor, which no grant
 * bounds. Live 17 Dec 2026: a session id and a view id the key could read
 * answered "No diagnosable object found", a lie about a permission. One
 * answer for every such id, whatever is behind it (or nothing): it says the
 * key may not, never whether the object exists.
 */
export function fencedIdRefusal(id: string): string {
  return `Not allowed by id: a scoped key diagnoses by id only a space its grant names, and ${JSON.stringify(id.slice(0, 40))} is not one. A session, view, proposal or other object is not diagnosed by id through a scoped key (that read reaches the whole pod, which no grant bounds): read it with its own tool (synap_get_session, synap_list_views, synap_get_proposal). Your key can diagnose: ${fencedAvailable().join(", ")}.`;
}
export const REFUSAL_AGENT_ID = diagnoseModeRefusal(
  "agentId",
  "an agent's whole record across the pod (a partial scorecard would read as the agent's quality)"
);
export const REFUSAL_RUN_ID = diagnoseModeRefusal(
  "runId",
  "one run's steps and events, which no grant bounds yet"
);
export const REFUSAL_FEED_WITHOUT_FLOW_TYPE = diagnoseModeRefusal(
  "a run feed without flowType",
  "every run ledger merged: name a flowType"
);

/**
 * WHAT A REQUEST SAYS, against what the pod writes on it. `proposals.data`
 * holds both: the change somebody asks for, and the pod's own record of how
 * the request was filed, decided, applied and undone. Its author changes the
 * first, never the second.
 *
 * Closed lists, on purpose: a key the pod starts to write tomorrow is the
 * pod's alone from its first day. The guard of the same name derives the
 * keys the approvals and the undos read, and asks for each new one to be
 * placed.
 */
import { isDeepStrictEqual } from "node:util";
import {
  isCompositeProposalData,
  isNestedEnvelope,
  type StoredProposalData,
} from "@synap-core/types/proposals";

/** The words around the change, whatever is asked for. */
const WORDS = ["summary", "_summary", "reasoning"] as const;

/** Which act on which thing: said when it is filed, the same ever after. */
const NAMES = [
  "requestId",
  "source",
  "sourceId",
  "targetType",
  "targetId",
  "changeType",
  "workspaceId",
] as const;

/**
 * What a revision may write beside the change of a request that carries its
 * change in `data`. `hunkReview`: how many changes of a document edit the
 * reader kept, shown on the decided line.
 */
export const BESIDE_THE_CHANGE: readonly string[] = [
  "data",
  "hunkReview",
  ...WORDS,
];

/**
 * What a revision may write on a request that carries its change at the top
 * level: the content of the kinds filed that way. Which tool, whom, where and
 * for whom is not content: withdraw the request and ask for the other one.
 */
export const FLAT_CONTENT: readonly string[] = [
  ...WORDS,
  "hunkReview",
  // A plan, a capture, an import.
  "operations",
  // A change to a document (`proposedContent`: as older ones carry it).
  "ops",
  "proposedContent",
  "preview",
  "rename",
  "allowRemovingEmbeds",
  // A message, and a call to an outside service.
  "body",
  "subject",
  "guidance",
  // A run of a tool, a command, an install.
  "parameters",
  "input",
  "command",
  "params",
  // The access an app or an agent asks for (held to what was `asked`).
  "requests",
  "access",
  "accessNames",
  "mode",
  "expiresAt",
  // The secret a person hands over.
  "secretId",
  // A guideline, an agent's duty.
  "text",
  "duty",
  // A status list.
  "options",
  "remap",
  "initialStatus",
  // A record's own fields.
  "name",
  "title",
  "description",
  "content",
  "properties",
  "deleteProperties",
  "profileSlug",
];

/** What a key limited to spaces may file beside the change in `data`. */
export const FILED_BESIDE_THE_CHANGE: readonly string[] = [
  "data",
  "summary",
  "reasoning",
  ...NAMES,
];

const isPlainObject = (value: unknown): boolean =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Is it a plan (steps, applied as such), or one change? A revision rewords the
 * steps of a plan; it makes no request one, and leaves none without a step.
 */
const isAPlan = (request: Record<string, unknown>): boolean =>
  (Array.isArray(request.operations) && request.operations.length > 0) ||
  isCompositeProposalData(request as unknown as StoredProposalData);

/**
 * The steps a revision gives a plan that is stored with its change in `data`
 * (the capture door files one so, and keeps a copy of the steps there), or
 * undefined when it gives none. The approval reads the steps at the TOP, so
 * that is where they go, wherever the revision wrote them.
 */
export function stepsGiven(
  stored: Record<string, unknown>,
  patch: { kind: "inner" | "envelope"; fields: Record<string, unknown> }
): unknown {
  if (!isNestedEnvelope(stored) || !isAPlan(stored)) return undefined;
  if (Object.hasOwn(patch.fields, "operations")) return patch.fields.operations;
  const sent = patch.fields.data;
  if (patch.kind !== "envelope" || !isPlainObject(sent)) return undefined;
  const copy = (sent as Record<string, unknown>).operations;
  const was = (stored.data as Record<string, unknown>).operations;
  return copy === undefined || isDeepStrictEqual(copy, was) ? undefined : copy;
}

/** The same revision, its steps at the top and the rest where it was. */
export function withStepsOnTop<
  P extends { kind: "inner" | "envelope"; fields: Record<string, unknown> },
>(stored: Record<string, unknown>, patch: P): P {
  const steps = stepsGiven(stored, patch);
  if (steps === undefined) return patch;
  if (patch.kind === "envelope")
    return { ...patch, fields: { ...patch.fields, operations: steps } };
  const { operations: _steps, ...rest } = patch.fields;
  return {
    ...patch,
    kind: "envelope",
    fields: {
      ...(Object.keys(rest).length > 0 && {
        data: { ...(stored.data as Record<string, unknown>), ...rest },
      }),
      operations: steps,
    },
  };
}

/**
 * The first top-level key of the stored request a revision would change
 * without it being the author's to write, or null. A key sent back as it is
 * stored changes nothing.
 */
export function revisesWhatThePodWrites(
  stored: Record<string, unknown>,
  topLevelFields: Record<string, unknown>,
  /** The pod's own revision writes these too (`podFields`). */
  podFields: readonly string[] = []
): string | null {
  const nested = isNestedEnvelope(stored);
  const allowed = nested
    ? isAPlan(stored)
      ? [...BESIDE_THE_CHANGE, "operations"]
      : BESIDE_THE_CHANGE
    : FLAT_CONTENT;
  for (const [key, value] of Object.entries(topLevelFields)) {
    if (isDeepStrictEqual(value, stored[key])) continue;
    if (key === "data" && nested && !isPlainObject(value)) return key;
    if (!allowed.includes(key) && !podFields.includes(key)) return key;
    if (
      key === "operations" &&
      isAPlan(stored) !== isAPlan({ ...stored, operations: value })
    )
      return key;
  }
  return null;
}

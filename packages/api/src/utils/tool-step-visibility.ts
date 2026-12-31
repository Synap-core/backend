/**
 * TOOL DETAILS GO TO THE PERSON THE TURN RAN FOR.
 *
 * A turn reads with one person's access, so the inputs and raw results of its
 * tools are theirs. Every other reader of the same channel keeps what says
 * that work happened: step names, titles (a name and a count), status, and
 * that a call filed a request.
 *
 * An ALLOWLIST: a step field is passed on only when it is named here.
 */

/** Step types whose `content` / `title` are a name, a count or set-up words. */
const NAMED_STEP_TYPES: ReadonlySet<unknown> = new Set([
  "thinking",
  "tool_call",
  "tool_result",
]);

const SHARED_TEXT_FIELDS = [
  "id",
  "type",
  "toolName",
  "timestamp",
  "status",
  "stage",
] as const;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** One step as a reader who is not the turn's person gets it. */
export function reduceToolStep(step: unknown): Record<string, unknown> {
  const source = record(step) ?? {};
  const out: Record<string, unknown> = { content: "" };
  for (const key of SHARED_TEXT_FIELDS) {
    if (typeof source[key] === "string") out[key] = source[key];
  }
  if (typeof source.duration === "number") out.duration = source.duration;
  if (NAMED_STEP_TYPES.has(source.type)) {
    if (typeof source.content === "string") out.content = source.content;
    if (typeof source.title === "string") out.title = source.title;
  }
  const output = record(source.toolOutput);
  if (output?.status === "proposed") {
    out.toolOutput = {
      status: "proposed",
      ...(typeof output.proposalId === "string"
        ? { proposalId: output.proposalId }
        : {}),
    };
  }
  return out;
}

function reduceSteps(steps: unknown): Record<string, unknown>[] {
  return Array.isArray(steps) ? steps.map(reduceToolStep) : [];
}

/** Message metadata with its steps reduced; the same object when it has none. */
export function reduceMessageMetadata<T>(metadata: T): T {
  const meta = record(metadata);
  if (!meta || meta.aiSteps === undefined) return metadata;
  return { ...meta, aiSteps: reduceSteps(meta.aiSteps) } as T;
}

/**
 * A live event payload for readers other than the turn's person. The SAME
 * object when it carries no step, so a caller can tell nothing changed.
 */
export function reduceEventData(
  data: Record<string, unknown>
): Record<string, unknown> {
  const out = { ...data };
  let changed = false;
  if (data.step !== undefined) {
    out.step = reduceToolStep(data.step);
    changed = true;
  }
  if (data.aiSteps !== undefined) {
    out.aiSteps = reduceSteps(data.aiSteps);
    changed = true;
  }
  const metadata = reduceMessageMetadata(data.metadata);
  if (metadata !== data.metadata) {
    out.metadata = metadata;
    changed = true;
  }
  const message = record(data.message);
  if (message) {
    const reduced = reduceMessageMetadata(message.metadata);
    if (reduced !== message.metadata) {
      out.message = { ...message, metadata: reduced };
      changed = true;
    }
  }
  return changed ? out : data;
}

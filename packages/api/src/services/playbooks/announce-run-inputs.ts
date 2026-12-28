/**
 * A run starts and SAYS which inputs it used, instead of asking about them.
 *
 * What nobody needs to be asked (a value the playbook declares a default for,
 * or one the run's subject holds) is used, and ONE plain line in the session's
 * room names it, so a wrong guess is seen and changed by running it again.
 * The line is news, not a question: a `system` post of kind `update`, with no
 * slot behind it, so it never enters Needs you (decision a93a7086 Q9). Only a
 * required value with no default and no source is still asked, once
 * (`paramOwedSlots`).
 *
 * The value a CALLER gave is not announced (they know it); a credential-named
 * param is never printed; an entity param is the run's subject, which the run
 * already shows.
 */
import { createLogger } from "@synap-core/core";
import {
  isAbsentParamValue,
  validatePlaybookParams,
  type PlaybookParam,
} from "@synap/playbooks";
import { isCredentialFieldName } from "@synap-core/types/ask";
import { db } from "@synap/database";
import type { RunParamFill } from "./fill-run-params.js";
import { fillRunParams } from "./fill-run-params.js";

const logger = createLogger({ module: "playbooks/announce-run-inputs" });

export interface UsedInput {
  name: string;
  label: string;
  value: string;
  source: "default" | "subject";
}

const VALUE_MAX = 60;

/** The inputs a run used that its caller did not give. Pure. */
export function usedRunInputs(
  declared: readonly PlaybookParam[],
  supplied: Record<string, unknown> | undefined,
  fill: Pick<RunParamFill, "values" | "filledNames">
): UsedInput[] {
  const resolved = validatePlaybookParams(declared, fill.values).values;
  const used: UsedInput[] = [];
  for (const p of declared) {
    if (p.type === "entity") continue;
    if (isCredentialFieldName(p.name) || isCredentialFieldName(p.label))
      continue;
    if (!isAbsentParamValue(supplied?.[p.name])) continue;
    const value = resolved[p.name];
    if (isAbsentParamValue(value)) continue;
    const source = fill.filledNames.includes(p.name)
      ? "subject"
      : !isAbsentParamValue(p.default)
        ? "default"
        : null;
    if (!source) continue;
    const text = String(value);
    used.push({
      name: p.name,
      label: p.label?.trim() || p.name,
      value:
        text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - 1)}…` : text,
      source,
    });
  }
  return used;
}

/** The one line, or null when nothing was inferred or defaulted. */
export function runInputsLine(
  used: readonly UsedInput[],
  subjectTitle: string | null
): string | null {
  if (used.length === 0) return null;
  const items = used.map(
    (u) =>
      `${u.label}: ${u.value} (${
        u.source === "default"
          ? "default"
          : subjectTitle
            ? `from ${subjectTitle}`
            : "from the subject"
      })`
  );
  return `Started with ${items.join(", ")}. To use other values, run it again with them.`;
}

/**
 * Post the line in the session's room, once (keyed by the session). Never
 * throws: an announcement is a courtesy, the run does not depend on it.
 */
export async function announceRunInputs(p: {
  session: { id: string; userId: string; channelId: string | null };
  declared: readonly PlaybookParam[];
  supplied: Record<string, unknown> | undefined;
  /** Already read (or being read) by the caller; read here when absent. */
  fill?: RunParamFill | Promise<RunParamFill>;
  subjectId?: string | null;
  workspaceId?: string | null;
}): Promise<void> {
  if (!p.session.channelId || p.declared.length === 0) return;
  try {
    const fill = await (p.fill ??
      fillRunParams({
        declared: p.declared,
        supplied: p.supplied,
        subjectId: p.subjectId,
        userId: p.session.userId,
        workspaceId: p.workspaceId ?? null,
        database: db,
      }));
    const line = runInputsLine(
      usedRunInputs(p.declared, p.supplied, fill),
      fill.subjectTitle
    );
    if (!line) return;
    const { postChannelMessage } = await import("../messaging/post-message.js");
    await postChannelMessage({
      channelId: p.session.channelId,
      content: line,
      userId: p.session.userId,
      role: "system",
      kind: "update",
      idempotencyKey: `run-inputs:${p.session.id}`,
    });
  } catch (err) {
    logger.warn(
      { err, sessionId: p.session.id },
      "run inputs announcement failed"
    );
  }
}

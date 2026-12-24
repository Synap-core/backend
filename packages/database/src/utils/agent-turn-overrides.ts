/**
 * Per-agent overrides for ONE AI turn — the pod's `agent_configs` row, as the
 * Intelligence Service receives it.
 *
 * `agent_configs` is the ONE store for per-agent configuration (the IS's own
 * registry was retired, W1c). Every pod path that starts an IS turn forwards
 * the effective row on the turn request as `agentOverrides`, so the IS applies
 * it without a second read:
 *   - `null`      → the pod looked and there is no row (defaults apply);
 *   - absent      → this caller did not look (or the read FAILED); the IS then
 *                   reads `GET /api/hub/agent-configs` itself.
 * A failed read is never forwarded as `null` — that would tell the IS "no
 * overrides" when the truth is "unknown".
 *
 * Three rows can shape one turn (none is a preset: `preset_key` is NULL):
 *   - the person's row for this agent in this space (userId, workspaceId,
 *     agentType), written by `agentConfigs.upsert`: prompt append, tools,
 *     steps and model;
 *   - the person's MODEL override, every space and agent type (userId,
 *     workspace NULL, agent type `*`), set in pod admin;
 *   - the space's MODEL override, every person and agent type (user `*`,
 *     workspaceId, agent type `*`), set in pod admin.
 * The model is the first set of: the person's row for this agent, the
 * person's override, the space's override; none set = the pod default (the
 * IS's route). A pod-wide turn (no workspace) reads only the person's
 * override. Writers of the two override rows: `utils/model-overrides.ts`.
 */

import { createLogger } from "@synap-core/core";
import { and, desc, eq, isNull, or, type SQL } from "drizzle-orm";
import { db } from "../client-pg.js";
import { agentConfigs, type AgentConfig } from "../schema/agent-configs.js";

const logger = createLogger({ module: "agent-turn-overrides" });

/** The wire shape of the overrides on an IS turn request. */
export interface AgentTurnOverrides {
  /** Pins the LLM by id (e.g. "openrouter/anthropic/claude-sonnet-4.5"). */
  modelOverride: string | null;
  promptAppend: string | null;
  extraToolIds: string[];
  disabledToolIds: string[];
  maxStepsOverride: number | null;
}

export function toAgentTurnOverrides(
  row: Pick<
    AgentConfig,
    | "modelOverride"
    | "promptAppend"
    | "extraToolIds"
    | "disabledToolIds"
    | "maxStepsOverride"
  >
): AgentTurnOverrides {
  return {
    modelOverride: row.modelOverride ?? null,
    promptAppend: row.promptAppend ?? null,
    extraToolIds: row.extraToolIds ?? [],
    disabledToolIds: row.disabledToolIds ?? [],
    maxStepsOverride: row.maxStepsOverride ?? null,
  };
}

/** `agent_type` of a model override that holds for every agent type. */
export const ANY_AGENT_TYPE = "*";
/** `user_id` of a space's model override: every person in that space. */
export const EVERY_MEMBER = "*";

/** The columns of an `agent_configs` row that shape a turn. */
export type TurnOverrideRow = Pick<
  AgentConfig,
  | "userId"
  | "workspaceId"
  | "agentType"
  | "modelOverride"
  | "promptAppend"
  | "extraToolIds"
  | "disabledToolIds"
  | "maxStepsOverride"
>;

/**
 * The overrides ONE turn runs with, from the rows that may shape it (see the
 * module doc): the person's row for this agent in this space gives everything
 * it sets; the model is that row's, else the person's override, else the
 * space's. `null` when none of the three rows exists (defaults apply).
 */
export function resolveAgentTurnOverrides(
  rows: readonly TurnOverrideRow[],
  input: {
    userId: string;
    workspaceId: string | null | undefined;
    agentType: string;
  }
): AgentTurnOverrides | null {
  const ws = input.workspaceId ?? null;
  const agentRow = ws
    ? rows.find(
        (r) =>
          r.userId === input.userId &&
          r.workspaceId === ws &&
          r.agentType === input.agentType
      )
    : undefined;
  const personRow = rows.find(
    (r) =>
      r.userId === input.userId &&
      r.workspaceId === null &&
      r.agentType === ANY_AGENT_TYPE
  );
  const spaceRow = ws
    ? rows.find(
        (r) =>
          r.userId === EVERY_MEMBER &&
          r.workspaceId === ws &&
          r.agentType === ANY_AGENT_TYPE
      )
    : undefined;
  if (!agentRow && !personRow && !spaceRow) return null;
  const base: AgentTurnOverrides = agentRow
    ? toAgentTurnOverrides(agentRow)
    : {
        modelOverride: null,
        promptAppend: null,
        extraToolIds: [],
        disabledToolIds: [],
        maxStepsOverride: null,
      };
  return {
    ...base,
    modelOverride:
      agentRow?.modelOverride ||
      personRow?.modelOverride ||
      spaceRow?.modelOverride ||
      null,
  };
}

/**
 * Read the effective overrides for a turn. Resolves `null` when no row
 * shapes it; THROWS when the read fails — the caller then omits
 * `agentOverrides` from the request (see the module doc).
 */
export async function loadAgentTurnOverrides(
  input: {
    userId: string;
    workspaceId: string | null | undefined;
    agentType: string;
  },
  database: Pick<typeof db, "select"> = db
): Promise<AgentTurnOverrides | null> {
  const ws = input.workspaceId ?? null;
  const shapes: SQL[] = [
    and(
      eq(agentConfigs.userId, input.userId),
      isNull(agentConfigs.workspaceId),
      eq(agentConfigs.agentType, ANY_AGENT_TYPE)
    )!,
  ];
  if (ws) {
    shapes.push(
      and(
        eq(agentConfigs.userId, input.userId),
        eq(agentConfigs.workspaceId, ws),
        eq(agentConfigs.agentType, input.agentType)
      )!,
      and(
        eq(agentConfigs.userId, EVERY_MEMBER),
        eq(agentConfigs.workspaceId, ws),
        eq(agentConfigs.agentType, ANY_AGENT_TYPE)
      )!
    );
  }
  const rows = await database
    .select({
      userId: agentConfigs.userId,
      workspaceId: agentConfigs.workspaceId,
      agentType: agentConfigs.agentType,
      modelOverride: agentConfigs.modelOverride,
      promptAppend: agentConfigs.promptAppend,
      extraToolIds: agentConfigs.extraToolIds,
      disabledToolIds: agentConfigs.disabledToolIds,
      maxStepsOverride: agentConfigs.maxStepsOverride,
    })
    .from(agentConfigs)
    .where(and(isNull(agentConfigs.presetKey), or(...shapes)))
    // A person's override has no unique index (its workspace is NULL); its
    // writer serializes, and the newest row wins should two ever exist.
    .orderBy(desc(agentConfigs.updatedAt));
  return resolveAgentTurnOverrides(rows, input);
}

/**
 * The value a turn request carries in `agentOverrides`: the row, `null` when
 * there is none, or `undefined` when the read failed (logged) — the IS then
 * reads it itself instead of running on a false "no overrides".
 */
export async function agentOverridesForTurn(input: {
  userId: string;
  workspaceId: string | null | undefined;
  agentType: string;
}): Promise<AgentTurnOverrides | null | undefined> {
  try {
    return await loadAgentTurnOverrides(input);
  } catch (err) {
    logger.warn(
      { err, agentType: input.agentType, workspaceId: input.workspaceId },
      "agent_configs read failed — the IS will read the overrides itself"
    );
    return undefined;
  }
}

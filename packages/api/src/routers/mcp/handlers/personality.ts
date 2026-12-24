/**
 * MCP doors for an agent's PERSONALITY ask (founder decision 689e87e9, 22 Dec
 * 2026): `synap_create_personality`, `synap_update_personality`,
 * `synap_archive_personality`. Each files ONE proposal through the shared
 * service (`services/personalities/propose-personality.ts`, the Hub routes'
 * too) and always waits for a person: a personality's instructions are prompt
 * text every agent that wears it follows. There is no approve tool.
 *
 * A refusal the agent can act on (a slug already taken, nothing to edit, a
 * pod-wide personality its person may not change, no agent key) comes back
 * as `status: "refused"` with the code and the sentence, never a throw.
 */

import { ZodError } from "zod";
import {
  PersonalityWriteRefused,
  type PersonalityUpsertInput,
} from "../../../services/personalities/personalities.js";
import {
  proposePersonalityArchive,
  proposePersonalityCreate,
  proposePersonalityUpdate,
  type PersonalityEditPatch,
} from "../../../services/personalities/propose-personality.js";
import {
  ok,
  readReasoning,
  requireScope,
  type CallToolResult,
  type McpHandlerMap,
} from "./shared.js";

const WAITS =
  "Proposed. A person approves or refuses it; until then no agent wears it.";

async function answer(
  run: () => Promise<Record<string, unknown>>
): Promise<CallToolResult> {
  try {
    const result = await run();
    return ok(
      result.status === "proposed" ? { ...result, message: WAITS } : result
    );
  } catch (err) {
    if (err instanceof PersonalityWriteRefused)
      return ok({ status: "refused", code: err.code, error: err.message });
    if (err instanceof ZodError)
      return ok({
        status: "refused",
        code: "BAD_REQUEST",
        error: err.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; "),
      });
    throw err;
  }
}

/** The write fields an agent may send (the tool's own names). */
function writeFields(args: Record<string, unknown>): PersonalityEditPatch {
  const keys = [
    "name",
    "icon",
    "description",
    "instructions",
    "skills",
    "toolEmphasis",
    "modelTier",
  ] as const;
  return Object.fromEntries(
    keys.filter((k) => args[k] !== undefined).map((k) => [k, args[k]])
  ) as PersonalityEditPatch;
}

export const personalityHandlers = {
  synap_create_personality: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const reasoning = readReasoning(args);
    return answer(() =>
      proposePersonalityCreate({
        userId,
        agentUserId,
        personality: {
          ...writeFields(args),
          slug: args.slug,
          scope: args.scope ?? "person",
        } as PersonalityUpsertInput,
        ...(reasoning ? { reasoning } : {}),
        ...(sessionId ? { sessionId } : {}),
      })
    );
  },

  synap_update_personality: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const reasoning = readReasoning(args);
    return answer(() =>
      proposePersonalityUpdate({
        userId,
        agentUserId,
        slug: args.slug,
        scope: args.scope ?? "person",
        patch: writeFields(args),
        ...(reasoning ? { reasoning } : {}),
        ...(sessionId ? { sessionId } : {}),
      })
    );
  },

  synap_archive_personality: async (ctx) => {
    const { toolName, args, userId, apiKeyScopes, agentUserId, sessionId } =
      ctx;
    requireScope(apiKeyScopes, "mcp.write", toolName);
    const reasoning = readReasoning(args);
    return answer(() =>
      proposePersonalityArchive({
        userId,
        agentUserId,
        slug: args.slug,
        scope: args.scope ?? "person",
        ...(reasoning ? { reasoning } : {}),
        ...(sessionId ? { sessionId } : {}),
      })
    );
  },
} satisfies McpHandlerMap;

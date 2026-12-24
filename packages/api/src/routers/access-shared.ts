/**
 * What the `access` doors share (`access.ts`, `access-requests.ts`): the
 * holder a door names, one level per area, and "a person signed in".
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { HOLDER_KINDS } from "../services/access-reading.js";

export const HolderRefSchema = z.object({
  kind: z.enum(HOLDER_KINDS),
  id: z.string().min(1).max(200),
});

const LevelSchema = z.enum(["none", "see", "change", "full"]);

/** One level per area named; an area left out is left as it is. */
export const AreaLevelsSchema = z
  .object({
    records: LevelSchema.optional(),
    content: LevelSchema.optional(),
    work: LevelSchema.optional(),
    activity: LevelSchema.optional(),
    schema: LevelSchema.optional(),
    agents: LevelSchema.optional(),
    secrets: LevelSchema.optional(),
  })
  .strict();

/** A person signed in — never a key, an agent or the Hub door. */
export function assertSignedIn(ctx: {
  session?: unknown;
  keyType?: unknown;
  agentUserId?: unknown;
  isHubProtocol?: unknown;
}): void {
  if (!ctx.session || ctx.keyType || ctx.agentUserId || ctx.isHubProtocol) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Read and change access while signed in.",
    });
  }
}

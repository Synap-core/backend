/**
 * A space's provider routing (`settings.eveProviderRouting`): its shape and the
 * one write of it. The callers gate first (`checkPermissionOrPropose` on
 * `workspace/update`): the Hub route for a person, the approval for an agent.
 */
import { z } from "zod";
import { getDb, eventRepository, WorkspaceRepository } from "@synap/database";

/** `data.operation` of the request that sets the routing. */
export const SET_PROVIDER_ROUTING_OPERATION = "set_provider_routing";

const eveProviderIdSchema = z.enum([
  "ollama",
  "openrouter",
  "anthropic",
  "openai",
]);

export const ProviderRoutingPolicySchema = z.object({
  mode: z.enum(["local", "provider", "hybrid"]).optional(),
  defaultProvider: eveProviderIdSchema.optional(),
  fallbackProvider: eveProviderIdSchema.optional(),
  providers: z
    .array(
      z.object({
        id: eveProviderIdSchema,
        enabled: z.boolean().optional(),
        baseUrl: z.string().optional(),
        defaultModel: z.string().optional(),
      })
    )
    .optional(),
  syncToSynap: z.boolean().optional(),
});

export async function applyProviderRouting(
  workspaceId: string,
  policy: z.infer<typeof ProviderRoutingPolicySchema>,
  actorUserId: string
): Promise<void> {
  await new WorkspaceRepository(await getDb(), eventRepository).mergeSettings(
    workspaceId,
    { eveProviderRouting: policy },
    actorUserId
  );
}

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

type ProviderRoutingPolicy = z.infer<typeof ProviderRoutingPolicySchema>;

/** What a request to set the routing says: every value it would write. */
export function describeProviderRouting(p: ProviderRoutingPolicy): string {
  const parts = [
    p.mode && `mode ${p.mode}`,
    p.defaultProvider && `first ${p.defaultProvider}`,
    p.fallbackProvider && `then ${p.fallbackProvider}`,
    ...(p.providers ?? []).map((x) =>
      [
        `${x.id}${x.enabled === undefined ? "" : x.enabled ? " on" : " off"}`,
        x.baseUrl && `at ${x.baseUrl}`,
        x.defaultModel && `with ${x.defaultModel}`,
      ]
        .filter(Boolean)
        .join(" ")
    ),
    p.syncToSynap !== undefined &&
      `sync to Synap ${p.syncToSynap ? "on" : "off"}`,
  ].filter(Boolean);
  return `Set which AI provider this space uses: ${parts.join(", ") || "none named"}`;
}

export async function applyProviderRouting(
  workspaceId: string,
  policy: ProviderRoutingPolicy,
  actorUserId: string
): Promise<void> {
  await new WorkspaceRepository(await getDb(), eventRepository).mergeSettings(
    workspaceId,
    { eveProviderRouting: policy },
    actorUserId
  );
}

/**
 * What a tool's page says when its webhook needs somebody: its deliveries are
 * kept and not used, or it can receive none before its signing secret is set.
 * The page's next-step sentence, on the tool's own page and on its
 * capability's. Null when all is well.
 */
import type { AppRouter } from "@synap-core/api-types";
import type { inferRouterOutputs } from "@trpc/server";
import { toolsT } from "./copy";

type WebhookStanding = inferRouterOutputs<AppRouter>["tools"]["get"]["webhook"];

export function webhookLine(
  webhook: WebhookStanding | undefined
): string | null {
  const t = toolsT();
  if (!webhook?.held)
    return webhook?.secretMissing ? t("webhook.noSecret") : null;
  return t(`webhook.held.${webhook.held}`, {
    name: webhook.connectedBy ?? t("webhook.itsPerson"),
  });
}

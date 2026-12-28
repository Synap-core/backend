/**
 * Webhooks Main Router
 *
 * Aggregates all webhook routes (Kratos, Intelligence Services)
 */
import { Hono } from "hono";
import { intelligenceWebhookRouter } from "./intelligence.js";
import { kratosWebhookRouter } from "./kratos.js";

export const webhookRouter = new Hono();

// Mount webhook routes
webhookRouter.route("/kratos", kratosWebhookRouter);
webhookRouter.route("/intelligence", intelligenceWebhookRouter);

// Global webhook health check
webhookRouter.get("/health", (c) => {
  return c.json({
    status: "ok",
    routes: {
      intelligence: "/webhooks/intelligence/*",
    },
  });
});

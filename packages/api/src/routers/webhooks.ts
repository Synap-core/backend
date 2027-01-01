/**
 * Webhooks Router
 *
 * Manages webhook subscriptions for n8n and other integrations.
 */

import { doorMeta } from "../access/door-rule.js";
import {
  router,
  protectedProcedure,
  workspaceProcedure,
  podAdminProcedure,
  credentialProcedure,
  requireFreshAuthentication,
} from "../trpc.js";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import { db } from "@synap/database";
import {
  webhookSubscriptions,
  webhookDeliveries,
  INBOUND_SOURCE_SERVICES,
} from "@synap/database/schema";
import { eq, and } from "@synap/database";
import { isSpaceManageRole } from "@synap-core/types/workspaces";
import { getWorkspaceRole, requireAdminRole } from "../utils/workspace-role.js";
import { randomBytes } from "crypto";
import {
  liveApiKeyIds,
  subscriptionKeyLive,
} from "@synap/jobs/workers/webhook-worker.js";
import {
  createInboundWebhookSource,
  listInboundWebhookSources,
  rotateInboundWebhookSecret,
  setInboundWebhookSourceService,
} from "../services/webhooks/inbound-source.js";
import { deleteWebhookSubscriptions } from "../services/webhooks/webhook-secret-vault.js";
import {
  INBOUND_DELIVERIES_DEFAULT_LIMIT,
  INBOUND_DELIVERIES_MAX_LIMIT,
  isRealCursorAt,
  listInboundDeliveries,
} from "../services/webhooks/inbound-deliveries.js";

const logger = createLogger({ module: "webhooks-router" });

/**
 * Webhook input schemas - TRUE SSOT using .omit()
 *
 * Derived from: insertWebhookSubscriptionSchema (database/schema/webhook_subscriptions.ts)
 * Omits server-generated fields, keeps all user-provided fields.
 */

const UpdateWebhookInputSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(100).optional(),
  url: z.string().url().optional(),
  eventTypes: z.array(z.string()).min(1).optional(),
  active: z.boolean().optional(),
});

/**
 * A subscription row as a door returns it: never its secret, never the vault
 * reference of an inbound source's secret (0562). The create and replace
 * answers carry the new secret ONCE, beside the row, never in it.
 */
function withoutWebhookSecrets<
  T extends { secret?: unknown; secretRef?: unknown },
>(row: T): Omit<T, "secret" | "secretRef"> {
  const { secret: _secret, secretRef: _secretRef, ...safe } = row;
  return safe;
}

/**
 * Who may delete or disable a space's outbound webhook (audit F7): the member
 * who created it, or an owner / admin of the space. `workspaceProcedure`
 * admits every role, viewers included, and a webhook is an integration the
 * whole space relies on. A row outside the caller's space is NOT_FOUND, as
 * before. Setting one up, changing it or switching it on asks for the manage
 * right (`requireAdminRole`), its creator included; one already there keeps
 * running.
 */
async function assertWebhookManage(
  ctx: { userId: string; workspaceId: string; workspaceRole?: string },
  id: string
): Promise<void> {
  const sub = await db.query.webhookSubscriptions.findFirst({
    where: and(
      eq(webhookSubscriptions.id, id),
      eq(webhookSubscriptions.workspaceId, ctx.workspaceId)
    ),
    columns: { userId: true },
  });
  if (!sub) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Webhook not found" });
  }
  if (sub.userId === ctx.userId || isSpaceManageRole(ctx.workspaceRole)) {
    return;
  }
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      "Only the webhook's creator or an owner or admin of this space can change it.",
  });
}

export const webhooksRouter = router({
  /**
   * Create a new webhook subscription
   */
  create: credentialProcedure
    .input(
      z.object({
        name: z.string().min(1).max(100),
        url: z.string().url(),
        eventTypes: z.array(z.string()).min(1),
        secret: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.userId;
      const secret = input.secret || randomBytes(32).toString("hex");

      logger.info(
        { userId, name: input.name, url: input.url },
        "Creating webhook subscription"
      );

      try {
        const [subscription] = await db
          .insert(webhookSubscriptions)
          .values({
            userId,
            name: input.name,
            url: input.url,
            eventTypes: input.eventTypes,
            secret,
            active: true,
          })
          .returning();

        return {
          subscription: withoutWebhookSecrets(subscription!),
          secret, // Return secret only once upon creation
        };
      } catch (error) {
        logger.error(
          { err: error, userId },
          "Failed to create webhook subscription"
        );
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create webhook subscription",
        });
      }
    }),

  /**
   * List all webhook subscriptions for the current user
   */
  list: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.userId;

    try {
      const subscriptions = await db.query.webhookSubscriptions.findMany({
        // Outbound only: an inbound source (0362) is listed by
        // `adminListInboundSources`, never as a delivery target.
        where: and(
          eq(webhookSubscriptions.userId, userId),
          eq(webhookSubscriptions.direction, "outbound")
        ),
        orderBy: (subscriptions, { desc }) => [desc(subscriptions.createdAt)],
      });

      // A subscription whose API key is revoked or expired is not delivered
      // (S2), so it reads inactive here — the delivery door's liveness rule.
      const live = await liveApiKeyIds(subscriptions.map((s) => s.apiKeyId));
      // Don't return secrets in list view
      return subscriptions.map((s) => ({
        ...withoutWebhookSecrets(s),
        active: s.active && subscriptionKeyLive(s.apiKeyId, live),
      }));
    } catch (error) {
      logger.error(
        { err: error, userId },
        "Failed to list webhook subscriptions"
      );
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list webhook subscriptions",
      });
    }
  }),

  /**
   * Update a webhook subscription
   */
  update: credentialProcedure
    .input(UpdateWebhookInputSchema)
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.userId;
      const { id, ...updates } = input;

      logger.info({ userId, webhookId: id }, "Updating webhook subscription");

      try {
        // Check ownership
        const existing = await db.query.webhookSubscriptions.findFirst({
          where: and(
            eq(webhookSubscriptions.id, id),
            eq(webhookSubscriptions.userId, userId)
          ),
        });

        if (!existing) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Webhook subscription not found",
          });
        }

        // One set up for a space is changed by who manages it today. Its
        // creator may always switch it off.
        const onlyOff =
          updates.active === false &&
          Object.entries(updates).every(
            ([field, value]) => field === "active" || value === undefined
          );
        if (existing.workspaceId && !onlyOff) {
          requireAdminRole(
            await getWorkspaceRole(userId, existing.workspaceId)
          );
        }

        const [updated] = await db
          .update(webhookSubscriptions)
          .set(updates)
          .where(eq(webhookSubscriptions.id, id))
          .returning();

        return withoutWebhookSecrets(updated!);
      } catch (error) {
        if (error instanceof TRPCError) throw error;

        logger.error(
          { err: error, userId, webhookId: id },
          "Failed to update webhook subscription"
        );
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to update webhook subscription",
        });
      }
    }),

  /**
   * Delete a webhook subscription
   */
  delete: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.userId;

      logger.info(
        { userId, webhookId: input.id },
        "Deleting webhook subscription"
      );

      try {
        const deleted = await deleteWebhookSubscriptions(
          and(
            eq(webhookSubscriptions.id, input.id),
            eq(webhookSubscriptions.userId, userId)
          )!
        );

        if (deleted === 0) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Webhook subscription not found",
          });
        }

        return { success: true };
      } catch (error) {
        if (error instanceof TRPCError) throw error;

        logger.error(
          { err: error, userId, webhookId: input.id },
          "Failed to delete webhook subscription"
        );
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete webhook subscription",
        });
      }
    }),

  /**
   * List workspace-scoped webhook subscriptions: all of them for an owner or
   * admin of the space, their own for anybody else.
   */
  listForWorkspace: workspaceProcedure.query(async ({ ctx }) => {
    const workspaceId = ctx.workspaceId;
    const subs = await db.query.webhookSubscriptions.findMany({
      where: and(
        eq(webhookSubscriptions.workspaceId, workspaceId),
        eq(webhookSubscriptions.active, true),
        eq(webhookSubscriptions.direction, "outbound"),
        isSpaceManageRole(ctx.workspaceRole)
          ? undefined
          : eq(webhookSubscriptions.userId, ctx.userId)
      ),
      orderBy: (s, { desc }) => [desc(s.createdAt)],
    });
    return subs.map(withoutWebhookSecrets);
  }),

  /**
   * Create workspace-scoped webhook subscription (an owner or admin of the
   * space)
   */
  createForWorkspace: workspaceProcedure
    .use(requireFreshAuthentication)
    .input(
      z.object({
        name: z.string().min(1).max(100),
        url: z.string().url(),
        eventTypes: z.array(z.string()).min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      requireAdminRole(ctx.workspaceRole);
      const workspaceId = ctx.workspaceId;
      const secret = randomBytes(32).toString("hex");
      const [subscription] = await db
        .insert(webhookSubscriptions)
        .values({
          userId: ctx.userId,
          workspaceId,
          name: input.name,
          url: input.url,
          eventTypes: input.eventTypes,
          secret,
          active: true,
        })
        .returning();
      return {
        subscription: withoutWebhookSecrets(subscription!),
        secret,
      };
    }),

  /**
   * Delete workspace-scoped webhook subscription (its creator, or an owner /
   * admin of the space)
   */
  deleteForWorkspace: workspaceProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId;
      await assertWebhookManage(ctx, input.id);
      const deleted = await deleteWebhookSubscriptions(
        and(
          eq(webhookSubscriptions.id, input.id),
          eq(webhookSubscriptions.workspaceId, workspaceId)
        )!
      );
      if (deleted === 0)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Webhook not found",
        });
      return { success: true };
    }),

  /**
   * Toggle active state: off by its creator or an owner / admin of the space,
   * on by an owner / admin.
   */
  toggleForWorkspace: workspaceProcedure
    .use(requireFreshAuthentication)
    .input(z.object({ id: z.string().uuid(), active: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId;
      await assertWebhookManage(ctx, input.id);
      if (input.active) requireAdminRole(ctx.workspaceRole);
      const [updated] = await db
        .update(webhookSubscriptions)
        .set({ active: input.active })
        .where(
          and(
            eq(webhookSubscriptions.id, input.id),
            eq(webhookSubscriptions.workspaceId, workspaceId)
          )
        )
        .returning();
      if (!updated)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Webhook not found",
        });
      return withoutWebhookSecrets(updated);
    }),

  /**
   * List workspace-scoped webhook subscriptions (pod admin)
   */
  adminListForWorkspace: podAdminProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .query(async ({ input }) => {
      const subs = await db.query.webhookSubscriptions.findMany({
        where: and(
          eq(webhookSubscriptions.workspaceId, input.workspaceId),
          eq(webhookSubscriptions.direction, "outbound")
        ),
        orderBy: (s, { desc }) => [desc(s.createdAt)],
      });
      return subs.map(withoutWebhookSecrets);
    }),

  /**
   * Create workspace-scoped webhook subscription (pod admin)
   */
  adminCreateForWorkspace: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        url: z.string().url(),
        events: z.array(z.string()).min(1),
        description: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const secret = randomBytes(32).toString("hex");
      const [subscription] = await db
        .insert(webhookSubscriptions)
        .values({
          userId: "pod-admin",
          workspaceId: input.workspaceId,
          name: input.description ?? input.url,
          url: input.url,
          eventTypes: input.events,
          secret,
          active: true,
        })
        .returning();
      return {
        subscription: withoutWebhookSecrets(subscription!),
        secret,
      };
    }),

  /**
   * Delete workspace-scoped webhook subscription (pod admin)
   */
  adminDeleteForWorkspace: podAdminProcedure
    .meta(
      doorMeta({
        class: "admin",
        act: "record.delete",
        target: { on: "row", table: "webhook_subscriptions", field: "id" },
      })
    )
    .input(z.object({ id: z.string().uuid(), workspaceId: z.string().uuid() }))
    .mutation(async ({ input }) => {
      const deleted = await deleteWebhookSubscriptions(
        and(
          eq(webhookSubscriptions.id, input.id),
          eq(webhookSubscriptions.workspaceId, input.workspaceId)
        )!
      );
      if (deleted === 0)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Webhook not found",
        });
      return { success: true };
    }),

  /**
   * Toggle active state (pod admin)
   */
  adminToggleForWorkspace: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid(),
        active: z.boolean(),
      })
    )
    .mutation(async ({ input }) => {
      const [updated] = await db
        .update(webhookSubscriptions)
        .set({ active: input.active })
        .where(
          and(
            eq(webhookSubscriptions.id, input.id),
            eq(webhookSubscriptions.workspaceId, input.workspaceId)
          )
        )
        .returning();
      if (!updated)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Webhook not found",
        });
      return withoutWebhookSecrets(updated);
    }),

  // ── Inbound webhook sources (0362) ───────────────────────────────────────
  // Where an outside service posts signed events INTO a space
  // (services/webhooks/inbound-source.ts). The secret is returned ONCE, by
  // create and by replace; lists never carry it. Toggle and delete reuse the
  // pod-admin workspace doors above (same row, same table).
  //
  // POD ADMIN ONLY: a source is a credential that fires the space's
  // automations as its owner, and creating one re-binds every automation of
  // the space that declared its name — other members' included. There is no
  // member-level door (`webhooks.inbound-doors.test.ts`).

  /** A space's inbound sources (pod admin). */
  adminListInboundSources: podAdminProcedure
    .input(z.object({ workspaceId: z.string().uuid() }))
    .query(({ input }) => listInboundWebhookSources(input.workspaceId)),

  /**
   * What ONE inbound source received and what happened to it (pod admin):
   * newest first, keyset-paged, never the payload. Read-only.
   */
  adminListInboundDeliveries: podAdminProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(INBOUND_DELIVERIES_MAX_LIMIT)
          .default(INBOUND_DELIVERIES_DEFAULT_LIMIT),
        cursor: z
          .object({
            // A `timestamptz::text` (`2026-12-22 10:00:00.123456+00`).
            at: z
              .string()
              .refine(isRealCursorAt, "This cursor is not a real time"),
            id: z.string().uuid(),
          })
          .optional(),
      })
    )
    .query(({ input }) => listInboundDeliveries(input)),

  /**
   * Create an inbound source in a space (pod admin); the secret is shown
   * once. Owned by the admin who made it — the inbound door fires the space's
   * automations as the source's owner.
   */
  adminCreateInboundSource: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(
      z.object({
        workspaceId: z.string().uuid(),
        name: z.string().trim().min(1).max(100),
        /** Mark it as GitHub's: its deliveries become typed facts. */
        service: z.enum(INBOUND_SOURCE_SERVICES).optional(),
      })
    )
    .mutation(({ ctx, input }) =>
      createInboundWebhookSource({
        userId: ctx.userId,
        workspaceId: input.workspaceId,
        name: input.name,
        service: input.service,
      })
    ),

  /**
   * Adopt an existing inbound source as a service's (`github`), or clear the
   * mark with `service: null` (pod admin). The one call that makes a hook
   * made by hand land typed facts in its space as its owner.
   */
  adminSetInboundSourceService: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(
      z.object({
        id: z.string().uuid(),
        workspaceId: z.string().uuid(),
        service: z.enum(INBOUND_SOURCE_SERVICES).nullable(),
      })
    )
    .mutation(({ input }) => setInboundWebhookSourceService(input)),

  /** Replace an inbound source's secret (pod admin); shown once. */
  adminRotateInboundSourceSecret: podAdminProcedure
    .use(requireFreshAuthentication)
    .input(z.object({ id: z.string().uuid(), workspaceId: z.string().uuid() }))
    .mutation(({ input }) => rotateInboundWebhookSecret(input)),

  /**
   * Get recent deliveries for a subscription (pod admin)
   */
  deliveriesForSubscription: podAdminProcedure
    .input(
      z.object({
        subscriptionId: z.string().uuid(),
        limit: z.number().int().min(1).max(50).default(20),
      })
    )
    .query(async ({ input }) => {
      return db.query.webhookDeliveries.findMany({
        where: eq(webhookDeliveries.subscriptionId, input.subscriptionId),
        orderBy: (d, { desc }) => [desc(d.createdAt)],
        limit: input.limit,
      });
    }),

  /**
   * List recent deliveries for a subscription owned by the current user.
   *
   * Powers the Reactions Health tab + Replay. Verifies the subscription
   * belongs to the caller, then returns the delivery log mapped to the
   * `WebhookDeliveryItem` shape (id, status, responseStatus, attempt,
   * deliveredAt, createdAt).
   */
  deliveries: protectedProcedure
    .input(
      z.object({
        subscriptionId: z.string().uuid(),
        limit: z.number().int().min(1).max(100).default(50),
      })
    )
    .query(async ({ ctx, input }) => {
      const userId = ctx.userId;

      const subscription = await db.query.webhookSubscriptions.findFirst({
        where: and(
          eq(webhookSubscriptions.id, input.subscriptionId),
          eq(webhookSubscriptions.userId, userId)
        ),
        columns: { id: true },
      });
      if (!subscription) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Webhook subscription not found",
        });
      }

      const rows = await db.query.webhookDeliveries.findMany({
        where: eq(webhookDeliveries.subscriptionId, input.subscriptionId),
        orderBy: (d, { desc }) => [desc(d.createdAt)],
        limit: input.limit,
      });

      return rows.map((d) => ({
        id: d.id,
        status: d.status as "success" | "failed" | "pending",
        responseStatus:
          d.responseStatus != null ? String(d.responseStatus) : undefined,
        attempt: d.attempt,
        deliveredAt: d.deliveredAt ? d.deliveredAt.toISOString() : undefined,
        // createdAt is always set; the UI falls back to it (deliveredAt ??
        // createdAt) so pending/failed rows still show a time.
        createdAt: d.createdAt ? d.createdAt.toISOString() : undefined,
      }));
    }),
});

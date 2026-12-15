import { db, eq, and, messagingAccounts } from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";

export type MessagingAccountStatus =
  "connected" | "reconnection_required" | "disconnected";

export interface UpsertMessagingAccountInput {
  userId: string;
  provider: string;
  externalId: string;
  displayName: string;
  status: MessagingAccountStatus;
  workspaceId?: string | null;
  metadata?: Record<string, unknown>;
}

export const MessagingAccountService = {
  async upsert(input: UpsertMessagingAccountInput): Promise<void> {
    // The row and its fact commit together (durable events W-b); the fact
    // is delivered after commit, retried by the outbox if that fails.
    const owed = /* NEGCTL: no transaction, a failed owe leaves the write */ await (async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db))(async (tx) => {
      const [row] = await tx
        .insert(messagingAccounts)
        .values({
          userId: input.userId,
          provider: input.provider,
          externalId: input.externalId,
          displayName: input.displayName,
          status: input.status,
          // Persist the workspace pin when the caller supplies one (backfill does).
          // Callers without workspace context (the account.created webhook) leave
          // it null, matching the pre-existing behavior.
          workspaceId: input.workspaceId ?? null,
          metadata: input.metadata ?? {},
        })
        .onConflictDoUpdate({
          target: [
            messagingAccounts.userId,
            messagingAccounts.provider,
            messagingAccounts.externalId,
          ],
          set: {
            displayName: input.displayName,
            status: input.status,
            // Only overwrite the pin when a workspace is explicitly provided, so a
            // later contextless re-sync (account.created) can't wipe a pin that a
            // backfill established.
            ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            metadata: input.metadata ?? undefined,
            updatedAt: new Date(),
          },
        })
        .returning({ id: messagingAccounts.id });

      return oweEvent(tx, {
        subjectType: "messaging_account",
        action: "created",
        subjectId: row.id,
        userId: input.userId,
        workspaceId: input.workspaceId ?? null,
        data: {
          provider: input.provider,
          externalId: input.externalId,
          displayName: input.displayName,
          status: input.status,
        },
        delivery: "full",
      });
    });
    await dispatchOwed(owed);
  },

  async updateStatus(
    externalId: string,
    provider: string,
    status: MessagingAccountStatus,
    userId: string,
    workspaceId?: string | null
  ): Promise<void> {
    const owed = /* NEGCTL: no transaction, a failed owe leaves the write */ await (async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db))(async (tx) => {
      const [row] = await tx
        .update(messagingAccounts)
        .set({ status, updatedAt: new Date() })
        .where(
          and(
            eq(messagingAccounts.externalId, externalId),
            eq(messagingAccounts.provider, provider)
          )
        )
        .returning({ id: messagingAccounts.id });
      if (!row) return null;
      return oweEvent(tx, {
        subjectType: "messaging_account",
        action:
          status === "disconnected"
            ? "disconnected"
            : status === "reconnection_required"
              ? "reconnection_required"
              : "updated",
        subjectId: row.id,
        userId,
        workspaceId: workspaceId ?? null,
        data: { externalId, provider, status },
        delivery: "full",
      });
    });
    if (owed) await dispatchOwed(owed);
  },

  /**
   * Owner-floored status flip — the same transition as `updateStatus`, but the
   * WHERE also pins `user_id`, so it can only ever touch the caller's OWN row.
   *
   * `updateStatus` above matches on (externalId, provider) ALONE: it is fed by
   * inbound provider webhooks, where resolving the owner IS the lookup. That
   * shape is wrong for anything driven by a user request or by a push token
   * (which a caller could otherwise guess), so those paths use this door.
   *
   * Returns whether a row was actually touched, so a caller can tell "revoked"
   * from "there was nothing to revoke" instead of reporting a silent success.
   */
  async setStatusForUser(input: {
    userId: string;
    provider: string;
    externalId: string;
    status: MessagingAccountStatus;
    workspaceId?: string | null;
  }): Promise<boolean> {
    const owed = /* NEGCTL: no transaction, a failed owe leaves the write */ await (async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db))(async (tx) => {
      const [row] = await tx
        .update(messagingAccounts)
        .set({ status: input.status, updatedAt: new Date() })
        .where(
          and(
            eq(messagingAccounts.userId, input.userId),
            eq(messagingAccounts.provider, input.provider),
            eq(messagingAccounts.externalId, input.externalId)
          )
        )
        .returning({ id: messagingAccounts.id });

      if (!row) return null;

      return oweEvent(tx, {
        subjectType: "messaging_account",
        action:
          input.status === "disconnected"
            ? "disconnected"
            : input.status === "reconnection_required"
              ? "reconnection_required"
              : "updated",
        subjectId: row.id,
        userId: input.userId,
        workspaceId: input.workspaceId ?? null,
        data: {
          externalId: input.externalId,
          provider: input.provider,
          status: input.status,
        },
        delivery: "full",
      });
    });
    if (!owed) return false;
    await dispatchOwed(owed);
    return true;
  },
};

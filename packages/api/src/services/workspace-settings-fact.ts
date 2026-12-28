/**
 * A SPACE'S SETTINGS ARE WRITTEN WITH THEIR FACT.
 *
 * `WorkspaceRepository`'s settings writers (`mergeSettings`, `mergeDelivery`,
 * `setIdentityIcon`, `setHealthIgnore`, `setExposurePolicy`,
 * `replaceSpaceBrief`) append a repository echo (`workspaces.update.completed`,
 * the realtime push) and reach no reactor. The catalog's
 * `workspace.update.completed` ("a space's settings changed") is heard by the
 * person's automations, the webhooks and the search; a door that wrote
 * settings through the repository alone never told them.
 *
 * ONE helper for "a settings write and its fact": `write` runs in a
 * transaction with the repository echo held to the commit; when it wrote
 * (`wrote: true`) the fact is owed in the same transaction
 * (`delivery: "full"`), then delivered after the commit. A write that changed
 * nothing (a lost compare-and-set) owes nothing; a throw rolls both back.
 *
 * The payload names the settings keys that changed (`changedKeys`), never their
 * values: some are private (a delivery target, an exposure policy).
 *
 * Nothing that hears `workspace.update` writes settings back: no built-in rule
 * is declared on it, and the matcher, the webhooks and the search only read.
 */
import { getDb, type EventRepository } from "@synap/database";
import { dispatchOwed, oweEvent, type OweExecutor } from "@synap/events";
import { commitEntityWrite } from "./entities/entity-fact.js";

export async function writeSettingsOwing<T>(args: {
  workspaceId: string;
  /** The person acting: the fact's user. */
  userId: string;
  agentUserId?: string | null;
  /** The top-level settings keys the write touches (names only). */
  changedKeys: readonly string[];
  /** The write, on the transaction and the held-echo repository. */
  write: (
    tx: OweExecutor,
    events: EventRepository
  ) => Promise<{ wrote: boolean; value: T }>;
}): Promise<{ wrote: boolean; value: T }> {
  const database = await getDb();
  const committed = await commitEntityWrite(database, async (tx, events) => {
    const done = await args.write(tx as unknown as OweExecutor, events);
    const owed = done.wrote
      ? await oweEvent(tx as unknown as OweExecutor, {
          subjectType: "workspace",
          action: "update",
          subjectId: args.workspaceId,
          userId: args.userId,
          agentUserId: args.agentUserId ?? null,
          workspaceId: args.workspaceId,
          data: { changedKeys: [...args.changedKeys] },
          delivery: "full",
        })
      : null;
    return { done, owed };
  });
  await committed.afterCommit();
  if (committed.result.owed) await dispatchOwed(committed.result.owed);
  return committed.result.done;
}

/**
 * Gmail → mail as records (the `google`/`email.thread` sync-kind handler).
 *
 * Declared, not coded: its read (`gmail_list_threads`; first run
 * `newer_than:<windowDays>d`, steady `after:<epoch seconds of the last completed
 * run>`; bodies through `gmail_get_thread` on a run that writes them) and its
 * write (the `channel/thread` shape: the thread as a channel with its
 * messages, its correspondents extracted from them) are the mapping in
 * `google-sync-mappings.ts`, or the one the tool row declares
 * (`metadata.sync.kinds["email.thread"].mapping`).
 */

import { drizzleSql, entities, eq } from "@synap/database";
import { GOOGLE_PROVIDER } from "./map-gcal-to-graph.js";
import { mailRefreshPatch } from "./mail-refresh.js";
import type { SyncGraphEntity } from "./sync-graph.js";
import type { SyncKindContext, SyncWriteTx } from "./sync-kind-registry.js";
import { registerDeclaredSyncKind } from "./declared-sync-kind.js";
import { GOOGLE_THREAD_MAPPING } from "./google-sync-mappings.js";

registerDeclaredSyncKind({
  provider: GOOGLE_PROVIDER,
  kind: "email.thread",
  defaults: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
  builtIn: GOOGLE_THREAD_MAPPING,
  /**
   * A matched mail record (a re-read, "Bring in again from…") takes what the
   * provider now says of its message: the text and the sender, only what
   * differs. Written through the landing's transaction, which owes the
   * update fact; the runner holds it under the connection's update verdict.
   */
  async refreshExisting(
    entityId: string,
    entity: SyncGraphEntity,
    _ctx: SyncKindContext,
    tx: SyncWriteTx
  ) {
    if (entity.profileSlug !== "mail") return false;
    const [row] = await tx
      .select({ properties: entities.properties, title: entities.title })
      .from(entities)
      .where(eq(entities.id, entityId))
      .limit(1);
    const patch = mailRefreshPatch(
      (row?.properties ?? {}) as Record<string, unknown>,
      entity.properties
    );
    const retitle = !!row && row.title !== entity.title;
    if (Object.keys(patch).length === 0 && !retitle) return false;
    await tx
      .update(entities)
      .set({
        ...(retitle ? { title: entity.title } : {}),
        properties: drizzleSql`COALESCE(${entities.properties}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(entities.id, entityId));
    return true;
  },
});

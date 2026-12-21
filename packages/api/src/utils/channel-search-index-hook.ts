/**
 * A channel write reaches the search index (finding f038f9b1).
 *
 * `ChannelRepository` announced its writes on its own event bus only, so no
 * reactor ever heard of a channel and it reached the `channels` collection
 * only on a full reindex. At startup (`setup-event-broadcasting.ts`) this
 * registers a listener on the repository (`onChannelWrite`) that enqueues the
 * same per-row `search-index` job the entity/document/view reactors send
 * (`enqueueSearchIndex`, @synap/events): the search effect only, no webhook,
 * automation or peer-sync fan-out for a channel write.
 *
 * Covers the repository's writes. A direct `db.insert(channels)` that does
 * not go through the repository announces nothing and is still caught by the
 * full reindex.
 */

import { onChannelWrite } from "@synap/database";
import { enqueueSearchIndex } from "@synap/events";

type Boss = Parameters<typeof enqueueSearchIndex>[0];

export function registerChannelSearchIndex(getBoss: () => Boss): void {
  onChannelWrite(async ({ action, channelId }) => {
    await enqueueSearchIndex(getBoss(), {
      subjectType: "channel",
      action,
      subjectId: channelId,
    });
  });
}

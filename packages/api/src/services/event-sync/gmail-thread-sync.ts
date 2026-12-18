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

import { GOOGLE_PROVIDER } from "./map-gcal-to-graph.js";
import { registerDeclaredSyncKind } from "./declared-sync-kind.js";
import { GOOGLE_THREAD_MAPPING } from "./google-sync-mappings.js";

registerDeclaredSyncKind({
  provider: GOOGLE_PROVIDER,
  kind: "email.thread",
  defaults: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
  builtIn: GOOGLE_THREAD_MAPPING,
});

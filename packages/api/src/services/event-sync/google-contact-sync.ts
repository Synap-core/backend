/**
 * Google Contacts → people (the `google`/`contact` sync-kind handler).
 *
 * Declared, not coded: its read (`contacts_list`, People connections,
 * LAST_MODIFIED_DESCENDING) and its write (the `person/contact` shape) are the
 * mapping in `google-sync-mappings.ts`, or the one the tool row declares
 * (`metadata.sync.kinds.contact.mapping`). The People API has no modified-since
 * filter short of a sync token, so a steady run re-reads the `itemLimit` most
 * recently modified contacts; the runner's external-link match makes that
 * idempotent (merged, never duplicated).
 */

import { GOOGLE_PROVIDER } from "./map-gcal-to-graph.js";
import { registerDeclaredSyncKind } from "./declared-sync-kind.js";
import { GOOGLE_CONTACT_MAPPING } from "./google-sync-mappings.js";

registerDeclaredSyncKind({
  provider: GOOGLE_PROVIDER,
  kind: "contact",
  defaults: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
  // People API documents no web URL for a contact: the mapping declares none.
  builtIn: GOOGLE_CONTACT_MAPPING,
});

/**
 * Google People connection → sync graph mapper (PURE function; no I/O).
 *
 * Input is one `connections[]` Person from the `contacts_list` verb
 * (`people.connections.list`, personFields names,emailAddresses,phoneNumbers,
 * organizations).
 *
 * A contact is a `person` (a `contact` is a person wearing a business hat — the
 * kind/facet manifest converts `contact` → person). Its upsert identity is the
 * People `resourceName` under the `google` provider, so a re-sync hits the
 * external link exactly. A contact WITH an email shares the `person:<email>` ref
 * with the same address seen on events/threads, so the run folds them together.
 *
 * CONFIDENCE GATE: a contact with neither an email nor a phone carries no strong
 * identity signal, so it could only ever merge on a name — it is skipped rather
 * than imported as an unmatchable duplicate. `url` is null: Google documents no
 * web URL for a People resource, and a place is never guessed.
 *
 * The rules live in the `person/contact` shape writer; Google's field paths in
 * its declared mapping (`google-sync-mappings.ts`).
 */

import type { SyncGraph } from "./sync-graph.js";
import { GOOGLE_PROVIDER } from "./map-gcal-to-graph.js";
import { writeContactShape, isShapeSkip } from "./shape-writers.js";
import { GOOGLE_CONTACT_MAPPING } from "./google-sync-mappings.js";
import { syncKindMappingSchema, type ContactMapping } from "./sync-mapping.js";

const CONTACT_MAPPING = syncKindMappingSchema.parse(
  GOOGLE_CONTACT_MAPPING
) as ContactMapping;

interface Primary {
  metadata?: { primary?: boolean } | null;
}

export interface GooglePerson {
  resourceName?: string;
  names?: Array<Primary & { displayName?: string }> | null;
  emailAddresses?: Array<Primary & { value?: string }> | null;
  phoneNumbers?: Array<Primary & { value?: string }> | null;
  organizations?: Array<Primary & { name?: string; title?: string }> | null;
}

export interface GoogleContactGraph {
  resourceName: string;
  graph: SyncGraph;
}

export function mapGoogleContactToGraph(
  person: GooglePerson
): GoogleContactGraph | null {
  const written = writeContactShape(CONTACT_MAPPING, person, GOOGLE_PROVIDER);
  if (isShapeSkip(written)) return null;
  return { resourceName: written.externalId, graph: written.graph };
}

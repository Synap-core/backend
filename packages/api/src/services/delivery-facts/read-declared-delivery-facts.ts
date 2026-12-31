/**
 * The delivery-fact map this pod has INSTALLED for one delivery source
 * (design fa4dc38b, slice BE4): the package that owns the source declares it
 * as `spec.metadata.deliveryFacts` on its capability, which reaches the pod
 * as the container's `capabilities.metadata` (applier
 * `declaredContainerMetadata`, reconciler `stampContainerMetadata`).
 *
 * ONLY from the source's own approved catalog install (`approved = true`,
 * `template_key` = `DELIVERY_SOURCE_PACKAGE_KEY[source]`): a person's hand-made capability never sets the map, and
 * `capabilityContainers.create` refuses `metadata.deliveryFacts` from anyone
 * but the definition applier.
 *
 * Read like `readInstalledCatalog` (designs/design-door.ts): the newest
 * container that declares one for `source` wins; `missing` when none does,
 * `unreadable` when the one it carries cannot be parsed. NEVER an empty map:
 * a caller must not read "no map" as "nothing matched".
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@synap/database";
import { capabilities } from "@synap/database/schema";
import {
  parseDeliveryFactMap,
  type DeliveryFactMap,
} from "@synap-core/types/delivery-facts";

/** The metadata key a package declares its map under. */
export const DELIVERY_FACTS_METADATA_KEY = "deliveryFacts";

/**
 * The catalog package (its `template_key`) that owns each delivery source: the
 * ONLY container whose map the pod reads. `approved` is settable by anyone who
 * can write the container, so the address is what pins the map to the package.
 */
export const DELIVERY_SOURCE_PACKAGE_KEY: Record<string, string> = {
  "github-app": "github",
};

export type DeliveryFactsRead =
  | { status: "declared"; map: DeliveryFactMap }
  | { status: "missing"; message: string }
  | { status: "unreadable"; message: string };

export async function readDeclaredDeliveryFacts(
  source: string
): Promise<DeliveryFactsRead> {
  const packageKey = DELIVERY_SOURCE_PACKAGE_KEY[source];
  if (!packageKey) {
    return {
      status: "missing",
      message: `no package owns delivery facts for ${source}`,
    };
  }
  const rows = await db
    .select({ metadata: capabilities.metadata })
    .from(capabilities)
    .where(
      and(
        // Only the source's own package, approved: no other row sets the map.
        eq(capabilities.approved, true),
        eq(capabilities.templateKey, packageKey),
        sql`${capabilities.metadata} -> ${DELIVERY_FACTS_METADATA_KEY} ->> 'source' = ${source}`
      )
    )
    .orderBy(desc(capabilities.updatedAt))
    .limit(1);
  const raw = (rows[0]?.metadata as Record<string, unknown> | undefined)?.[
    DELIVERY_FACTS_METADATA_KEY
  ];
  if (raw === undefined) {
    return {
      status: "missing",
      message: `no installed package declares delivery facts for ${source}`,
    };
  }
  const parsed = parseDeliveryFactMap(raw);
  if (!parsed.ok) {
    return {
      status: "unreadable",
      message: `the installed delivery facts for ${source} cannot be read: ${parsed.error}`,
    };
  }
  return { status: "declared", map: parsed.map };
}

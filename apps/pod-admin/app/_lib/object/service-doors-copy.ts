/**
 * The words of a record's service doors (`service-doors.tsx`), as catalogs
 * (`@synap-core/types/i18n`): English is the source and the type. The door
 * says what the Source page's trail says ("Open in {service}"); the service's
 * name comes from the one registry (`resolveServiceName`), never from here.
 * DRAFT French ("vous"), awaiting the founder's review.
 */
import type { Catalog } from "@synap-core/types/i18n";

export const en = {
  "doors.label": "Where it lives",
  "door.open": "Open in {service}",
  "door.openAt": "Open in {service} · {host}",
} as const;

export const fr: Catalog<typeof en> = {
  "doors.label": "Où il se trouve",
  "door.open": "Ouvrir dans {service}",
  "door.openAt": "Ouvrir dans {service} · {host}",
};

export const SERVICE_DOORS_CATALOGS = { en, fr };

/**
 * "Add a source", step 1 and step 3, pure: (what `connectors.providers`
 * answered, what the person typed, who they are) in, the rows to draw out.
 *
 * Step 1 lists the services the pod can connect, grouped by what comes in
 * (the intake types of `INTAKE_TYPES`, never a bare "type"). Services not yet
 * connected come first inside a group; a connected one stays listed with its
 * mark, so a second look never reads as "gone". "Any service that sends
 * webhooks" is a row only a pod admin sees: creating one is admin-only
 * (`adminCreateInboundSource`). "Follow a page or feed" is absent: no door
 * exists for it yet (slice L6).
 *
 * Words are not here: the group and chip words are `add-source-copy.ts`, the
 * service name comes from the service-marks door.
 */

import {
  INTAKE_TYPES,
  resolveIntakeType,
} from "@synap-core/types/capability-intents";

/** One row of `connectors.providers`: only what this reads. */
export interface ServiceRowInput {
  id: string;
  sourceName: string;
  connected: boolean;
  connectionId?: string;
  pendingInstall?: { proposalIds: string[] } | null;
  /** What a connection brings; `undefined` = unknown. */
  syncKinds?: ReadonlyArray<{ kind: string }>;
}

export type ServiceState = "available" | "pending_install" | "connected";

export interface ServiceEntry {
  id: string;
  name: string;
  state: ServiceState;
  connectionId: string | null;
  /** The intake types it brings, in the closed list's order. */
  intakes: string[];
}

/** The group of services whose intake is not declared. */
export const OTHER_GROUP = "other";

export interface ServiceGroup {
  /** An intake type key, or {@link OTHER_GROUP}. */
  key: string;
  entries: ServiceEntry[];
}

const INTAKE_ORDER: readonly string[] = INTAKE_TYPES.map((t) => t.key);

/** The intake types a service brings, deduped, in the closed list's order. */
export function intakesOf(kinds: ServiceRowInput["syncKinds"]): string[] {
  const found = new Set<string>();
  for (const k of kinds ?? []) {
    const type = resolveIntakeType(k.kind);
    if (type) found.add(type);
  }
  return INTAKE_ORDER.filter((k) => found.has(k));
}

export function serviceState(row: ServiceRowInput): ServiceState {
  if (row.connected) return "connected";
  if ((row.pendingInstall?.proposalIds.length ?? 0) > 0) {
    return "pending_install";
  }
  return "available";
}

const STATE_RANK: Record<ServiceState, number> = {
  available: 0,
  pending_install: 1,
  connected: 2,
};

/** One entry per provider id (the first row wins), no filtering. */
export function serviceEntries(
  rows: readonly ServiceRowInput[]
): ServiceEntry[] {
  const byId = new Map<string, ServiceEntry>();
  for (const r of rows) {
    if (byId.has(r.id)) continue;
    byId.set(r.id, {
      id: r.id,
      name: r.sourceName,
      state: serviceState(r),
      connectionId: r.connectionId ?? null,
      intakes: intakesOf(r.syncKinds),
    });
  }
  return [...byId.values()];
}

/**
 * Does the entry answer the search? The service's name, or the NAME of what
 * it brings (`intakeNames`, the words on screen), case-insensitive.
 */
export function entryMatches(
  entry: ServiceEntry,
  query: string,
  intakeNames: Readonly<Record<string, string>>
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (entry.name.toLowerCase().includes(q)) return true;
  return entry.intakes.some((k) =>
    (intakeNames[k] ?? k).toLowerCase().includes(q)
  );
}

/**
 * The groups of step 1: by the first intake type (closed-list order), the
 * unknown ones last; inside a group, not connected first, then by name.
 * Empty groups are not returned.
 */
export function groupServices(
  entries: readonly ServiceEntry[],
  query: string,
  intakeNames: Readonly<Record<string, string>>
): ServiceGroup[] {
  const groups = new Map<string, ServiceEntry[]>();
  for (const e of entries) {
    if (!entryMatches(e, query, intakeNames)) continue;
    const key = e.intakes[0] ?? OTHER_GROUP;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const order = [...INTAKE_ORDER, OTHER_GROUP];
  return order
    .filter((k) => groups.has(k))
    .map((key) => ({
      key,
      entries: (groups.get(key) ?? []).sort(
        (a, b) =>
          STATE_RANK[a.state] - STATE_RANK[b.state] ||
          a.name.localeCompare(b.name)
      ),
    }));
}

/**
 * Does the webhook row show? Only a pod admin may create an inbound source,
 * so a member never sees a row that would end in a refusal; the row also
 * answers the search by its own words.
 */
export function showWebhookRow(
  isPodAdmin: boolean,
  query: string,
  rowWords: string
): boolean {
  if (!isPodAdmin) return false;
  const q = query.trim().toLowerCase();
  return !q || rowWords.toLowerCase().includes(q);
}

/** Where "Done" goes: the connection's page, else the list. */
export function doneHref(
  target: { kind: "service"; connectionId: string | null } | { kind: "webhook" }
): string {
  if (target.kind === "service" && target.connectionId) {
    return `/sources/${encodeURIComponent(target.connectionId)}`;
  }
  return "/sources";
}

/** A webhook's form is complete: a name and a space. */
export function webhookFormReady(name: string, workspaceId: string): boolean {
  return name.trim().length > 0 && workspaceId.length > 0;
}

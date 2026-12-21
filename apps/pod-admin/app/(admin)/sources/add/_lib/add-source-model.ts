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
  target:
    | { kind: "service"; connectionId: string | null }
    | { kind: "webhook"; sourceId: string | null }
): string {
  if (target.kind === "webhook" && target.sourceId) {
    return `/sources/${encodeURIComponent(target.sourceId)}`;
  }
  if (target.kind === "service" && target.connectionId) {
    return `/sources/${encodeURIComponent(target.connectionId)}`;
  }
  return "/sources";
}

/** A webhook's form is complete: a name and a space. */
export function webhookFormReady(name: string, workspaceId: string): boolean {
  return name.trim().length > 0 && workspaceId.length > 0;
}

// ─── The flow in the address ────────────────────────────────────────

export type FlowStep = "pick" | "service" | "webhook" | "done";

export interface FlowState {
  step: FlowStep;
  /** A provider id, for `service` and `done`. */
  service: string | null;
}

const FLOW_STEPS: readonly FlowStep[] = ["pick", "service", "webhook", "done"];

/**
 * The step the address names (`?step=&service=`), so Back works and a reload
 * lands where the person was. A step that needs a service and has none, or
 * an unknown step, reads as step 1. The webhook secret never rides in the
 * address: after a reload the webhook step is its form again. The webhook
 * step is a pod admin's (`showWebhookRow`): a member's address naming it
 * reads as step 1, the same answer as the list they pick from.
 */
export function readFlow(
  params: {
    get(key: string): string | null;
  },
  viewer: { isPodAdmin: boolean }
): FlowState {
  const step = params.get("step") as FlowStep | null;
  const service = params.get("service")?.trim() || null;
  if (!step || !FLOW_STEPS.includes(step))
    return { step: "pick", service: null };
  if (step === "webhook" && !viewer.isPodAdmin)
    return { step: "pick", service: null };
  if ((step === "service" || step === "done") && !service) {
    return { step: "pick", service: null };
  }
  return {
    step,
    service: step === "webhook" || step === "pick" ? null : service,
  };
}

export function flowHref(flow: { step: FlowStep; service?: string | null }) {
  if (flow.step === "pick") return "/sources/add";
  const q = new URLSearchParams({ step: flow.step });
  if (flow.service) q.set("service", flow.service);
  return `/sources/add?${q.toString()}`;
}

/** Picking a connected service opens its connection; any other connects. */
export function pickTarget(
  entry: Pick<ServiceEntry, "id" | "state" | "connectionId">
): { kind: "open"; href: string } | { kind: "connect"; href: string } {
  if (entry.state === "connected") {
    return {
      kind: "open",
      href: doneHref({ kind: "service", connectionId: entry.connectionId }),
    };
  }
  return {
    kind: "connect",
    href: flowHref({ step: "service", service: entry.id }),
  };
}

/** Why a create was refused, from the pod's error code (never its English). */
export type CreateRefusal = "forbidden" | "conflict" | "other";

export function createRefusalOf(
  code: string | null | undefined
): CreateRefusal {
  if (code === "FORBIDDEN") return "forbidden";
  if (code === "CONFLICT") return "conflict";
  return "other";
}

/** The only choice is the choice: the id to pre-pick, else none. */
export function onlySpace(
  spaces: ReadonlyArray<{ id: string }>
): string | null {
  return spaces.length === 1 ? (spaces[0]?.id ?? null) : null;
}

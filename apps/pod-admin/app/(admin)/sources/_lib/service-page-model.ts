/**
 * The service page of Sources (`/sources/service/<key>`): ONE service and the
 * connections inside it (accounts, keys, webhooks, feeds, a GitHub account),
 * from `connectors.sources` → `services[]`. PURE: entries in, rows and doors
 * out, tested at the seam.
 *
 * Each connection keeps its own detail and its own remove, on its own page
 * (`/sources/<connectionId>`): the service page only lists them and holds the
 * one move that belongs to the service, "Add a connection".
 */

import {
  connectionDoor,
  serviceHref,
  toneOfState,
  type CardState,
  type ConnectionInput,
  type ServiceInput,
} from "./source-list-model";
import type { SourceTone } from "./source-page-model";

/** The word of a connection's kind (a catalog key suffix, `kind.<key>`). */
export type ConnectionKindWord =
  "account" | "key" | "webhook" | "feed" | "githubAccount";

export interface ConnectionRow {
  id: string;
  /** Its own exact mark (`google-calendar`). */
  provider: string;
  kind: ConnectionKindWord;
  /** Its name from the package or the hook, never a vault id. */
  name: string;
  /** The account it signs in as, when it has one. */
  accountHint: string | null;
  /**
   * Whose it is, for an admin's view only (`null` for a member: they see
   * their own and nothing else).
   */
  owner: "mine" | "other" | null;
  state: CardState;
  tone: SourceTone;
  /** What comes in (intake types, deduped). */
  kinds: string[];
  workspaceId: string | null;
  /** Its own detail page; null = it has none. */
  href: string | null;
}

export function findService(
  services: readonly ServiceInput[],
  key: string
): ServiceInput | null {
  return services.find((s) => s.key === key) ?? null;
}

/**
 * The service a connection belongs to, by any id the row answers to: its own
 * id or a registry id merged into it (`connectionIds` of its source row). An
 * old `/sources/<connectionId>` link or a `?focus=<connectionId>` resolves
 * here to the entry that holds it; null = no such connection for this reader.
 */
export function serviceKeyOfConnection(
  services: readonly ServiceInput[],
  sources: readonly { id: string; connectionIds?: readonly string[] }[],
  id: string
): string | null {
  const ids = new Set([id]);
  for (const s of sources) {
    if (s.id === id || s.connectionIds?.includes(id)) {
      ids.add(s.id);
      for (const c of s.connectionIds ?? []) ids.add(c);
    }
  }
  return (
    services.find((s) => s.connections.some((c) => ids.has(c.id)))?.key ?? null
  );
}

/** A breadcrumb step: a label, and a door when it is not the page itself. */
export interface Crumb {
  label: string;
  href?: string;
}

/**
 * The "Sources › {service}" middle step of a connection page's breadcrumb:
 * the service that holds this connection, when it has a service page (an
 * address that names no service has none, so its crumb is null).
 */
export function serviceCrumbOf(
  data:
    | {
        services: readonly ServiceInput[];
        sources: readonly { id: string; connectionIds?: readonly string[] }[];
      }
    | undefined,
  id: string
): Crumb | null {
  if (!data) return null;
  const key = serviceKeyOfConnection(data.services, data.sources, id);
  const entry = key ? findService(data.services, key) : null;
  return entry && entry.kind === "service"
    ? { label: entry.name, href: serviceHref(entry.key) }
    : null;
}

function kindWord(c: ConnectionInput): ConnectionKindWord {
  return c.store === "code_host" ? "githubAccount" : c.kind;
}

function accountHintOf(c: ConnectionInput): string | null {
  const hint = c.accountHint?.trim();
  if (!hint) return null;
  return hint.toLowerCase() === c.name.trim().toLowerCase() ? null : hint;
}

export function connectionRows(
  entry: ServiceInput,
  viewer: { isAdmin: boolean; mineIds: ReadonlySet<string> }
): ConnectionRow[] {
  return entry.connections.map((c) => ({
    id: c.id,
    provider: c.provider,
    kind: kindWord(c),
    name: c.name,
    // Null renders as nothing, never an id; the same word as the name is said once.
    accountHint: accountHintOf(c),
    owner: viewer.isAdmin
      ? viewer.mineIds.has(c.id)
        ? "mine"
        : "other"
      : null,
    state: c.state,
    tone: toneOfState(c.state),
    kinds: [...new Set(c.intakes.map((i) => i.type))],
    workspaceId: c.workspaceId,
    href: connectionDoor(c),
  }));
}

/**
 * "Add a connection": Add a source, naming this service when it is one the
 * marks know (its family), plain otherwise.
 */
export function addConnectionHref(entry: ServiceInput): string {
  return entry.kind === "service" && entry.provider !== "generic"
    ? `/sources/add?service=${encodeURIComponent(entry.provider)}`
    : "/sources/add";
}

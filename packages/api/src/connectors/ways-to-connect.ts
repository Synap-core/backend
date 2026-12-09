/**
 * WHICH WAY TO CONNECT A CALL USES — the rule (design 26e884d9, founder-approved
 * 8 Dec 2026, slice M2; the rows are slice M1, `tool-methods.ts`).
 *
 * A tool that declares several ways to connect (Synap's App through the
 * broker, your own App key, a personal token) is installed as ONE anchor row
 * (name, governance, grants, verb catalog) plus one row per way, each holding
 * that way's credential. At run time the dispatcher picks ONE way:
 *
 *   1. the ways the VERB accepts (its catalog entry's `methods`; absent: all),
 *   2. of those, the ways the acting person has connected (probed by the
 *      dispatcher: a live broker connection, a vault key they can use, a
 *      credential bound to them in the capability's registry),
 *   3. the first in the capability's preference order.
 *
 * A pinned way (an approved proposal's replay, or a call that named the way's
 * own row) is not picked again: it is used or refused, never swapped. No way
 * connected is a refusal that names the ways that would unlock the verb,
 * never a fallback to another credential. Governance never moves: the gate,
 * the grants and the proposal stay on the anchor.
 *
 * Pure: the dispatcher (`external-dispatch.ts`) reads the rows and probes each
 * way; this file orders, filters and words.
 */

import type { tools } from "@synap/database/schema";
import { credentialKind } from "../services/capabilities/capability-connections.js";

type ToolRow = typeof tools.$inferSelect;

/** A way-to-connect row as the pick reads it. */
export type WayRow = Pick<
  ToolRow,
  "id" | "name" | "credentialRef" | "authBinding" | "authMethod" | "metadata"
>;

/** What a way says about itself (`metadata.authMethod`, written by M1). */
interface WayMetadata {
  label: string | null;
  acts: string | null;
  rank: number;
}

function wayMetadata(row: Pick<WayRow, "metadata">): WayMetadata {
  const raw = (row.metadata as Record<string, unknown> | null)?.authMethod;
  const m =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    label: typeof m.label === "string" && m.label ? m.label : null,
    acts: typeof m.acts === "string" ? m.acts : null,
    rank:
      typeof m.rank === "number" && Number.isFinite(m.rank)
        ? m.rank
        : Number.MAX_SAFE_INTEGER,
  };
}

/** The way's key (`tools.auth_method`); "" for a row that is not a way. */
export function wayKey(row: Pick<WayRow, "authMethod">): string {
  return row.authMethod ?? "";
}

/** What a person reads for the way ("Synap's GitHub App"), else its key. */
export function wayLabel(row: Pick<WayRow, "authMethod" | "metadata">): string {
  return wayMetadata(row).label ?? wayKey(row);
}

/** The ways, most preferred first (the capability's `preference`, then key). */
export function orderWays<T extends WayRow>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      wayMetadata(a).rank - wayMetadata(b).rank ||
      wayKey(a).localeCompare(wayKey(b))
  );
}

/**
 * The way keys a verb accepts, read off the anchor's verb catalog (the entry
 * whose `id` is the verb's name). `null` = every way: no verb named, a verb
 * the catalog does not list (a verb minted on the pod), or an entry that
 * declares no `methods`.
 */
export function verbAcceptedWays(
  catalog: unknown,
  verb: string | null | undefined
): string[] | null {
  if (!verb || !Array.isArray(catalog)) return null;
  const entry = catalog.find(
    (v): v is Record<string, unknown> =>
      !!v && typeof v === "object" && (v as { id?: unknown }).id === verb
  );
  const methods = entry?.methods;
  if (!Array.isArray(methods)) return null;
  return methods.filter((m): m is string => typeof m === "string");
}

/** The ways the verb accepts, in preference order. */
export function acceptedWays<T extends WayRow>(
  rows: readonly T[],
  accepted: readonly string[] | null
): T[] {
  const ordered = orderWays(rows);
  return accepted === null
    ? ordered
    : ordered.filter((r) => accepted.includes(wayKey(r)));
}

function isBrokerRef(ref: string | null): boolean {
  return !!ref && /^nango:\/\//i.test(ref);
}

/**
 * Does this registry credential (`secrets` row) serve this way? A credential
 * tagged with a way (`secrets.auth_method`, 0491) serves that way only. An
 * untagged one (a broker account the sync recorded, a key added before the
 * ways existed) serves the ONE way of its kind: a broker account the one
 * broker way, a key the one key way; with two ways of its kind it serves
 * neither, since which one it was meant for cannot be told.
 */
export function secretServesWay(
  secret: {
    authMethod: string | null;
    accountHint: string | null;
    providerIntegrationId: string | null;
  },
  key: string,
  ways: readonly WayRow[]
): boolean {
  if (secret.authMethod) return secret.authMethod === key;
  const broker = credentialKind(secret) === "nango";
  const sameKind = ways.filter((w) => isBrokerRef(w.credentialRef) === broker);
  return sameKind.length === 1 && wayKey(sameKind[0]!) === key;
}

/** One way, as a refusal names it. */
export interface WayToConnect {
  key: string;
  label: string;
  acts: string | null;
}

export function describeWay(
  row: Pick<WayRow, "authMethod" | "metadata">
): WayToConnect {
  return {
    key: wayKey(row),
    label: wayLabel(row),
    acts: wayMetadata(row).acts,
  };
}

function orList(labels: string[]): string {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}`;
}

/** The refusal when none of the ways the verb accepts is connected. */
export function noWayConnectedMessage(args: {
  toolName: string;
  verb: string | null | undefined;
  ways: readonly WayToConnect[];
}): string {
  const tool = `"${args.toolName}"`;
  if (args.ways.length === 0) {
    return `No way to connect ${tool} can serve ${args.verb ? `"${args.verb}"` : "this call"}. Nothing ran.`;
  }
  const how = orList(args.ways.map((w) => w.label));
  const needs = args.verb
    ? `"${args.verb}" needs ${tool} connected with ${how}.`
    : `${tool} needs connecting with ${how}.`;
  return `${needs} Nothing ran. Ask the user to connect it on the capability's page (Settings → Connectors).`;
}

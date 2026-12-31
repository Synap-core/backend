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
 *   3. of those, the first one connected with a credential of the person's OWN
 *      (`isOwnCredential`: a sign-in of theirs, a key they keep for
 *      themselves); only when they have none, the first one connected with a
 *      SHARED one (a pod-wide key, whoever stored it). The capability's
 *      preference order decides between equals (founder, 31 Dec 2026: your own
 *      connection is always used first).
 *
 * A way of the person's own that cannot act ends the pick when no own way came
 * before it: a sign-in that expired, or one that could not be READ while the
 * pod knows they have it. Nothing acts in its place; the person reconnects or
 * tries again (founder, 31 Dec 2026: the pod never switches quietly). A way
 * that could not be read and that the pod does not know as theirs is passed
 * over, so an outage never takes the shared one from someone who has only it.
 *
 * A pinned way (an approved proposal's replay, or a call that named the way's
 * own row) is not picked again: it is used or refused, never swapped. No way
 * connected is a refusal that names the ways that would unlock the verb,
 * never a fallback to another credential. Governance never moves: the gate,
 * the grants and the proposal stay on the anchor.
 *
 * No I/O here: the dispatcher (`external-dispatch.ts`) reads the rows and
 * probes each way; this file orders, filters, picks and words.
 */

import type { tools } from "@synap/database/schema";
import { credentialKind } from "../services/capabilities/credential-kind.js";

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

/**
 * Is this stored credential the person's own? Theirs AND kept for themselves:
 * a pod-wide key is a shared one, for the person who stored it too.
 */
export function isOwnCredential(
  credential: { userId: string; isPodWide: boolean | null },
  userId: string
): boolean {
  return credential.userId === userId && credential.isPodWide !== true;
}

/** What a probe says of one way. */
export type WayAnswer<C, F> =
  | ({ kind: "connected"; own: boolean } & C)
  | { kind: "not_connected" }
  /** Theirs, or not known not to be, and it cannot act: the pick stops here. */
  | ({ kind: "fault" } & F)
  /** Unreadable, and the pod knows no connection of theirs behind it. */
  | ({ kind: "unread" } & F);

/**
 * Step 3 of the rule, over the candidates in preference order: the first own
 * way, else the first shared one, else the first way that could not be read
 * (as a fault: "not connected" is not known), else `null`. A fault met before
 * an own way is the answer (see above). The ways after an own one are not
 * probed.
 */
export async function pickOwnFirst<T, C extends object, F extends object>(
  candidates: readonly T[],
  probe: (way: T) => Promise<WayAnswer<C, F>>
): Promise<
  | { kind: "picked"; way: T; answer: { own: boolean } & C }
  | ({ kind: "fault" } & F)
  | null
> {
  let shared: { kind: "picked"; way: T; answer: { own: boolean } & C } | null =
    null;
  let unread: ({ kind: "fault" } & F) | null = null;
  for (const way of candidates) {
    const answer = await probe(way);
    if (answer.kind === "fault") return answer;
    if (answer.kind === "unread") {
      unread ??= { ...answer, kind: "fault" };
      continue;
    }
    if (answer.kind === "not_connected") continue;
    if (answer.own) return { kind: "picked", way, answer };
    shared ??= { kind: "picked", way, answer };
  }
  return shared ?? unread;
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
  return `${needs} Nothing ran. Ask the user to connect it in Sources › Add a source.`;
}

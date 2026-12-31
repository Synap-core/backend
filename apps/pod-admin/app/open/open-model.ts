/**
 * The pure half of `/open`: what a bounce card may claim about the object it
 * bounces, where a resolved bare id goes, and an entity's summary line. The
 * pages under `/open` only fetch and draw.
 */

import type { AppRouter } from "@synap-core/api-types";
import {
  presentationFromUiHints,
  resolveEntityMedia,
  type MediaRef,
} from "@synap-core/types/presentation";
import type { inferRouterInputs } from "@trpc/server";
import { shortDescription } from "../_lib/object/object-summaries";
import { isHtmlPageMime } from "../_lib/object/content/document-model";
import { isUuid } from "../../lib/format";
import {
  BOUNCE_TYPES,
  HOST_TYPES,
  isSafeOpenId,
  type ParsedOpen,
} from "./open-params";
import { openT } from "./copy";

/**
 * What the card of a kind `/open` does not draw says.
 *
 *   - The object has a console page this viewer may open: that page is the
 *     card's one door, and the card says nothing else.
 *   - It has none: the card says so plainly, and offers no door. Pod admin
 *     is the one app (decision 544dfb81): it never points at another one.
 */
export interface BounceCard {
  summary: string | null;
  status: string | null;
}

export function bounceCard({
  consolePage,
}: {
  consolePage: boolean;
}): BounceCard {
  if (consolePage) return { summary: null, status: null };
  const t = openT();
  return {
    summary: t("bounce.noPage"),
    status: t("bounce.noWebPage"),
  };
}

/** `diagnose.resolveOpen`'s body (`OpenTarget`, resolve-open-target.ts). */
export interface ResolvedOpen {
  type: string;
  id: string;
  displayName: string | null;
  workspaceId: string | null;
  /** When the object last changed; null when its table does not record it. */
  updatedAt: Date | null;
  openable: boolean;
  /** Address parameters the link must carry (only runs: `flowType`). */
  params?: Record<string, string>;
}

export type RunFlowType =
  inferRouterInputs<AppRouter>["runs"]["get"]["flowType"];

/**
 * `runs.get`'s flow types, as a runtime list. Keyed by the router's own type,
 * so a member added or removed there fails the typecheck here.
 */
const RUN_FLOW_TYPES: readonly string[] = Object.keys({
  automation: true,
  playbook: true,
  capture: true,
  capability: true,
  session: true,
  chat: true,
  agent_write: true,
} satisfies Record<RunFlowType, true>);

/** True iff `value` is a flow type `runs.get` accepts (a link's `?flowType=`). */
export function isRunFlowType(
  value: string | null | undefined
): value is RunFlowType {
  return !!value && RUN_FLOW_TYPES.includes(value);
}

/**
 * The flow type a run page reads: the link's own when it is valid, else the
 * resolver's (`diagnose.resolveOpen` types automation and playbook runs), else
 * null — the page then says it cannot tell which run this is.
 */
export function runFlowTypeOf(
  fromLink: string | null | undefined,
  resolved: ResolvedOpen | undefined
): RunFlowType | null {
  if (isRunFlowType(fromLink)) return fromLink;
  const fromResolver = bounceAddressParams("run", resolved)?.flowType;
  return isRunFlowType(fromResolver) ? fromResolver : null;
}

/**
 * The address parameters a kind's link may carry, each with the values it
 * accepts. A run is addressed by `{flowType, id}`: without `flowType` the app
 * opens it as an automation run. Anything else the resolver sends is dropped.
 */
const ADDRESS_PARAMS: ReadonlyMap<
  string,
  ReadonlyMap<string, readonly string[]>
> = new Map([["run", new Map([["flowType", RUN_FLOW_TYPES]])]]);

/** The allowlisted subset of `params` for `type`, or undefined when empty. */
export function openAddressParams(
  type: string,
  params: Record<string, string> | undefined
): Record<string, string> | undefined {
  const allowed = ADDRESS_PARAMS.get(type);
  if (!allowed || !params) return undefined;
  const kept = Object.entries(params).filter(
    ([key, value]) => allowed.get(key)?.includes(value) ?? false
  );
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/**
 * The address parameters the resolver knows for a link — only when it agrees
 * on the kind (same rule as `bounceReceipt`). A run page reads its
 * `flowType` from them when the link carries none.
 */
export function bounceAddressParams(
  linkType: string,
  resolved: ResolvedOpen | undefined
): Record<string, string> | undefined {
  if (!resolved || resolved.type !== linkType) return undefined;
  return openAddressParams(linkType, resolved.params);
}

/**
 * What a bounce card may say about the object it bounces — or null on ANY
 * doubt, so the worst outcome of a miss is today's anonymous card.
 *
 * Only when the resolver agrees on the KIND: the typed link says
 * `document`, and an id the resolver reads as something else (or `unknown`)
 * gets no name — a confidently wrong name is worse than none. Never falls back
 * to the id: a uuid is not a name.
 */
export function bounceReceipt(
  linkType: string,
  resolved: ResolvedOpen | undefined
): {
  title: string;
  workspaceId: string | null;
  updatedAt: Date | null;
} | null {
  if (!resolved || resolved.type !== linkType) return null;
  const title = resolved.displayName?.trim();
  if (!title) return null;
  return {
    title,
    // A space IS the scope — it has no space of its own to name.
    workspaceId: linkType === "workspace" ? null : resolved.workspaceId,
    updatedAt: resolved.updatedAt,
  };
}

/**
 * The bounce kinds whose `/open` page draws their Home and map (decision
 * 0aff1d8a: a member lands on the space's Home). A pod admin is sent to the
 * console page, which opens on the same Home (`openRedirect`); everyone else
 * gets it on `/open` itself, within what they can read. A project is hosted
 * since lane G2: its page (`ProjectView`) does the same.
 */
export const MAP_OPEN_TYPES = ["workspace"] as const;
export type MapOpenType = (typeof MAP_OPEN_TYPES)[number];

/**
 * Whether this link's `/open` page tries the map before the bounce card. Only
 * a uuid is looked up (a bounce id need only be a safe token): any other id
 * keeps the bounce card, never asked.
 */
export function opensOnMap(
  parsed: ParsedOpen
): parsed is { status: "bounce"; type: MapOpenType; id: string } {
  return (
    parsed.status === "bounce" &&
    (MAP_OPEN_TYPES as readonly string[]).includes(parsed.type) &&
    isUuid(parsed.id)
  );
}

/** What a map link draws: the anchor, its lens and its name. */
export interface MapOpenTarget {
  anchor: { kind: MapOpenType; id: string };
  /** The lens: the space itself. */
  workspaceId: string;
  name: string;
}

/**
 * The map a member's link draws, from `diagnose.resolveOpen` (user-floored:
 * a space the reader cannot see answers `unknown`). Null on ANY doubt
 * (nothing found, another kind, no name), and the page keeps the bounce
 * card. A space is its own lens (`bounceReceipt` names no space for it, the
 * map needs it).
 */
export function mapOpenTarget(
  type: MapOpenType,
  id: string,
  resolved: ResolvedOpen | undefined
): MapOpenTarget | null {
  const receipt = bounceReceipt(type, resolved);
  if (!receipt || !resolved) return null;
  return {
    anchor: { kind: type, id },
    workspaceId: id,
    name: receipt.title,
  };
}

const OPEN_TYPES: ReadonlySet<string> = new Set([
  ...HOST_TYPES,
  ...BOUNCE_TYPES,
]);

/**
 * Where a resolved bare id goes: pod-admin's own page for its kind (hosted,
 * or the card that names it), or null when the resolver found
 * nothing the reader can see or nothing with a door.
 */
export function openPathForResolved(resolved: ResolvedOpen): string | null {
  if (!resolved.openable) return null;
  const id = encodeURIComponent(resolved.id);
  if (resolved.type === "proposal") return `/proposal/${id}`;
  if (!OPEN_TYPES.has(resolved.type)) return null;
  const params = openAddressParams(resolved.type, resolved.params);
  const query = params ? `?${new URLSearchParams(params)}` : "";
  return `/open/${resolved.type}/${id}${query}`;
}

/**
 * `target` with the bare link's `?tab=` (a goal's `progress`), which the
 * object's own page reads: the hop through the resolver must not lose it.
 */
export function withLinkTab(
  target: string | null,
  tab: string | string[] | undefined
): string | null {
  if (!target || typeof tab !== "string" || !/^[a-z-]{1,40}$/.test(tab)) {
    return target;
  }
  return `${target}${target.includes("?") ? "&" : "?"}tab=${tab}`;
}

/**
 * Template updates' links: `/open/update/<slug>` (one update's Review page)
 * and `/open/updates` (Marketplace › Updates), the links `synap market
 * update` and `synap_template_health` print. Not object kinds: a package is
 * addressed by its slug, and neither link is in `TYPED_OPEN_KINDS` (the
 * pod's `/open` route forwards them as they are, `open-dispatch.ts`).
 * Returns the console page, or null when the address is not one of these
 * (or its slug is not a safe token).
 */
export function packageUpdateOpenPath(
  segments: readonly string[],
  /** `?space=<id>`: the same update, for the owner of that space. */
  space?: string | string[]
): string | null {
  const [first, slug, ...rest] = segments.map((s) => s.trim());
  if (rest.length > 0) return null;
  if (first === "updates" && slug === undefined) {
    return "/marketplace?tab=updates";
  }
  // The People page, for a message about people.
  if (first === "people" && slug === undefined) return "/members";
  if (first === "update" && slug !== undefined && isSafeOpenId(slug)) {
    return typeof space === "string" && isUuid(space)
      ? `/workspaces/${space}/updates/${encodeURIComponent(slug)}`
      : `/marketplace/updates/${encodeURIComponent(slug)}`;
  }
  return null;
}

/** The property an entity's summary line is read from, first match wins. */
const SUMMARY_PROPERTIES = ["description", "content"] as const;

/**
 * An entity's summary: its preview / description column, else its first
 * prose property — and WHICH property, so the field list does not show the
 * same words twice.
 */
export function entitySummary(entity: {
  preview?: string | null;
  description?: string | null;
  properties?: Record<string, unknown> | null;
}): { text: string | null; propertySlug: string | null } {
  const direct = shortDescription(entity.preview ?? entity.description);
  if (direct) return { text: direct, propertySlug: null };
  for (const slug of SUMMARY_PROPERTIES) {
    const text = shortDescription(entity.properties?.[slug]);
    if (text) return { text, propertySlug: slug };
  }
  return { text: null, propertySlug: null };
}

const REDACTED = "••••••";

/**
 * Properties with every SECRET-typed value masked, for the raw JSON panel.
 * The field list never draws a secret; the copyable raw record must not be
 * the way around that.
 */
export function redactSecretProperties(
  properties: Record<string, unknown>,
  defs: ReadonlyArray<{ slug: string; valueType: string }>
): Record<string, unknown> {
  const secret = new Set(
    defs.filter((d) => d.valueType === "secret").map((d) => d.slug)
  );
  return Object.fromEntries(
    Object.entries(properties).map(([key, value]) => [
      key,
      secret.has(key) && value != null ? REDACTED : value,
    ])
  );
}

/**
 * The media an entity's page leads with — the ONE resolver
 * (`resolveEntityMedia`) on what the kind declares (`uiHints.presentation`) —
 * and whether the body document IS that media (an uploaded image), in which
 * case it is drawn once, as media, and never read again as text.
 *
 * An HTML page is never media, even where the kind declares its own document
 * as its media (the `file` kind does): its body is read and RUNS in the
 * isolated frame. Before, an agent's HTML view kept as a file drew a download
 * card and its page never ran.
 */
export function entityPageMedia(
  entity: {
    id: string;
    documentId?: string | null;
    properties?: Record<string, unknown> | null;
    systemData?: unknown;
  },
  uiHints: unknown
): { media: MediaRef | null; bodyIsMedia: boolean } {
  const { primary } = resolveEntityMedia(
    entity,
    presentationFromUiHints(uiHints)
  );
  if (primary.via === "none") return { media: null, bodyIsMedia: false };
  const isBody =
    primary.via === "stored" &&
    !!primary.documentId &&
    primary.documentId === entity.documentId;
  const mime =
    (primary.via === "stored" ? primary.mime : undefined) ??
    (typeof entity.properties?.mimeType === "string"
      ? entity.properties.mimeType
      : undefined);
  if (isBody && isHtmlPageMime(mime))
    return { media: null, bodyIsMedia: false };
  return {
    media: primary,
    bodyIsMedia:
      primary.via === "stored" &&
      !!primary.documentId &&
      primary.documentId === entity.documentId,
  };
}

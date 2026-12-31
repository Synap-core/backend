/**
 * PUBLISHED MODE of an HTML artifact (Surfaces P6b): a page published to the
 * public web runs with scripts, and its `window.synap.query` answers ONLY from
 * what the pod read for it AT PUBLISH TIME. A stranger's request never reaches
 * a pod read.
 *
 * AT PUBLISH (`buildPublishedPage`, called by the publish door when the
 * publication's document is an html page): each DECLARED read of the page
 * (`documents.metadata.reads`, `@synap-core/types/cell-bridge`) runs once, AS
 * THE PUBLISHER, through the ONE frame read door (`frameRead`: the same op
 * mapping, the same floor, the same declaration check and log as the page
 * reading live in the pod). A declared param pinned to a value is sent; a
 * `"*"` param is left out (the procedure's default). Each answer (or that
 * read's refusal, as its error) is kept with the publication, beside the
 * brand CSS of the page's anchor (the one object it is attached to, else the
 * page itself: `resolveSurfaceContext`). A page that declares nothing keeps
 * an EMPTY snapshot: every read it makes in published mode errors. Never a
 * live read.
 *
 * WHERE IT IS KEPT. In the publication row's `published_properties` under the
 * reserved key {@link PUBLISHED_PAGE_KEY}: that object IS the publication's
 * publish-time snapshot (0276: frozen with the pinned version, rewritten by
 * every re-publish, frozen for good by a revoke), the public projection drops
 * any non-scalar value so the key never shows as a property, and a site chart
 * already keeps its structured payload there (`site-charts.ts`). No new table,
 * no migration.
 *
 * AT READ (`composePublishedPage`, `public-read.ts`): the pinned body, with
 * the frame policy first (`buildCellFrameCsp`: no network at all), the brand
 * CSS, and a published SDK holding the snapshot. The reader shows it in a
 * scripts-allowed sandbox (`allow-scripts`, never `allow-same-origin`).
 * Internal ids are redacted from the whole page by the read, as from every
 * public body.
 */

import { createHash } from "node:crypto";
import type { TRPCError } from "@trpc/server";
import { maskAnswer } from "../../access/hidden-fields.js";
import { runForPerson } from "../../access/person-grant.js";
import {
  and,
  eq,
  GrantRepository,
  inArray,
  isNull,
  ne,
  or,
} from "@synap/database";
import type { getDb, KeyGrant } from "@synap/database";
import {
  apiKeys,
  documents,
  links,
  profiles,
  ProfileScope,
  proposals,
} from "@synap/database/schema";
import {
  buildCellFrameCsp,
  describeDeclaredRead,
  frameTokensWithBrand,
  publishedReadRefusal,
  storedDeclaredReads,
  type CellBridgeDeclaredRead,
} from "@synap-core/types/cell-bridge";
import { isUuid } from "@synap-core/types/property-render";
import type { Context } from "../../types/context.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import { frameRead } from "../surfaces/frame-read.js";
import {
  resolveSurfaceContext,
  SURFACE_CONTEXT_ANCHOR_KINDS,
  type SurfaceContextAnchorKind,
} from "../surfaces/surface-context.js";

type Db = Awaited<ReturnType<typeof getDb>>;

/** The reserved snapshot key that holds a published page's reads and brand. */
export const PUBLISHED_PAGE_KEY = "@page";

/** The answers one published page may hold, serialized (the bridge's own answer cap). */
export const PUBLISHED_PAGE_READS_MAX_CHARS = 1_000_000;

/** One declared read, as answered at publish time. */
export type PublishedPageRead =
  | { op: string; params?: Record<string, string>; ok: true; data: unknown }
  | { op: string; params?: Record<string, string>; ok: false; error: string };

export interface PublishedPagePayload {
  v: 1;
  reads: PublishedPageRead[];
  brandCss: string | null;
  capturedAt: string;
}

const UUID_ANYWHERE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The anchor whose brand the page wears: the ONE object it is attached to, else the page. */
async function pageAnchor(
  database: Db,
  documentId: string
): Promise<{ kind: SurfaceContextAnchorKind; id: string }> {
  const rows = await database
    .select({ kind: links.fromType, id: links.fromId })
    .from(links)
    .where(
      and(
        eq(links.linkType, "attaches"),
        eq(links.toType, "document"),
        eq(links.toId, documentId)
      )
    )
    .limit(2);
  const only = rows.length === 1 ? rows[0]! : null;
  if (
    only &&
    (SURFACE_CONTEXT_ANCHOR_KINDS as readonly string[]).includes(only.kind)
  ) {
    return { kind: only.kind as SurfaceContextAnchorKind, id: only.id };
  }
  return { kind: "document", id: documentId };
}

/** An agent in the publish chain, and the key it acted with (when known). */
export interface PublishAgent {
  agentUserId: string;
  apiKeyId: string | null;
}

/**
 * The agent whose reach the publish-time reads are NARROWED to (decision D2
 * default, surfaces review 27 Nov 2026): the agent that proposed the publish
 * (its proposal's key), else the agent that wrote the page (the key of the
 * proposal that created it, `documents.source_proposal_id`). Null when no
 * agent is in the chain: the person publishes their own page at their floor.
 */
async function publishAgentOf(
  database: Db,
  proposer: PublishAgent | null | undefined,
  page: { agentUserId: string | null; sourceProposalId: string | null }
): Promise<PublishAgent | null> {
  if (proposer) return proposer;
  if (!page.agentUserId) return null;
  let apiKeyId: string | null = null;
  if (page.sourceProposalId) {
    const [row] = await database
      .select({ apiKeyId: proposals.apiKeyId })
      .from(proposals)
      .where(eq(proposals.id, page.sourceProposalId))
      .limit(1);
    apiKeyId = row?.apiKeyId ?? null;
  }
  return { agentUserId: page.agentUserId, apiKeyId };
}

/**
 * What bounds an agent's publish-time reads: its key's grant and the space
 * the key is bound to. Null when the key cannot be found or no longer acts
 * (revoked, inactive): then nothing is read for it, never the owner's whole
 * floor.
 */
export async function agentKeyReach(
  database: Db,
  apiKeyId: string | null
): Promise<{ grant: KeyGrant; keyWorkspaceId: string | null } | null> {
  if (!apiKeyId) return null;
  const [key] = await database
    .select({
      workspaceId: apiKeys.workspaceId,
      isActive: apiKeys.isActive,
      revokedAt: apiKeys.revokedAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.id, apiKeyId))
    .limit(1);
  if (!key || !key.isActive || key.revokedAt) return null;
  return {
    grant: await new GrantRepository(database as never).resolveForKey(apiKeyId),
    keyWorkspaceId: key.workspaceId ?? null,
  };
}

/** The params a declared read is pinned to: a `"*"` one is left out. */
function pinnedParams(entry: CellBridgeDeclaredRead): Record<string, string> {
  const pinned: Record<string, string> = {};
  for (const [name, value] of Object.entries(entry.params ?? {})) {
    if (typeof value === "string" && value !== "*") pinned[name] = value;
  }
  return pinned;
}

/** Ids never leave the pod: a read pinned to one is not published. */
const namesAnId = (entry: CellBridgeDeclaredRead) =>
  Object.values(pinnedParams(entry)).some(
    (v) => isUuid(v) || UUID_ANYWHERE.test(v)
  );

const declaredReadsOf = (metadata: unknown) =>
  storedDeclaredReads((metadata as Record<string, unknown> | null)?.reads);

/**
 * What decides what a copy of a page says, beside its pinned version: its name,
 * the reads it declares and the space they run in, as one value. A request keeps it, and its approval
 * is refused when it moved. What the reads ANSWER is not in it: they run at
 * approval on purpose.
 */
export function pageFingerprint(
  title: string | null,
  page: { workspaceId: string | null; metadata: unknown } | undefined
): string {
  return createHash("sha256")
    .update(
      stableStringify({
        title,
        space: page?.workspaceId ?? null,
        reads: declaredReadsOf(page?.metadata),
      })
    )
    .digest("hex");
}

/**
 * Run the page's declared reads as the publisher and take its brand: the
 * snapshot a publication of `documentId` keeps. Each read's refusal is kept
 * as that read's error (the page shows it); a failed brand or attachment read
 * throws (the publish fails, nothing half-published).
 *
 * Two bounds on top of the publisher's floor (decision D2 default):
 *   - only a PUBLISHABLE read runs (`publishedReadRefusal`, the one
 *     allowlist beside the declared-reads parser); any other is kept as its
 *     error;
 *   - when an agent is in the chain (`publishAgentOf`), each read runs with
 *     that agent's identity, its key's grant and its key's binding, so the
 *     public page never holds what the agent itself could not read. An agent
 *     whose key cannot be found reads nothing.
 */
export async function buildPublishedPage(
  database: Db,
  args: {
    publisherUserId: string;
    documentId: string;
    /** The agent that proposed this publish, with its proposal's key. */
    proposedBy?: PublishAgent | null;
    /**
     * An approved request: the page as it was asked. Compared with the very row
     * whose reads would run, and refused with `changed` before any does.
     * `title`: the one about to be sent, when the caller sends it.
     */
    asked?: {
      fingerprint: string;
      title?: string | null;
      changed: () => TRPCError;
    };
  }
): Promise<PublishedPagePayload> {
  const [doc] = await database
    .select({
      id: documents.id,
      title: documents.title,
      workspaceId: documents.workspaceId,
      metadata: documents.metadata,
      agentUserId: documents.agentUserId,
      sourceProposalId: documents.sourceProposalId,
    })
    .from(documents)
    .where(eq(documents.id, args.documentId))
    .limit(1);
  if (args.asked) {
    const { title = doc?.title ?? null, fingerprint, changed } = args.asked;
    if (pageFingerprint(title, doc) !== fingerprint) throw changed();
  }
  const declared = doc ? declaredReadsOf(doc.metadata) : null;

  const agent =
    doc && (declared ?? []).length > 0
      ? await publishAgentOf(database, args.proposedBy, {
          agentUserId: doc.agentUserId ?? null,
          sourceProposalId: doc.sourceProposalId ?? null,
        })
      : null;
  const reach = agent ? await agentKeyReach(database, agent.apiKeyId) : null;

  // The publisher's own context: the frame door floors every read to it,
  // and to the agent's key when an agent is in the chain.
  const ctx = {
    db: database,
    authenticated: true,
    userId: args.publisherUserId,
    workspaceId: doc?.workspaceId ?? null,
    ...(agent
      ? {
          agentUserId: agent.agentUserId,
          keyWorkspaceId: reach?.keyWorkspaceId ?? null,
        }
      : {}),
  } as unknown as Context;

  const reads: PublishedPageRead[] = [];
  let used = 0;
  for (const entry of declared ?? []) {
    const refusal = publishedReadRefusal(entry);
    if (agent && !reach) {
      reads.push({
        op: entry.op,
        ...(entry.params
          ? { params: entry.params as Record<string, string> }
          : {}),
        ok: false,
        error:
          "This page was written or proposed by an agent whose key the pod cannot find, so none of its reads are published.",
      });
      continue;
    }
    if (refusal) {
      reads.push({
        op: entry.op,
        ...(entry.params
          ? { params: entry.params as Record<string, string> }
          : {}),
        ok: false,
        error: refusal,
      });
      continue;
    }
    const pinned = pinnedParams(entry);
    const base = {
      op: entry.op,
      ...(entry.params
        ? { params: entry.params as Record<string, string> }
        : {}),
    };
    if (namesAnId(entry)) {
      reads.push({
        ...base,
        ok: false,
        error:
          "A published page cannot read a record by its internal id (ids never leave the pod). Declare a read by kind or name instead.",
      });
      continue;
    }
    let data: unknown;
    try {
      const read = () =>
        frameRead(ctx, {
          surface: { kind: "document", id: args.documentId },
          op: entry.op,
          params: pinned,
          workspaceId: doc?.workspaceId ?? null,
        });
      // An agent in the chain: its key's grant bounds the read.
      // And the publisher's team roles: the page reads as they do.
      // Hidden fields (step 5): what the publisher never sees, the page
      // never freezes (the publisher's own mask, entered just above).
      data = await runForPerson(args.publisherUserId, reach?.grant, async () =>
        maskAnswer(await read())
      );
    } catch (err) {
      reads.push({
        ...base,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }
    const size = JSON.stringify(data ?? null).length;
    if (used + size > PUBLISHED_PAGE_READS_MAX_CHARS) {
      reads.push({
        ...base,
        ok: false,
        error:
          "This read's answer is too large to publish with the page. Narrow it (a smaller limit, one kind).",
      });
      continue;
    }
    used += size;
    reads.push({ ...base, ok: true, data: data ?? null });
  }

  const context = await resolveSurfaceContext(
    {
      userId: args.publisherUserId,
      anchor: await pageAnchor(database, args.documentId),
      theme: "light",
    },
    database
  );
  const brandCss = context.ok ? (context.context.brand?.css ?? null) : null;

  return { v: 1, reads, brandCss, capturedAt: new Date().toISOString() };
}

/**
 * What publishing a page will freeze onto the public web, for the person who
 * reviews it (surfaces review D2 / S2): each declared read as words, split by
 * the publish allowlist. `undeclared` when the page declares nothing (its
 * public snapshot is then empty).
 */
export interface PageReadsForReview {
  /** Reads whose answers will be frozen into the public page. */
  public: string[];
  /** Reads the publish door will NOT run, each with why. */
  withheld: string[];
  undeclared: boolean;
}

/** What a request to share or publish a page shows and is held to, from ONE read of it. */
export async function pageAsAsked(
  database: Db,
  documentId: string
): Promise<{
  pageTitle: string | null;
  pageReads: PageReadsForReview;
  pageFingerprint: string;
}> {
  const [doc] = await database
    .select({
      title: documents.title,
      workspaceId: documents.workspaceId,
      metadata: documents.metadata,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);
  const pageTitle = doc?.title ?? null;
  return {
    pageTitle,
    pageReads: readsForReview(doc?.metadata),
    pageFingerprint: pageFingerprint(pageTitle, doc),
  };
}

function readsForReview(metadata: unknown): PageReadsForReview {
  const declared = declaredReadsOf(metadata);
  const out: PageReadsForReview = {
    public: [],
    withheld: [],
    undeclared: declared === null,
  };
  for (const entry of declared ?? []) {
    const refusal = publishedReadRefusal(entry);
    if (refusal)
      out.withheld.push(`${describeDeclaredRead(entry)}: ${refusal}`);
    else out.public.push(describeDeclaredRead(entry));
  }
  return out;
}

/** One declared read, as the person about to send the page is told of it. */
export interface PublishedReadPlan {
  op: string;
  /** The kind of record it lists, when it names one. */
  kind: string | null;
  /** That kind as the page's space calls it. */
  kindName: string | null;
  /** The role it keeps to, when it names one. */
  role: string | null;
  /** The most it lists, when it says. */
  limit: string | null;
  /** A copy made now would hold its answer; false = left out of every copy. */
  goesOut: boolean;
}

/**
 * Which of a page's declared reads a copy made now would hold, by the rules
 * {@link buildPublishedPage} makes one with, without running any. Null: the page
 * declares nothing, so a copy holds no data. A read that goes out may still
 * fail, or be too large, when it runs.
 */
export async function publishedReadsPlan(
  database: Db,
  page: {
    workspaceId: string | null;
    metadata: unknown;
    agentUserId: string | null;
    sourceProposalId: string | null;
  }
): Promise<PublishedReadPlan[] | null> {
  const declared = declaredReadsOf(page.metadata);
  if (!declared) return null;
  if (declared.length === 0) return [];
  const agent = await publishAgentOf(database, null, page);
  const unknownAgent =
    agent !== null && !(await agentKeyReach(database, agent.apiKeyId));
  const names = await kindNamesIn(
    database,
    page.workspaceId,
    declared.flatMap((entry) => pinnedParams(entry).profileSlug ?? [])
  );
  return declared.map((entry) => {
    const { profileSlug, facetSlug, limit } = pinnedParams(entry);
    return {
      op: entry.op,
      kind: profileSlug ?? null,
      kindName: (profileSlug && names.get(profileSlug)) || null,
      role: facetSlug ?? null,
      limit: limit ?? null,
      goesOut:
        !unknownAgent && !publishedReadRefusal(entry) && !namesAnId(entry),
    };
  });
}

/** What kinds are called in a space: its own name first, else the pod's. */
async function kindNamesIn(
  database: Db,
  workspaceId: string | null,
  slugs: string[]
): Promise<Map<string, string>> {
  if (slugs.length === 0) return new Map();
  const rows = await database
    .select({
      slug: profiles.slug,
      name: profiles.displayName,
      workspaceId: profiles.workspaceId,
    })
    .from(profiles)
    .where(
      and(
        inArray(profiles.slug, slugs),
        // A kind of somebody's own is theirs to name.
        ne(profiles.scope, ProfileScope.USER),
        workspaceId
          ? or(
              isNull(profiles.workspaceId),
              eq(profiles.workspaceId, workspaceId)
            )
          : isNull(profiles.workspaceId)
      )
    );
  const own = (r: (typeof rows)[number]) => (r.workspaceId ? 1 : 0);
  return new Map(
    rows.sort((a, b) => own(a) - own(b)).map((r) => [r.slug, r.name])
  );
}

/** Decode a stored payload, fail-closed: anything unreadable is null (the page then has no data). */
export function readPublishedPagePayload(
  raw: unknown
): PublishedPagePayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (p.v !== 1 || !Array.isArray(p.reads)) return null;
  const reads: PublishedPageRead[] = [];
  for (const r of p.reads as unknown[]) {
    if (!r || typeof r !== "object") return null;
    const e = r as Record<string, unknown>;
    if (typeof e.op !== "string") return null;
    const params =
      e.params && typeof e.params === "object" && !Array.isArray(e.params)
        ? (e.params as Record<string, string>)
        : undefined;
    const base = { op: e.op, ...(params ? { params } : {}) };
    if (e.ok === true) reads.push({ ...base, ok: true, data: e.data ?? null });
    else if (e.ok === false && typeof e.error === "string")
      reads.push({ ...base, ok: false, error: e.error });
    else return null;
  }
  return {
    v: 1,
    reads,
    brandCss: typeof p.brandCss === "string" ? p.brandCss : null,
    capturedAt: typeof p.capturedAt === "string" ? p.capturedAt : "",
  };
}

/** JSON safe inside a `<script>`: no `</`, no line separators. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * The in-frame SDK of a PUBLISHED page: `window.synap.query(op, params)`
 * answers from the snapshot (a read whose op is the op and whose pinned
 * params all hold, as the live door's `isReadDeclared`), and rejects
 * anything else. It posts nothing to any window: there is no host to ask.
 * `mutate` rejects; `open` does nothing; `context()` gives the brand.
 */
export function publishedPageSdk(payload: PublishedPagePayload): string {
  const data = {
    reads: payload.reads,
    context: {
      anchor: null,
      workspaceId: null,
      projectId: null,
      goalId: null,
      filters: {},
      brand: payload.brandCss
        ? { id: "", hash: "", css: payload.brandCss }
        : null,
      locale: "en",
      theme: "light",
    },
  };
  return `(function () {
  "use strict";
  var DATA = ${scriptJson(data)};
  var reads = DATA.reads || [];
  var has = Object.prototype.hasOwnProperty;
  function matches(entry, op, params) {
    if (entry.op !== op) return false;
    var want = entry.params || {};
    for (var name in want) {
      if (!has.call(want, name)) continue;
      var w = want[name];
      if (w === undefined || w === "*") continue;
      var got = params && has.call(params, name) ? params[name] : undefined;
      if (got === undefined || got === null || String(got) !== w) return false;
    }
    return true;
  }
  function copy(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }
  var ops = [];
  for (var i = 0; i < reads.length; i++) {
    if (ops.indexOf(reads[i].op) === -1) ops.push(reads[i].op);
  }
  window.synap = {
    bridge: "synap-published/1",
    mode: "published",
    ops: ops,
    query: function (op, params) {
      for (var j = 0; j < reads.length; j++) {
        var r = reads[j];
        if (matches(r, op, params || {})) {
          return r.ok ? Promise.resolve(copy(r.data)) : Promise.reject(new Error(r.error));
        }
      }
      return Promise.reject(new Error("This published page has no answer for \\"" + String(op) + "\\" with these params: it answers only the reads it declared, as they were when it was published."));
    },
    mutate: function () {
      return Promise.reject(new Error("A published page cannot make changes."));
    },
    open: function () {},
    context: function () { return Promise.resolve(copy(DATA.context)); }
  };
})();`;
}

const LEADING_DOCTYPE = /^(\uFEFF?\s*<!doctype[^>]*>)/i;

/**
 * The page a reader shows in a scripts-allowed sandbox: the frame policy
 * first (no network), the brand CSS, the published SDK, then the author's
 * page. Ids are NOT redacted here: the public read redacts the whole result.
 */
export function composePublishedPage(
  content: string,
  payload: PublishedPagePayload
): string {
  const brand = payload.brandCss
    ? frameTokensWithBrand("", payload.brandCss)
    : "";
  const head =
    `<meta http-equiv="Content-Security-Policy" content="${buildCellFrameCsp()}">` +
    (brand ? `<style data-synap-tokens>${brand}</style>` : "") +
    `<script>${publishedPageSdk(payload)}</script>`;
  const doctype = LEADING_DOCTYPE.exec(content);
  if (!doctype) return head + content;
  const lead = doctype[1]!;
  return lead + head + content.slice(lead.length);
}

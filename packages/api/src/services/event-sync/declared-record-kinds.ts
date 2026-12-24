/**
 * Declared record kinds — a connected service brings in ANY kind a tool row
 * declares, by data alone (decision D7 of the sources design: a generic
 * `record` shape, any declared kind plus field paths).
 *
 * A tool row declares one kind per key, `metadata.sync.kinds["record.<kind>"]`,
 * with a `mapping` of shape `record` / form `declared` (`sync-mapping.ts`). No
 * code registers it: the runner asks `syncKindsFor` for the handlers of a row,
 * and each declared key is run by the SAME runner (`connection-sync.ts`: leases,
 * cursors, dedup, first run proposed, steady run through the connection's
 * rule) through the same declared-mapping read and writer
 * (`declared-sync-kind.ts`, `shape-writers.ts`).
 *
 * What is added here, and only here:
 *   - the handler of one declared key (built from the row, never registered);
 *   - the space check: the kind must already exist where the source is used,
 *     and declare every property the mapping fills. A kind that is not there,
 *     or a property it does not declare, FAILS the sync kind with a named
 *     reason; nothing is created and nothing is written elsewhere;
 *   - the refresh of a changed record (a matched record's properties and title).
 *
 * "Who brings kind X" is read from the keys alone (`declaredRecordKinds`,
 * `@synap-core/types/capability-intents`).
 */

import {
  entities,
  eq,
  drizzleSql,
  getDb,
  ProfileResolutionService,
} from "@synap/database";
import {
  declaredRecordKinds,
  recordKindOfIntakeKey,
} from "@synap-core/types/capability-intents";
import {
  fetchDeclaredPage,
  mapDeclaredItems,
} from "./declared-sync-kind.js";
import {
  SyncReadError,
  getSyncKinds,
  type SyncKindContext,
  type SyncKindHandler,
  type SyncWriteTx,
} from "./sync-kind-registry.js";
import {
  readKindMapping,
  type DeclaredRecordMapping,
  type IntakeRule,
} from "./sync-mapping.js";
import type { SyncGraphEntity } from "./sync-graph.js";

/** The keys of a tool row's `metadata.sync.kinds` that declare a record. */
export function declaredRecordKeys(
  toolMetadata: Record<string, unknown> | null | undefined
): string[] {
  const sync = toolMetadata?.sync;
  const kinds =
    sync && typeof sync === "object"
      ? (sync as { kinds?: unknown }).kinds
      : undefined;
  if (!kinds || typeof kinds !== "object" || Array.isArray(kinds)) return [];
  return Object.keys(kinds).filter(
    (key) => recordKindOfIntakeKey(key) !== undefined
  );
}

/** The kinds a tool row brings in as records: "who brings kind X" asks this. */
export function recordKindsOfTool(
  toolMetadata: Record<string, unknown> | null | undefined
): string[] {
  return declaredRecordKinds(declaredRecordKeys(toolMetadata));
}

/**
 * What the space says about a kind: its declared property slugs, or `null`
 * when the kind does not exist there (not a kind, not visible, or retired). A
 * seam: tests replace it.
 */
export const recordKindLookup = {
  async propertySlugs(
    slug: string,
    workspaceId: string | null,
    userId: string
  ): Promise<string[] | null> {
    const profiles = new ProfileResolutionService(await getDb());
    const profile = await profiles.resolveProfile(slug, userId, workspaceId);
    if (!profile || profile.profileKind !== "kind") return null;
    const properties = await profiles.getEffectiveProperties(
      profile.id,
      workspaceId
    );
    return properties.map((p) => p.slug);
  },
};

/**
 * The declared record mapping this context runs. An invalid declaration, a
 * mapping of another shape under a `record.<kind>` key, a mapping that names a
 * different kind than its key, or no mapping at all THROWS a `validation` read
 * failure: the kind fails where the person sees it and nothing runs instead.
 */
export function declaredRecordRead(
  ctx: Pick<
    SyncKindContext,
    "provider" | "kind" | "toolMetadata" | "connectionSync"
  >
): { mapping: DeclaredRecordMapping; exclude: IntakeRule[] } {
  const read = readKindMapping(
    ctx.provider,
    ctx.kind,
    ctx.toolMetadata,
    ctx.connectionSync?.intake
  );
  if (read.status === "invalid") {
    throw new SyncReadError(read.message, read.verb, {
      errorClass: "validation",
    });
  }
  const slug = recordKindOfIntakeKey(ctx.kind);
  if (read.status === "none") {
    throw new SyncReadError(
      `${ctx.provider} declares ${ctx.kind} but no mapping for it`,
      ctx.kind,
      { errorClass: "validation" }
    );
  }
  const { mapping } = read;
  if (
    mapping.form !== "declared" ||
    mapping.record.kind !== slug
  ) {
    throw new SyncReadError(
      `The mapping of ${ctx.provider} ${ctx.kind} must be a declared record of kind ${slug}`,
      mapping.read.verb,
      { errorClass: "validation" }
    );
  }
  return { mapping, exclude: read.exclude };
}

/**
 * The space check, before anything is read: the kind exists where the source
 * is used, and declares every property the mapping fills. Never creates the
 * kind, never writes anywhere else.
 */
export async function assertRecordKindDeclared(
  ctx: Pick<SyncKindContext, "provider" | "workspaceId" | "owner">,
  mapping: DeclaredRecordMapping
): Promise<void> {
  const { kind } = mapping.record;
  const declared = await recordKindLookup.propertySlugs(
    kind,
    ctx.workspaceId,
    ctx.owner
  );
  if (declared === null) {
    throw new SyncReadError(
      `The kind "${kind}" does not exist in the space ${ctx.provider} is used in: nothing was read or written`,
      mapping.read.verb,
      { errorClass: "kind_missing" }
    );
  }
  const own = new Set(declared);
  const undeclared = Object.keys(mapping.record.properties).filter(
    (slug) => !own.has(slug)
  );
  if (undeclared.length > 0) {
    throw new SyncReadError(
      `The kind "${kind}" does not declare ${undeclared.join(", ")}: nothing was read or written`,
      mapping.read.verb,
      { errorClass: "validation" }
    );
  }
}

// ── Refresh of a changed record ─────────────────────────────────────────────────

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * What a matched record's refresh writes: each declared property whose text
 * differs from the stored one, and the title when it differs. A record read
 * again unchanged writes nothing, so it owes no fact. A property the record no
 * longer carries is left as it is (a refresh never erases).
 */
export function declaredRecordRefreshPatch(
  stored: { properties: Record<string, unknown>; title?: string | null },
  incoming: { properties: Record<string, unknown>; title: string }
): { properties: Record<string, unknown>; title?: string } {
  const properties: Record<string, unknown> = {};
  for (const [slug, value] of Object.entries(incoming.properties)) {
    if (!sameValue(stored.properties[slug], value)) properties[slug] = value;
  }
  return {
    properties,
    ...(stored.title !== incoming.title ? { title: incoming.title } : {}),
  };
}

// ── The handler of one declared key ─────────────────────────────────────────────

function declaredRecordHandler(
  provider: string,
  key: string,
  toolMetadata: Record<string, unknown>
): SyncKindHandler {
  const slug = recordKindOfIntakeKey(key)!;
  // What the row declares now: only to say, before a run, whether the kind
  // opens upstream. A declaration that does not read fails at its run.
  const probe = readKindMapping(provider, key, toolMetadata);
  const opensUpstream =
    probe.status === "declared" &&
    probe.mapping.form === "declared" &&
    !!probe.mapping.record.url;
  return {
    provider,
    kind: key,
    defaults: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
    profileSlugs: [slug],
    openableProfileSlugs: opensUpstream ? [slug] : [],
    fetchPage: async (ctx, req) => {
      const { mapping, exclude } = declaredRecordRead(ctx);
      await assertRecordKindDeclared(ctx, mapping);
      return fetchDeclaredPage(ctx, req, mapping, exclude);
    },
    mapItems: (items, ctx) => {
      const { mapping, exclude } = declaredRecordRead(
        ctx ?? { provider, kind: key, toolMetadata }
      );
      return mapDeclaredItems(mapping, items, provider, exclude);
    },
    async refreshExisting(
      entityId: string,
      entity: SyncGraphEntity,
      _ctx: SyncKindContext,
      tx: SyncWriteTx
    ) {
      if (entity.profileSlug !== slug) return false;
      const [row] = await tx
        .select({ properties: entities.properties, title: entities.title })
        .from(entities)
        .where(eq(entities.id, entityId))
        .limit(1);
      const patch = declaredRecordRefreshPatch(
        {
          properties: (row?.properties ?? {}) as Record<string, unknown>,
          title: row?.title ?? null,
        },
        { properties: entity.properties, title: entity.title }
      );
      if (Object.keys(patch.properties).length === 0 && !patch.title) {
        return false;
      }
      // In the runner's transaction: the refresh's fact is owed with it.
      await tx
        .update(entities)
        .set({
          ...(Object.keys(patch.properties).length > 0
            ? {
                properties: drizzleSql`COALESCE(${entities.properties}, '{}'::jsonb) || ${JSON.stringify(patch.properties)}::jsonb`,
              }
            : {}),
          ...(patch.title ? { title: patch.title } : {}),
          updatedAt: new Date(),
        })
        .where(eq(entities.id, entityId));
      return true;
    },
  };
}

/** The handlers a tool row declares, one per `record.<kind>` key; none registered in code. */
export function declaredRecordHandlers(
  provider: string,
  toolMetadata: Record<string, unknown> | null | undefined
): SyncKindHandler[] {
  const metadata = toolMetadata ?? {};
  return declaredRecordKeys(metadata).map((key) =>
    declaredRecordHandler(provider, key, metadata)
  );
}

/**
 * Every sync kind a provider's tool row runs: the kinds registered in code,
 * then the records its row declares. A registered kind of the same key wins
 * (a key never runs twice).
 */
export function syncKindsFor(
  provider: string,
  toolMetadata: Record<string, unknown> | null | undefined
): SyncKindHandler[] {
  const registered = getSyncKinds(provider);
  const taken = new Set(registered.map((h) => h.kind));
  return [
    ...registered,
    ...declaredRecordHandlers(provider, toolMetadata).filter(
      (h) => !taken.has(h.kind)
    ),
  ];
}

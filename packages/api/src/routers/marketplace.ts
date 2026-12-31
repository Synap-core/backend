/**
 * Marketplace — the pod's OWN catalog door for human surfaces (Pod Console
 * first). The pod owns the catalog: every read here is the pod-local
 * `cp_catalog_cache` (synced from each enabled source every 10 minutes by
 * `cp-catalog-sync`), and every install is the ONE install core the
 * `market.search` / `market.install` builtin verbs already run. Nothing here
 * talks to a source on the browse path, so the catalog stays readable while a
 * source is down (the last verified copy) and a source failure can never look
 * like a sign-out.
 *
 *   list       — browse/search the cache across the sources that may serve now
 *   get        — one entry plus its definition, resolved on demand exactly as
 *                the install resolves it (never fetched for a showcase source)
 *   preflight  — what the install would change, and what it brings (code,
 *                network reach, connectors), before anything is written
 *   install    — `runMarketInstall`: the source's trust level decides; a person
 *                installs (confirming code, network reach and the use of
 *                existing connections from a trusted source), an agent
 *                proposes where allowed. Any other key is refused. It also
 *                takes kind `renderer-bundle` (Synap's renderers, fetched from
 *                the pod's control plane): Pod updates' Renderers row installs
 *                through this door, the same core `market.install` runs.
 *   sources.*  — where the catalog comes from. Reading is for pod admins;
 *                CHANGING a source (add, trust, key re-approval, switch,
 *                remove) is for a signed-in PERSON who administers the pod —
 *                never an agent, never a key.
 *
 * An agent, an app or any other key reads only the catalog an agent may act
 * on (Synap's, and trusted sources that let agents propose) — the rule
 * `market.search` applies — and never the list of sources itself.
 */

import { presenceProofSchema } from "@synap-core/types/presence";
import { RENDERER_BUNDLE_KIND } from "@synap-core/types/renderables";
import { assertPresenceForRequest } from "../services/presence/gate.js";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  db,
  drizzleSql,
  isNull,
  catalogSyncStampKey,
  getCatalogSyncStamps,
  getWorkspaceMembership,
  preflightWorkspaceFromDefinition,
  readMarketplaceSources,
  updateMarketplaceSources,
  clearMarketplaceSourceStatus,
  recordMarketplaceSourceStatus,
  type CatalogSyncStamp,
  type MarketplaceSourceSetting,
  type MarketplaceSourceTombstone,
  type WorkspaceDefinitionInput,
  type WorkspacePreflightReport,
} from "@synap/database";
import { cpCatalogCache } from "@synap/database/schema";
import {
  CATALOG_KINDS,
  deleteSourceRows,
  fetchSourceIndex,
  syncCatalogSourceNow,
  verifyIndex,
  type CatalogKind,
} from "@synap/jobs";
import {
  ADDABLE_TRUST_LEVELS,
  OFFICIAL_SOURCE_ID,
  decideMarketInstall,
  normalizeKeyFingerprint,
  qualifiedPackageId,
  type MarketplaceTrust,
} from "@synap-core/types/marketplace-source";
import {
  router,
  protectedProcedure,
  podAdminProcedure,
  credentialProcedure,
} from "../trpc.js";
import { queryCatalogCache } from "../services/capabilities/catalog-cache-query.js";
import {
  isPersonSession,
  listsNow,
  readableBy,
  type CatalogCaller,
} from "../services/capabilities/market-source-visibility.js";
import { installEnableMode } from "../services/capabilities/enable-on-install.js";
import {
  lookupCatalogEntry,
  resolveCatalogDefinition,
  resolveInstalledFlag,
  resolveMarketInstallReach,
  runMarketInstall,
  type MarketInstallOutcome,
} from "../services/capabilities/marketplace-install.js";
import {
  listMarketSources,
  provenanceSlug,
  type MarketSourceView,
} from "../services/capabilities/market-sources.js";
import {
  summarizeMarketInstall,
  type MarketInstallSummary,
} from "../services/capabilities/market-preflight.js";
import type { ConnState } from "../services/capabilities/capability-catalog.js";
import {
  marketConnectOf,
  type MarketConnect,
  type MarketSetupNeed,
} from "../services/capabilities/market-connect.js";
import {
  assessMarketRisks,
  connectionsAsTheyStand,
  requiredAcknowledgements,
  type MarketRisks,
} from "../services/capabilities/market-risk.js";
import { kindsInTheWaySay } from "../services/template-apply/kinds-in-the-way.js";
import { packNeedsSetup } from "../services/capabilities/pack-needs-setup.js";
import { resolvePreflightComposeTarget } from "../services/preflight-compose-target.js";
import { automationsRefusedLines } from "../services/automations/refused-in-package.js";
import { resolveDependencyProfiles } from "../services/dependency-profiles.js";
import {
  planPackInstall,
  type PlanMember,
} from "../services/capabilities/pack-install-plan.js";
import { assertPackageTierAccess } from "../utils/tier-check.js";
import {
  effectiveInstallScope,
  mayInstallAt,
} from "../services/capabilities/install-scope.js";

const logger = createLogger({ module: "marketplace-router" });

const kindSchema = z.enum(
  CATALOG_KINDS as unknown as [CatalogKind, ...CatalogKind[]]
);

/**
 * The registry kind (`@synap-core/types/vocabulary`) that names each catalog
 * kind to a person. The cache keeps the sync's own tokens; a `template` IS a
 * space package, so a surface draws it with the `workspace` noun and icon.
 */
const OBJECT_KIND: Record<CatalogKind, string> = {
  capability: "capability",
  automation: "automation",
  template: "workspace",
  cell: "cell",
  skill: "skill",
  view: "view",
  agent: "agent",
};

/** A source by id (`synap`, `acme`); the official URL is still read for older links. */
const sourceRefSchema = z.string().min(1).max(500);

const targetSchema = z.object({
  kind: kindSchema,
  slug: z.string().min(1).max(200),
  /** The catalog source id. Omitted: Synap's catalog. */
  source: sourceRefSchema.optional(),
});

/** Where a source stands, in one token the console can draw. */
export type MarketplaceSourceState =
  | "ok"
  | "pending"
  | "unreachable"
  | "invalid"
  | "bad_signature"
  | "expired"
  | "key_changed"
  | "off";

export interface MarketplaceSource {
  id: string;
  name: string;
  /** The address the pod reads (the Control Plane for Synap). */
  url: string;
  trust: MarketplaceTrust;
  official: boolean;
  enabled: boolean;
  /** Official only: `SYNAP_CATALOG_SOURCE=off` — the console cannot turn it on. */
  lockedOff: boolean;
  /** sha256 of the pinned key, hex; null for Synap today and an unsigned showcase. */
  keyFingerprint: string | null;
  agentsMayPropose: boolean;
  addedBy: string | null;
  addedAt: string | null;
  /** Newest sync attempt; null when it never synced. */
  lastSyncAt: string | null;
  /** Listings this pod holds from it. */
  packageCount: number;
  state: MarketplaceSourceState;
  /** Why nothing installs from it right now, or null. */
  blocked: string | null;
  /** One sentence on the last sync when it did not apply. */
  message: string | null;
  /** key_changed: the fingerprint the source is signed with now. */
  pendingFingerprint: string | null;
  /** Kept for the Catalog freshness line: every recent attempt failed to connect. */
  unreachable: boolean;
}

async function packageCounts(): Promise<Map<string, number>> {
  const rows = await db
    .select({
      source: cpCatalogCache.source,
      count: drizzleSql<number>`count(*)::int`,
    })
    .from(cpCatalogCache)
    .where(isNull(cpCatalogCache.retiredAt))
    .groupBy(cpCatalogCache.source);
  return new Map(rows.map((r) => [r.source, Number(r.count)]));
}

function toWire(
  view: MarketSourceView,
  counts: Map<string, number>,
  stamps: Record<string, CatalogSyncStamp>
): MarketplaceSource {
  const { source, gate, status } = view;
  let lastSyncAt: string | null;
  let state: MarketplaceSourceState;
  let message: string | null = null;
  if (source.official) {
    const own = CATALOG_KINDS.flatMap((kind) => {
      const stamp = stamps[catalogSyncStampKey(source.cacheKey, kind)];
      return stamp ? [stamp] : [];
    });
    lastSyncAt =
      own
        .map((s) => s.lastSyncAt)
        .sort()
        .at(-1) ?? null;
    state =
      own.length === 0
        ? "pending"
        : own.every((s) => s.lastStatus === "unreachable")
          ? "unreachable"
          : "ok";
    // Synap's catalog signature: its sentence, and — once a freeze is
    // enforced — the state that says why.
    const signature = view.signature;
    message = signature?.standing.notice ?? null;
    if (signature?.standing.blocked && signature.status) {
      state =
        signature.status.state === "ok"
          ? "expired"
          : signature.status.state === "replayed"
            ? "invalid"
            : signature.status.state;
    }
  } else {
    lastSyncAt = status?.lastSyncAt ?? null;
    state = status?.state ?? "pending";
    message = status?.message ?? null;
  }
  if (!source.enabled) state = "off";
  return {
    id: source.id,
    name: source.name,
    url: source.url,
    trust: source.trust,
    official: source.official,
    enabled: source.enabled,
    lockedOff: source.lockedOff,
    // The official row shows the key that signed Synap's last verified index.
    keyFingerprint:
      source.keyFingerprint ??
      (view.signature?.standing.verified
        ? (view.signature.status?.keyFingerprint ?? null)
        : null),
    agentsMayPropose: source.agentsMayPropose,
    addedBy: source.addedBy,
    addedAt: source.addedAt,
    lastSyncAt,
    packageCount: counts.get(source.cacheKey) ?? 0,
    state,
    blocked: gate.blocked ?? null,
    message,
    pendingFingerprint: status?.pendingFingerprint ?? null,
    unreachable: state === "unreachable",
  };
}

async function sourcesWithViews(): Promise<{
  views: MarketSourceView[];
  wire: MarketplaceSource[];
}> {
  const [views, counts, stamps] = await Promise.all([
    listMarketSources(),
    packageCounts(),
    // A stamp read that fails is "never synced", not an error page.
    getCatalogSyncStamps().catch((): Record<string, CatalogSyncStamp> => ({})),
  ]);
  return { views, wire: views.map((v) => toWire(v, counts, stamps)) };
}

/** The caller's own membership, or a refusal — never an install into a stranger's space. */
async function assertMember(workspaceId: string, userId: string) {
  const membership = await getWorkspaceMembership(db, workspaceId, userId);
  if (!membership) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You are not a member of that space.",
    });
  }
}

/**
 * Which sources this pod trusts is a person's decision, so the server refuses
 * every other principal whatever role it holds.
 */
function assertPersonSession(ctx: CatalogCaller): void {
  if (!isPersonSession(ctx)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only a person signed in to the Pod Console can change marketplace sources — never an agent or a key.",
    });
  }
}

const personAdminProcedure = podAdminProcedure.use(async (opts) => {
  assertPersonSession(opts.ctx);
  return opts.next();
});

/** Where a showcase listing sends a person instead of installing. */
function openUrlOf(entry: {
  listing?: { installUrl?: string | null; homepageUrl?: string | null } | null;
}): string | null {
  return entry.listing?.installUrl ?? entry.listing?.homepageUrl ?? null;
}

/**
 * The rows that serve an intent, by the ONE test `findByIntent` uses
 * (`catalogRowsServingIntent`, read with the gap installer's `provides`
 * reader), never a second matcher. Loaded on demand, as the other services
 * this router reaches for one procedure.
 */
async function servingIntent<
  E extends {
    slug: string;
    name: string;
    description: string | null;
    definition: Record<string, unknown> | null;
  },
>(rows: readonly E[], intent: string): Promise<E[]> {
  const [{ catalogRowsServingIntent }, { declaredProvides }] =
    await Promise.all([
      import("../services/capabilities/intent-ranking.js"),
      import("../services/capabilities/propose-intent-gap-install.js"),
    ]);
  return catalogRowsServingIntent(rows, intent, declaredProvides);
}

export interface MarketplacePreflight extends MarketInstallSummary {
  kind: CatalogKind;
  slug: string;
  source: string;
  sourceName: string;
  trust: MarketplaceTrust;
  name: string;
  version: string | null;
  /** False when something below must change before the install can run. */
  ok: boolean;
  /** Plain sentences naming what stops the install. */
  blockers: string[];
  /** Template only: the write-free workspace plan (profiles, links, views). */
  report: WorkspacePreflightReport | null;
  /**
   * template: its capabilities that need the person's own key or account, by
   * name. They stop nothing: the rest is added, and they wait. Absent = none.
   */
  needsAccounts?: string[];
  /** Template only: the install order, each part and what it would do. */
  plan: PlanMember[];
  /** What the package brings: code, network reach, connectors. */
  risks: MarketRisks;
  /** The extra confirms the install will ask for (a trusted source only). */
  requires: { code: boolean; network: boolean; connectors: boolean };
  /**
   * A capability that needs an account: its ways to connect (the recommended
   * first) and whether one is connected, so the page connects BEFORE it
   * installs. Null for a package that needs none.
   */
  connect: MarketConnect | null;
  /** What only a pod admin can set up before the recommended way connects. */
  setup: MarketSetupNeed[];
  /**
   * The caller may not install it where it would land: installing files a
   * request an admin approves (`runMarketInstall`).
   */
  needsAdmin: boolean;
}

/** Fetch, verify and describe a source's index for a person to confirm. */
async function inspectSource(
  url: string,
  opts: { expectedSourceId?: string } = {}
) {
  const fetched = await fetchSourceIndex(url);
  if (!fetched.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: fetched.message });
  }
  const verdict = verifyIndex({
    indexBytes: fetched.indexBytes,
    signature: fetched.signature,
    pinnedKey: null,
    requireSignature: false,
    expectedSourceId: opts.expectedSourceId,
    now: new Date(),
  });
  if (!verdict.ok) {
    throw new TRPCError({ code: "BAD_REQUEST", message: verdict.message });
  }
  return { indexUrl: fetched.indexUrl, verdict };
}

function sameFingerprint(confirmed: string | null, actual: string | null) {
  if (!confirmed || !actual) return confirmed === actual;
  return normalizeKeyFingerprint(confirmed) === actual.toLowerCase();
}

/**
 * How an id a person is adding relates to a source they removed earlier:
 * `fresh` (no memory, or the same key — a silent re-add), `key_changed` (a
 * different key: added blocked on the key-change review), or `unsigned` (the
 * old source was signed, this one is not — it cannot take the id).
 */
function reAddVerdict(
  tombstone: MarketplaceSourceTombstone | undefined,
  fingerprint: string | null
): "fresh" | "key_changed" | "unsigned" {
  if (!tombstone) return "fresh";
  if (!fingerprint) return "unsigned";
  return sameFingerprint(tombstone.keyFingerprint, fingerprint)
    ? "fresh"
    : "key_changed";
}

function unsignedReAddMessage(id: string): string {
  return `A source you removed used the id "${id}" and was signed. This one isn't signed, so it can't take that id.`;
}

const RE_ADD_KEY_CHANGED_MESSAGE =
  "A source you removed used this id with a different signing key. Nothing installs from it until you compare the new fingerprint and approve it.";

function findAdded(
  sources: MarketplaceSourceSetting[],
  id: string
): MarketplaceSourceSetting {
  const found = sources.find((s) => s.id === id);
  if (!found) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `No source "${id}" on this pod.`,
    });
  }
  return found;
}

/**
 * Sync right after a change; a failure is the source's status, not the
 * person's error. A failure that could not even be recorded (the settings
 * read failed) is logged, never lost.
 */
async function syncQuietly(id: string): Promise<void> {
  await syncCatalogSourceNow(id).catch((err: unknown) => {
    logger.warn(
      { err, source: id },
      "Marketplace source sync after a change failed"
    );
  });
}

const sourcesRouter = router({
  /** Every source, enabled or not, with its trust, key and last sync. */
  list: podAdminProcedure.query(async () => (await sourcesWithViews()).wire),

  /**
   * Step 1–2 of adding a source: fetch its index and signature, verify the
   * signature under the key the index names, and return who signs it — the
   * name and fingerprint a person compares before trusting it. Writes nothing.
   */
  add: personAdminProcedure
    .input(z.object({ url: z.string().min(1).max(2000) }))
    .mutation(async ({ input }) => {
      const { indexUrl, verdict } = await inspectSource(input.url);
      const [{ views }, { tombstones }] = await Promise.all([
        sourcesWithViews(),
        readMarketplaceSources(),
      ]);
      const id = verdict.index.source.id;
      const taken = views.find((v) => v.source.id === id);
      const tombstone = tombstones[id];
      const reAdd = reAddVerdict(tombstone, verdict.fingerprint);
      return {
        url: indexUrl,
        id: verdict.index.source.id,
        name: verdict.index.source.name,
        homepage: verdict.index.source.homepage ?? null,
        packageCount: verdict.index.packages.length,
        expires: verdict.index.expires,
        signed: verdict.fingerprint !== null,
        keyFingerprint: verdict.fingerprint,
        /** Set when the id can't be added: already on the pod, or a removed signed source's. */
        conflict: taken
          ? `"${taken.source.name}" already uses the id "${id}".`
          : reAdd === "unsigned"
            ? unsignedReAddMessage(id)
            : null,
        /**
         * Set when a source you removed used this id under another key: the
         * fingerprint it had. Confirming adds it blocked on a key review.
         */
        previousKeyFingerprint:
          reAdd === "key_changed" && tombstone
            ? tombstone.keyFingerprint
            : null,
      };
    }),

  /**
   * Step 3: trust it. Re-fetches and re-verifies, and pins the key ONLY if it
   * is still the one the person confirmed (`keyFingerprint`) — a key swapped
   * between the check and the confirm is refused, never pinned.
   */
  confirm: personAdminProcedure
    .input(
      z.object({
        url: z.string().min(1).max(2000),
        trust: z.enum(ADDABLE_TRUST_LEVELS),
        /** The fingerprint the person confirmed; null only for an unsigned showcase. */
        keyFingerprint: z.string().max(200).nullable(),
        agentsMayPropose: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { indexUrl, verdict } = await inspectSource(input.url);
      if (!sameFingerprint(input.keyFingerprint, verdict.fingerprint)) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "The source's signing key is not the one you confirmed. Check it again before trusting it.",
        });
      }
      if (input.trust === "trusted" && !verdict.publicKey) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This source is not signed, so it can only be added as a showcase.",
        });
      }
      const id = verdict.index.source.id;
      const confirmed: MarketplaceSourceSetting = {
        id,
        url: indexUrl,
        name: verdict.index.source.name,
        trust: input.trust,
        publicKey: verdict.publicKey,
        keyFingerprint: verdict.fingerprint,
        agentsMayPropose:
          input.trust === "trusted" && input.agentsMayPropose === true,
        addedBy: ctx.userId,
        addedAt: new Date().toISOString(),
        enabled: true,
      };
      // A removed source's id under a different key: pin the key that id
      // was trusted with, so the source is held on the ONE key-change review
      // (`approveKeyChange`) and inherits nothing stamped `<id>/…` until a
      // person compares the new fingerprint. Decided inside the lock.
      const reAdd = await updateMarketplaceSources(
        ({ sources, official, tombstones }) => {
          if (id === OFFICIAL_SOURCE_ID || sources.some((s) => s.id === id)) {
            throw new TRPCError({
              code: "CONFLICT",
              message: `A source with the id "${id}" is already on this pod.`,
            });
          }
          if (sources.some((s) => s.url === indexUrl)) {
            throw new TRPCError({
              code: "CONFLICT",
              message: "That source is already on this pod.",
            });
          }
          const tombstone = tombstones[id];
          const verdictForId = reAddVerdict(tombstone, verdict.fingerprint);
          if (verdictForId === "unsigned") {
            throw new TRPCError({
              code: "CONFLICT",
              message: unsignedReAddMessage(id),
            });
          }
          const setting: MarketplaceSourceSetting =
            verdictForId === "key_changed" && tombstone
              ? {
                  ...confirmed,
                  publicKey: tombstone.publicKey,
                  keyFingerprint: tombstone.keyFingerprint,
                }
              : confirmed;
          return {
            sources: [...sources, setting],
            official,
            tombstones: Object.fromEntries(
              Object.entries(tombstones).filter(([key]) => key !== id)
            ),
            result: verdictForId,
          };
        }
      );
      await recordMarketplaceSourceStatus(id, {
        lastSyncAt: new Date().toISOString(),
        lastOkAt: null,
        packageCount: 0,
        validUntil: null,
        ...(reAdd === "key_changed"
          ? {
              state: "key_changed" as const,
              message: RE_ADD_KEY_CHANGED_MESSAGE,
              pendingPublicKey: verdict.publicKey,
              pendingFingerprint: verdict.fingerprint,
            }
          : { state: "pending" as const, message: null }),
      });
      await syncQuietly(id);
      const { wire } = await sourcesWithViews();
      return wire.find((s) => s.id === id)!;
    }),

  /** Rename an added source, change its trust, or its agent opt-in. */
  update: personAdminProcedure
    .input(
      z.object({
        id: z.string().min(1).max(100),
        name: z.string().trim().min(1).max(100).optional(),
        trust: z.enum(ADDABLE_TRUST_LEVELS).optional(),
        agentsMayPropose: z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      if (input.id === OFFICIAL_SOURCE_ID) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Synap's source can only be turned on or off.",
        });
      }
      await updateMarketplaceSources(({ sources, official }) => {
        const current = findAdded(sources, input.id);
        const trust = input.trust ?? current.trust;
        if (trust === "trusted" && !current.publicKey) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This source is not signed, so it can only be a showcase.",
          });
        }
        const next: MarketplaceSourceSetting = {
          ...current,
          name: input.name ?? current.name,
          trust,
          agentsMayPropose:
            trust === "trusted" &&
            (input.agentsMayPropose ?? current.agentsMayPropose) === true,
        };
        return {
          sources: sources.map((s) => (s.id === input.id ? next : s)),
          official,
          result: null,
        };
      });
      return { ok: true as const };
    }),

  /** Turn a source on or off — Synap's included (it is never removed). */
  disable: personAdminProcedure
    .input(z.object({ id: z.string().min(1).max(100), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      if (input.id === OFFICIAL_SOURCE_ID) {
        const { views } = await sourcesWithViews();
        const official = views.find((v) => v.source.official);
        if (input.enabled && official?.source.lockedOff) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "Synap's catalog is switched off on this server (SYNAP_CATALOG_SOURCE=off); the console cannot turn it on.",
          });
        }
        await updateMarketplaceSources(({ sources }) => ({
          sources,
          official: {
            enabled: input.enabled,
            changedBy: ctx.userId,
            changedAt: new Date().toISOString(),
          },
          result: null,
        }));
      } else {
        await updateMarketplaceSources(({ sources, official }) => {
          findAdded(sources, input.id);
          return {
            sources: sources.map((s) =>
              s.id === input.id ? { ...s, enabled: input.enabled } : s
            ),
            official,
            result: null,
          };
        });
      }
      if (input.enabled) await syncQuietly(input.id);
      return { ok: true as const };
    }),

  /**
   * Remove an added source and every listing the pod holds from it. The key
   * it was pinned to is remembered under its id (written with the remove), so
   * the id can't be handed to another publisher without a key review.
   */
  remove: personAdminProcedure
    .input(z.object({ id: z.string().min(1).max(100) }))
    .mutation(async ({ input }) => {
      if (input.id === OFFICIAL_SOURCE_ID) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Synap's source is built in — turn it off instead.",
        });
      }
      await updateMarketplaceSources(({ sources, official, tombstones }) => {
        const removed = findAdded(sources, input.id);
        return {
          sources: sources.filter((s) => s.id !== input.id),
          official,
          ...(removed.publicKey && removed.keyFingerprint
            ? {
                tombstones: {
                  ...tombstones,
                  [input.id]: {
                    publicKey: removed.publicKey,
                    keyFingerprint: removed.keyFingerprint,
                    removedAt: new Date().toISOString(),
                  },
                },
              }
            : {}),
          result: null,
        };
      });
      await deleteSourceRows(input.id);
      await clearMarketplaceSourceStatus(input.id);
      return { ok: true as const };
    }),

  /**
   * A source now signed by a different key stays blocked until a person
   * compares the new fingerprint and re-approves it here. Pins the new key
   * only when the source is STILL signed by the one they confirmed.
   */
  approveKeyChange: personAdminProcedure
    .input(
      z.object({
        id: z.string().min(1).max(100),
        keyFingerprint: z.string().min(1).max(200),
        /** Proof of presence (W3): trusting a new signing key is governance. */
        presence: presenceProofSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertPresenceForRequest({
        userId: ctx.userId,
        kind: "marketplace_key",
        id: input.id,
        proof: input.presence ?? null,
        door: "trpc.marketplace.approveKeyChange",
      });
      const { views } = await sourcesWithViews();
      const view = views.find((v) => v.source.id === input.id);
      if (!view || view.source.official) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No added source "${input.id}" on this pod.`,
        });
      }
      const { verdict } = await inspectSource(view.source.url, {
        expectedSourceId: input.id,
      });
      if (
        !verdict.publicKey ||
        !sameFingerprint(input.keyFingerprint, verdict.fingerprint)
      ) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "The source's signing key is not the one you confirmed. Check it again before re-approving.",
        });
      }
      await updateMarketplaceSources(({ sources, official }) => {
        findAdded(sources, input.id);
        return {
          sources: sources.map((s) =>
            s.id === input.id
              ? {
                  ...s,
                  publicKey: verdict.publicKey,
                  keyFingerprint: verdict.fingerprint,
                }
              : s
          ),
          official,
          result: null,
        };
      });
      await recordMarketplaceSourceStatus(input.id, {
        ...(view.status ?? {
          lastOkAt: null,
          packageCount: 0,
          validUntil: null,
        }),
        state: "pending",
        lastSyncAt: new Date().toISOString(),
        message: null,
        pendingPublicKey: null,
        pendingFingerprint: null,
      });
      await syncQuietly(input.id);
      return { ok: true as const };
    }),

  /** Sync one source now. */
  syncNow: podAdminProcedure
    .input(z.object({ id: z.string().min(1).max(100) }))
    .mutation(async ({ input }) => {
      try {
        await syncCatalogSourceNow(input.id);
      } catch (err) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: err instanceof Error ? err.message : "The sync failed.",
        });
      }
      const { wire } = await sourcesWithViews();
      return wire.find((s) => s.id === input.id) ?? null;
    }),
});

export const marketplaceRouter = router({
  /**
   * Browse the pod's catalog across the sources that may serve now (a source
   * that is off, awaiting a key re-approval or past its index's expiry lists
   * nothing; Synap's catalog stays listed through a signature freeze). Ranked by the shared term matcher when `query` is set,
   * alphabetical otherwise; offset-paged by `cursor`. `intent` keeps only
   * the packages that serve that intent slug (`transcribe_media`), by the
   * one test `findByIntent` uses (`catalogRowsServingIntent`): one that
   * declares it in `provides` first, then one whose words name it.
   */
  list: protectedProcedure
    .input(
      z
        .object({
          query: z.string().max(200).optional(),
          kind: kindSchema.optional(),
          source: sourceRefSchema.optional(),
          /** An intent slug (`transcribe_media`): only the packages that serve it. */
          intent: z.string().max(100).optional(),
          limit: z.number().int().min(1).max(100).default(60),
          cursor: z.number().int().min(0).default(0),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const limit = input?.limit ?? 60;
      const offset = input?.cursor ?? 0;
      const query = input?.query?.trim() || undefined;
      const intent = input?.intent?.trim() || undefined;
      const { views, wire } = await sourcesWithViews();
      const readable = views.filter((v) => readableBy(ctx, v));
      const serving = readable.filter(
        (v) =>
          listsNow(v) &&
          (!input?.source ||
            v.source.id === input.source ||
            v.source.cacheKey === input.source)
      );
      const byKey = new Map(serving.map((v) => [v.source.cacheKey, v.source]));
      const matches = await queryCatalogCache({
        query,
        kind: input?.kind,
        sources: [...byKey.keys()],
        // Every match: the page is cut below, after the total is known.
        limit: query ? Number.POSITIVE_INFINITY : undefined,
      });
      const ranked = query
        ? matches
        : [...matches].sort(
            (a, b) =>
              a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug)
          );
      const ordered = intent ? await servingIntent(ranked, intent) : ranked;
      const page = ordered.slice(offset, offset + limit);
      return {
        entries: page.map((e) => {
          const source = byKey.get(e.source)!;
          return {
            /** The source id (`synap`, `acme`). */
            source: source.id,
            sourceName: source.name,
            trust: source.trust,
            /** `<source>/<slug>` for an added source; the bare slug for Synap. */
            id: source.official
              ? e.slug
              : qualifiedPackageId(source.id, e.slug),
            kind: e.kind,
            objectKind: OBJECT_KIND[e.kind],
            slug: e.slug,
            name: e.name,
            description: e.description,
            version: e.version,
            tier: e.tier,
            vendor: e.vendor,
            tags: e.tags,
          };
        }),
        total: ordered.length,
        nextCursor:
          offset + page.length < ordered.length ? offset + page.length : null,
        kinds: CATALOG_KINDS.map((kind) => ({
          kind,
          objectKind: OBJECT_KIND[kind],
        })),
        // The sources themselves are a person's view (who added them, their
        // keys, the ones agents may not use).
        sources: isPersonSession(ctx) ? wire : [],
      };
    }),

  /**
   * One entry and its definition. A definition the source cannot serve right
   * now is reported in `definitionError` beside the cached row, so the page
   * still shows what the pod knows. A showcase entry is never fetched.
   */
  get: protectedProcedure.input(targetSchema).query(async ({ ctx, input }) => {
    const entry = await lookupCatalogEntry(
      input.kind,
      input.slug,
      input.source
    );
    if (!entry) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `"${input.slug}" is not in this pod's catalog.`,
      });
    }
    const { views } = await sourcesWithViews();
    const view = views.find((v) => v.source.cacheKey === entry.source);
    if (!view || !readableBy(ctx, view)) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: `"${input.slug}" is not in this pod's catalog.`,
      });
    }
    const decision = decideMarketInstall(view.gate, "person");
    let definition: Record<string, unknown> | null = null;
    let definitionError: string | null = null;
    if (decision.allow === "install") {
      try {
        definition = await resolveCatalogDefinition(
          input.kind,
          input.slug,
          entry
        );
      } catch (err) {
        definitionError =
          err instanceof Error ? err.message : "The definition is unavailable.";
      }
    }
    const installed = view.source.official
      ? await resolveInstalledFlag(input.kind, input.slug)
      : undefined;
    // Where a capability runs (the ONE placement projection, pure): pod
    // admin draws the install-on-a-computer card, and reads what it needs,
    // only for one that goes on a computer.
    let runsOn: Array<"pod" | "computer"> | null = null;
    if (input.kind === "capability" && definition) {
      const { capabilityElementOf } =
        await import("../services/capabilities/package-element.js");
      const { describePlacement } =
        await import("../services/installations/request-installation.js");
      runsOn = describePlacement(
        input.slug,
        capabilityElementOf(definition) as Record<string, unknown>,
        entry.version
      ).runsOn;
    }
    return {
      source: view.source.id,
      sourceName: view.source.name,
      trust: view.source.trust,
      official: view.source.official,
      id: view.source.official
        ? entry.slug
        : qualifiedPackageId(view.source.id, entry.slug),
      kind: input.kind,
      objectKind: OBJECT_KIND[input.kind],
      slug: entry.slug,
      name: entry.name,
      description: entry.description,
      version: entry.version,
      tier: entry.tier,
      vendor: entry.vendor,
      /** `null` when the pod cannot tell cheaply — never a guess. */
      installed: installed ?? null,
      /** What a person can do with it here: install, open the publisher's site, or nothing. */
      installMode: decision.allow,
      /** Why it cannot install right now, when it cannot. */
      blocked: decision.allow === "refuse" ? decision.reason : null,
      /** Showcase: the publisher's install or home page. */
      openUrl: openUrlOf(entry),
      definition,
      definitionError,
      /** A capability's `placement.runsOn` (`["pod"]` when it declares none); null for other kinds or with no definition. */
      runsOn,
    };
  }),

  /**
   * What installing this entry would change — read-only. A template runs the
   * workspace preflight core (`preflightWorkspaceFromDefinition`, the same one
   * `workspaces.preflightFromDefinition` wraps); every kind gets the facts the
   * install reads from its definition (`summarizeMarketInstall`) and what it
   * brings (`assessMarketRisks`). A showcase entry has no preflight.
   */
  preflight: protectedProcedure
    .input(targetSchema.extend({ workspaceId: z.string().uuid().optional() }))
    .query(async ({ ctx, input }): Promise<MarketplacePreflight> => {
      const entry = await lookupCatalogEntry(
        input.kind,
        input.slug,
        input.source
      );
      // The source the entry is listed under. With no cache row, only Synap's
      // catalog re-resolves by key — an added source serves nothing it did
      // not list, so it is NOT_FOUND, never Synap's view of the slug.
      const { views } = await sourcesWithViews();
      const view = entry
        ? views.find((v) => v.source.cacheKey === entry.source)
        : views.find((v) =>
            input.source
              ? v.source.id === input.source ||
                v.source.cacheKey === input.source
              : v.source.official
          );
      if (
        !view ||
        (!entry && !view.source.official) ||
        !readableBy(ctx, view)
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `"${input.slug}" is not in this pod's catalog.`,
        });
      }
      const decision = decideMarketInstall(view.gate, "person");
      if (decision.allow === "open_site") {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `${view.source.name} is a showcase source — this installs from the publisher's site, never from this pod.`,
        });
      }
      const definition = await resolveCatalogDefinition(
        input.kind,
        input.slug,
        entry
      );
      if (!definition) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `"${input.slug}" has no installable definition in the catalog right now.`,
        });
      }

      const summary = summarizeMarketInstall(input.kind, definition);
      const risks = assessMarketRisks(definition);
      // "Uses your existing GitHub connection" only of one that exists: the
      // live list splits the static one, and one not connected yet becomes
      // "Connect GitHub after install" (founder dogfood of B1, 10 Dec 2026).
      // An unread list changes nothing (`connected: null`).
      let shownConnections = risks.connections;
      let connected: ReadonlySet<string> | null = null;
      let conn: ConnState | null = null;
      if (risks.connections.length > 0) {
        const { loadConnState } =
          await import("../services/capabilities/capability-catalog.js");
        conn = await loadConnState(ctx.userId, []);
        connected = conn.providerConnFault
          ? null
          : new Set(conn.providerConn.keys());
        const stand = connectionsAsTheyStand(definition, risks, connected);
        shownConnections = stand.connections;
        // A capability connects in its own step (`connect`), before the
        // install: "connect after install" is said only of other kinds.
        if (stand.notice && input.kind !== "capability")
          summary.notices.push(stand.notice);
      }
      // Connect first, install last (founder, 10 Dec 2026): the ways to
      // connect and what must be set up, read before anything is written.
      const { connect, setup } =
        input.kind === "capability"
          ? marketConnectOf(definition, {
              broker: conn?.broker ?? null,
              connected,
              available: conn?.providerAvailable ?? null,
            })
          : { connect: null, setup: [] };
      const blockers: string[] = [];
      if (decision.allow === "refuse") blockers.push(decision.reason);
      if (view.source.official) {
        try {
          await assertPackageTierAccess(ctx.userId, input.slug);
        } catch (err) {
          if (!(err instanceof TRPCError) || err.code !== "FORBIDDEN")
            throw err;
          blockers.push(err.message);
        }
      }
      if (input.workspaceId) {
        await assertMember(input.workspaceId, ctx.userId);
      } else if (summary.workspace === "required") {
        blockers.push("Choose the space to add it to.");
      }
      // Required `params` are not blockers: the confirm step collects them.

      let report: WorkspacePreflightReport | null = null;
      let needsAccounts: string[] = [];
      // The order the install would run in, and what it would refuse: every
      // dependency is checked before the first is written.
      let plan: PlanMember[] = [];
      if (input.kind === "template") {
        const planned = await planPackInstall({
          definition: definition as {
            dependencies?: Array<{
              slug: string;
              kind?: string;
              relation?: string;
            }>;
          },
          userId: ctx.userId,
          source: view.source.official ? undefined : view.source.id,
          workspaceId: input.workspaceId ?? null,
          selfSlug: input.slug,
        });
        plan = planned.plan;
        for (const f of planned.failures) {
          blockers.push(`${f.kind} "${f.slug}": ${f.reason}`);
        }
        const composeTarget = await resolvePreflightComposeTarget({
          definition: definition as {
            dependencies?: Array<{
              slug: string;
              kind?: string;
              relation?: string;
            }>;
          },
          userId: ctx.userId,
          packageSlug: provenanceSlug(view.source, input.slug),
          source: view.source.official ? undefined : view.source.id,
        });
        summary.notices.push(
          ...(await automationsRefusedLines({
            definition,
            userId: ctx.userId,
            workspaceId: composeTarget?.workspaceId,
            fromSource: !view.source.official,
          }))
        );
        const setupOf = await packNeedsSetup({
          definition,
          userId: ctx.userId,
          workspaceId: composeTarget?.workspaceId,
        });
        needsAccounts = setupOf.accounts;
        if (setupOf.unread.length > 0)
          summary.notices.push(
            `Could not check whether these need an account of yours: ${setupOf.unread.join(", ")}.`
          );
        report = await preflightWorkspaceFromDefinition({
          definition: definition as unknown as WorkspaceDefinitionInput,
          userId: ctx.userId,
          composeTarget,
          dependencyProfiles: await resolveDependencyProfiles(definition, {
            source: view.source.official ? undefined : view.source.id,
          }),
        });
        if (!report.ok) {
          blockers.push(
            "This package would not apply cleanly to your pod — see the conflicts below."
          );
          blockers.push(
            ...(await kindsInTheWaySay(report.profiles.conflicts, ctx.userId))
          );
        }
      }

      // The same verdict `runMarketInstall` reaches for a person, read before
      // the button rather than after it.
      const needsAdmin =
        decision.allow === "install" &&
        !(await mayInstallAt(
          ctx.userId,
          effectiveInstallScope(
            await resolveMarketInstallReach({
              kind: input.kind,
              slug: input.slug,
              source: view.source.id,
              definition: definition as Record<string, unknown>,
            }),
            input.workspaceId
          )
        ));

      return {
        ...summary,
        needsAdmin,
        kind: input.kind,
        slug: input.slug,
        source: view.source.id,
        sourceName: view.source.name,
        trust: view.source.trust,
        name: entry?.name ?? input.slug,
        version: entry?.version ?? null,
        ok: blockers.length === 0,
        blockers,
        report,
        plan,
        ...(needsAccounts.length > 0 ? { needsAccounts } : {}),
        risks: { ...risks, connections: shownConnections },
        // The extra confirm is the trusted-source rule; Synap's own catalog
        // discloses the same facts without asking twice.
        requires: view.source.official
          ? { code: false, network: false, connectors: false }
          : requiredAcknowledgements(risks),
        connect,
        setup,
      };
    }),

  /**
   * Install. A person (a signed-in session, no key) installs through
   * `runMarketInstall` — confirming code, network reach and existing
   * connections for a package from a trusted source; an agent's call files
   * the `capability.install` proposal where its source allows (`status: "proposed"`). Any other key — an app or
   * service key — is refused: installing is a person's decision or a
   * reviewable proposal, never a silent key action.
   *
   * A person's install turns its actions ON (founder 13 Dec 2026, card
   * tools-on-by-default on session 97983dfa): their Install click is the
   * presence, derived here from the server context (`installEnableMode`),
   * never from the input. Code verbs still wait for their review; an agent's
   * call turns nothing on.
   */
  install: credentialProcedure
    .input(
      targetSchema.extend({
        // Every catalog kind, and Synap's renderer bundle: never in the
        // catalog, so never listed or previewed here, but installed by the
        // same core (`runMarketInstall` refuses it from another source or
        // with a payload, and fetches it from the control plane).
        kind: z.union([kindSchema, z.literal(RENDERER_BUNDLE_KIND)]),
        workspaceId: z.string().uuid().optional(),
        version: z.string().max(100).optional(),
        params: z.record(z.string(), z.unknown()).optional(),
        acknowledge: z
          .object({
            code: z.boolean().optional(),
            network: z.boolean().optional(),
            connectors: z.boolean().optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }): Promise<MarketInstallOutcome> => {
      const agentUserId = ctx.agentUserId ?? null;
      if (!agentUserId && (!ctx.session || ctx.keyType || ctx.isHubProtocol)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Install from the marketplace while signed in.",
        });
      }
      if (input.workspaceId) await assertMember(input.workspaceId, ctx.userId);
      return runMarketInstall({
        kind: input.kind,
        slug: input.slug,
        source: input.source,
        version: input.version,
        params: input.params,
        // A confirm is a PERSON's: an agent's call never carries one.
        acknowledge: agentUserId ? undefined : input.acknowledge,
        userId: ctx.userId,
        workspaceId: input.workspaceId ?? null,
        agentUserId,
        enableOnInstall: installEnableMode(ctx),
      });
    }),

  sources: sourcesRouter,
});

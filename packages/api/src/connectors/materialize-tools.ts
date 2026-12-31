/**
 * Connector → tool materialization (the connect↔apply spine).
 *
 * ONE place that turns a user's live Nango connections into pod-wide provider
 * `tools` rows AND applies each provider's family `CapabilityDefinition` so the
 * connection arrives WITH verbs + skills + grants (not a verb-less stub).
 *
 * Shared by:
 *   - `connectors.syncToolRows` (tRPC) — the browser triggers it on the
 *     Capabilities surface mount.
 *   - `POST /connectors/connect` (Hub REST) — the unified door calls it the
 *     moment a connection is detected, so a CLI/agent connect is self-completing
 *     (no second "open the browser once" step).
 *
 * Idempotent: re-running never duplicates tools (pod-wide unique index on
 * `credential_ref`, mig 0140) and never re-applies a family template once the
 * tool already carries verbs.
 */

import { db, eq, and, inArray, isNull, drizzleSql } from "@synap/database";
import {
  tools,
  capabilities as capabilitiesTable,
  proposals,
} from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { isCodeHostProvider } from "@synap-core/types/service-marks";
import { SYNAP_CATALOG } from "../services/capabilities/container-address.js";
import { createCapabilityFromDefinition } from "../services/capabilities/create-from-definition.js";
import {
  fetchCPCapabilityTemplate,
  fetchCPCapabilityTemplates,
} from "../services/capabilities/cp-template-client.js";
import { pickProviderTemplate } from "./provider-template.js";
import {
  enableInstalledActions,
  installEnableMode,
} from "../services/capabilities/enable-on-install.js";
import { isPodAdmin } from "../utils/workspace-role.js";
import { capabilityContainersRouter } from "../routers/capability-containers.js";
import type { Context } from "../types/context.js";

const logger = createLogger({ module: "materialize-tools" });

/**
 * Give a BARE provider tool (no family `CapabilityDefinition` in the CP
 * catalog — see the `!def` branch below) a container named after the
 * provider, so it renders as a coherent brick instead of drowning the
 * product's deliberate "loose brick" signal in accidental noise.
 *
 * Resolution matches `create-from-definition.ts`'s container step EXACTLY
 * (same name+scope lookup, same GOVERNED router doors, same non-fatal +
 * counted `addPart` failure handling) — this is not a second resolution
 * rule, it is the same one applied to the ungoverned path that never ran it.
 * Pod-wide only (`workspaceId: undefined` → the router stores `null`),
 * because a connector tool is always materialized pod-wide (see the insert
 * above). Idempotent: `create`'s by-name+scope lookup reuses an existing
 * container, `addPart` is `onConflictDoNothing` — safe to call every sync.
 */
async function ensureProviderContainer(
  ctx: Context,
  toolId: string,
  providerName: string
): Promise<void> {
  try {
    const [existingContainer] = await db
      .select({ id: capabilitiesTable.id })
      .from(capabilitiesTable)
      .where(
        and(
          eq(capabilitiesTable.name, providerName),
          isNull(capabilitiesTable.workspaceId)
        )
      )
      .limit(1);

    const containersCaller = capabilityContainersRouter.createCaller(
      ctx as never
    );
    const containerId = existingContainer
      ? existingContainer.id
      : ((
          await containersCaller.create({
            name: providerName,
            description: `${providerName} — connected provider bricks.`,
          })
        ).capability?.id ?? null);
    if (!containerId) return;

    await containersCaller.addPart({
      capabilityId: containerId,
      partType: "tool",
      partId: toolId,
    });
  } catch (err) {
    // NON-FATAL, but logged — mirrors `attachPart()` in create-from-definition.ts.
    // The connection still works as a bare tool; it just stays unpackaged until
    // a later sync (or an operator) attaches it.
    logger.warn(
      { toolId, providerName, err },
      "materialize: could not attach bare provider tool to its container"
    );
  }
}

/**
 * The narrow connector surface materialization needs — satisfied by every
 * `ConnectionBroker` (the CP broker client and the self-hosted `NangoConnector`).
 * Declared locally so this module doesn't depend on the full broker seam.
 * Both reads are TYPED: a failed list is a different fact from an empty one.
 */
export interface MaterializableConnector {
  listConnectionsResult(userId: string): Promise<
    | {
        ok: true;
        connections: Array<{ provider: string; connectionId: string }>;
      }
    | { ok: false; reason: string; error: string }
  >;
  listIntegrationsResult(): Promise<
    | {
        ok: true;
        integrations: Array<{
          uniqueKey: string;
          provider: string;
          displayName: string;
        }>;
      }
    | { ok: false; reason: string; error: string }
  >;
}

export interface MaterializeResult {
  synced: number;
  toolIds: string[];
  /** Provider keys whose family template was applied on THIS run (newly verbed). */
  applied: string[];
  /**
   * The verbs a connection unlocked, per provider — derived from the family
   * template's skills. Surfaced for ALL providers with a family template (not
   * just freshly-applied ones) so a caller polling an already-connected provider
   * still learns what it can do. Empty for providers without a template.
   */
  unlocked: Array<{
    provider: string;
    displayName: string;
    skills: Array<{ name: string; description?: string }>;
  }>;
  /**
   * Providers whose family template could NOT be applied directly because the
   * governed apply filed proposals (e.g. the caller may not install it). Until
   * those are approved the connection has no capability, so no registry row and
   * no sync — a caller must say "waiting for approval", never "connected".
   */
  pendingInstall: Array<{ provider: string; proposalIds: string[] }>;
}

/**
 * A connection row as the client receives it: `pendingInstall` is present only
 * while its provider's template install waits on the named proposals.
 */
export function annotatePendingInstall<T extends { provider: string }>(
  connections: T[],
  pendingInstall: MaterializeResult["pendingInstall"]
): Array<T & { pendingInstall?: { proposalIds: string[] } }> {
  const byProvider = new Map(
    pendingInstall.map((p) => [p.provider, p.proposalIds])
  );
  return connections.map((c) => {
    const proposalIds = byProvider.get(c.provider);
    return proposalIds ? { ...c, pendingInstall: { proposalIds } } : c;
  });
}

/**
 * A `connectors.providers` row as the client receives it. While the provider's
 * install waits on the named proposals it carries `pendingInstall` and is NOT
 * `connected`: the broker connection exists, but nothing is installed to use or
 * sync it, so "Connected" would be a lie every client had to correct.
 */
export function annotateProviderPendingInstall<
  T extends { id: string; connected: boolean },
>(
  providers: T[],
  pendingInstall: MaterializeResult["pendingInstall"]
): Array<T & { pendingInstall: { proposalIds: string[] } | null }> {
  const byProvider = new Map(
    pendingInstall.map((p) => [p.provider, p.proposalIds])
  );
  return providers.map((p) => {
    const proposalIds = byProvider.get(p.id);
    return proposalIds
      ? { ...p, connected: false, pendingInstall: { proposalIds } }
      : { ...p, pendingInstall: null };
  });
}

/**
 * Does this provider row's package carry verbs, i.e. is it installed? A tool
 * with ways to connect keeps its verb catalog on its anchor, while the
 * credentialRef sits on the way row (`methodOf` = the anchor, `tool-methods.ts`):
 * read there. Reading the way row's own, always empty, list re-applied the
 * catalog's newest version at every refresh, with no update approved.
 */
async function carriesVerbs(row: {
  capabilities: unknown;
  methodOf?: string | null;
}): Promise<boolean> {
  let verbs = row.capabilities;
  if (row.methodOf) {
    const [anchor] = await db
      .select({ capabilities: tools.capabilities })
      .from(tools)
      .where(eq(tools.id, row.methodOf))
      .limit(1);
    verbs = anchor?.capabilities;
  }
  return Array.isArray(verbs) && verbs.length > 0;
}

/** Of these `nango://` refs, the ones whose pod-wide provider tool is installed with verbs. */
export async function installedProviderRefs(
  refs: string[]
): Promise<Set<string>> {
  if (refs.length === 0) return new Set();
  const rows = await db
    .select({
      ref: tools.credentialRef,
      capabilities: tools.capabilities,
      methodOf: tools.methodOf,
    })
    .from(tools)
    .where(and(inArray(tools.credentialRef, refs), isNull(tools.workspaceId)));
  const installed = new Set<string>();
  for (const row of rows) {
    if (row.ref && (await carriesVerbs(row))) installed.add(row.ref);
  }
  return installed;
}

/**
 * The pending install of a family template: the governed apply files the
 * template's container as a `capability.create` proposal carrying its address
 * (`templateKey`). While one is pending the install waits on review, so it is
 * not applied again.
 */
async function findPendingTemplateInstall(
  templateKey: string
): Promise<string[]> {
  const rows = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.proposalType, "capability.create"),
        eq(proposals.status, "pending"),
        drizzleSql`${proposals.data} ->> 'templateKey' = ${templateKey}`
      )
    )
    .limit(20);
  return rows.map((r) => r.id);
}

/**
 * Of these connected providers, the ones whose family-template install waits
 * on an approval (a pending `capability.create` at the template's address).
 * READ-ONLY: files and applies nothing, so a door that only reports (an app's
 * provider list) can say "connected, waiting for an admin" without the side
 * effects of {@link materializeConnectorTools}. A provider with no catalog
 * template installs nothing, so it never waits.
 */
export async function providersAwaitingInstall(
  providers: string[]
): Promise<Set<string>> {
  const waiting = new Set<string>();
  const wanted = providers.filter((p) => !isCodeHostProvider(p));
  if (wanted.length === 0) return waiting;
  const catalog = await fetchCPCapabilityTemplates();
  for (const provider of wanted) {
    const resolved = pickProviderTemplate(provider, catalog);
    if (resolved.status !== "found") continue;
    if ((await findPendingTemplateInstall(resolved.key)).length > 0) {
      waiting.add(provider);
    }
  }
  return waiting;
}

/**
 * Does the person who just connected a tool turn on what they connected?
 * Only a pod owner or admin, signed in as themselves (a person's session: no
 * key, no acting agent, not a Hub caller). A member never turns on something
 * the whole pod then uses, and an agent or an app's key never gains anything.
 * Turning on changes no per-use rule: a verb that sends, deletes or pays still
 * asks before each run.
 */
async function connectEnables(ctx: Context, userId: string): Promise<boolean> {
  if (installEnableMode(ctx) !== "all") return false;
  return isPodAdmin(userId);
}

/**
 * Turn on the provider tool the owner or admin just connected, and the verbs
 * its apply seeded. Its own failure is logged as itself: the install DID land,
 * only turning it on did not, and the person can still turn it on in Tools.
 */
async function turnOnWhatWasConnected(
  ctx: Context,
  userId: string,
  toolId: string,
  created: Parameters<typeof enableInstalledActions>[0]["created"]
): Promise<void> {
  try {
    if (!(await connectEnables(ctx, userId))) return;
    await enableInstalledActions({
      userId,
      mode: "all",
      created: {
        ...created,
        tools: (created.tools ?? []).filter((t) => t.toolId === toolId),
      },
      door: "connectProvider",
    });
  } catch (err) {
    logger.warn(
      { toolId, err: String(err) },
      "connect: installed, but turning on what was connected failed; it stays off"
    );
  }
}

/**
 * Materialize the acting user's connected providers into pod-wide tool rows and
 * apply each provider's family template. `ctx` must be a tRPC-compatible caller
 * context (carries `userId`; used to drive the GOVERNED toolsRouter caller).
 */
export async function materializeConnectorTools(
  ctx: Context,
  connector: MaterializableConnector
): Promise<MaterializeResult> {
  const userId = ctx.userId;
  if (!userId) throw new Error("materializeConnectorTools: missing userId");

  const [listed, declared] = await Promise.all([
    connector.listConnectionsResult(userId),
    connector.listIntegrationsResult(),
  ]);
  // An unread connection list is not "nothing connected": materializing off it
  // would skip every provider and report `synced: 0` as if that were the truth.
  if (!listed.ok) {
    throw new Error(
      `Cannot materialize connector tools — listing connections failed (${listed.reason}): ${listed.error}`
    );
  }
  const connections = listed.connections;
  // Integrations only supply display names; without them the provider key is
  // shown, which is honest rather than wrong.
  const integrations = declared.ok ? declared.integrations : [];

  const displayNameByProvider = new Map(
    integrations.map((i) => [i.uniqueKey, i.displayName])
  );
  // GitHub is never brokered (finding 63c42dc7): the Control Plane's verified
  // code-host connection serves it. A leftover Nango GitHub connection (an
  // older sign-in) makes NO tool: a second pod-wide `github` row made every
  // read by name fail as "not unique" next to the catalog's own GitHub tool.
  const connectedProviders = Array.from(
    new Set(
      connections.map((c) => c.provider).filter((p) => !isCodeHostProvider(p))
    )
  );

  const toolIds: string[] = [];
  const applied: string[] = [];
  const unlocked: MaterializeResult["unlocked"] = [];
  const pendingInstall: MaterializeResult["pendingInstall"] = [];

  // The official catalog, read once: each provider's capability is the one
  // whose tool connects through it (`pickProviderTemplate`). Never throws;
  // an unread catalog finds no capability, as a missing template did.
  const catalog =
    connectedProviders.length > 0 ? await fetchCPCapabilityTemplates() : [];

  for (const provider of connectedProviders) {
    const credentialRef = `nango://${provider}`;
    const displayName = displayNameByProvider.get(provider) ?? provider;

    const existing = await db
      .select({
        id: tools.id,
        capabilities: tools.capabilities,
        methodOf: tools.methodOf,
        approved: tools.approved,
      })
      .from(tools)
      .where(
        and(eq(tools.credentialRef, credentialRef), isNull(tools.workspaceId))
      )
      .limit(1);

    let toolId: string | null = null;
    // Whether the resolved tool already carries a verb catalog — gates the
    // connect↔apply family-template application so re-syncs don't re-run it.
    let hasVerbs = false;
    // Was the provider tool ON before this apply? A row this run inserts is
    // born approved; an existing one counts only when it is approved. A tool a
    // person turned off is never turned back on here.
    let wasOn = false;

    if (existing[0]) {
      wasOn = existing[0].approved === true;
      toolId = existing[0].id;
      hasVerbs = await carriesVerbs(existing[0]);
    } else {
      const inserted = await db
        .insert(tools)
        .values({
          workspaceId: null, // pod-wide: a connected provider is available everywhere
          createdBy: userId,
          name: displayName,
          description: `${displayName} connection — credentials routed per account at use time.`,
          kind: "provider",
          credentialRef,
          executor: "is-agent",
          config: { providerConfigKey: provider },
          // The user just connected this account → the materialized tool is
          // born approved (no separate approval step for a connect).
          approved: true,
        })
        // Race backstop: if a concurrent sync inserted this provider first, the
        // partial unique index (mig 0132/0140) makes this a no-op instead of a dup.
        .onConflictDoNothing()
        .returning({ id: tools.id });

      if (inserted[0]) {
        toolId = inserted[0].id;
        wasOn = true;
      } else {
        // Lost the race — the row exists now; pick it up so the caller still
        // gets its id (and the next sync/refetch surfaces it).
        const found = await db
          .select({
            id: tools.id,
            capabilities: tools.capabilities,
            methodOf: tools.methodOf,
          })
          .from(tools)
          .where(
            and(
              eq(tools.credentialRef, credentialRef),
              isNull(tools.workspaceId)
            )
          )
          .limit(1);
        if (found[0]) {
          toolId = found[0].id;
          hasVerbs = await carriesVerbs(found[0]);
        }
      }
    }

    if (!toolId) continue;
    toolIds.push(toolId);

    // ── Close connect↔apply ──────────────────────────────────────────────────
    // A bare connect materialized a verb-LESS provider tool. If this provider
    // has a family CapabilityDefinition, apply it (GOVERNED, via the shared
    // applier) so the connection arrives WITH verbs + skills + grants. The
    // applier reuses the same pod-wide tool by credentialRef (idempotent),
    // derives + writes its verb catalog, and seeds skill grants. Providers
    // WITHOUT a family template degrade gracefully to the bare tool.
    const resolved = pickProviderTemplate(provider, catalog);
    if (resolved.status === "ambiguous") {
      logger.warn(
        { provider, keys: resolved.keys },
        "connect↔apply: several catalog capabilities declare this provider; none applied"
      );
    }
    const templateKey = resolved.status === "found" ? resolved.key : null;
    try {
      // Null when no catalog capability declares this provider — a provider
      // the catalog has no verbs for yet. Degrade quietly to the bare tool;
      // only real apply failures below are warn-worthy.
      const def = templateKey
        ? await fetchCPCapabilityTemplate(templateKey)
        : null;
      if (!templateKey || !def) {
        // No family template — this connection will never go through
        // `createCapabilityFromDefinition`'s container step, so it must get
        // one here or it stays an accidental orphan forever.
        await ensureProviderContainer(ctx, toolId, displayName);
        continue;
      }
      // Report what this connection can do — from the template's skills — for
      // ALL providers with a family (even already-verbed ones), so a poll on an
      // already-connected provider still learns its verbs.
      unlocked.push({
        provider,
        displayName,
        skills: (def.skills ?? []).map((s) => ({
          name: s.name,
          description: s.description,
        })),
      });
      // Apply only when the tool has NO verbs yet, so a re-connect / window-focus
      // re-sync never re-applies (no duplicate skills/grants).
      if (hasVerbs) continue;
      // Every providers/connections poll reaches here while an install waits on
      // review; reporting the pending proposals keeps the poll from re-filing it.
      const pending = await findPendingTemplateInstall(templateKey);
      if (pending.length > 0) {
        pendingInstall.push({ provider, proposalIds: pending });
        continue;
      }
      // Pod-wide apply: no workspace lens (the connected provider tool is
      // pod-wide). The acting user owns the seeded vault/grants.
      const applyCtx = { ...ctx, workspaceId: null } as unknown as Context;
      const result = await createCapabilityFromDefinition(def, {}, applyCtx, {
        catalogSource: SYNAP_CATALOG,
      });
      if (result.proposals.length > 0) {
        // Governed: the caller could not install it directly. Nothing is
        // applied yet — report it, never as `applied`.
        pendingInstall.push({ provider, proposalIds: result.proposals });
        continue;
      }
      applied.push(provider);
      // The owner or an admin connected this tool for themselves: what they
      // just connected goes on, with no second approval to file and wait for.
      // Only a tool that was on before the apply (see `wasOn`) and only the
      // tool this connection owns, never a row someone turned off.
      if (wasOn) {
        await turnOnWhatWasConnected(ctx, userId, toolId, result.created);
      }
    } catch (err) {
      // Graceful degrade — keep the bare tool; the connection still works, it
      // just lacks the structured verb catalog until applied explicitly.
      logger.warn(
        { provider, templateKey, err: String(err) },
        "connect↔apply: family template apply failed; kept bare provider tool"
      );
    }
  }

  return { synced: toolIds.length, toolIds, applied, unlocked, pendingInstall };
}

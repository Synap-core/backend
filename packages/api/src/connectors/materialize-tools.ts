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

import { db, eq, and, isNull, drizzleSql } from "@synap/database";
import {
  tools,
  capabilities as capabilitiesTable,
  proposals,
} from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { createCapabilityFromDefinition } from "../services/capabilities/create-from-definition.js";
import { fetchCPCapabilityTemplate } from "../services/capabilities/cp-template-client.js";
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

/**
 * Provider → capability-template family key: explicit OVERRIDES only.
 *
 * The default is the CONVENTION `nango-<provider>` (see `providerTemplateKey`),
 * so a new provider needs NO code change here — only a `nango-<provider>`
 * `CapabilityDefinition` in the Control Plane catalog (data, not code). This map
 * exists solely for the rare provider whose template key does NOT follow the
 * convention. `google` matches the convention (`nango-google`) and is listed
 * only to document its multi-API shape: ONE `google` integration (Gmail +
 * Calendar + Drive via OAuth scopes); Gmail rides a Base-Url-Override to
 * gmail.googleapis.com, Calendar/Drive use the provider-default host.
 *
 * `github` is the one capability `github` (design 26e884d9, slice B1): GitHub
 * is connected in several ways (Synap's App through the broker, a personal
 * token), so its template is named after the service, not the broker. A
 * GitHub connection applies `github`; without this entry it would look for a
 * `nango-github` that does not exist and attach the App's way-to-connect row
 * to a stray "GitHub" container.
 */
export const PROVIDER_TEMPLATE_KEY: Record<string, string> = {
  google: "nango-google",
  github: "github",
};

/**
 * Resolve the family-template key for a connected provider. Returns the explicit
 * override if one exists, else the `nango-<provider>` convention. Never null: an
 * unknown provider yields a candidate key that `fetchCPCapabilityTemplate`
 * simply fails to find in the CP catalog, and materialize degrades to the bare
 * tool.
 */
export function providerTemplateKey(provider: string): string {
  return PROVIDER_TEMPLATE_KEY[provider] ?? `nango-${provider}`;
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
  const connectedProviders = Array.from(
    new Set(connections.map((c) => c.provider))
  );

  const toolIds: string[] = [];
  const applied: string[] = [];
  const unlocked: MaterializeResult["unlocked"] = [];
  const pendingInstall: MaterializeResult["pendingInstall"] = [];

  for (const provider of connectedProviders) {
    const credentialRef = `nango://${provider}`;
    const displayName = displayNameByProvider.get(provider) ?? provider;

    const existing = await db
      .select({ id: tools.id, capabilities: tools.capabilities })
      .from(tools)
      .where(
        and(eq(tools.credentialRef, credentialRef), isNull(tools.workspaceId))
      )
      .limit(1);

    let toolId: string | null = null;
    // Whether the resolved tool already carries a verb catalog — gates the
    // connect↔apply family-template application so re-syncs don't re-run it.
    let hasVerbs = false;

    if (existing[0]) {
      toolId = existing[0].id;
      hasVerbs = Array.isArray(existing[0].capabilities)
        ? existing[0].capabilities.length > 0
        : false;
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
      } else {
        // Lost the race — the row exists now; pick it up so the caller still
        // gets its id (and the next sync/refetch surfaces it).
        const found = await db
          .select({ id: tools.id, capabilities: tools.capabilities })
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
          hasVerbs = Array.isArray(found[0].capabilities)
            ? found[0].capabilities.length > 0
            : false;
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
    const templateKey = providerTemplateKey(provider);
    try {
      // Null (not throw) when this provider has no family template in the CP
      // catalog — the common, expected case for a provider added by convention
      // that the CP hasn't declared verbs for yet. Degrade quietly to the bare
      // tool; only real apply failures below are warn-worthy.
      const def = await fetchCPCapabilityTemplate(templateKey);
      if (!def) {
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
      const result = await createCapabilityFromDefinition(def, {}, applyCtx);
      if (result.proposals.length > 0) {
        // Governed: the caller could not install it directly. Nothing is
        // applied yet — report it, never as `applied`.
        pendingInstall.push({ provider, proposalIds: result.proposals });
        continue;
      }
      applied.push(provider);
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

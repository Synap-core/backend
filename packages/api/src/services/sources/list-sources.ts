/**
 * `connectors.sources`: ONE list of the connections a caller may see, over the
 * five stores that each mean "an outside service sends data in":
 *
 *   connection            broker connections and the keys of capabilities
 *                         that sync (`secrets` + the sync door)          pull
 *   webhook_subscription  inbound sources (`webhook_subscriptions`)        push
 *   tool_webhook          token-URL tools (`tools.metadata.<p>.webhook`)   push
 *   source_config         feed pollers (`source_configs`)                  feed
 *   code_host             the person's verified GitHub installations,      push
 *                         held by the Control Plane (`code-host.ts`)
 *                         (its space: `code_host_landings`, 0574)
 *
 * The words are the glossary's: a PROVIDER is who sends (a
 * `SERVICE_MARKS` id taken from the STORED row, never a request header), an
 * INTAKE is one kind of record the connection brings (`INTAKE_TYPES` key; the
 * old `email.thread` resolves to `mail`), its MODE is how it arrives.
 *
 * Rules held here:
 *   - Each store is read on its own; one that throws is named in `unavailable`
 *     and never reads as an empty list (an empty result and a failed read are
 *     different facts).
 *   - Visibility is never wider than the doors that exist today: `mine` is
 *     the caller's own rows through the access layer; `everyone` is pod admin
 *     only (refused otherwise) and widens only to what those admin doors
 *     already list.
 *   - `code_host` is the CALLER'S OWN only, `everyone` included, and only for
 *     a signed-in person: the code-host doors (`preferences.codeHost*`) are
 *     person-only and no door reads another member's connections.
 *   - Projected columns only (no whole `metadata` / `config` JSONB, never a
 *     secret, a token or a vault reference), one query per store, no N+1.
 *   - A tool webhook's address carries its token, so it is never a `binding`.
 *
 * `services` groups the same rows: one entry per service (or per unattached
 * address), each way in (account, key, webhook, feed) a connection of it.
 *
 * Additive: `connectors.syncStatus`, `allConnections`, `adminListInboundSources`
 * and `sourceConfigs.list` are untouched.
 */

import { z } from "zod";
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  isNotNull,
  not,
  or,
  cpRelayCredentialRows,
  drizzleSql,
  liveLinkWhere,
  ownedByPersonSql,
  userVisibleWhere,
} from "@synap/database";
import {
  capabilities,
  links,
  secrets,
  sourceConfigs,
  sourceSubscriptions,
  tools,
  users,
  webhookSubscriptions,
} from "@synap/database/schema";
import { resolveIntakeType } from "@synap-core/types/capability-intents";
import { remedyWaits } from "@synap-core/types/failures";
import {
  normalizeServiceId,
  resolveServiceFamily,
  resolveServiceIdFor,
  resolveServiceIdForHookName,
  stripConnectionBroker,
  resolveServiceName,
  sourceDisplayName,
} from "@synap-core/types/service-marks";
import { AccessContext, scopedDb } from "../../access/index.js";
import { isPodAdmin } from "../../utils/workspace-role.js";
import {
  isCodeHostNotConfigured,
  readCodeHostConnections,
} from "../github/code-host.js";
import { readCodeHostLandings } from "../github/code-host-landing.js";
import { getConnectionSyncStatus } from "../event-sync/connection-sync.js";
import { providerKeyOfMirroredName } from "../capabilities/mirrored-connection-name.js";
import { INBOUND_WEBHOOK_PROVIDERS } from "../webhooks/inbound-webhook-providers.js";
import { inboundWebhookAddress } from "../webhooks/inbound-source.js";
import { webhookActsFor } from "../webhooks/webhook-acts-for.js";

export const SOURCE_STORES = [
  "connection",
  "webhook_subscription",
  "tool_webhook",
  "source_config",
  "code_host",
] as const;
export type SourceStore = (typeof SOURCE_STORES)[number];

export const SOURCE_STATES = [
  "live",
  "needs_you",
  "paused",
  "failing",
  "needs_moving",
] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

export const SOURCE_MODES = ["pull", "push", "feed"] as const;

/**
 * An intake with no declared type: a generic webhook delivery (its mapper is
 * the user's automation) or a feed poller (its items land as bookmarks). Not a
 * member of `INTAKE_TYPES`, said so rather than guessed.
 */
export const RAW_INTAKE = "raw";

/** The provider of a row whose stored data names no known service. */
export const GENERIC_PROVIDER = "generic";

export const SourceIntakeSchema = z.object({
  type: z.string(),
  mode: z.enum(SOURCE_MODES),
  state: z.enum(SOURCE_STATES),
  lastArrivalAt: z.string().nullable(),
});

export const SourceRowSchema = z.object({
  id: z.string(),
  /** A connection row only: every registry id merged into it (`id` is one). */
  connectionIds: z.array(z.string()).optional(),
  store: z.enum(SOURCE_STORES),
  provider: z.string(),
  name: z.string(),
  binding: z.string().nullable(),
  workspaceId: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  intakes: z.array(SourceIntakeSchema),
  state: z.enum(SOURCE_STATES),
  /** Its page under /sources; null = it has none (a token-URL tool lives on its tool's page). */
  href: z.string().nullable(),
  /** A connection that is only a key: it has no sync rows of its own. */
  keyOnly: z.literal(true).optional(),
});

/** How a person reaches a service: each is a CONNECTION inside its source. */
export const CONNECTION_KINDS = ["account", "key", "webhook", "feed"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

export const ServiceConnectionSchema = z.object({
  /** The row id (its page's id): a merged connection's first id. */
  id: z.string(),
  store: z.enum(SOURCE_STORES),
  /** Its own exact mark id (`google-calendar`), for its icon and chips; `generic` when it names none. */
  provider: z.string(),
  /** account = sign in, key = a credential, webhook = an address that receives, feed = a feed followed. */
  kind: z.enum(CONNECTION_KINDS),
  /** What this way in is: its package for a key, the service for an account, the hook's own name. */
  name: z.string(),
  /**
   * The account it signs in as, only when the row holds a real label (an
   * email or a login), shown to its owner and to a signed-in pod admin;
   * never a broker's connection id.
   */
  account: z.string().nullable(),
  /**
   * The account the caller asked about (`landedConnectionId`) and owns, so the
   * success step names the account a sign-in just added. The broker's id stays
   * on the pod: this answer says which row, never the id.
   */
  landed: z.boolean().optional(),
  binding: z.string().nullable(),
  workspaceId: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  /** The owner's display name (their name, else email); null = no such user. */
  ownerName: z.string().nullable(),
  ownedByCaller: z.boolean(),
  intakes: z.array(SourceIntakeSchema),
  /** Its health. */
  state: z.enum(SOURCE_STATES),
  href: z.string().nullable(),
});

export const ServiceEntrySchema = z.object({
  /** The service's family id (`google`), `capability:<id>` for a service the marks do not know, or `address:<id>`. */
  key: z.string(),
  /** service = a service you reach; address = one address you follow, naming no service. */
  kind: z.enum(["service", "address"]),
  /** The family's `SERVICE_MARKS` id (`google` for Gmail, Calendar, Drive), or `generic`: the entry's mark. */
  provider: z.string(),
  name: z.string(),
  /** The worst state of its connections. */
  state: z.enum(SOURCE_STATES),
  connections: z.array(ServiceConnectionSchema).min(1),
});

export const SourcesInputSchema = z.object({
  whose: z.enum(["mine", "everyone"]).default("mine"),
  workspaceId: z.string().uuid().optional(),
  /** A broker connection the caller's sign-in wait saw land: marks that row. */
  landedConnectionId: z.string().max(200).optional(),
});

export const SourcesResultSchema = z.object({
  sources: z.array(SourceRowSchema),
  /**
   * The same rows grouped: one entry per service (or per unattached address),
   * each way in a connection of it. Built from the rows above, so it shows
   * exactly what they show.
   */
  services: z.array(ServiceEntrySchema),
  /** Stores whose read failed: their rows are MISSING, not absent. */
  unavailable: z.array(z.enum(SOURCE_STORES)),
});

export type SourceIntake = z.infer<typeof SourceIntakeSchema>;
export type SourceRow = z.infer<typeof SourceRowSchema>;
export type ServiceConnection = z.infer<typeof ServiceConnectionSchema>;
export type ServiceEntry = z.infer<typeof ServiceEntrySchema>;
export type SourcesResult = z.infer<typeof SourcesResultSchema>;

export interface SourcesScope {
  userId: string;
  access: AccessContext;
  whose: "mine" | "everyone";
  workspaceId?: string;
  /** Marks the caller's own account behind this broker connection (`landed`). */
  landedConnectionId?: string;
  /** `isSignedInPerson` at the door: never a key, an agent's included. */
  signedInPerson: boolean;
}

/** A reader's row. `keyToolIds` never leaves `listSources`. */
type ReadRow = SourceRow & {
  /** A key-only row: the member tools of its capability. */
  keyToolIds?: string[];
  /**
   * A connection row: its stored account hint and its package. Neither stays
   * on a row.
   */
  accountHint?: string | null;
  /** The account's own name, read from the service (`secrets.account_label`). */
  accountLabel?: string | null;
  capabilityId?: string | null;
  /** The package's own name (broker prefix removed): what a key is called. */
  packageName?: string | null;
  /** A hand-made hook: the service its NAME says (`services[]` only; `provider` is unchanged). */
  groupProvider?: string | null;
};

export type SourceReader = (scope: SourcesScope) => Promise<ReadRow[]>;
export type SourceReaders = Record<SourceStore, SourceReader>;

const iso = (d: Date | string | null | undefined): string | null =>
  d ? new Date(d).toISOString() : null;

const hrefOf = (id: string) => `/sources/${encodeURIComponent(id)}`;

/** `https://user:pw@host/p?token=x#f` → `https://host/p`: never a credential. */
function safeBinding(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return null;
  }
}

/** Worst state of a set, in the order a person must act on them. */
const STATE_RANK: Record<SourceState, number> = {
  failing: 4,
  needs_you: 3,
  needs_moving: 2,
  paused: 1,
  live: 0,
};
function worstState(states: readonly SourceState[]): SourceState {
  return states.reduce<SourceState>(
    (w, s) => (STATE_RANK[s] > STATE_RANK[w] ? s : w),
    "live"
  );
}

// ── connection (broker) ────────────────────────────────────────────────────

type SyncRun = Awaited<ReturnType<typeof getConnectionSyncStatus>>[number];

function runState(run: SyncRun): SourceState {
  // The person's pause outranks what the last run said: nothing runs now.
  if (run.paused) return "paused";
  // A failure that clears by itself (a rate limit, a temporary problem) is a
  // wait, not a failing source: the same rule as the source's page.
  if (
    (run.error || run.phase === "failed") &&
    !remedyWaits(run.failure?.remedy ?? "our_bug")
  )
    return "failing";
  if (run.phase === "not_connected" || run.phase === "review_ready")
    return "needs_you";
  if (!run.enabled) return "paused";
  return "live";
}

type KeyTool = {
  name: string;
  kinds: Array<{ kind: string; mode: "pull" | "push" }>;
};

type KeyCapability = { toolIds: string[]; syncing: KeyTool[] };

/**
 * For each capability, its member tools, and those that declare sync kinds
 * (`tools.metadata.sync.kinds`, written from the capability's definition):
 * they bring data in. A capability with none is absent: its key is not a
 * source. A kind arrives the way it declares (`arrival`); one that does not
 * say is `push`, since nothing is read with a key.
 */
async function syncToolsByCapability(
  capabilityIds: string[]
): Promise<Map<string, KeyCapability>> {
  const out = new Map<string, KeyCapability>();
  if (capabilityIds.length === 0) return out;
  const members = await db
    .select({
      capabilityId: links.toId,
      toolId: tools.id,
      name: tools.name,
      kinds: drizzleSql<Record<
        string,
        { arrival?: unknown } | null
      > | null>`${tools.metadata} #> '{sync,kinds}'`,
    })
    .from(links)
    .innerJoin(tools, eq(drizzleSql`${tools.id}::text`, links.fromId))
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.linkType, "member_of"),
        eq(links.toType, "capability"),
        inArray(links.toId, capabilityIds),
        liveLinkWhere()
      )
    );
  for (const m of members) {
    const kinds = Object.entries(m.kinds ?? {}).map(([kind, decl]) => ({
      kind,
      mode: decl?.arrival === "pull" ? ("pull" as const) : ("push" as const),
    }));
    const entry = out.get(m.capabilityId) ?? { toolIds: [], syncing: [] };
    entry.toolIds.push(m.toolId);
    if (kinds.length > 0) entry.syncing.push({ name: m.name, kinds });
    out.set(m.capabilityId, entry);
  }
  return out;
}

export const readConnections: SourceReader = async (scope) => {
  const mine = scope.whose === "mine";
  const sdb = scopedDb(scope.access);
  // A broker connection carries an account hint. A key added by install or by
  // hand carries none (a hint would make it read as a broker account, see
  // `credentialKind`); it is listed only when its capability syncs.
  // `connectors.allConnections` keeps the hint-only filter.
  const rows = await db
    .select({
      id: secrets.id,
      userId: secrets.userId,
      name: secrets.name,
      capabilityId: secrets.capabilityId,
      accountHint: secrets.accountHint,
      accountLabel: secrets.accountLabel,
      workspaceId: secrets.workspaceId,
      connectionState: secrets.connectionState,
    })
    .from(secrets)
    .where(
      and(
        isNotNull(secrets.capabilityId),
        or(
          isNotNull(secrets.accountHint),
          isNull(secrets.providerIntegrationId)
        ),
        isNull(secrets.deletedAt),
        mine ? sdb.predicate(secrets) : undefined,
        scope.workspaceId
          ? eq(secrets.workspaceId, scope.workspaceId)
          : undefined
      )
    )
    // A grouped row takes its first secret's id: the order must not move.
    .orderBy(secrets.createdAt, secrets.id);
  const syncTools = await syncToolsByCapability([
    ...new Set(rows.flatMap((r) => (r.accountHint ? [] : [r.capabilityId!]))),
  ]);
  const registry = rows.filter(
    (r) =>
      r.accountHint !== null || !!syncTools.get(r.capabilityId!)?.syncing.length
  );
  if (registry.length === 0) return [];

  const capabilityIds = [
    ...new Set(
      registry.map((r) => r.capabilityId).filter((c): c is string => !!c)
    ),
  ];
  const [statuses, capabilityRows] = await Promise.all([
    // The ONE sync door; `userId` keeps another member's rows out.
    getConnectionSyncStatus(mine ? { userId: scope.userId } : {}),
    db
      .select({ id: capabilities.id, name: capabilities.name })
      .from(capabilities)
      .where(inArray(capabilities.id, capabilityIds)),
  ]);
  const capabilityName = new Map(capabilityRows.map((c) => [c.id, c.name]));

  // One broker connection registered under several capabilities of the SAME
  // service is ONE row; two services on one account hint are two.
  const groups = new Map<string, typeof registry>();
  for (const r of registry) {
    const cap = r.capabilityId ? capabilityName.get(r.capabilityId) : null;
    const service =
      resolveServiceIdFor({ provider: cap ?? null }) ?? r.capabilityId;
    // A hint-less key names no account: one owner's keys for one capability
    // (client id + secret) are one source. The row carries the first one's id
    // only; this row shape has no `connectionIds` to list the others.
    const key =
      r.accountHint === null
        ? `key|${r.userId}|${r.capabilityId}`
        : `${r.userId}|${r.accountHint}|${service}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  return [...groups.values()].map((rows): ReadRow => {
    const head = rows[0]!;
    const ids = new Set(rows.map((r) => r.id));
    const runs = statuses.filter(
      (s) => s.connectionId !== undefined && ids.has(s.connectionId)
    );
    // One intake per type: an alias and its type are one (email.thread = mail).
    const byType = new Map<string, SourceIntake>();
    for (const run of runs) {
      const type = resolveIntakeType(run.kind) ?? run.kind;
      const next: SourceIntake = {
        type,
        mode: "pull",
        state: runState(run),
        lastArrivalAt: run.lastRunAt ?? null,
      };
      const prev = byType.get(type);
      if (!prev || (next.lastArrivalAt ?? "") > (prev.lastArrivalAt ?? "")) {
        byType.set(type, next);
      }
    }
    // A key has no sync run (`runnableConnection` needs an account hint): its
    // intakes are what its capability declares. `live` with no last arrival
    // is what is known.
    const keyCapability =
      head.accountHint === null ? syncTools.get(head.capabilityId!)! : null;
    const keyTools = keyCapability?.syncing ?? [];
    for (const { kind, mode } of keyTools.flatMap((t) => t.kinds)) {
      const type = resolveIntakeType(kind) ?? kind;
      if (byType.has(type)) continue;
      byType.set(type, {
        type,
        mode,
        state: "live",
        lastArrivalAt: null,
      });
    }
    const intakes = [...byType.values()];
    const capName = head.capabilityId
      ? (capabilityName.get(head.capabilityId) ?? null)
      : null;
    const toolName = runs[0]?.provider ?? keyTools[0]?.name ?? null;
    // A leftover connection (its capability names no service any more) keeps
    // the broker integration it came from only in its mirrored name: it joins
    // that service, never stands alone under a broker id.
    const provider =
      resolveServiceIdFor({ provider: toolName ?? capName }) ??
      (head.accountHint !== null
        ? resolveServiceIdFor({
            provider: providerKeyOfMirroredName(head.name),
          })
        : null) ??
      GENERIC_PROVIDER;
    const state = worstState([
      ...(rows.some((r) => r.connectionState === "needs_reauth")
        ? (["needs_you"] as const)
        : []),
      ...intakes.map((i) => i.state),
    ]);
    return {
      id: head.id,
      connectionIds: [...ids],
      store: "connection",
      provider,
      name: sourceDisplayName({
        provider: toolName,
        capabilityName: capName,
        fallback: head.name,
      }),
      // The account email is not stored on the pod.
      binding: null,
      workspaceId: head.workspaceId ?? null,
      ownerUserId: head.userId,
      intakes,
      state,
      href: hrefOf(head.id),
      ...(keyCapability
        ? { keyOnly: true as const, keyToolIds: keyCapability.toolIds }
        : {}),
      accountHint: head.accountHint,
      // The first row of a group that carries a name.
      accountLabel: rows.find((r) => r.accountLabel)?.accountLabel ?? null,
      capabilityId: head.capabilityId ?? null,
      packageName: stripConnectionBroker(capName),
    };
  });
};

// ── webhook_subscription (generic inbound source) ──────────────────────────

export const readWebhookSubscriptions: SourceReader = async (scope) => {
  const mine = scope.whose === "mine";
  const rows = await db
    .select({
      id: webhookSubscriptions.id,
      userId: webhookSubscriptions.userId,
      workspaceId: webhookSubscriptions.workspaceId,
      name: webhookSubscriptions.name,
      active: webhookSubscriptions.active,
      lastTriggeredAt: webhookSubscriptions.lastTriggeredAt,
    })
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.direction, "inbound"),
        mine
          ? and(
              eq(webhookSubscriptions.userId, scope.userId),
              // Never a space the caller can no longer see.
              userVisibleWhere(webhookSubscriptions.workspaceId, scope.userId)
            )
          : undefined,
        scope.workspaceId
          ? eq(webhookSubscriptions.workspaceId, scope.workspaceId)
          : undefined
      )
    );
  return rows.map((r): ReadRow => {
    const state: SourceState = r.active ? "live" : "paused";
    return {
      id: r.id,
      store: "webhook_subscription",
      // No provider or host is stored on the row: a hand-made hook joins a
      // service only when its own name says which ("GitHub changes" is
      // github): the rule is the name, never a guess.
      provider: resolveServiceIdFor({ provider: r.name }) ?? GENERIC_PROVIDER,
      // `services[]` joins a hook to a service only on a stricter rule (the
      // name is the service's name plus filler), never on its first word.
      groupProvider: resolveServiceIdForHookName(r.name) ?? GENERIC_PROVIDER,
      name: r.name,
      // The path carries the row id only; the secret is never read here.
      binding: inboundWebhookAddress(r.id).path,
      workspaceId: r.workspaceId ?? null,
      ownerUserId: r.userId,
      intakes: [
        {
          type: RAW_INTAKE,
          mode: "push",
          state,
          lastArrivalAt: iso(r.lastTriggeredAt),
        },
      ],
      state,
      href: hrefOf(r.id),
    };
  });
};

// ── tool_webhook (token URL) ───────────────────────────────────────────────

/** Static registry strings only; refuse anything that is not a plain key. */
const plainKey = (s: string): string => {
  if (!/^[a-z0-9_]+$/.test(s)) throw new Error(`not a plain key: ${s}`);
  return s;
};

const RECORD_PROVIDERS = Object.values(INBOUND_WEBHOOK_PROVIDERS).filter(
  (p) => p.lands === "records"
);

export const readToolWebhooks: SourceReader = async (scope) => {
  if (RECORD_PROVIDERS.length === 0) return [];
  const mine = scope.whose === "mine";
  const sdb = scopedDb(scope.access);
  // `metadata.<key>.webhook` of the row's own provider: ONE CASE, no row read.
  const webhook = drizzleSql`CASE ${tools.name} ${drizzleSql.join(
    RECORD_PROVIDERS.map(
      (p) =>
        drizzleSql`WHEN ${drizzleSql.raw(`'${plainKey(p.toolName)}'`)} THEN ${tools.metadata} -> ${drizzleSql.raw(`'${plainKey(p.metadataKey)}'`)} -> 'webhook'`
    ),
    drizzleSql` `
  )} END`;
  // Whose it is and where: the person who connected the tool, in its space
  // (`webhook-acts-for.ts`); only a pod-wide tool's webhook names a space.
  const space = drizzleSql`coalesce(${tools.workspaceId}::text, ${webhook} ->> 'workspaceId')`;
  const named = drizzleSql<{
    ownerUserId: unknown;
    workspaceId: unknown;
  }>`jsonb_build_object('ownerUserId', ${webhook} -> 'ownerUserId', 'workspaceId', ${webhook} -> 'workspaceId')`;
  const kinds = drizzleSql<
    string[]
  >`CASE WHEN jsonb_typeof(${tools.metadata} #> '{sync,kinds}') = 'object' THEN (SELECT coalesce(jsonb_agg(k), '[]'::jsonb) FROM jsonb_object_keys(${tools.metadata} #> '{sync,kinds}') AS k) ELSE '[]'::jsonb END`;

  const rows = await db
    .select({
      id: tools.id,
      name: tools.name,
      status: tools.status,
      createdBy: tools.createdBy,
      workspaceId: tools.workspaceId,
      named,
      kinds,
    })
    .from(tools)
    .where(
      and(
        inArray(
          tools.name,
          RECORD_PROVIDERS.map((p) => p.toolName)
        ),
        // A tool that holds no webhook yet is not a source yet.
        drizzleSql`jsonb_typeof(${webhook}) = 'object'`,
        mine
          ? and(
              sdb.predicate(tools),
              ownedByPersonSql(tools.createdBy, scope.userId)
            )
          : undefined,
        scope.workspaceId
          ? drizzleSql`${space} = ${scope.workspaceId}`
          : undefined
      )
    );
  const actsFor = await Promise.all(
    rows.map((r) => webhookActsFor(r, r.named))
  );
  return rows.map((r, i): SourceRow => {
    const { userId, workspaceId, held } = actsFor[i]!;
    const state: SourceState =
      r.status === "error"
        ? "failing"
        : r.status === "inactive"
          ? "paused"
          : held
            ? "needs_you"
            : "live";
    const types = new Set(
      (Array.isArray(r.kinds) ? r.kinds : []).map(
        (k) => resolveIntakeType(k) ?? k
      )
    );
    return {
      id: r.id,
      store: "tool_webhook",
      provider: resolveServiceIdFor({ provider: r.name }) ?? GENERIC_PROVIDER,
      name: sourceDisplayName({ provider: r.name }),
      // The address IS the token: never shown as a binding.
      binding: null,
      workspaceId,
      ownerUserId: mine ? scope.userId : userId,
      intakes: [...types].map((type) => ({
        type,
        mode: "push" as const,
        state,
        // The pod keeps no arrival time for a token URL yet.
        lastArrivalAt: null,
      })),
      state,
      href: null,
    };
  });
};

// ── source_config (feed poller) ────────────────────────────────────────────

export const readSourceConfigs: SourceReader = async (scope) => {
  // Feed pollers are pod admin's: `sourceConfigs.list` is `podAdminProcedure`.
  // A member's own list simply holds none (not a failure); a failed probe
  // propagates and the store is reported unavailable.
  if (!(await isPodAdmin(scope.userId))) return [];
  const mine = scope.whose === "mine";
  const sdb = scopedDb(scope.access);
  const rows = await db
    .select({
      id: sourceConfigs.id,
      userId: sourceConfigs.userId,
      workspaceId: sourceConfigs.workspaceId,
      providerType: sourceConfigs.providerType,
      name: sourceConfigs.name,
      enabled: sourceConfigs.enabled,
      lastTestStatus: sourceConfigs.lastTestStatus,
      url: drizzleSql<string | null>`${sourceConfigs.config} ->> 'url'`,
    })
    .from(sourceConfigs)
    .where(
      and(
        not(cpRelayCredentialRows()),
        mine
          ? and(
              sdb.predicate(sourceConfigs),
              eq(sourceConfigs.userId, scope.userId)
            )
          : undefined,
        scope.workspaceId
          ? eq(sourceConfigs.workspaceId, scope.workspaceId)
          : undefined
      )
    );
  if (rows.length === 0) return [];
  const fetched = await db
    .select({
      id: sourceSubscriptions.sourceConfigId,
      at: drizzleSql<Date | null>`max(${sourceSubscriptions.lastFetchedAt})`,
      stopped: drizzleSql<boolean>`bool_or(${sourceSubscriptions.status} = 'error')`,
    })
    .from(sourceSubscriptions)
    .where(
      inArray(
        sourceSubscriptions.sourceConfigId,
        rows.map((r) => r.id)
      )
    )
    .groupBy(sourceSubscriptions.sourceConfigId);
  const lastFetched = new Map(fetched.map((f) => [f.id, f.at]));
  // A failed fetch that will not mend itself (`feed-source-executor.ts`).
  const stopped = new Set(fetched.filter((f) => f.stopped).map((f) => f.id));
  return rows.map((r): SourceRow => {
    // A healthy feed poller is not yet a catalog provider: it needs moving
    // (Sources draft D4, re-home it), unless something louder is true.
    const state: SourceState = !r.enabled
      ? "paused"
      : r.lastTestStatus === "error" || stopped.has(r.id)
        ? "failing"
        : "needs_moving";
    return {
      id: r.id,
      store: "source_config",
      provider: normalizeServiceId(r.providerType) ?? GENERIC_PROVIDER,
      name: r.name,
      binding: safeBinding(r.url),
      workspaceId: r.workspaceId ?? null,
      ownerUserId: r.userId,
      intakes: [
        {
          type: RAW_INTAKE,
          mode: "feed",
          state,
          lastArrivalAt: iso(lastFetched.get(r.id)),
        },
      ],
      state,
      href: hrefOf(r.id),
    };
  });
};

// ── code_host (the person's GitHub installations) ──────────────────────────

/** A list page must not wait the CP's full 15 s; a slow CP is `unavailable`. */
const CODE_HOST_LIST_TIMEOUT_MS = 4_000;

export const readCodeHost: SourceReader = async (scope) => {
  // Not theirs to read (a key): none, which is not a failure.
  if (!scope.signedInPerson) return [];
  let read: Awaited<ReturnType<typeof readCodeHostConnections>>;
  try {
    read = await readCodeHostConnections({
      podUserId: scope.userId,
      repositories: false,
      timeoutMs: CODE_HOST_LIST_TIMEOUT_MS,
    });
  } catch (err) {
    if (isCodeHostNotConfigured(err)) return [];
    throw err;
  }
  if (read.connections.length === 0) return [];
  // The space each installation lands in is the pod's own record (0574),
  // read only once there is an installation to place; a failed read fails
  // the store, never "no space".
  const landings = await readCodeHostLandings(scope.access);
  return (
    read.connections
      .map((c): ReadRow => {
        // The CP's read says nothing about a suspended installation, so a
        // verified one reads `live`; `needs_you` waits for the CP to expose it
        // (GitHub's `suspended_at` per installation on its connections read).
        const state: SourceState = "live";
        const id = `code_host:${c.installationId}`;
        return {
          id,
          store: "code_host",
          provider: "github",
          name: `${resolveServiceName("github")} · ${c.account.login}`,
          binding: c.account.login,
          accountHint: c.account.login,
          // null = no space chosen yet: the page asks "Choose a space".
          workspaceId: landings.get(c.installationId) ?? null,
          ownerUserId: scope.userId,
          intakes: [
            { type: "code-activity", mode: "push", state, lastArrivalAt: null },
          ],
          state,
          // The GitHub account page (pod admin's `/sources/<id>`, slice BE5).
          href: hrefOf(id),
        };
      })
      // Asked for one space: only the accounts that land there.
      .filter((r) => !scope.workspaceId || r.workspaceId === scope.workspaceId)
  );
};

export const DEFAULT_SOURCE_READERS: SourceReaders = {
  connection: readConnections,
  webhook_subscription: readWebhookSubscriptions,
  tool_webhook: readToolWebhooks,
  source_config: readSourceConfigs,
  code_host: readCodeHost,
};

/** `whose: "everyone"` asked by someone who is not a pod admin. */
export class SourcesForbiddenError extends Error {
  constructor() {
    super("Pod admin access required");
    this.name = "SourcesForbiddenError";
  }
}

/**
 * The one list. Each store is read independently; a store that throws is named
 * in `unavailable` (its rows are missing, not zero) and the others still answer.
 */
export async function listSources(
  scope: SourcesScope,
  readers: SourceReaders = DEFAULT_SOURCE_READERS
): Promise<SourcesResult> {
  // The service holds the rule itself: no door can widen it by forgetting.
  if (scope.whose === "everyone" && !(await isPodAdmin(scope.userId))) {
    throw new SourcesForbiddenError();
  }
  const settled = await Promise.allSettled(
    SOURCE_STORES.map((store) => readers[store](scope))
  );
  const read: ReadRow[] = [];
  const unavailable: SourceStore[] = [];
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") read.push(...result.value);
    else unavailable.push(SOURCE_STORES[i]!);
  });
  // A capability's key and its tool's webhook address, of one owner, are one
  // source: the key row (it has a page and the key's health), in the worse of
  // the two states. Decided on the rows actually read, so a failed webhook
  // read changes nothing.
  const webhooks = new Map(
    read
      .filter((r) => r.store === "tool_webhook")
      .map((r) => [`${r.id}|${r.ownerUserId}`, r])
  );
  const merged = new Set<string>();
  const kept = read
    .map((row): ReadRow => {
      const twins = (row.keyToolIds ?? []).flatMap(
        (t) => webhooks.get(`${t}|${row.ownerUserId}`) ?? []
      );
      for (const twin of twins) merged.add(twin.id);
      return twins.length === 0
        ? row
        : {
            ...row,
            state: worstState([row.state, ...twins.map((t) => t.state)]),
          };
    })
    .filter((r) => r.store !== "tool_webhook" || !merged.has(r.id));
  const ownerNames = await readOwnerNames(kept);
  return {
    sources: kept.map(
      ({
        keyToolIds,
        accountHint,
        accountLabel,
        capabilityId,
        packageName,
        groupProvider,
        ...row
      }) => row
    ),
    services: groupByService(kept, scope, ownerNames),
    unavailable,
  };
}

async function readOwnerNames(
  rows: readonly ReadRow[]
): Promise<Map<string, string>> {
  const ids = [
    ...new Set(rows.flatMap((r) => (r.ownerUserId ? [r.ownerUserId] : []))),
  ];
  if (ids.length === 0) return new Map();
  const people = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(inArray(users.id, ids));
  return new Map(
    people.flatMap((p) => {
      const name = p.name?.trim() || p.email;
      return name ? [[p.id, name] as const] : [];
    })
  );
}

/** The longest address a hint is read as (RFC 5321 path limit). */
const EMAIL_HINT_MAX = 320;

/**
 * An email-shaped hint (a label a person recognises), not a broker's id: one
 * "@", no whitespace, a name before it and a dot inside the domain with text
 * on both sides. Read in one pass over a bounded length.
 */
export function isEmailShaped(hint: string): boolean {
  if (hint.length > EMAIL_HINT_MAX || /\s/.test(hint)) return false;
  const at = hint.indexOf("@");
  if (at < 1 || hint.indexOf("@", at + 1) !== -1) return false;
  const dot = hint.indexOf(".", at + 2);
  return dot !== -1 && dot < hint.length - 1;
}

/**
 * Whether this row is the account the caller asked about and owns (its stored
 * hint is that broker connection). Never true for another member's row, even
 * to a pod admin reading `everyone`.
 */
function landedMarkOf(
  row: ReadRow,
  kind: ConnectionKind,
  scope: SourcesScope
): { landed?: true } {
  if (!scope.landedConnectionId) return {};
  if (kind !== "account" || row.store !== "connection") return {};
  if (row.ownerUserId !== scope.userId) return {};
  return row.accountHint?.trim() === scope.landedConnectionId
    ? { landed: true }
    : {};
}

/**
 * The account a connection signs in as, for a person to read. A code host's
 * login is one. A mirrored broker account shows the name read from the service
 * (`account_label`); its hint is the broker's connection id, shown only if it
 * is an email. Another member's label shows only to a
 * signed-in pod admin reading `everyone` (never to a key).
 */
function accountLabelOf(row: ReadRow, scope: SourcesScope): string | null {
  const adminRead = scope.whose === "everyone" && scope.signedInPerson;
  if (row.ownerUserId !== scope.userId && !adminRead) return null;
  if (row.store === "connection") {
    const label = row.accountLabel?.trim();
    if (label) return label;
  }
  const hint = row.accountHint?.trim();
  if (!hint) return null;
  if (row.store === "code_host") return hint;
  return row.store === "connection" && isEmailShaped(hint) ? hint : null;
}

const connectionKindOf = (row: ReadRow): ConnectionKind =>
  row.store === "webhook_subscription" || row.store === "tool_webhook"
    ? "webhook"
    : row.store === "source_config"
      ? "feed"
      : row.store === "code_host" || !row.keyOnly
        ? "account"
        : "key";

/**
 * One entry per service, each way in a connection of it (Sources R2a). A row
 * joins the service its stored data resolved (`provider`); a row that names
 * none stays its own entry ("an address you follow"), except a connection
 * whose package is not a known service: its package is its entry. Built only
 * from the rows the caller may see, so grouping widens nothing. First-seen
 * order, so the list does not move.
 */
function groupByService(
  rows: readonly ReadRow[],
  scope: SourcesScope,
  ownerNames: ReadonlyMap<string, string>
): ServiceEntry[] {
  const entries = new Map<string, ServiceEntry>();
  for (const row of rows) {
    // One row per service FAMILY (the marks declare it once): Gmail, Calendar
    // and a Google account are one Google; each connection keeps its own mark.
    const provider =
      row.store === "webhook_subscription"
        ? (row.groupProvider ?? GENERIC_PROVIDER)
        : row.provider;
    const family = resolveServiceFamily(provider);
    const known = family !== null;
    const kind = connectionKindOf(row);
    const key = known
      ? family
      : row.store === "connection" && row.capabilityId
        ? `capability:${row.capabilityId}`
        : `address:${row.id}`;
    const connection: ServiceConnection = {
      id: row.id,
      store: row.store,
      provider,
      kind,
      // A key is its package, never its vault id; an account is the service's
      // own name; a hook or a feed keeps the name it was given.
      name: kind === "key" ? (row.packageName ?? row.name) : row.name,
      account: accountLabelOf(row, scope),
      ...landedMarkOf(row, kind, scope),
      binding: row.binding,
      workspaceId: row.workspaceId,
      ownerUserId: row.ownerUserId,
      ownerName: row.ownerUserId
        ? (ownerNames.get(row.ownerUserId) ?? null)
        : null,
      ownedByCaller: row.ownerUserId === scope.userId,
      intakes: row.intakes,
      state: row.state,
      href: row.href,
    };
    const entry = entries.get(key);
    if (entry) {
      entry.connections.push(connection);
      entry.state = worstState([entry.state, row.state]);
    } else {
      entries.set(key, {
        key,
        kind: key.startsWith("address:") ? "address" : "service",
        provider: known ? family : GENERIC_PROVIDER,
        name: known ? resolveServiceName(family) : row.name,
        state: row.state,
        connections: [connection],
      });
    }
  }
  return [...entries.values()];
}

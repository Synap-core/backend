/**
 * Pod Settings — singleton row holding pod-wide defaults.
 *
 * One row per pod (PRIMARY KEY = id, fixed to a sentinel UUID at the row level
 * via the `singletonId` constant below). Workspaces inherit from this row when
 * their own `workspace.settings.*` slot is unset.
 *
 * Currently stores:
 *   - intelligenceDefaults: the embedding and vision model ids. null falls
 *     through to the IS's own choice. (Chat and reasoning defaults were
 *     dropped on 28 Nov 2026: what a pod runs chat on is its providers; old
 *     rows may still hold those keys and nothing reads them.)
 *   - proactiveDefaults: pod-wide defaults for proactive AI (workspaces can
 *     override via workspace.settings.proactiveAi).
 *
 * Read/write goes through `pod_settings` directly via Drizzle. Use
 * `getPodSettings()` / `setPodSettings()` helpers if added later — for now
 * routers query the row directly with `.findFirst({})` (only one row exists).
 */
import { pgTable, uuid, jsonb, timestamp } from "drizzle-orm/pg-core";
import type { AppDecidesGroup } from "@synap-core/types/app-decides";
import type { AiBillingInput } from "@synap-core/types/ai-availability";
import type { PodPurpose } from "@synap-core/types/pod-purpose";
import type { TranscriptionSetting } from "@synap-core/types/dictation";
import type { Locale } from "@synap-core/types/i18n";

/** `pod_settings.settings.teamTools`: see {@link PodSettingsBlob.teamTools}. */
export interface TeamToolsSetting {
  /** Provider (integration) keys, as `GET /connectors/providers` names them. */
  offered: string[];
  changedBy: string;
  changedAt: string;
}

export interface PodIntelligenceDefaults {
  /**
   * The embedding model the IS runs on the pod's own provider that lists it
   * (BYOK). Read by `readPodEmbeddingModel`; validated at save.
   */
  embeddingModelId: string | null;
  /** The preferred vision model (`readPodVisionModelPreference`). */
  visionModelId: string | null;
}

export interface PodProactiveDefaults {
  enabled: boolean;
  nudgeDensity: "low" | "medium" | "high";
  schedules: {
    morningBriefing: boolean;
    weeklyDigest: boolean;
    healthCheck: boolean;
  };
}

/**
 * Per (source, kind) staleness stamp written by the catalog-sync workers
 * (cp-catalog-sync / capability-template-sync). Lets `/health` answer
 * "template kind empty+stale for N syncs" without a new table — the stamps
 * live under `pod_settings.settings.catalogSyncStamps`, keyed `${source}::${kind}`.
 */
/**
 * `misconfigured` is distinct from `unreachable` on purpose: a 4xx from the
 * catalog source means the pod asked for something the source will NEVER accept
 * (e.g. a retired `category`) — a permanent, operator-fixable fault, not a
 * transient outage. `/health` surfaces it as `catalog:<key>:misconfigured` so a
 * 400 can never masquerade as "source temporarily unavailable".
 *
 * `partial` is distinct again: the fetch SUCCEEDED but could not be proven
 * complete (a page failed mid-pagination, the source reported more rows than it
 * served, or the sync's page-count safety cap was hit). The pod upserted what it
 * retrieved but deliberately SKIPPED the prune — the cache is a trusted superset,
 * not a truncated set — so no live catalog entry is deleted against a partial page.
 */
export type CatalogSyncStatus =
  "ok" | "empty" | "unreachable" | "misconfigured" | "partial";
export interface CatalogSyncStamp {
  /** ISO timestamp of the last completed sync attempt (any outcome). */
  lastSyncAt: string;
  lastStatus: CatalogSyncStatus;
  /** Entry count from the last attempt (0 when empty/unreachable). */
  lastCount: number;
  /**
   * Set when the source could not report RETIRED (tombstoned) rows — an older
   * Control Plane that 400s `includeRetired`. The live set may still be
   * complete (`ok`), but an absent slug may be a retirement the pod was never
   * told about, so template health must not call it `unlisted`.
   */
  retirementsUnreported?: true;
}

/**
 * Per-pod OIDC federation client, pushed by the control plane (CP) into this
 * pod so the pod's Kratos can federate sign-in through the CP as its OIDC
 * provider. Written via the `POST /api/hub/federation/oidc-config` hub route
 * (CP→pod push, Hub-key Bearer auth) — NO new table, lives on the singleton
 * `pod_settings.settings` blob under `federationOidcClient`.
 */
export interface FederationOidcClient {
  clientId: string;
  /**
   * Stored through the field-crypto door (registry cell
   * `pod_settings.federation_oidc_client_secret`, bound to this row's id):
   * read it with `resolveField`, never as-is. The installer's Kratos render
   * reads it via `dist/scripts/field-crypto.js federation-oidc-client`.
   */
  clientSecret: string;
  issuer: string;
  redirectUri: string;
  /** ISO timestamp of the last CP push. */
  updatedAt: string;
}

/**
 * CONVERGED MARKER for the one-shot `backfillGovernanceRules` boot seeder.
 *
 * The backfill projects the LEGACY `autoApproveFor` JSONB into `governance_rules`
 * exactly once per pod. It must never re-read that (frozen, stale) JSONB after
 * the first successful run — see the "TRUE ONE-SHOT" note in
 * `utils/backfill-governance-rules.ts` for why re-running against a MOVING
 * `DEFAULT_AUTO_APPROVE` floor silently undoes any tightening of that floor.
 *
 * Lives on the singleton `pod_settings.settings` blob (same no-new-table pattern
 * as `catalogSyncStamps`) and is written in the SAME transaction as the rows it
 * marks, so a crashed/partial run leaves no marker and the next boot retries.
 */
export interface GovernanceBackfillMarker {
  /** ISO timestamp of the first successful, COMPLETE backfill run. */
  convergedAt: string;
}

/**
 * Pod defaults for COMPUTERS (MACHINE-IDENTITY-PLAN §5, founder decision 4):
 * the key lifetime a computer and the agents it hosts get when the computer
 * itself sets none (`users.agent_metadata.keyTtlDays`). Absent ⇒ 90 days.
 */
export interface PodMachineDefaults {
  keyTtlDays?: number;
}

/**
 * A marketplace source a pod admin added. Lives on the
 * singleton `pod_settings.settings.marketplaceSources` — no new table. The
 * built-in Synap source is NOT stored here (it is compiled in, read from
 * `CONTROL_PLANE_URL`); only its on/off switch is (`marketplaceOfficialSource`).
 *
 * Written only by a signed-in person who administers the pod
 * (`marketplace.sources.*`) — never by an agent or a key. The trust vocabulary
 * is `@synap-core/types/marketplace-source` (this package sits below it, so
 * the union is spelled here).
 */
export interface MarketplaceSourceSetting {
  /** From the source's own index; qualifies its packages (`acme/crm`). */
  id: string;
  /** Base address (or the index URL itself) the person added. */
  url: string;
  name: string;
  trust: "trusted" | "showcase";
  /** The pinned ed25519 key (raw, base64); null for an unsigned showcase. */
  publicKey: string | null;
  /** sha256 of the raw key, hex — what the person confirmed. */
  keyFingerprint: string | null;
  /** Trusted only: agents may PROPOSE installs from it. Default off. */
  agentsMayPropose?: boolean;
  /** User id of the person who added it. */
  addedBy: string;
  addedAt: string;
  enabled: boolean;
}

/** The built-in Synap source's switch (it can be turned off, never removed). */
export interface MarketplaceOfficialSourceSetting {
  enabled: boolean;
  changedBy: string;
  changedAt: string;
}

/**
 * Where one added source stands after its last sync, written by the sync
 * worker under `marketplaceSourceStatus.<id>` (a separate key from the
 * admin-written list, so a sync never races a person's edit).
 */
export interface MarketplaceSourceStatus {
  state:
    | "pending"
    | "ok"
    | "unreachable"
    | "invalid"
    | "bad_signature"
    | "expired"
    | "key_changed";
  lastSyncAt: string;
  /** Last time an index verified and was applied. */
  lastOkAt: string | null;
  /** Packages in the last applied index. */
  packageCount: number;
  /** `expires` of the last applied index — nothing from it installs after. */
  validUntil: string | null;
  /** One plain sentence on the last attempt when it did not apply. */
  message: string | null;
  /** key_changed only: the key the source is signed by now. */
  pendingPublicKey?: string | null;
  pendingFingerprint?: string | null;
}

/**
 * What a pod remembers about a removed source's id: the key it was pinned to.
 * Everything that source installed stays stamped `<id>/<slug>`, so a later
 * source declaring the same id under a DIFFERENT key is added blocked on the
 * key-change review (`marketplace.sources.confirm`) — it never silently
 * inherits those spaces. Written with the remove, under the same lock; dropped
 * when the id is added again (the pinned key then carries the memory).
 */
export interface MarketplaceSourceTombstone {
  publicKey: string;
  keyFingerprint: string;
  removedAt: string;
}

/**
 * Where the signature check of Synap's own catalog stands, written by the
 * catalog sync under `officialCatalogSignature`. Same shape as
 * `OfficialCatalogSignatureStatus` in `@synap-core/types/marketplace-source`,
 * whose `officialCatalogStanding` reads it.
 */
export interface OfficialCatalogSignature {
  state:
    "ok" | "unreachable" | "invalid" | "bad_signature" | "expired" | "replayed";
  lastCheckAt: string;
  lastOkAt: string | null;
  /** `expires` of the last verified index. */
  validUntil: string | null;
  /** `version` of the last verified keys statement (null: operator keys). */
  keysVersion: number | null;
  /** Fingerprint of the key that signed the last verified index. */
  keyFingerprint: string | null;
  packageCount: number;
  /** Cached official rows the verified index does not vouch for. */
  unverifiedRows: number | null;
  message: string | null;
  /**
   * sha256 of the exact bytes of the last verified keys statement and index:
   * a later file under the same `keysVersion` / `validUntil` must be the same
   * file. Absent on a status recorded before they were kept.
   */
  keysSha256?: string | null;
  indexSha256?: string | null;
}

/**
 * The pod admin's policy for pod apps (spec 17 PB4): apps that connect to a
 * person's pod at its OAuth door. `allowUnverified` (founder decision F4,
 * default ON when absent) lets a member connect an app that is not a Synap
 * app; OFF, /authorize and the consent screen refuse it. Written only by a
 * signed-in pod admin (`apps.adminSetPolicy`), never by an agent or a key.
 */
export interface PodAppsPolicySetting {
  /**
   * The switch before `mode` (kept, and still read: absent = `all`, false =
   * `synap_only`). A pod that stored `mode` reads `mode`.
   */
  allowUnverified?: boolean;
  /**
   * Which apps members may connect (founder, 15 Dec 2026, decision
   * 15a58e96): any app (`all`), Synap apps only (`synap_only`), or only the
   * apps a pod admin approved for the whole pod (`approved_only`, which also
   * covers self-registering MCP clients such as claude.ai, by redirect host).
   * Absent: derived (`services/pod-app-policy.ts` `readPodAppPolicy`).
   */
  mode?: PodAppsMode;
  /** Apps a pod admin approved for the whole pod. */
  approved?: PodAppApproval[];
  /**
   * Apps a pod admin marked trusted (founder, 20 Dec 2026): a trusted app may
   * send the person to the pod's own confirm sheet and hear the result. It
   * never holds the approve verb; only a person's tap approves.
   */
  trusted?: PodAppTrust[];
  /**
   * On a managed pod, may its manager renew an app already approved (never
   * add one)? Absent = true. Set by the pod owner (`apps.setManagerMayRenew`).
   */
  managerMayRenew?: boolean;
  /** User id of the pod admin who last changed it. */
  changedBy: string;
  changedAt: string;
}

/**
 * One app a pod admin marked trusted, per pod, revocable. Names the app by its
 * exact OAuth `client_id` (never a redirect host). It holds only for the
 * description document it was given on (`documentSha256`): a changed document
 * makes trust lapse until an admin trusts it again.
 */
export interface PodAppTrust {
  clientId: string;
  documentSha256: string;
  trustedBy: string;
  trustedAt: string;
  /**
   * What people may approve inside the app with a tap (founder, 1 Jan 2027),
   * chosen for this same document. Absent = `APP_DECIDES_DEFAULT`. Read only
   * through `resolveAppDecides` (`services/pod-app-policy.ts`), never as is.
   */
  decides?: AppDecidesGroup[];
}

export type PodAppsMode = "all" | "synap_only" | "approved_only";

/**
 * One app approved for the whole pod: every member connects it with no
 * consent screen, within `template` ∩ what that member may give ∩ their own
 * spaces. Names the app by its OAuth `client_id`, or (a self-registering
 * client, whose id is minted per registration) by the host its redirect URI
 * points at.
 */
export interface PodAppApproval {
  clientId: string | null;
  redirectHost: string | null;
  /** The name it gives itself, as text, when approved. */
  name: string | null;
  /** What it may do: grant permissions, held in each member's own spaces. */
  template: { permissions: string[] };
  /**
   * sha256 of its description document when approved: a different document
   * makes the approval lapse (the screen shows again) until an admin looks
   * again. null for an app with no document (approved by redirect host).
   */
  documentSha256: string | null;
  approvedBy: string;
  approvedAt: string;
}

/**
 * The plan this pod enforces (its tier and trial), as its Control Plane
 * answered `GET /internal/plan` (CP `lib/pod-plan.ts`). Written ONLY by the
 * `cp-entitlement-sync` job on a successful pull — and once, before the first
 * pull, from the pre-July `workspaces.settings.controlPlane` record (`source:
 * "legacy"`). Read by tier-check and the trial guard through
 * `readControlPlaneEntitlement` (utils/control-plane-link.ts). Absent = the CP
 * never answered: no plan record, which is not an expired one.
 */
export interface ControlPlaneEntitlement {
  /** null = no live plan; the pod enforces its floor ("solo"). */
  tier: string | null;
  /** The plan's subscription status (e.g. "active", "trialing"), or null. */
  status: string | null;
  /** ISO end of a running trial, else null. */
  trialEnd: string | null;
  lab: boolean;
  source: "pull" | "legacy";
  /** When this value was last confirmed by the CP (ISO); null for legacy. */
  checkedAt: string | null;
}

/**
 * The last ATTEMPT to pull the plan, kept apart from the plan itself so a
 * failed pull never overwrites the last good answer.
 */
export interface ControlPlaneEntitlementSync {
  lastAttemptAt: string;
  outcome: "ok" | "unreachable" | "refused" | "unsupported" | "invalid";
  /** One plain sentence when `outcome` is not "ok". */
  message: string | null;
  /**
   * Failed attempts in a row (absent = none): the pull backs off on them
   * (`cp-entitlement-sync`), so a refusing or failing CP is not asked every
   * few minutes. An "ok" attempt resets it.
   */
  failures?: number;
}

/**
 * This pod's AI AVAILABILITY, as its Control Plane answered
 * `GET /internal/ai-availability`: the billing block of the POD OWNER's view,
 * kept to the fields the availability model reads (`AiBillingInput`,
 * `@synap-core/types/ai-availability`) plus the payer's link. Never a plan
 * name, a balance, a price or a pack: the pod states availability only.
 * Written ONLY by the pull (`cp-entitlement-sync`, through
 * `recordPodAiAvailability`, utils/control-plane-link.ts); read through
 * `readPodAiAvailability`, resolved per viewer by the api
 * (`services/ai-availability`). Absent = the CP never answered; `null` = the
 * CP has no such door (an older CP): unknown, never "available".
 */
export interface PodAiAvailability {
  billing: PodAiBilling | { readFailed: true };
  /** When the CP computed the answer (its `checkedAt`, ISO). */
  checkedAt: string;
  /**
   * When AI became available, as the pulls observed it (ISO): set by the
   * first pull that reads "available" (AI runs: the composer is not blocked,
   * so low credits count) after one that did not (or after none), kept while
   * it stays available, null while it is not. An `ai:available` hold is met
   * while this is set and `checkedAt` is after its pause (`aiHoldMet`).
   */
  availableSince: string | null;
}

/**
 * The owner's billing block, as stored ({@link PodAiAvailability}): the
 * availability model's own billing input, plus the https page where the payer
 * acts for `action` (null when it is none).
 */
export type PodAiBilling = Extract<AiBillingInput, { readFailed: false }> & {
  actionUrl: string | null;
};

/**
 * The pod admin's switch for sharing onboarding milestones with the Control
 * Plane (onboarding plan §5, founder OQ3: ON by default, disclosed). Absent =
 * ON. Written only by a signed-in pod admin (`onboardingMilestones.set`); read
 * by the `onboarding-milestones` job (`@synap/database`
 * utils/onboarding-milestones.ts).
 */
export interface OnboardingMilestonesSetting {
  enabled: boolean;
  /** User id of the pod admin who last changed it. */
  changedBy: string;
  changedAt: string;
}

/** The last milestone payload the CP accepted (its digest), so an unchanged one is not re-sent. */
export interface OnboardingMilestonesSync {
  digest: string;
  sentAt: string;
}

/**
 * Proof of presence (W3 slice 3): whether a sensitive approval or action with
 * no proof is refused (`enforce`) or applied and recorded (`report`). Absent =
 * enforce (founder, 5 Nov 2026: on by default, the admin may change it); an
 * explicit choice either way wins. Written only by `presence.setMode` (services/presence/mode.ts):
 * turning it on is free, turning it off needs a proof of presence. The
 * operator env `SYNAP_PRESENCE_PROOF=enforce` forces it on whatever this says.
 */
export interface PresenceModeSetting {
  mode: "report" | "enforce";
  /** User id of the pod admin who last changed it. */
  changedBy: string;
  changedAt: string;
}

/**
 * What asks for a passkey on this pod (W5): the rows of the sensitive lists
 * (`@synap-core/types/presence`) a pod admin switched OFF. Absent = every row
 * on. Written only by `presence.setSensitivity`
 * (services/presence/sensitivity-change.ts): switching a row off needs a
 * proof of presence and every pod admin is told.
 */
export interface PresenceSensitivitySetting {
  approvalsOff: readonly string[];
  actionsOff: readonly string[];
  /** User id of the pod admin who last changed it. */
  changedBy: string;
  changedAt: string;
}

/**
 * Who handed this pod over, and when (founder, 15 Dec 2026, "Change the
 * owner"): the old owner, now an admin who manages the pod for its owner.
 * Written ONLY by `handOverPodOwnership` (services/pod-ownership-handover.ts),
 * in the transaction that moves the ownership; read by "end managed service"
 * (Lane D2) and pod admin's People page. Absent = never handed over.
 */
export interface PodManagedMark {
  /** The old owner, now a pod admin. */
  userId: string;
  /** ISO time of the hand-over. */
  since: string;
  /** The owner it was handed to. */
  ownerUserId: string;
  /** The ownership invite that carried it. */
  inviteId: string | null;
}

export interface PodSettingsBlob {
  /**
   * What each declared door WOULD decide, counted beside what it did (api
   * `access/door-report.ts`). It refuses nothing. Absent = on; `enabled:
   * false` turns the counting off, on every process within a minute.
   */
  doorReport?: { enabled: boolean };
  managedBy?: PodManagedMark;
  /**
   * What the pod is for (R4): personal, or a team pod for one company or
   * project. Written ONLY by `setPodPurpose` (api services/pod-purpose), a
   * pod admin's act in person; read by every connected AI through
   * `podScopeText` (`@synap-core/types/pod-purpose`). Absent = not set.
   */
  purpose?: PodPurpose;
  /**
   * Run the needs-you projector (api `services/signals/attention-projection`).
   * Absent = off.
   */
  needsYouProjection?: boolean;
  /**
   * The projector's last comparison with today's needs-you read, made before
   * its repair (api `attention-projection/shadow.ts`). Counts, user and
   * session ids only. An operator reads it here; clearing `filledAt` fills the
   * table again from the next tick.
   */
  needsYouShadow?: Record<string, unknown>;
  presence?: PresenceModeSetting;
  presenceSensitivity?: PresenceSensitivitySetting;
  machineDefaults?: PodMachineDefaults;
  podApps?: PodAppsPolicySetting;
  /**
   * A managed pod gave every member's Synap AI its default reach once
   * (`backfillManagedPodSynapAiReach`, services/synap-ai-ceiling.ts): when,
   * and how many were given it or kept their own. Absent = not run.
   */
  synapAiDefaultReach?: { backfilledAt: string; granted: number; kept: number };
  /**
   * One limit per AI (founder decision 5): the one-shot fold
   * (`foldAgentLimitsIntoGrants`, utils/agent-limit.ts) stamped when every
   * agent's rung 1 started reading its key grant, and which agents stay on
   * their stored capabilities (their key grant reaches a write those refuse).
   * Absent = not folded: rung 1 reads capabilities, as before.
   */
  agentLimitFold?: {
    foldedAt: string;
    folded: number;
    heldByCapabilities: string[];
    /** Agents whose rung 1 reads their key grant (judged; see agent-limit.ts). */
    judged?: string[];
  };
  intelligenceDefaults?: PodIntelligenceDefaults;
  proactiveDefaults?: PodProactiveDefaults;
  /**
   * The Pod Console theme file (`consoleTheme` router): the admin's own text,
   * kept as written. pod-admin validates and re-serialises it on every read.
   */
  consoleTheme?: { css: string; updatedAt: string; updatedBy: string | null };
  /**
   * The ONE language the pod's names are written in, for everyone and every
   * AI (`utils/pod-content-language.ts`; language packs). Absent = English.
   * Written by a pod admin signed in in person (`podContentLanguage.set`), or
   * once from the owner's language when a fresh pod is made.
   */
  contentLanguage?: Locale;
  /** The last change through `podContentLanguage.set`, written with the value. */
  contentLanguageChange?: { by: string; at: string; from: Locale; to: Locale };
  catalogSyncStamps?: Record<string, CatalogSyncStamp>;
  /**
   * Search collection → the index version this pod last fully reindexed at
   * (`@synap/search` `SEARCH_INDEX_VERSIONS`). Behind ⇒ the jobs boot reindexes.
   */
  searchIndexVersions?: Record<string, number>;
  /**
   * Search collection → when a write of it last missed the index (Typesense
   * could not take it; `@synap/search` index-missed.ts). Cleared by a full
   * reindex that started after it; the catch-up cron queues that reindex once
   * search is ready.
   */
  searchIndexMissed?: Record<string, string>;
  /**
   * Search collection → its last full reindex in which Typesense REJECTED
   * documents (a document the collection's schema refuses: permanent until a
   * deploy changes the schema or the indexer; `@synap/search`
   * index-rejected.ts). Cleared by a reindex that imports every row; read by
   * the pod-health `searchIndex` reading.
   */
  searchIndexRejected?: Record<
    string,
    { at: string; rejected: number; error: string; attempts: number }
  >;
  federationOidcClient?: FederationOidcClient;
  governanceRulesBackfill?: GovernanceBackfillMarker;
  marketplaceSources?: MarketplaceSourceSetting[];
  marketplaceOfficialSource?: MarketplaceOfficialSourceSetting;
  marketplaceSourceStatus?: Record<string, MarketplaceSourceStatus>;
  marketplaceSourceTombstones?: Record<string, MarketplaceSourceTombstone>;
  officialCatalogSignature?: OfficialCatalogSignature;
  controlPlaneEntitlement?: ControlPlaneEntitlement;
  controlPlaneEntitlementSync?: ControlPlaneEntitlementSync;
  /** `null` = the CP has no availability door ({@link PodAiAvailability}). */
  aiAvailability?: PodAiAvailability | null;
  /** The last attempt to pull it, apart from the answer (as the plan's). */
  aiAvailabilitySync?: ControlPlaneEntitlementSync;
  onboardingMilestones?: OnboardingMilestonesSetting;
  onboardingMilestonesSync?: OnboardingMilestonesSync;
  /**
   * The dictation engines' order and the cloud switch (WP6 S1): pointers to
   * engines, never copies. Written only by a signed-in pod admin
   * (`transcription.setSettings`, under a row lock); read through
   * `readTranscriptionSettings` (`@synap-core/types/dictation`). Absent = no
   * order, cloud allowed.
   */
  transcription?: TranscriptionSetting;
  /**
   * The tools the pod's owner or admin offers the team ("outils proposés à
   * l'équipe"): the broker's integration keys a member may connect their own
   * account to. Written only by a pod admin signed in in person
   * (`connectors.setTeamTools`, under a row lock; api
   * `connectors/team-tools.ts`). ABSENT = never set = every tool is offered,
   * exactly as before the setting existed; an empty list = none is.
   */
  teamTools?: TeamToolsSetting;
  /**
   * The reactions compile pass's memory (api
   * `services/reactions/reaction-rules-compile.ts`): which rule row each
   * reaction produced, and whether the pass retired it — what tells the
   * owner's pause or deletion apart from the pass's own retirement.
   */
  reactionRules?: {
    rules: Record<string, { ruleId: string; retired?: true }>;
  };
  /**
   * The owner's ask to switch hold-resume's evaluation off (jobs
   * `workers/hold-resume.ts`, `holdResumeSwitch`): `off`, any case, asks it;
   * it takes only once the pod went 7 days with no paused thing lacking a
   * Wait. Anything else, or unset, keeps it on.
   */
  holdResumeEvaluation?: string;
  /**
   * The last change of {@link PodSettingsBlob.holdResumeEvaluation} through
   * its door (api `services/waits/hold-resume-evaluation.ts`), written in the
   * same update as the value.
   */
  holdResumeEvaluationChange?: {
    by: string;
    at: string;
    from: "on" | "off";
    to: "on" | "off";
  };
  [k: string]: unknown;
}

export const podSettings = pgTable("pod_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  settings: jsonb("settings").$type<PodSettingsBlob>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type PodSettings = typeof podSettings.$inferSelect;
export type PodSettingsInsert = typeof podSettings.$inferInsert;

/**
 * Default intelligence defaults — both inherit from the default IS until the
 * pod admin sets them.
 */
export function getDefaultPodIntelligenceDefaults(): PodIntelligenceDefaults {
  return {
    embeddingModelId: null,
    visionModelId: null,
  };
}

/**
 * Default proactive defaults — proactive AI is OFF at the pod level until
 * an admin opts in. Individual workspaces can still override.
 */
export function getDefaultPodProactiveDefaults(): PodProactiveDefaults {
  return {
    enabled: false,
    nudgeDensity: "medium",
    schedules: {
      morningBriefing: true,
      weeklyDigest: true,
      healthCheck: true,
    },
  };
}

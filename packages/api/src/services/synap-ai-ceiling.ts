/**
 * Synap AI as a connected agent (spec: pod document aaa01184): the standing grant a person gave their own AI.
 *
 * The person's personal agent (`ensurePersonalAgentUser`, one per person, pod-wide) IS Synap AI. What it may do is the grant
 * the person set ONCE, through the same door as every other agent's access (the Keys page, `apiKeys.setGrants`): the grants
 * on its pod-held key (`ensureSynapAiKey`: type `service`, instance `synap-ai`, a secret nobody ever sees, so it can never
 * authenticate a request; it only holds the grants). A turn whose delegation names that agent (`act.sub`) is bounded by
 * them, never by full authority; an app's own grant can only narrow them further.
 *
 * Fail closed, never open:
 *  - no ceiling configured: `none`. The hub keeps today's behaviour for it; the app chat door asks the person to connect;
 *  - the agent is not the operator's personal agent: `not-applicable` (a persona, a computer agent: unchanged);
 *  - a paused agent: `refused` (pausing means the AI does nothing for anyone);
 *  - a ceiling that exists is the whole authority: a read that fails THROWS, it never reads as "none".
 */
import { randomBytes } from "node:crypto";
import { aiDefaultCapabilities } from "@synap-core/types/grants";
import {
  and,
  ApiKeyRepository,
  asc,
  db,
  drizzleSql,
  EventRepository,
  eq,
  gt,
  isNull,
  or,
  podMembers,
  podSettings,
  readPodManagedMark,
  sql,
  type KeyGrant,
} from "@synap/database";
import {
  apiKeys,
  grants as grantRows,
  KEY_PREFIXES,
  users,
} from "@synap/database/schema";
import { revokeApiKeys } from "@synap/database/api-key-revocation";
import { ensurePersonalAgentUser } from "../utils/personal-agent-user.js";
import { toPodAdminOrigin } from "../utils/pod-admin-origin.js";
import { replaceKeyGrants } from "./key-grant-change.js";
import { resolvePodOwnerUserId } from "./capabilities/pod-owner.js";
import { SYNAP_AI_KEY_INSTANCE } from "./agent-dispatch/agent-binding.js";

/** The `client` a Synap AI turn acts as (attribution only; the grants themselves carry no client). */
export const SYNAP_AI_CLIENT_ID = "synap-ai";
/** What marks the agent's pod-held key (`api_keys.instance_id`); its `key_type` is the existing `service`. Defined with the reach rule. */
export { SYNAP_AI_KEY_INSTANCE };

export type SynapAiCeiling =
  | { status: "none" }
  | { status: "not-applicable" }
  | { status: "refused"; reason: "paused" }
  | {
      status: "ok";
      grant: KeyGrant;
      /** The pod-held key those grants are on: a refusal asks to widen it. */
      keyId: string;
    };

/** The agent a delegation names, as the operator's Synap AI: its ceiling, nothing, or a refusal. */
export async function resolveSynapAiCeiling(
  operatorUserId: string,
  agentUserId: string
): Promise<SynapAiCeiling> {
  const [agent] = await db
    .select({
      id: users.id,
      createdBy: users.createdByUserId,
      personal: users.isPersonalAgent,
      pausedAt: users.agentPausedAt,
    })
    .from(users)
    .where(and(eq(users.id, agentUserId), eq(users.userType, "agent")))
    .limit(1);
  // Any other agent (a persona, an agent on a computer, a stranger's) keeps today's behaviour.
  if (!agent || !agent.personal || agent.createdBy !== operatorUserId)
    return { status: "not-applicable" };
  if (agent.pausedAt) return { status: "refused", reason: "paused" };

  const { scopes, keyId } = await liveSynapAiGrants(agentUserId);
  if (!keyId) return { status: "none" };
  return {
    status: "ok",
    grant: { scopes, clientId: SYNAP_AI_CLIENT_ID },
    keyId,
  };
}

/**
 * The live grants on the agent's pod-held key (service / instance `synap-ai`, active, not revoked, not expired), each
 * with at least one permission: what the person set on the Keys page. The ONE read of them, for the ceiling and the
 * status alike. A failed read throws.
 */
async function liveSynapAiScopes(
  agentUserId: string
): Promise<KeyGrant["scopes"]> {
  return (await liveSynapAiGrants(agentUserId)).scopes;
}

/** {@link liveSynapAiScopes} with the key they are on (null: no live grant). */
async function liveSynapAiGrants(
  agentUserId: string
): Promise<{ scopes: KeyGrant["scopes"]; keyId: string | null }> {
  const now = new Date();
  const rows = await db
    .select({
      keyId: apiKeys.id,
      permissions: grantRows.permissions,
      workspaceIds: grantRows.workspaceIds,
      projectIds: grantRows.projectIds,
      entityIds: grantRows.entityIds,
    })
    .from(grantRows)
    .innerJoin(apiKeys, eq(apiKeys.id, grantRows.apiKeyId))
    .where(
      and(
        eq(apiKeys.userId, agentUserId),
        eq(apiKeys.keyType, "service"),
        eq(apiKeys.instanceId, SYNAP_AI_KEY_INSTANCE),
        eq(apiKeys.isActive, true),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)),
        eq(grantRows.principalUserId, agentUserId),
        isNull(grantRows.revokedAt),
        or(isNull(grantRows.expiresAt), gt(grantRows.expiresAt, now))
      )
    )
    // The oldest held key is THE Synap AI key (`ensureSynapAiKey`).
    .orderBy(asc(apiKeys.createdAt), asc(apiKeys.id));
  const live = rows.filter((r) => r.permissions.length > 0);
  return {
    keyId: live[0]?.keyId ?? null,
    scopes: live.map((r) => ({
      permissions: [...r.permissions],
      workspaceIds: r.workspaceIds,
      projectIds: r.projectIds,
      entityIds: r.entityIds,
    })),
  };
}

/**
 * The person's Synap AI and its pod-held key, created on first need (idempotent). The key exists so the person has ONE place
 * to say what Synap AI may read: the Keys page, where every agent's access is set. Its secret is generated here and never
 * stored in the clear nor shown: nothing can authenticate with it, it only carries the grants.
 */
export async function ensureSynapAiKey(
  operatorUserId: string
): Promise<{ agentUserId: string; keyId: string }> {
  const agentUserId = await ensurePersonalAgentUser(operatorUserId);
  const oldestHeld = async () =>
    (
      await db
        .select({ id: apiKeys.id })
        .from(apiKeys)
        .where(
          and(
            eq(apiKeys.userId, agentUserId),
            eq(apiKeys.keyType, "service"),
            eq(apiKeys.instanceId, SYNAP_AI_KEY_INSTANCE),
            eq(apiKeys.isActive, true),
            isNull(apiKeys.revokedAt)
          )
        )
        .orderBy(asc(apiKeys.createdAt), asc(apiKeys.id))
        .limit(1)
    )[0];
  const held = await oldestHeld();
  if (held) return { agentUserId, keyId: held.id };
  // `key_prefix` holds one of the DECLARED prefixes (`KEY_PREFIXES`; the
  // `api_keys_key_prefix_check` rule refuses any other on a non-hub_inbound
  // key): `synap_ai_…`.slice(0, 12) was refused, so every app chat turn (the
  // gate ensures this key first) answered 500 (2026-11-27). Same shape as an
  // app connection's key (`app-connect.ts`).
  const secret = `${KEY_PREFIXES.USER}${randomBytes(32).toString("hex")}`;
  const key = await new ApiKeyRepository(db, new EventRepository(sql)).create(
    {
      keyName: "Synap AI",
      keyPrefix: KEY_PREFIXES.USER,
      key: secret,
      scope: [],
      userId: agentUserId,
      linkedUserId: operatorUserId,
      keyType: "service",
      instanceId: SYNAP_AI_KEY_INSTANCE,
      description:
        "What your own Synap AI may read and do when you talk to it from an app. Set its access here.",
    },
    operatorUserId
  );
  // Nothing is unique on the held key, so two first turns racing each made one. Converge on the OLDEST, every racer the
  // same way, and retire ours: the person must never see two "Synap AI" rows where revoking one leaves the other's grants live.
  const winner = await oldestHeld();
  if (winner && winner.id !== key.id) {
    // The ONE revoke door (it also drops the verification cache, so the loser cannot validate for a TTL).
    await revokeApiKeys(db, {
      where: eq(apiKeys.id, key.id),
      revokedBy: operatorUserId,
      reason:
        "A second Synap AI key made by racing first turns; the oldest is kept",
    });
    return { agentUserId, keyId: winner.id };
  }
  return { agentUserId, keyId: key.id };
}

/** Where a person's Synap AI stands, as their console shows it (`synapAi.status`). */
export interface SynapAiStatus {
  /** It has at least one live grant: the person set what it may read and do. */
  connected: boolean;
  /** The person paused it: it does nothing for anyone, whatever its grants. */
  paused: boolean;
  /** The pod-held key its grants are set on (the Keys page row). */
  keyId: string;
  /** The person's personal agent, which IS Synap AI. */
  agentUserId: string;
  /** Its live grants, one scope each (empty when not connected). */
  grants: KeyGrant["scopes"];
}

/**
 * The person's Synap AI as it stands: connected (a live grant), paused, and the grants themselves. Built on the same two
 * doors the chat gate uses (`ensureSynapAiKey`, then `resolveSynapAiCeiling`), so the console and the gate cannot disagree.
 * Makes the key on first need, like the gate. Every failed read throws: never a "not connected" that was not measured.
 */
export async function synapAiStatus(
  operatorUserId: string
): Promise<SynapAiStatus> {
  const { agentUserId, keyId } = await ensureSynapAiKey(operatorUserId);
  const ceiling = await resolveSynapAiCeiling(operatorUserId, agentUserId);
  if (ceiling.status === "not-applicable")
    // `ensureSynapAiKey` just named this agent as the person's own: not finding it so is a broken pod, not "no AI".
    throw new Error(
      `Synap AI status: agent ${agentUserId} is not ${operatorUserId}'s personal agent`
    );
  const paused = ceiling.status === "refused";
  // A paused agent keeps its grants (the ceiling stops at the pause); read them so the page still says what it may do.
  const grants =
    ceiling.status === "ok"
      ? ceiling.grant.scopes
      : paused
        ? await liveSynapAiScopes(agentUserId)
        : [];
  return { connected: grants.length > 0, paused, keyId, agentUserId, grants };
}

/**
 * Where a person sets what their Synap AI may read: pod admin's Intelligence page, Your AI tab (`section=your-ai`,
 * `apps/pod-admin/app/(admin)/intelligence/page.tsx`). It used to be the Keys page, where the Synap AI key was one row
 * among many (founder, 28 Nov 2026: the refusal links to the Your AI tab).
 */
export const SYNAP_AI_CONSOLE_PATH = "/intelligence?section=your-ai";

export type SynapAiGate =
  | { open: true }
  | {
      open: false;
      status: 409;
      body: {
        error: string;
        code: "SYNAP_AI_NOT_CONNECTED" | "SYNAP_AI_PAUSED";
        connectUrl: string | null;
      };
    };

/**
 * May an app's chat turn run for this person? Only through their connected Synap AI: it must have a grant (they set what it
 * may read, once). Not connected: the turn is refused BEFORE it starts, with the page where they connect it. Paused: refused.
 * `podOrigin` is the pod's own origin (the link is its console's Your AI tab, {@link SYNAP_AI_CONSOLE_PATH}).
 */
export async function synapAiGate(
  operatorUserId: string,
  podOrigin: string
): Promise<SynapAiGate> {
  const { agentUserId } = await ensureSynapAiKey(operatorUserId);
  const ceiling = await resolveSynapAiCeiling(operatorUserId, agentUserId);
  if (ceiling.status === "ok") return { open: true };
  let connectUrl: string | null = null;
  try {
    connectUrl = `${toPodAdminOrigin(podOrigin)}${SYNAP_AI_CONSOLE_PATH}`;
  } catch {
    connectUrl = null;
  }
  if (ceiling.status === "refused")
    return {
      open: false,
      status: 409,
      body: {
        error: "Synap AI is paused. Resume it to chat from an app.",
        code: "SYNAP_AI_PAUSED",
        connectUrl,
      },
    };
  return {
    open: false,
    status: 409,
    body: {
      error: "Connect Synap AI to chat from an app: choose what it may read.",
      code: "SYNAP_AI_NOT_CONNECTED",
      connectUrl,
    },
  };
}

/**
 * What a person's Synap AI may do from the day they join: THE "Normal" preset every new AI starts on (founder, 19 Dec
 * 2026: "the default preset is Normal, pre-selected for every AI"): `aiDefaultCapabilities()`, the AI preset of
 * `@synap-core/types/grants` (`GRANT_PRESETS` `agent-read-propose`). Derived, never a second hand-written list, so a
 * widening of the preset reaches the default too. It holds the market verbs (`market.search`, `market.install`: an
 * install is always a proposal) and the acts that always ask (connect, share, members: governance floors each into a
 * proposal for an agent principal), and no purge, no approve, no key or secret.
 */
export const SYNAP_AI_DEFAULT_PERMISSIONS: readonly string[] =
  aiDefaultCapabilities();

/**
 * Give a person's Synap AI its default reach (`SYNAP_AI_DEFAULT_PERMISSIONS`), so chat from a pod app works without a
 * trip to "Your AI" first. Idempotent and never a widening of a choice: when the person's AI already holds a live grant
 * (they set one, or this ran before), nothing changes (`kept`). Written through the ONE grant writer (`replaceKeyGrants`,
 * behind `apiKeys.setGrants`), as the person: the key is their AI's.
 */
export async function grantSynapAiDefaultReach(
  personUserId: string
): Promise<"granted" | "kept"> {
  const { agentUserId, keyId } = await ensureSynapAiKey(personUserId);
  if ((await liveSynapAiScopes(agentUserId)).length > 0) return "kept";
  await replaceKeyGrants({
    keyId,
    grants: [{ permissions: [...SYNAP_AI_DEFAULT_PERMISSIONS] }],
    actorId: personUserId,
  });
  return "granted";
}

/**
 * Has this Synap AI EVER held a grant row, live or revoked? The one decision behind "a person who took their AI's access
 * away is never given it back", shared by the claim doors and the boot pass.
 */
async function synapAiEverHeldGrant(agentUserId: string): Promise<boolean> {
  const [any] = await db
    .select({ id: grantRows.id })
    .from(grantRows)
    .where(eq(grantRows.principalUserId, agentUserId))
    .limit(1);
  return Boolean(any);
}

/**
 * The pod owner's Synap AI gets its default reach when the owner is seeded (a fresh self-serve pod), so app chat is not
 * refused with SYNAP_AI_NOT_CONNECTED on day one. Called by the claim doors right after `seedAdminUser`, the moments an
 * owner appears (the grant lives in api: `@synap/database` cannot import it). Same rule as the boot pass: only an AI that
 * has NEVER held a grant row (revoked ones count) is given the reach, because `seedAdminUser` is idempotent and a CP
 * bootstrap retry reaches this door again for an owner who may have taken their AI's access away. It is not the backfill:
 * {@link grantPodOwnerSynapAiReachIfNeverSet} is, for owners seeded before this shipped. A grant someone set is kept.
 * Never throws: the owner row is written, so a failure is returned for the caller to log and the owner connects on "Your AI".
 */
export async function grantOwnerSynapAiDefaultReach(
  ownerUserId: string
): Promise<
  | { result: "granted" | "kept" }
  | { skipped: "had-a-grant" }
  | { error: string }
> {
  try {
    const { agentUserId } = await ensureSynapAiKey(ownerUserId);
    if (await synapAiEverHeldGrant(agentUserId))
      return { skipped: "had-a-grant" };
    return { result: await grantSynapAiDefaultReach(ownerUserId) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The boot half of {@link grantOwnerSynapAiDefaultReach}: a claim whose grant failed, or an owner seeded before this
 * shipped, gets it at the next boot. Only an owner whose Synap AI has NEVER held a grant row (revoked ones count): a
 * person who took their AI's access away is never given it back. Not a widening of any choice. Never throws.
 */
export async function grantPodOwnerSynapAiReachIfNeverSet(): Promise<
  | { skipped: "no-owner" | "had-a-grant" }
  | { result: "granted" | "kept" }
  | { error: string }
> {
  try {
    const ownerId = await resolvePodOwnerUserId();
    if (!ownerId) return { skipped: "no-owner" };
    const { agentUserId } = await ensureSynapAiKey(ownerId);
    if (await synapAiEverHeldGrant(agentUserId))
      return { skipped: "had-a-grant" };
    return { result: await grantSynapAiDefaultReach(ownerId) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** `pod_settings.settings` key stamped once the managed-pod backfill ran. */
export const SYNAP_AI_DEFAULT_REACH_SETTING = "synapAiDefaultReach" as const;

/**
 * A MANAGED pod (`managedBy`, "Change the owner") gives every member's Synap AI the default reach ONCE: the people who
 * were members before the pod was handed over (or before this shipped). Stamped in `pod_settings` after the run, so a
 * person who later takes their AI's access away is never given it back; a self-serve pod is left as it is. A member
 * whose AI already holds a grant keeps it (`grantSynapAiDefaultReach`). Run at boot and right after a hand-over.
 * One member's failure is returned (the caller logs it) and does not stop the others; a failed read throws.
 */
export async function backfillManagedPodSynapAiReach(): Promise<
  | { skipped: "not-managed" | "already-ran" }
  | {
      granted: number;
      kept: number;
      failed: Array<{ userId: string; error: string }>;
    }
> {
  if (!(await readPodManagedMark(db))) return { skipped: "not-managed" };
  const [pod] = await db
    .select({ id: podSettings.id, settings: podSettings.settings })
    .from(podSettings)
    .orderBy(asc(podSettings.createdAt))
    .limit(1);
  const stamp = (pod?.settings as Record<string, unknown> | undefined)?.[
    SYNAP_AI_DEFAULT_REACH_SETTING
  ];
  if (stamp) return { skipped: "already-ran" };
  const members = await db
    .select({ userId: podMembers.userId })
    .from(podMembers)
    .innerJoin(users, eq(users.id, podMembers.userId))
    .where(and(isNull(podMembers.removedAt), eq(users.userType, "human")));
  let granted = 0;
  let kept = 0;
  const failed: Array<{ userId: string; error: string }> = [];
  for (const { userId } of members) {
    try {
      if ((await grantSynapAiDefaultReach(userId)) === "granted") granted++;
      else kept++;
    } catch (err) {
      // Reported to the caller (the boot hook logs it); the stamp waits for a run with none.
      failed.push({
        userId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  // Stamped only when every member was handled: a failure is retried at the next boot (the grant is idempotent).
  if (failed.length === 0 && pod) {
    await db
      .update(podSettings)
      .set({
        settings: drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify(
          {
            [SYNAP_AI_DEFAULT_REACH_SETTING]: {
              backfilledAt: new Date().toISOString(),
              granted,
              kept,
            },
          }
        )}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(podSettings.id, pod.id));
  }
  return { granted, kept, failed };
}

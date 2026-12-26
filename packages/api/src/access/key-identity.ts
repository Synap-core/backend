/**
 * ONE DOOR — API-key identity resolution.
 *
 * Every transport that authenticates an API key (tRPC api-key middleware, the
 * Hub Protocol REST auth middleware, the MCP HTTP handler, the `/setup/agent`
 * surface-key path) must derive the same three identity facts the same way.
 * The real is-agent signal is `users.userType === 'agent'` of the KEY
 * PRINCIPAL (`keyRecord.userId`) — NOT `linkedUserId` (a DELEGATION fact —
 * which human the agent acts for), NOT `keyType` (unreliable; defaults to
 * `hub_inbound`). A pod-wide agent key (userType='agent', no linked human) is
 * exactly the case a `linkedUserId`-keyed derivation gets wrong: it would
 * read as "no agent" and let the key write, or mint, UNGOVERNED as if it were
 * human-owned.
 *
 * Derivation:
 *   - `isAgent`         = the key principal's `users.userType === 'agent'`.
 *   - `agentUserId`     = `isAgent ? keyRecord.userId : undefined`
 *                         (derived from is-agent, NEVER from linkedUserId).
 *   - `effectiveUserId` = `keyRecord.linkedUserId ?? keyRecord.userId`
 *                         (the human the agent acts for, else the key owner).
 *   - `principal`       = who HOLDS the key (`keyRecord.userId`), its kind,
 *                         and the computer it runs on (D1: an agent's host is
 *                         read from its own row, never from a caller's body).
 *
 * Costs ONE indexed PK lookup on `users` — `keyRecord` (a plain `api_keys` row)
 * does not carry the owner's `userType`.
 *
 * ONE exception, "Sign in with Synap" (founder A1, 2026-10-20): a key of type
 * `app_person` is a PERSON's own token for the app, minted only by the OAuth
 * token door (`services/app-person-token.ts`, which states the threat model).
 * It resolves as the person, bounded by its grant, and is never adopted. The
 * type is read from the ROW and the key must match the app it was minted for
 * (`classifyAppPersonKey`); a hand-made person key naming an app has no such
 * type and is adopted as below.
 *
 * APP KEYS are agent keys: an Application acts as its own agent user, linked
 * to its owner (`apps.agent_user_id`), so its writes run the agent ladder. A
 * key whose grant names an app (`isAppPublicId`) but whose holder is not an
 * agent was minted before that: it is adopted onto the app's agent here, once
 * (`adoptLegacyAppKey`, which also re-derives its grants), and resolves as
 * that agent with the re-read grant. When it cannot be adopted (app revoked
 * or gone, not the holder's app, nothing approved) the request is REFUSED
 * (`UnauthorizedError`) — never answered as the human, which would let an
 * app key write ungoverned.
 */

import { UnauthorizedError } from "@synap-core/types";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import { isAppPublicId } from "@synap-core/types/membrane";
import { db, users, eq, GrantRepository } from "@synap/database";
import type { ApiKeyRecord, KeyGrant } from "@synap/database";

/**
 * What holds a key: a person, an AI agent, a computer (`agent_type =
 * 'machine'`), an app's agent, or a holder with no person or agent row (the
 * IS `system` sentinel).
 */
export type KeyPrincipalKind =
  "human" | "agent" | "machine" | "app" | "service";

export interface KeyPrincipal {
  /** `api_keys.user_id`: who holds the key, never the human it acts for. */
  id: string;
  kind: KeyPrincipalKind;
  /**
   * The computer the principal runs on: itself for a computer, its
   * `users.host_user_id` for an agent hosted on one, else null (no computer).
   * The same derivation as `session-runners.ts`' computer of a runner.
   */
  hostUserId: string | null;
}

export interface ResolvedKeyIdentity {
  /** The identity that OWNS/SEES the data: the linked human, else the key owner. */
  effectiveUserId: string;
  /**
   * The acting agent principal, set ONLY when the key principal is an agent.
   * A defined value is what routes a write through `checkPermissionOrPropose`
   * into a reviewable proposal. `undefined` for human/service principals.
   */
  agentUserId: string | undefined;
  /** True iff the key principal (`keyRecord.userId`) has `userType === 'agent'`. */
  isAgent: boolean;
  /**
   * W1 — what this key may touch. Never null for a key record with an id: a
   * key with no live grant — never granted (P5, deny by default), revoked or
   * expired — is ONE deny-all scope. `null` only when the record carries no
   * id (unit fixtures). A failed grant read THROWS: guessing would widen.
   *
   * APP ATTRIBUTION: this is also the carrier of the app identity — `KeyGrant
   * .clientId` (the app's `public_id`, i.e. `grants.client_id`) rides WITH the
   * grant. Every key-auth door enters it via `runWithGrant(grant, …)`, so
   * `getRequestGrant()?.clientId` is readable at write time and a governed write
   * can be stamped "via <app>" next to the connecting human. Attribution only —
   * it never widens what the grant permits.
   */
  grant: KeyGrant | null;
  /** Who holds the key, and on which computer (`/users/me`, `/setup/agent`). */
  principal: KeyPrincipal;
}

/**
 * Resolve the effective + agent identity for a validated API key.
 *
 * @param keyRecord - a validated `api_keys` row (`userId`, `linkedUserId`, and
 *   `id` for the grant; a `Pick` is accepted so unit tests can pass a minimal
 *   fixture — with no `id` there is no grant to load).
 */
export async function resolveKeyIdentity(
  keyRecord: Pick<ApiKeyRecord, "userId" | "linkedUserId"> & {
    id?: string;
  }
): Promise<ResolvedKeyIdentity> {
  // Every request made with a key waits for these two reads; neither needs the
  // other, so they run together.
  const [owner, grant] = await Promise.all([
    db.query.users.findFirst({
      where: eq(users.id, keyRecord.userId),
      columns: { userType: true, agentType: true, hostUserId: true },
    }),
    keyRecord.id
      ? new GrantRepository(db).resolveForKey(keyRecord.id)
      : Promise.resolve(null),
  ]);
  const isAgent = owner?.userType === "agent";
  if (!isAgent && keyRecord.id && isAppPublicId(grant?.clientId)) {
    // "Sign in with Synap" (A1): a PERSON's own token for the app, minted only
    // by the OAuth token door — read from the row, never from the caller. It
    // acts as the person, within its grant. Every other person-held key that
    // names an app is adopted below (0313), exactly as before.
    const { classifyAppPersonKey } =
      await import("../services/app-person-token.js");
    const personKey = await classifyAppPersonKey({
      apiKeyId: keyRecord.id,
      holderUserId: keyRecord.userId,
      publicId: grant!.clientId!,
      grant: grant!,
    });
    if (personKey.kind === "person") {
      return {
        effectiveUserId: keyRecord.userId,
        agentUserId: undefined,
        isAgent: false,
        // Cut down to what the app may give this person NOW (PR #29 L1).
        grant: personKey.grant,
        principal: { id: keyRecord.userId, kind: "human", hostUserId: null },
      };
    }
    if (personKey.kind === "dead") {
      throw new UnauthorizedError(
        "This sign-in can no longer be used — sign in to the app again."
      );
    }
    const { adoptLegacyAppKey } = await import("../services/app-connect.js");
    const appAgentUserId = await adoptLegacyAppKey({
      apiKeyId: keyRecord.id,
      keyOwnerUserId: keyRecord.userId,
      publicId: grant!.clientId!,
    });
    if (!appAgentUserId) {
      throw new UnauthorizedError(
        "This app key can no longer be used — reconnect the app."
      );
    }
    return {
      effectiveUserId: keyRecord.userId,
      agentUserId: appAgentUserId,
      isAgent: true,
      grant: await new GrantRepository(db).resolveForKey(keyRecord.id),
      principal: { id: appAgentUserId, kind: "app", hostUserId: null },
    };
  }
  const kind: KeyPrincipalKind = isAgent
    ? owner?.agentType === MACHINE_AGENT_TYPE
      ? "machine"
      : isAppPublicId(owner?.agentType)
        ? "app"
        : "agent"
    : owner?.userType === "human"
      ? "human"
      : "service";
  return {
    effectiveUserId: keyRecord.linkedUserId ?? keyRecord.userId,
    agentUserId: isAgent ? keyRecord.userId : undefined,
    isAgent,
    grant,
    principal: {
      id: keyRecord.userId,
      kind,
      hostUserId:
        kind === "machine" ? keyRecord.userId : (owner?.hostUserId ?? null),
    },
  };
}

/**
 * `access.change` — ONE facade over the writers that already exist (Access in
 * pod admin P1, design 8a6437cb §3, founder decisions of 29 Nov 2026). It
 * decides nothing a writer already decides; it turns "this area at this
 * level" into each writer's own input and routes:
 *
 *   key      → `replaceKeyGrants` (the writer behind `apiKeys.setGrants`);
 *   agent    → each live key it holds (`replaceKeyGrants`): its key grant is
 *              its one limit (decision 5, `readAgentLimit`). `grants` sets
 *              it whole (the access chooser's preset) and releases the
 *              fold's hold on the agent; `role` sets it whole FROM A ROLE
 *              (built-in or saved), built here, with its lineage stamped
 *              (`roleGrant`, below). Only an agent
 *              still held by its stored capabilities has them written first
 *              (the `agent/updateCapabilities` governance check, then
 *              `applyAgentCapabilities`, as `agentUsers.update` does); when
 *              the pod files that as a proposal, the proposal carries the
 *              built grant and its approval applies exactly it
 *              (`setAgentWholeAccess`, the one writer of both). Full access
 *              is never given to an AI by any of these
 *              (`refuseFullAccessForAI`);
 *   computer / device → each live key of the machine (`replaceKeyGrants`);
 *   app      → refused here: an app's access is changed on its page
 *              (`apps.updateAccess`, within what it asked; its proof of
 *              presence is bound to that door).
 *
 * Rules:
 *  - who: the holder's owner or any pod admin (decision 2); the writers check
 *    it again;
 *  - the hosted-agent clip still applies: a hosted agent (or its key) never
 *    exceeds its computer. EXCEPT that the owner or an admin may widen past
 *    the computer's limit by saying so (`raiseComputer`): the computer's keys
 *    rise first, in the same save, then the agent's (accepted default 3).
 *    Widening past it WITHOUT saying so is refused (PRECONDITION_FAILED): the
 *    clip would cut it back unseen;
 *  - nothing saved unseen: the result carries the change in words
 *    (`describeAccessChange`) and the reading after it;
 *  - a governed limits change that the pod files as a proposal passes
 *    through as `proposed`: nothing has changed yet;
 *  - when a computer is widened, the agents it was holding back in those
 *    areas are OFFERED once (`rewiden`), never widened silently (default 4).
 */

import { TRPCError } from "@trpc/server";
import {
  and,
  db,
  drizzleSql,
  eq,
  GrantRepository,
  GrantRoleRepository,
  isNull,
} from "@synap/database";
import { apiKeys, users } from "@synap/database/schema";
import {
  readAgentLimit,
  releaseAgentLimitHold,
} from "@synap/database/agent-governance";
import {
  agentCapabilitiesToDraft,
  areaLevelsOfPermissions,
  GRANT_PRESETS,
  ceilingRaiseFor,
  describeAccessChange,
  draftToAgentCapabilities,
  isFullAccess,
  levelAbove,
  raiseAreaLevels,
  setAreaLevels,
  type AccessAreaId,
  type AccessChangeLine,
  type AccessSource,
  type AreaLevel,
  type KeyAccessGrant,
} from "@synap-core/types/grants";
import type { Locale } from "@synap-core/types/i18n";
import { MACHINE_AGENT_TYPE } from "@synap-core/types/agents";
import {
  checkPermissionOrPropose,
  previewPermissionDecision,
} from "../utils/permission-check.js";
import { assertAgentCapabilities } from "./agent-capabilities-check.js";
import {
  applyAgentCapabilities,
  reapplyAgentKeyGrants,
} from "./agent-identity-service.js";
import { replaceKeyGrants } from "./key-grant-change.js";
import type { GrantInput } from "./key-grant.js";
import {
  grantsWithNeeds,
  heldAt,
  type HostNeed,
} from "./access-requests/host-needs.js";
import {
  loadHolderAccess,
  type AccessHolderRef,
  type AccessReading,
} from "./access-reading.js";

export type AreaLevelInput = Partial<Record<AccessAreaId, AreaLevel>>;

export type AccessChangeInput =
  | {
      readonly kind: "areas";
      readonly levels: AreaLevelInput;
      /** Raise the computer's limit too, where the change needs it. */
      readonly raiseComputer?: boolean;
      /**
       * What else the computer's keys must hold for the change to survive the
       * clip, exactly, where an area level cannot say it (a partly held area,
       * a permission no area names). An access request's Allow names it
       * (`KeyAccessGap.hostNeeds`); same consent, `raiseComputer`.
       */
      readonly raiseExactly?: readonly HostNeed[];
      /**
       * The area rises the person was shown. The computer may have been
       * lowered since: a rise beyond these is refused, never made unsaid.
       */
      readonly raiseAreasShown?: AreaLevelInput;
    }
  | {
      /** "By kind…": a key's exact grant set (the key editor's rows). */
      readonly kind: "grants";
      readonly grants: readonly GrantInput[];
      readonly raiseComputer?: boolean;
      /** As for `areas`, and then INSTEAD of raising any area. */
      readonly raiseExactly?: readonly HostNeed[];
    }
  | {
      /**
       * Give an AI a role (founder decision b, 22 Dec 2026): a built-in one
       * (`presetId`, a `GRANT_PRESETS` id) or a saved one (`roleId`), exactly
       * one. The server builds the grant (`roleGrant`); a client never
       * rebuilds it.
       */
      readonly kind: "role";
      readonly roleId?: string;
      readonly presetId?: string;
      /**
       * Where it acts, for a role that names no space (omitted = wherever
       * its person can). Refused for a role that names its spaces: they are
       * kept (founder caution: "a custom role must keep its spaces").
       */
      readonly where?: readonly string[];
      readonly raiseComputer?: boolean;
    };

export interface AccessChangeResult {
  readonly status: "applied" | "proposed";
  readonly proposalId: string | null;
  /** What it changed (or, proposed, what approving will change), in keys. */
  readonly described: readonly AccessChangeLine[];
  /** The computer's limit that rose in the same save. */
  readonly ceilingRaised: {
    readonly computer: AccessSource;
    readonly levels: AreaLevelInput;
  } | null;
  /** A widened computer: its agents held back in those areas, to offer once. */
  readonly rewiden: {
    readonly agents: readonly { readonly id: string; readonly name: string }[];
    readonly levels: AreaLevelInput;
  } | null;
  /** The reading after the change (before it, when proposed). */
  readonly access: AccessReading;
}

/**
 * The grant a role gives an AI, built HERE so no client rebuilds it: the
 * role's permissions, its spaces (or `where` when it names none), its
 * projects and records, and its lineage (`presetId` for a built-in role,
 * `roleId` for a saved one). The role's lifetime is not applied: the grant
 * lives as long as the AI's key does.
 *
 * Refused (BAD_REQUEST): no role or both; a saved role the actor may not use
 * (another person's private one, archived); a role that gives nothing; a
 * `where` for a role that names its spaces. Full access (any role holding
 * `*`) is refused by the agent branch, for every kind
 * (`refuseFullAccessForAI`).
 */
export async function roleGrant(
  change: Extract<AccessChangeInput, { kind: "role" }>,
  actorId: string
): Promise<GrantInput> {
  if (!change.roleId === !change.presetId)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Name one role: a built-in one or a saved one.",
    });
  let role: {
    permissions: readonly string[];
    workspaceIds?: readonly string[] | null;
    projectIds?: readonly string[] | null;
    entityIds?: readonly string[] | null;
  };
  if (change.presetId) {
    const preset = GRANT_PRESETS.find((p) => p.id === change.presetId);
    if (!preset)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "There is no such built-in role.",
      });
    role = preset.grant;
  } else {
    const row = await new GrantRoleRepository(db).findUsable(
      actorId,
      change.roleId!
    );
    if (!row)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "That role is not available to you.",
      });
    role = row;
  }
  if (role.permissions.length === 0)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This role gives nothing to do. Pick another role.",
    });
  const list = (v: readonly string[] | null | undefined) =>
    v && v.length > 0 ? [...v] : undefined;
  const roleSpaces = list(role.workspaceIds);
  if (roleSpaces && change.where)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This role works only in its spaces.",
    });
  const spaces = roleSpaces ?? list(change.where);
  const projects = list(role.projectIds);
  const objects = list(role.entityIds);
  return {
    permissions: [...role.permissions],
    ...(spaces ? { workspaceIds: spaces } : {}),
    ...(projects ? { projectIds: projects } : {}),
    ...(objects ? { entityIds: objects } : {}),
    ...(change.presetId
      ? { presetId: change.presetId }
      : { roleId: change.roleId! }),
  };
}

/**
 * Full access is never given to an AI (founder decision 1 of 19 Dec 2026),
 * whatever the door: a role, kind by kind, an AI's own key, or the approval
 * of a role filed as a proposal. Any grant holding `*` (`isFullAccess`, the
 * one predicate), pinned to a space or not. BAD_REQUEST.
 */
export function refuseFullAccessForAI(
  grants: readonly Pick<GrantInput, "permissions">[]
): void {
  if (grants.some((g) => isFullAccess(g)))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Full access is never given to an AI. Choose what it may do instead.",
    });
}

/** A stored grant as the writer's input (no empty or null narrowing). */
export function toGrantInput(
  g: KeyAccessGrant,
  permissions: readonly string[]
): GrantInput {
  const list = (v: readonly string[] | null | undefined) =>
    v && v.length > 0 ? [...v] : undefined;
  const spaces = list(g.workspaceIds);
  const projects = list(g.projectIds);
  const objects = list(g.entityIds);
  return {
    permissions: [...permissions],
    ...(spaces ? { workspaceIds: spaces } : {}),
    ...(projects ? { projectIds: projects } : {}),
    ...(objects ? { entityIds: objects } : {}),
    ...(g.label ? { label: g.label } : {}),
    ...(g.roleId ? { roleId: g.roleId } : {}),
    ...(g.presetId ? { presetId: g.presetId } : {}),
  };
}

export async function liveGrantsOf(
  keyId: string
): Promise<KeyAccessGrant[] | null> {
  const reach = (await new GrantRepository(db).reachForKeys([keyId])).get(
    keyId
  );
  if (!reach) return [];
  return reach.access === "granted" ? (reach.grants as KeyAccessGrant[]) : null;
}

function keyIsLive(k: typeof apiKeys.$inferSelect, now: number): boolean {
  return (
    k.isActive && !k.revokedAt && !(k.expiresAt && k.expiresAt.getTime() <= now)
  );
}

/**
 * A key's grants with these areas set. A key that holds nothing yet starts
 * from one grant with no narrowing; a grant left empty is dropped.
 */
export function keyGrantsAt(
  grants: readonly KeyAccessGrant[] | null,
  levels: AreaLevelInput
): GrantInput[] {
  const base: KeyAccessGrant[] =
    grants && grants.length > 0
      ? [...grants]
      : [{ permissions: [], expiresAt: null }];
  return base
    .map((g) => toGrantInput(g, setAreaLevels(g.permissions, levels)))
    .filter((g) => g.permissions.length > 0);
}

/** Only the areas the change RAISES above the computer's limit. */
function raiseNeeded(
  wanted: AreaLevelInput,
  ceiling: Readonly<Record<AccessAreaId, AreaLevel>> | undefined
): AreaLevelInput {
  if (!ceiling) return {};
  return ceilingRaiseFor(wanted, ceiling);
}

/**
 * Set an AI's whole access to these grants, the one writer behind the role
 * and kind-by-kind doors on an AI and the approval of a role filed as a
 * proposal (`agent/updateCapabilities` carrying `grant`), so the approval
 * gives exactly what the door would have: the role's spaces, projects,
 * records and lineage, never the old key's places.
 *
 * In order: its computer's limit raised where asked (`raise`); its stored
 * capabilities written when it is still held by them (`capabilities`, keys
 * left to the next step); EVERY key it holds that is not revoked set to
 * these grants, a pending or ended one too (the release below stamps it
 * judged, so a key that comes alive later is never judged again and must
 * not hold more than this); then the fold's hold released.
 */
export async function setAgentWholeAccess(args: {
  agentUserId: string;
  grants: readonly GrantInput[];
  capabilities: readonly string[] | null;
  raise: { machineId: string; levels: AreaLevelInput } | null;
  actorId: string;
  now: number;
}): Promise<number> {
  refuseFullAccessForAI(args.grants);
  if (args.raise && Object.keys(args.raise.levels).length > 0)
    await raiseComputerLimit(
      args.raise.machineId,
      args.raise.levels,
      args.actorId,
      args.now
    );
  if (args.capabilities)
    await applyAgentCapabilities({
      agentUserId: args.agentUserId,
      capabilities: args.capabilities,
      actorId: args.actorId,
      regrantKeys: false,
    });
  const keys = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(
      and(eq(apiKeys.userId, args.agentUserId), isNull(apiKeys.revokedAt))
    );
  for (const k of keys)
    await replaceKeyGrants({
      keyId: k.id,
      grants: args.grants,
      actorId: args.actorId,
      notLiveToo: true,
    });
  await releaseAgentLimitHold(db, args.agentUserId);
  return keys.length;
}

/**
 * Raise a computer's limit: every live key it holds, never lowered, to these
 * area levels, and with exactly these needs added (`grantsWithNeeds`). Refused
 * before anything is written when a need could not be met.
 */
async function raiseComputerLimit(
  machineId: string,
  levels: AreaLevelInput,
  actorId: string,
  now: number,
  needs: readonly HostNeed[] = []
): Promise<void> {
  const keys = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.userId, machineId));
  const live = keys.filter((k) => keyIsLive(k, now));
  const plans: { keyId: string; grants: GrantInput[] }[] = [];
  for (const k of live) {
    const grants = await liveGrantsOf(k.id);
    if (grants === null) continue;
    const next = grantsWithNeeds(
      (grants.length > 0
        ? grants
        : [{ permissions: [], expiresAt: null } as KeyAccessGrant]
      )
        .map((g) => toGrantInput(g, raiseAreaLevels(g.permissions, levels)))
        .filter((g) => g.permissions.length > 0),
      needs
    );
    if (next.length > 0) plans.push({ keyId: k.id, grants: next });
  }
  const planned = plans.flatMap((p) => p.grants);
  if (
    plans.length > 0 &&
    needs.some((n) => n.permissions.some((p) => !heldAt(p, n, planned)))
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Its computer does not work in every space this key works in, so its limit cannot rise there. Change where the computer works first.",
    });
  for (const p of plans) await replaceKeyGrants({ ...p, actorId });
  if (plans.length === 0)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Its computer holds no working key, so its limit cannot rise. Reconnect the computer first.",
    });
}

function assertMayRaise(
  needed: AreaLevelInput,
  raiseComputer: boolean | undefined,
  computer: AccessSource | undefined,
  needs: readonly HostNeed[] = []
): void {
  if (Object.keys(needed).length === 0 && needs.length === 0) return;
  if (!raiseComputer)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `This goes beyond ${computer?.name ?? "its computer"}'s limit. Raise the computer's limit in the same save (raiseComputer), or ask for less.`,
    });
}

function levelsOfReading(r: AccessReading): Record<AccessAreaId, AreaLevel> {
  const out = {} as Record<AccessAreaId, AreaLevel>;
  for (const a of r.areas) out[a.area] = a.level;
  return out;
}

/**
 * The governance check of an agent's limit change, the same as
 * `agentUsers.update` (`agent.updateCapabilities`, ADMIN_ACTIONS: capabilities
 * are security-sensitive). null = the actor may write it now; a proposal =
 * nothing changes until it is approved. Refused: FORBIDDEN. `whole` (a role
 * given to an AI) rides on the proposal: its approval sets exactly that
 * grant, with the computer's limit raised as asked (`setAgentWholeAccess`).
 */
async function agentLimitGate(
  actorId: string,
  agentUserId: string,
  capabilities: readonly string[],
  whole?: { grant: GrantInput; raiseComputer: AreaLevelInput | null }
): Promise<{ proposalId: string | null } | null> {
  assertAgentCapabilities(capabilities);
  const perm = await checkPermissionOrPropose({
    userId: actorId,
    workspaceId: null,
    subjectType: "agent",
    action: "updateCapabilities",
    data: {
      agentUserId,
      capabilities: [...capabilities],
      ...(whole ? { grant: whole.grant } : {}),
      ...(whole?.raiseComputer ? { raiseComputer: whole.raiseComputer } : {}),
    },
  });
  if ("denied" in perm)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: perm.reason ?? "Denied",
    });
  return perm.granted ? null : { proposalId: perm.proposalId ?? null };
}

/** The capability list an agent's limit reads after widening it by these. */
function widenedCapabilities(
  agentMetadata: unknown,
  permissions: readonly string[]
): { caps: string[] | null; next: string[] } | null {
  const caps =
    ((agentMetadata ?? {}) as { capabilities?: string[] }).capabilities ?? null;
  const draft = agentCapabilitiesToDraft(caps);
  if (draft.permissions.includes("*")) return null;
  const next = draftToAgentCapabilities({
    permissions: [...draft.permissions, ...permissions],
  });
  const same =
    JSON.stringify([...(caps ?? [])].sort()) ===
    JSON.stringify([...next].sort());
  return same ? null : { caps, next };
}

/**
 * What widening an agent's limit by these permissions WOULD do, decided
 * without doing it (`previewPermissionDecision`, the same rungs): "unchanged"
 * (it already allows them), "execute" or "propose". Refused: FORBIDDEN. An
 * Allow asks this BEFORE it writes the key's grant, so a limit change the
 * actor may not make never leaves the grant half-written.
 */
export async function agentLimitVerdict(args: {
  agentUserId: string;
  permissions: readonly string[];
  actorId: string;
}): Promise<"unchanged" | "execute" | "propose"> {
  const [agent] = await db
    .select({ agentMetadata: users.agentMetadata, userType: users.userType })
    .from(users)
    .where(eq(users.id, args.agentUserId))
    .limit(1);
  if (!agent || agent.userType !== "agent") return "unchanged";
  const widened = widenedCapabilities(agent.agentMetadata, args.permissions);
  if (!widened) return "unchanged";
  assertAgentCapabilities(widened.next);
  const verdict = await previewPermissionDecision({
    userId: args.actorId,
    workspaceId: null,
    subjectType: "agent",
    action: "updateCapabilities",
    data: { agentUserId: args.agentUserId, capabilities: widened.next },
  });
  if (verdict.decision === "deny")
    throw new TRPCError({ code: "FORBIDDEN", message: verdict.reason });
  return verdict.decision;
}

/**
 * Widen an agent's limit (`users.agent_metadata.capabilities`, the governance
 * gate's rung 1) by these permissions, never narrowing it: an approved access
 * request widens this second gate as well as the key's grant (ticket 3b7d2b,
 * founder 7 Dec 2026: "an approval never changes nothing"). A full limit
 * (`*`) is left as it is. Through the same check and writer as the agent
 * editor (`agentLimitGate`, `applyAgentCapabilities`). `regrantKeys: false`
 * stores the limit only (a computer's, whose keys bound the agents it hosts).
 * `byApproval: true` = the actor is the person deciding an access request
 * (`allowAccessRequest`): that decision IS the admin step, so the limit is
 * written in the same act instead of filing a second approval (Allow is
 * all-or-nothing). A limit change the actor may not make is still FORBIDDEN.
 * Every other caller keeps the governed path and may get "proposed".
 */
export async function widenAgentLimit(args: {
  agentUserId: string;
  permissions: readonly string[];
  actorId: string;
  regrantKeys?: boolean;
  byApproval?: boolean;
}): Promise<{
  status: "applied" | "unchanged" | "proposed";
  proposalId: string | null;
}> {
  const [agent] = await db
    .select({ agentMetadata: users.agentMetadata, userType: users.userType })
    .from(users)
    .where(eq(users.id, args.agentUserId))
    .limit(1);
  if (!agent || agent.userType !== "agent")
    return { status: "unchanged", proposalId: null };
  const widened = widenedCapabilities(agent.agentMetadata, args.permissions);
  if (!widened) return { status: "unchanged", proposalId: null };
  let proposed: { proposalId: string | null } | null = null;
  if (args.byApproval) {
    // Decision only (no proposal is filed): the approval is the decision.
    assertAgentCapabilities(widened.next);
    const verdict = await previewPermissionDecision({
      userId: args.actorId,
      workspaceId: null,
      subjectType: "agent",
      action: "updateCapabilities",
      data: { agentUserId: args.agentUserId, capabilities: widened.next },
    });
    if (verdict.decision === "deny")
      throw new TRPCError({ code: "FORBIDDEN", message: verdict.reason });
  } else {
    proposed = await agentLimitGate(
      args.actorId,
      args.agentUserId,
      widened.next
    );
  }
  if (proposed) return { status: "proposed", proposalId: proposed.proposalId };
  // Atomic: the limit is re-read under a row lock and widened from what it
  // holds NOW, so two Allows at once both land (an unlocked read-modify-write
  // lost one and still reported it applied).
  const applied = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ agentMetadata: users.agentMetadata })
      .from(users)
      .where(eq(users.id, args.agentUserId))
      .limit(1)
      .for("update");
    const now = locked
      ? widenedCapabilities(locked.agentMetadata, args.permissions)
      : null;
    if (!now) return false;
    await tx
      .update(users)
      .set({
        agentMetadata: drizzleSql`jsonb_set(coalesce(${users.agentMetadata}, '{}'::jsonb), '{capabilities}', ${JSON.stringify(now.next)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, args.agentUserId));
    return true;
  });
  if (!applied) return { status: "unchanged", proposalId: null };
  // The stored limit is written above; this re-grants the agent's keys to it
  // (`regrantKeys: false` = a computer's limit, stored only).
  if (args.regrantKeys !== false)
    await reapplyAgentKeyGrants({
      agentUserId: args.agentUserId,
      createdBy: args.actorId,
    });
  return { status: "applied", proposalId: null };
}

export async function changeHolderAccess(args: {
  ref: AccessHolderRef;
  change: AccessChangeInput;
  actorId: string;
  now?: number;
  /** The actor's language, for the reading returned after the change. */
  locale?: Locale;
}): Promise<AccessChangeResult> {
  const now = args.now ?? Date.now();
  const { actorId, change } = args;
  const loaded = await loadHolderAccess(args.ref, actorId, now);
  const { reading, target } = loaded;
  if (!reading.mayChange)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only its owner or a pod admin can change this.",
    });
  if (reading.changeDoor === "app-page" || target.kind === "app")
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "An app's access is changed on its page.",
    });
  if (reading.changeDoor === "none" || target.kind === "none")
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "There is nothing to change here.",
    });
  if (
    change.kind === "grants" &&
    target.kind !== "key" &&
    target.kind !== "agent"
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Kind by kind is set on a key or an AI; set this holder by area.",
    });
  if (change.kind === "role" && target.kind !== "agent")
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "A role is given to an AI; set this holder by area.",
    });

  const before = levelsOfReading(reading);
  // Set inside `raiseFirst` (a closure: a holder, so the type stays wide).
  const raised: { value: AccessChangeResult["ceilingRaised"] } = {
    value: null,
  };
  let rewiden: AccessChangeResult["rewiden"] = null;

  const raiseFirst = async (wanted: AreaLevelInput, hostId: string | null) => {
    if (!hostId) return;
    const exact = change.kind === "role" ? [] : (change.raiseExactly ?? []);
    const needed =
      change.kind === "grants" && change.raiseExactly
        ? {}
        : raiseNeeded(wanted, reading.ceiling?.levels);
    const shownRaise =
      change.kind === "areas" ? change.raiseAreasShown : undefined;
    if (
      shownRaise &&
      change.raiseComputer &&
      (Object.entries(needed) as [AccessAreaId, AreaLevel][]).some(
        ([area, level]) => levelAbove(level, shownRaise[area] ?? "none")
      )
    )
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "Its computer's limit changed since this was shown. Read it again, then allow it.",
      });
    assertMayRaise(
      needed,
      change.raiseComputer,
      reading.ceiling?.source,
      exact
    );
    if (Object.keys(needed).length === 0 && exact.length === 0) return;
    await raiseComputerLimit(hostId, needed, actorId, now, exact);
    raised.value = { computer: reading.ceiling!.source, levels: needed };
  };

  switch (target.kind) {
    case "key": {
      const grants = await liveGrantsOf(target.key.id);
      if (change.kind === "role") break; // refused above: a role is an AI's
      const next =
        change.kind === "grants"
          ? [...change.grants]
          : keyGrantsAt(grants, change.levels);
      if (next.length === 0)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "That leaves this key nothing to do. Revoke the key instead.",
        });
      if (change.kind === "grants" && next.some((g) => isFullAccess(g))) {
        const [holder] = await db
          .select({ userType: users.userType, agentType: users.agentType })
          .from(users)
          .where(eq(users.id, target.key.userId))
          .limit(1);
        // An AI's own key is never SET to Full access kind by kind (an
        // area change starts from what the key holds, left as on main). A
        // computer's key bounds the agents it hosts and is not an AI.
        if (
          holder?.userType === "agent" &&
          holder.agentType !== MACHINE_AGENT_TYPE
        )
          refuseFullAccessForAI(next);
      }
      const all = areaLevelsOfPermissions(next.flatMap((g) => g.permissions));
      const wanted: AreaLevelInput =
        change.kind === "areas" ? change.levels : all;
      await raiseFirst(wanted, target.hostId);
      await replaceKeyGrants({ keyId: target.key.id, grants: next, actorId });
      break;
    }

    case "agent": {
      // THE write door of an AI's one limit (decision 5): its key grant, set
      // whole (a preset from the access chooser, "By kind…", or a role).
      // Every key it holds gets exactly these grants (the hosted-agent clip
      // and `raiseComputer` as for one key), its stored capabilities are left
      // alone (except a role given to an AI still held by them, below), and
      // the hold the fold put on it, if any, is released: the
      // person has set its access, so its key grant is its limit from now on.
      // A legacy key's `*` is never read as that consent; only this write is.
      const caps = (
        (target.agent.agentMetadata ?? {}) as { capabilities?: string[] }
      ).capabilities;
      // One limit per AI (decision 5): an agent whose limit is its key grant
      // is changed by writing its keys, nothing else. Only an agent still
      // held by its stored capabilities has that list written too, through
      // the governance check (`areas` and `role`).
      const heldByCapabilities = async () =>
        (
          await readAgentLimit(db, target.agent.id, {
            capabilities: caps ?? undefined,
          })
        ).source === "capabilities";
      const sameCaps = (next: readonly string[]) =>
        JSON.stringify([...(caps ?? [])].sort()) ===
        JSON.stringify([...next].sort());
      if (change.kind === "grants" || change.kind === "role") {
        const live = target.keys.filter((k) => keyIsLive(k, now));
        if (live.length === 0)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This AI holds no working key, so there is no access to set. Connect it first.",
          });
        const whole =
          change.kind === "grants"
            ? [...change.grants]
            : [await roleGrant(change, actorId)];
        refuseFullAccessForAI(whole);
        const wanted = areaLevelsOfPermissions(
          whole.flatMap((g) => g.permissions)
        );
        // Past its computer's limit unsaid: refused before anything is filed.
        const needed = target.hostId
          ? raiseNeeded(wanted, reading.ceiling?.levels)
          : {};
        assertMayRaise(needed, change.raiseComputer, reading.ceiling?.source);
        // A role given to an AI still held by its capabilities: that list
        // becomes the role's, through the same check as an area change, so
        // the pod may file it as a proposal (nothing written until then).
        // The proposal carries the built grant: approving it gives exactly
        // this role, its spaces and lineage included.
        const roleCaps =
          change.kind === "role"
            ? draftToAgentCapabilities({ permissions: whole[0]!.permissions })
            : null;
        const capsToWrite =
          roleCaps && (await heldByCapabilities()) && !sameCaps(roleCaps)
            ? roleCaps
            : null;
        if (capsToWrite) {
          const proposed = await agentLimitGate(
            actorId,
            target.agent.id,
            capsToWrite,
            {
              grant: whole[0]!,
              raiseComputer: Object.keys(needed).length > 0 ? needed : null,
            }
          );
          if (proposed)
            return {
              status: "proposed",
              proposalId: proposed.proposalId,
              described: describeAccessChange(before, wanted, {
                sameKey: true,
              }),
              ceilingRaised: null,
              rewiden: null,
              access: reading,
            };
        }
        await raiseFirst(wanted, target.hostId);
        await setAgentWholeAccess({
          agentUserId: target.agent.id,
          grants: whole,
          capabilities: capsToWrite,
          raise: null, // raised above, and said in the result
          actorId,
          now,
        });
        break;
      }
      const draft = agentCapabilitiesToDraft(caps ?? null);
      const nextCaps = draftToAgentCapabilities({
        permissions: setAreaLevels(draft.permissions, change.levels),
      });
      const capsChanged = (await heldByCapabilities()) && !sameCaps(nextCaps);
      if (capsChanged) {
        const proposed = await agentLimitGate(
          actorId,
          target.agent.id,
          nextCaps
        );
        if (proposed)
          return {
            status: "proposed",
            proposalId: proposed.proposalId,
            described: describeAccessChange(
              before,
              { ...before, ...change.levels },
              { sameKey: true }
            ),
            ceilingRaised: null,
            rewiden: null,
            access: reading,
          };
      }
      await raiseFirst(change.levels, target.hostId);
      if (capsChanged)
        await applyAgentCapabilities({
          agentUserId: target.agent.id,
          capabilities: nextCaps,
          actorId,
        });
      for (const k of target.keys.filter((x) => keyIsLive(x, now))) {
        const grants = await liveGrantsOf(k.id);
        if (grants === null) continue;
        const next = keyGrantsAt(grants, change.levels);
        if (next.length === 0) continue;
        await replaceKeyGrants({ keyId: k.id, grants: next, actorId });
      }
      break;
    }

    case "computer": {
      if (change.kind !== "areas") break;
      const live = target.keys.filter((k) => keyIsLive(k, now));
      let written = 0;
      for (const k of live) {
        const grants = await liveGrantsOf(k.id);
        if (grants === null) continue;
        const next = keyGrantsAt(grants, change.levels);
        if (next.length === 0) continue;
        await replaceKeyGrants({ keyId: k.id, grants: next, actorId });
        written++;
      }
      if (written === 0)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This computer holds no working key to change. Reconnect it first.",
        });
      // Widened areas: offer its agents the same, once (never silently).
      const widened: AreaLevelInput = {};
      for (const [id, level] of Object.entries(change.levels) as [
        AccessAreaId,
        AreaLevel,
      ][])
        if (levelAbove(level, before[id] ?? "none")) widened[id] = level;
      if (Object.keys(widened).length > 0) {
        const hosted = await db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(eq(users.hostUserId, target.machine.id));
        const held: { id: string; name: string }[] = [];
        for (const a of hosted) {
          try {
            const r = (
              await loadHolderAccess({ kind: "agent", id: a.id }, actorId, now)
            ).reading;
            const lower = Object.entries(widened).some(([id, level]) =>
              levelAbove(
                level as AreaLevel,
                r.areas.find((x) => x.area === id)?.level ?? "none"
              )
            );
            if (lower) held.push({ id: a.id, name: a.name ?? "Agent" });
          } catch {
            // An agent this person may not change is not offered.
          }
        }
        if (held.length > 0) rewiden = { agents: held, levels: widened };
      }
      break;
    }
  }

  const after = (await loadHolderAccess(args.ref, actorId, now, args.locale))
    .reading;
  return {
    status: "applied",
    proposalId: null,
    described: describeAccessChange(before, levelsOfReading(after), {
      ceilingRaise: raised.value,
      sameKey: true,
    }),
    ceilingRaised: raised.value,
    rewiden,
    access: after,
  };
}

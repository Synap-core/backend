/**
 * Change a kind's SCOPE — the agent door to `scope` / `allowedWorkspaceIds` /
 * `entityScope` (D13, ticket 65e145cc).
 *
 * The human door has always existed: tRPC `profiles.update`, gated on the
 * profile's owner (or pod admin for a pod-owned kind). Agents had none —
 * `synap_define_kind` is slug-idempotent and never rewrites a stored kind — so
 * a workspace-scoped kind that another space needed could not even be asked
 * for.
 *
 * NOTHING is re-implemented here. The door resolves the kind in the acting
 * workspace (the same `resolveProfile` the procedure uses), files the change
 * through `checkPermissionOrPropose` (`profile/change_scope`, ADMIN-floored and
 * `forcePropose`d — an agent ALWAYS proposes), and a granted human call goes
 * straight to `profilesRouter.update`. Approval replays that same procedure as
 * the approver (`routers/proposals/executors/profile.ts`), so the owner /
 * pod-admin gate, the grant revocation on leaving "shared", the grants on
 * entering it and the cache invalidation all run in ONE place.
 *
 * What a change does NOT do: existing records keep their `workspaceId`
 * (`entityScope: "pod"` affects new records only), and twin kinds stay twins.
 *
 * THE KIND'S NEAR-TWIN POSTURE rides the same door (founder decision
 * a74280cf): `aiPosture.nearTwin` (`@synap-core/types/profiles/ai-posture`)
 * is a kind-level setting of `profiles.update` like its scope, so an agent
 * proposes it here and the person approves it in one step. Only the
 * `nearTwin` key is written: the approval MERGES it into the kind's posture as
 * it stands then, so another posture key changed meanwhile is kept.
 */

import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  profiles,
  ProfileResolutionService,
  resolveEntityScope,
} from "@synap/database";
import { createHubProtocolCallerContext } from "../../routers/hub-protocol/utils.js";
import { profilesRouter } from "../../routers/profiles.js";
import {
  checkPermissionOrPropose,
  proposedMessageFor,
} from "../../utils/permission-check.js";
import type { WorkspaceOpsActor } from "../workspace-ops-doors.js";
import {
  readNearTwinPosture,
  withNearTwin,
  type AiPosture,
  type NearTwinPosture,
} from "@synap-core/types/profiles/ai-posture";

export interface ChangeKindScopeInput {
  profileId: string;
  /** `shared` makes the kind resolvable in granted spaces; `workspace` pins it home. */
  scope?: "shared" | "workspace";
  /** With `scope: "shared"`: the extra spaces granted access (home is always kept). */
  allowedWorkspaceIds?: string[];
  /** Whether NEW records of this kind are pod-wide or stay in one space. */
  entityScope?: "pod" | "workspace";
  /**
   * The kind's AI posture: only `nearTwin` is read (null removes it). Any
   * other key is refused: the rest of the posture has no agent door.
   */
  aiPosture?: { nearTwin: NearTwinPosture | null };
  /** The acting lens; omitted ⇒ the kind's home workspace. */
  workspaceId?: string;
  reasoning?: string;
}

export type ChangeKindScopeResult =
  | {
      status: "proposed";
      proposalId: string;
      proposalType?: string;
      message: string;
    }
  | { status: "unchanged"; message: string }
  | {
      status: "updated";
      profile: { id: string; slug: string; scope: string; entityScope: string };
    };

export async function changeKindScope(
  actor: WorkspaceOpsActor,
  input: ChangeKindScopeInput
): Promise<ChangeKindScopeResult> {
  if (
    input.scope === undefined &&
    input.entityScope === undefined &&
    input.allowedWorkspaceIds === undefined &&
    input.aiPosture === undefined
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Provide scope, allowedWorkspaceIds, entityScope and/or aiPosture",
    });
  }
  const nearTwin = readNearTwinInput(input.aiPosture);
  // `profiles.update` grants `allowedWorkspaceIds` only while setting
  // `shared` — anything else would be a silent no-op on approval.
  if (input.allowedWorkspaceIds?.length && input.scope !== "shared") {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        'allowedWorkspaceIds needs scope: "shared". To share an already-shared kind with one more space, use grant_profile_access.',
    });
  }

  let actingWorkspaceId = input.workspaceId ?? null;
  if (!actingWorkspaceId) {
    const [row] = await db
      .select({ workspaceId: profiles.workspaceId })
      .from(profiles)
      .where(eq(profiles.id, input.profileId))
      .limit(1);
    actingWorkspaceId = row?.workspaceId ?? null;
  }
  if (!actingWorkspaceId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This kind has no home space: pass workspaceId (the space you act in).",
    });
  }

  const existing = await new ProfileResolutionService(db).resolveProfile(
    input.profileId,
    actor.userId,
    actingWorkspaceId
  );
  if (!existing) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: `Profile not found: ${input.profileId}`,
    });
  }

  const scopeChanges =
    input.scope !== undefined && input.scope !== existing.scope;
  const entityScopeChanges =
    input.entityScope !== undefined &&
    input.entityScope !== existing.entityScope;
  const grants = (input.allowedWorkspaceIds ?? []).filter(
    (id) => id !== existing.workspaceId
  );
  const currentPosture =
    (existing as { aiPosture?: AiPosture | null }).aiPosture ?? null;
  // Compared key-order blind: a jsonb column hands keys back reordered.
  const postureChanges =
    nearTwin !== undefined &&
    canonicalJson(currentPosture?.nearTwin ?? null) !== canonicalJson(nearTwin);
  if (
    !scopeChanges &&
    !entityScopeChanges &&
    grants.length === 0 &&
    !postureChanges
  ) {
    return {
      status: "unchanged",
      message: `Kind "${existing.slug}" already has that scope and posture.`,
    };
  }

  // A role is workspace-scoped by definition, and the profile repository
  // refuses `role` + `pod` (`resolveEntityScope`). Refused HERE, before the
  // gate, so it never waits in the queue only to fail when it is approved
  // (proposal ffd8a217, `proof-point`, failed at approve 2026-10-29).
  if (entityScopeChanges && input.entityScope === "pod") {
    try {
      resolveEntityScope(
        existing.slug,
        existing.profileKind as "kind" | "role" | undefined,
        "pod"
      );
    } catch (err) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // A call that changes ONLY the posture is its own action (finding
  // f80571bf): how AI treats a kind is not a scope change, so it is not
  // withheld from AI keys and its card reads as what it is. Anything that
  // touches the scope, grants or placement stays `change_scope`.
  const postureOnly =
    postureChanges &&
    !scopeChanges &&
    !entityScopeChanges &&
    grants.length === 0;
  const perm = await checkPermissionOrPropose({
    userId: actor.userId,
    agentUserId: actor.agentUserId ?? undefined,
    workspaceId: actingWorkspaceId,
    subjectType: "profile",
    action: postureOnly ? "change_posture" : "change_scope",
    // Which spaces see a kind, and how AI treats it, are the person's call —
    // never auto-applied for an agent, whatever a rule says (honoured on the
    // AI paths only).
    forcePropose: true,
    reasoning: input.reasoning,
    data: {
      profileId: existing.id,
      slug: existing.slug,
      displayName: existing.displayName,
      ...(scopeChanges
        ? { scope: input.scope, fromScope: existing.scope }
        : {}),
      ...(grants.length > 0 ? { allowedWorkspaceIds: grants } : {}),
      ...(entityScopeChanges
        ? {
            entityScope: input.entityScope,
            fromEntityScope: existing.entityScope,
          }
        : {}),
      ...(postureChanges
        ? {
            aiPosture: { nearTwin: nearTwin ?? null },
            fromAiPosture: { nearTwin: currentPosture?.nearTwin ?? null },
          }
        : {}),
    },
  });
  if ("denied" in perm && perm.denied) {
    throw new TRPCError({ code: "FORBIDDEN", message: perm.reason });
  }
  if ("granted" in perm && !perm.granted) {
    return {
      status: "proposed",
      proposalId: perm.proposalId,
      proposalType: perm.proposalType,
      message: proposedMessageFor(
        perm.proposalType,
        postureOnly
          ? "Changing how AI treats this kind requires approval."
          : "Changing which spaces see this kind requires approval."
      ),
    };
  }

  const ctx = await createHubProtocolCallerContext(
    actor.userId,
    actor.scopes,
    actingWorkspaceId,
    undefined,
    actor.sessionId ?? null,
    actor.agentUserId ?? null,
    actor.keyType ?? null,
    actor.keyWorkspaceId ?? null
  );
  const { profile } = await profilesRouter.createCaller(ctx).update({
    id: existing.id,
    ...(scopeChanges || grants.length > 0 ? { scope: input.scope } : {}),
    ...(grants.length > 0 ? { allowedWorkspaceIds: grants } : {}),
    ...(entityScopeChanges ? { entityScope: input.entityScope } : {}),
    ...(postureChanges
      ? { aiPosture: withNearTwin(currentPosture, nearTwin ?? null) }
      : {}),
  });
  return {
    status: "updated",
    profile: {
      id: profile.id,
      slug: profile.slug,
      scope: profile.scope,
      entityScope: profile.entityScope,
    },
  };
}

/**
 * The `nearTwin` an input asks for: undefined when it names none, null to
 * remove it, else a posture `readNearTwinPosture` can read (refused
 * otherwise, before the gate, so nothing unapprovable is filed).
 */
function readNearTwinInput(
  aiPosture: ChangeKindScopeInput["aiPosture"]
): NearTwinPosture | null | undefined {
  if (aiPosture === undefined) return undefined;
  const keys = Object.keys(aiPosture ?? {});
  if (
    keys.some((k) => k !== "nearTwin") ||
    !("nearTwin" in (aiPosture ?? {}))
  ) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "aiPosture takes only nearTwin here ({refuseAt, adviseAt, logFrom?, refuseOntoCategories?, bodyChars?, appendTo?}, or null to remove it).",
    });
  }
  if (aiPosture.nearTwin === null) return null;
  if (!readNearTwinPosture({ nearTwin: aiPosture.nearTwin })) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "aiPosture.nearTwin needs refuseAt and adviseAt between 0 and 1, adviseAt not above refuseAt.",
    });
  }
  return aiPosture.nearTwin;
}

/** JSON with object keys sorted at every level: equal values, equal strings. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0
          )
        )
      : v
  );
}

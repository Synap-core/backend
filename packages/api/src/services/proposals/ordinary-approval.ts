/**
 * ORDINARY APPROVAL IN THE APP (founder, 29 Dec 2026).
 *
 * A pod app the person signs in to (acting as the person) and a pod admin
 * marked TRUSTED may let the person approve an ORDINARY request with one tap
 * inside the app, with no pod page. Anything that leaves the pod, deletes, or
 * gives access keeps the pod's own confirm sheet. This narrows the 20 Dec 2026
 * decision "Trust this app lets the app open the sheet, not approve": the
 * review verbs are still cut from every non-Synap app's token
 * (`appSignInReach` rule 3), and this is a SEPARATE, narrower right
 * (`proposal.approve_ordinary`) with its own door
 * (`routers/proposals/approve-in-app.ts`).
 *
 * ONE function decides, for both the approve door and the read that tells the
 * app in advance (`decidableHere`): {@link ordinaryApprovalVerdict}. DEFAULT
 * DENY: it answers `ok` only when ALL hold.
 *
 *   caller    the request is the app's PERSON token (the grant names the app, no
 *             agent acts: `appSignInPublicId`), of a live pod-app connection that is the
 *             person's own and is not a Synap app (their apps are unchanged)
 *   trust     a pod admin trusts this app NOW, for the document the pod holds
 *             now (`podAppTrusted`: lapses on a changed document)
 *   grant     the connection holds `proposal.approve_ordinary` on this
 *             proposal's own space (D3 fence, as every decision door)
 *   shape     {@link isOrdinaryShape}: only creating or updating ordinary
 *             records / documents, no pinning elsewhere, undoable
 *   classes   not sensitive (`SENSITIVE_APPROVALS`, read WITHOUT the pod's
 *             switched-off rows), not filed as the person, no page-only reason
 *   undo      the pod's own undo planner says it can be undone
 *   authority the person may decide this proposal themselves
 *
 * STARTING A PLAYBOOK (`playbook/run`) is a separate branch, not a sixth door:
 * {@link ORDINARY_DOORS} and every check of the five are untouched. Its shape
 * is `isOrdinaryRunShape`, and `isOrdinaryRun` reads the playbook it names
 * (`ordinary-run.ts` says what approving a run does, and why only a run of
 * Synap AI that can neither reach outside nor be handed on qualifies). UNDO IS
 * NOT ASKED OF IT: the undo planner puts records back, and a started run is not
 * a record. In its place, everything a tap can start must be harmless to have
 * started: one run, stoppable from its page, whose every change to a record
 * goes through the pod's own rules for agents, and that sends, deletes, pays
 * and shares nothing. It stays `disruptive` in the pod's tables.
 *
 * Reuses, never re-lists: `REVERSIBILITY_DOOR_CLASS` (reversible) and
 * `GATE_DOOR_REACH` (internal) for the single-proposal doors,
 * `wouldBeRevertable` for undo, `sensitiveApprovalReason` for presence,
 * `proposalPageOnlyReason`, `computeCanReviewApproval`. What this module adds
 * is only the two narrowing choices that no existing class names: the five
 * doors ({@link ORDINARY_DOORS}) and the payload keys that are plain content.
 *
 * A proposal type nobody classified is refused until someone does: the shape
 * test reads the two tables by key, and a key missing from either is not
 * ordinary (tripwire `ordinary-approval-one-door`).
 */

import { extractIdentitySignals, getRequestGrant } from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import {
  GATE_DOOR_REACH,
  REVERSIBILITY_DOOR_CLASS,
} from "@synap/governance-policy";
import { sensitiveApprovalReason } from "@synap-core/types/presence";
import {
  isCompositeProposalData,
  proposalPageOnlyReason,
} from "@synap-core/types/proposals";

import { withProposalTargetPlace } from "../../access/proposal-target-place.js";
import { appSignInPublicId } from "../app-sign-in-policy.js";
import { isSynapApp } from "../../routers/oauth/config.js";
import {
  loadPersonTokenApp,
  podAppTrusted,
} from "../../routers/oauth/app-client.js";
import { wouldBeRevertable } from "../../routers/proposals/revert.js";
import {
  assertMayDecideProposal,
  computeCanReviewApproval,
} from "../../routers/proposals/review-authority.js";
import {
  isOrdinaryRun,
  isOrdinaryRunShape,
  isRunDoor,
} from "./ordinary-run.js";

/** The permission a connection must hold, in each space, for this lane. */
export const ORDINARY_APPROVAL_PERMISSION = "proposal.approve_ordinary";

/** The typed refusal's code: the app must open the pod's confirm sheet. */
export const OPEN_THE_SHEET = "OPEN_THE_SHEET" as const;

/** Why it is not decidable here (for logs and tests; the app reads only the code). */
export type OrdinaryRefusal =
  | "not_an_app_person"
  | "not_pending"
  | "not_ordinary"
  | "needs_presence"
  | "needs_its_page"
  | "not_undoable"
  | "run_needs_the_sheet"
  | "not_granted_here"
  | "app_not_trusted"
  | "not_yours_to_decide";

/**
 * The doors the lane may ever approve: creating or updating an ordinary
 * record, creating or editing a document's text. The product's choice; each
 * must ALSO be `reversible` and `internal` in the pod's own tables, and
 * undoable by its planner (checked in the verdict, pinned by tripwire
 * `ordinary-approval-one-door`), so a reclassified door falls out of it.
 */
export const ORDINARY_DOORS: ReadonlySet<string> = new Set([
  "entity/create",
  "entity/update",
  "document/create",
  "document/update",
  "document/section_update",
]);

/**
 * The payload keys of a single proposal that are plain content. Any other key
 * (`global`, `sourceFile`, `projectId`, `targetWorkspaceId`, a `visibleTo`...)
 * makes it not ordinary: an unknown key is never waved through.
 */
const ORDINARY_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  "id",
  "entityId",
  "documentId",
  "profileSlug",
  "title",
  "name",
  "description",
  "properties",
  "content",
  "ops",
  "baseRevision",
  "baseVersion",
  "resolvedWorkspaceId",
]);

/** The keys of one composite `create_entity` op that are plain content. */
const ORDINARY_CREATE_OP_KEYS: ReadonlySet<string> = new Set([
  "op",
  "ref",
  "profileSlug",
  "title",
  "description",
  "properties",
  "content",
]);

/** A composite this large is applied by the background job, never in a tap. */
const ORDINARY_COMPOSITE_MAX_OPS = 25;

/**
 * Would this create carry a STRONG identity signal (email, phone, a profile or
 * site URL)? `entities.create` then MERGES it onto a matching existing record
 * and fills its empty fields, and the approval records nothing to undo
 * (`materialized: {}`, executors/entity.ts: "revert can never delete a row this
 * proposal did not create"). Such a create changes an existing record in a way
 * the pod cannot put back, so it is not ordinary. The same signals the create
 * door itself reads (`extractIdentitySignals`); a create with none cannot merge.
 */
function mayMergeOntoExisting(
  profileSlug: unknown,
  properties: unknown
): boolean {
  const props = asBag(properties);
  return (
    !!props &&
    extractIdentitySignals(props, {
      kind: typeof profileSlug === "string" ? profileSlug : null,
    }).length > 0
  );
}

/** The proposal fields the verdict reads (a stored row fits). */
export interface OrdinaryProposalRow {
  id: string;
  status: string;
  workspaceId: string | null;
  targetType: string;
  targetId: string | null;
  proposalType: string;
  data: unknown;
  agentUserId?: string | null;
  sessionId: string | null;
  projectId?: string | null;
}

const asBag = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;

/**
 * Is this proposal's SHAPE only creating or updating ordinary records or
 * their documents, in the space it was filed for? Pure. A mixed batch (one op
 * outside the list) and an unknown type are not ordinary.
 */
export function isOrdinaryShape(p: OrdinaryProposalRow): boolean {
  const data = asBag(p.data);
  if (!data) return false;
  if (isCompositeProposalData(p.data as never)) {
    const ops = (data.operations ?? []) as unknown[];
    return (
      ops.length <= ORDINARY_COMPOSITE_MAX_OPS &&
      ops.every((raw) => {
        const op = asBag(raw);
        return (
          !!op &&
          op.op === "create_entity" &&
          Object.keys(op).every((k) => ORDINARY_CREATE_OP_KEYS.has(k)) &&
          !mayMergeOntoExisting(op.profileSlug, op.properties)
        );
      })
    );
  }
  const door = `${p.targetType}/${p.proposalType}`;
  // Reversible AND inside the pod's own records: the two existing classes.
  // A door missing from either table is NOT ordinary.
  if (
    !ORDINARY_DOORS.has(door) ||
    (REVERSIBILITY_DOOR_CLASS as Record<string, string>)[door] !==
      "reversible" ||
    (GATE_DOOR_REACH as Record<string, string>)[door] !== "internal"
  ) {
    return false;
  }
  const inner = asBag(data.data) ?? data;
  if (!Object.keys(inner).every((k) => ORDINARY_PAYLOAD_KEYS.has(k))) {
    return false;
  }
  // A create that could merge onto an existing record is not undoable.
  if (
    p.proposalType === "create" &&
    p.targetType === "entity" &&
    mayMergeOntoExisting(inner.profileSlug, inner.properties)
  ) {
    return false;
  }
  // It lands where it was filed, never in another space.
  const landing = inner.resolvedWorkspaceId;
  return landing === undefined || landing === p.workspaceId;
}

/** The connection a request is, when it is a person's app token. */
export interface OrdinaryCaller {
  clientId: string;
  appName: string;
}

/**
 * The app connection behind this request, or a refusal. The cheap checks
 * come first, so a request that is not an app's person token costs no read.
 */
export async function ordinaryCallerOf(
  ctx: { agentUserId?: string | null },
  userId: string
): Promise<
  { ok: true; caller: OrdinaryCaller } | { ok: false; why: OrdinaryRefusal }
> {
  // The ONE reading of "an app's person token": the grant names an app and no
  // agent acts (`appSignInPublicId`, as the write source and the approve-own-AI
  // policy read it). An app's own agent key always carries its acting agent.
  const publicId = appSignInPublicId();
  if (ctx.agentUserId || !publicId) {
    return { ok: false, why: "not_an_app_person" };
  }
  const app = await loadPersonTokenApp(publicId);
  if (
    !app ||
    app.mode !== "oauth" ||
    !app.oauthClientId ||
    isSynapApp(app.oauthClientId) ||
    app.ownerUserId !== userId
  ) {
    return { ok: false, why: "not_an_app_person" };
  }
  if (!(await podAppTrusted(app.oauthClientId))) {
    return { ok: false, why: "app_not_trusted" };
  }
  return {
    ok: true,
    caller: { clientId: app.oauthClientId, appName: app.name },
  };
}

/**
 * May the person approve THIS proposal inside the app, with one tap?
 * The only function that answers; the door and the read both call it.
 */
export async function ordinaryApprovalVerdict(args: {
  proposal: OrdinaryProposalRow;
  userId: string;
  ctx: { agentUserId?: string | null };
  roster: boolean;
}): Promise<
  { ok: true; caller: OrdinaryCaller } | { ok: false; why: OrdinaryRefusal }
> {
  const { proposal: p } = args;
  const refuse = (why: OrdinaryRefusal) => ({ ok: false as const, why });
  if (p.status !== ProposalStatus.PENDING) return refuse("not_pending");
  // A key grant is the fence every check below reads (a session has none),
  // and only an app's person token is this lane's caller: everyone else
  // leaves here, before any read.
  if (!getRequestGrant() || !appSignInPublicId()) {
    return refuse("not_an_app_person");
  }
  const isRun = isRunDoor(p);
  if (!(isRun ? isOrdinaryRunShape(p) : isOrdinaryShape(p))) {
    return refuse("not_ordinary");
  }
  // Presence: the static list, WITHOUT the pod's switched-off rows (an admin
  // loosening a row never makes a sensitive approval a tap), and nothing the
  // CLI filed as the person.
  const data = asBag(p.data);
  if (
    sensitiveApprovalReason(p) !== null ||
    asBag(data?.data)?.asPerson === true ||
    data?.asPerson === true
  ) {
    return refuse("needs_presence");
  }
  if (proposalPageOnlyReason(p) !== null) return refuse("needs_its_page");
  // A run has nothing to put back (see the header): it answers to
  // `isOrdinaryRun` below instead. Every other door must be undoable.
  if (
    !isRun &&
    (!p.targetId ||
      !wouldBeRevertable({
        targetType: p.targetType,
        targetId: p.targetId,
        proposalType: p.proposalType,
        data: p.data,
      }))
  ) {
    return refuse("not_undoable");
  }
  // A pod-wide proposal is in no granted space: never here.
  if (!p.workspaceId) return refuse("not_granted_here");
  const placed = await withProposalTargetPlace(p);
  try {
    assertMayDecideProposal("approve_ordinary", "approve", getRequestGrant(), {
      workspaceId: p.workspaceId,
      targetProjectIds: placed.targetProjectIds,
      targetId: p.targetId,
    });
  } catch {
    return refuse("not_granted_here");
  }
  const caller = await ordinaryCallerOf(args.ctx, args.userId);
  if (!caller.ok) return caller;
  const { allowed } = await computeCanReviewApproval({
    proposal: p,
    userId: args.userId,
    roster: args.roster,
    purpose: "approve",
    actingAgentUserId: null,
  });
  if (!allowed) return refuse("not_yours_to_decide");
  // Last, because it reads the playbook: what this run could reach.
  if (isRun && !(await isOrdinaryRun(p, args.userId))) {
    return refuse("run_needs_the_sheet");
  }
  return caller;
}

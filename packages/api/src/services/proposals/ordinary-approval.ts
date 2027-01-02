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
 *             now (`podAppTrustNow`: lapses on a changed document)
 *   grant     the connection holds `proposal.approve_ordinary` on this
 *             proposal's own space (D3 fence, as every decision door)
 *   shape     {@link isOrdinaryShape}: only creating or updating ordinary
 *             records / documents, no pinning elsewhere, undoable, and
 *             nothing beside the change that the approval would also read
 *             (no claim on a session's expected output); a batch of new
 *             records only under {@link ORDINARY_BATCH_DOORS}; a document
 *             the approval links only when it is this capture's own raw text
 *   fields    {@link changesOnlyWhatWasJudged}: every property name is a field
 *             of the record's kind, so the approval writes it under that name;
 *             a create names no existing record and joins no project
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
 * LETTING A PROCESS GO ON (`focus_session/playbook.stage_gate`, founder,
 * 31 Dec 2026) is a branch of the same kind: `ordinary-step.ts` says what
 * passing a step does, and asks of the run and its playbook what a tapped run
 * asks. Undo is not asked of it, for the same reason.
 *
 * A SIMPLE IMPORT (`entity/import.graph`, same day) is the third: records of
 * the space it was filed for and links from them (`ordinary-import.ts`). It
 * creates records, so undo IS asked of it.
 *
 * EVERY YES NAMES ONE KIND ({@link OrdinaryKind}), and a pod admin chose, per
 * trusted app, which kinds it may decide (founder, 1 Jan 2027): a kind whose
 * group is not in the trust's choice is refused (`turned_off_here`). The choice
 * only narrows: what no branch admits stays refused whatever it holds.
 *
 * REFUSING in the app ({@link inAppRefusalVerdict}): whoever may say yes with a
 * tap may say no with one. The same person, app, trust, space and authority
 * checks ({@link mayDecideHere}), bound to the revision the person saw, on a
 * pending request the app itself may read. It asks neither the ordinary shape,
 * nor undo, nor the choice of kinds, because a no applies nothing, with one
 * exception: a few requests HOLD something that a no throws away for good
 * ({@link aNoDestroys}), and those keep the pod's page.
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

import {
  and,
  documents,
  entities,
  eq,
  getDb,
  getRequestGrant,
  inArray,
  isNull,
  links,
  liveLinkWhere,
  ProfileResolutionService,
  resolveMaterializedEntityWorkspaceId,
  users,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { patternMatches, permits } from "@synap/governance-policy/grants";
import {
  GATE_DOOR_REACH,
  REVERSIBILITY_DOOR_CLASS,
} from "@synap/governance-policy";
import {
  APP_DECIDES_GROUP_OF_KIND,
  type AppDecidesGroup,
} from "@synap-core/types/app-decides";
import { sensitiveApprovalReason } from "@synap-core/types/presence";
import { isUuid } from "@synap-core/types/property-render";
import { hasAppliedItems } from "@synap-core/types/proposals/item-pack";
import {
  isCompositeProposalData,
  proposalPageOnlyReason,
} from "@synap-core/types/proposals";
import { PROPOSAL_KEPT_KEY } from "@synap-core/types/proposals/ended";

import { withProposalTargetPlace } from "../../access/proposal-target-place.js";
import { stagedSourceBlobFrom } from "../../utils/store-entity-source-blob.js";
import { capturePlanKey } from "../intake/record-structure-intake.js";
import { GOVERNANCE_DECISION_KEY } from "../../utils/proposal-governance-decision.js";
import { appSignInPublicId } from "../app-sign-in-policy.js";
import { isSynapApp } from "../../routers/oauth/config.js";
import {
  loadPersonTokenApp,
  podAppTrustNow,
} from "../../routers/oauth/app-client.js";
import { wouldBeRevertable } from "../../routers/proposals/revert.js";
import {
  assertMayDecideProposal,
  computeCanReviewApproval,
} from "../../routers/proposals/review-authority.js";
import {
  homesStayIn,
  isPlainCreateOp,
  mayMergeOntoExisting,
  ORDINARY_COMPOSITE_MAX_OPS,
} from "./ordinary-create-op.js";
import { joinsAProject } from "./ordinary-project.js";
import {
  isImportDoor,
  isOrdinaryImport,
  isOrdinaryImportShape,
} from "./ordinary-import.js";
import {
  isOrdinaryRun,
  isOrdinaryRunShape,
  isRunDoor,
} from "./ordinary-run.js";
import {
  isOrdinaryStep,
  isOrdinaryStepShape,
  isStepDoor,
} from "./ordinary-step.js";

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
  | "step_needs_the_sheet"
  | "import_needs_the_sheet"
  | "refusal_destroys"
  | "not_readable_here"
  | "not_granted_here"
  | "app_not_trusted"
  | "turned_off_here"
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
 * The doors a BATCH of new records may be filed under: the gate's own capture
 * (`entity/create`) and `capture.graph`. Every op must still be a plain create.
 */
export const ORDINARY_BATCH_DOORS: ReadonlySet<string> = new Set([
  "entity/create",
  "entity/capture.graph",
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

/**
 * What a filed request may carry BESIDE its change (the request envelope, or a
 * batch's siblings of `operations`): who asked and why, what the card shows,
 * and the pod's own marks. The approval reads keys here too, so any key not
 * listed makes the request not ordinary. {@link isOrdinarySibling} narrows
 * the ones whose VALUE decides what is applied.
 */
const ORDINARY_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  // The request envelope (`checkPermissionOrPropose`, the automation door).
  "requestId",
  "source",
  "sourceId",
  "workspaceId",
  "targetType",
  "targetId",
  "targetName",
  "changeType",
  "reasoning",
  "summary",
  "_summary",
  "policyReason",
  "correlationId",
  "requestedEventId",
  "previousData",
  "agentUserId",
  "authorshipMode",
  "automationRunId",
  // The pod's own marks: placement, session, a reopen, the rule that asked.
  "projectPlacement",
  "sessionSource",
  "sessionBoundBy",
  "sessionBindPending",
  PROPOSAL_KEPT_KEY,
  GOVERNANCE_DECISION_KEY,
  // A batch: its ops, where they came from and what the card shows.
  "operations",
  "graphSource",
  "idempotencyKey",
  "proposalProvenance",
  "requiredLinks",
  // Narrowed by value below.
  "sourceDocumentIds",
  "homes",
  "bindings",
  "dispositions",
  "duplicateCheck",
  "projectId",
]);

/** The keys a batch's request-shaped `data` may repeat under the envelope. */
const ORDINARY_BATCH_INNER_KEYS: ReadonlySet<string> = new Set([
  "operations",
  "source",
  "sourceDocumentIds",
]);

const isEmptyList = (v: unknown): boolean => Array.isArray(v) && v.length === 0;

const isIdList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((id) => typeof id === "string" && isUuid(id));

/** Is this one key beside the change harmless to approve unseen? */
function isOrdinarySibling(
  key: string,
  value: unknown,
  p: OrdinaryProposalRow
): boolean {
  if (!ORDINARY_ENVELOPE_KEYS.has(key)) return false;
  const emptyBag = (v: unknown) => {
    const bag = asBag(v);
    return !!bag && Object.keys(bag).length === 0;
  };
  switch (key) {
    // The approval links these documents to what it creates: which ones they
    // are is read in {@link changesOnlyWhatWasJudged}.
    case "sourceDocumentIds":
      return isIdList(value);
    // Where the records go: no project, and no space but the request's own.
    case "homes":
      return homesStayIn(value, p.workspaceId);
    // Binds a chat channel to a new record.
    case "bindings":
      return isEmptyList(value);
    // Drops or edits ops.
    case "dispositions":
      return emptyBag(value);
    // Its twins are kept beside the new record: the person reads them first.
    case "duplicateCheck": {
      const check = asBag(value);
      return check?.status === "clear" && isEmptyList(check.candidates);
    }
    // Files what is created into the project the request is filed in.
    case "projectId":
      return value === p.projectId;
    default:
      return true;
  }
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
  subjectUserId?: string | null;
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
  const besideIsOrdinary = () =>
    Object.entries(data).every(
      ([key, value]) => key === "data" || isOrdinarySibling(key, value, p)
    );
  if (isCompositeProposalData(p.data as never)) {
    const ops = (data.operations ?? []) as unknown[];
    const inner = data.data === undefined ? {} : asBag(data.data);
    return (
      ORDINARY_BATCH_DOORS.has(`${p.targetType}/${p.proposalType}`) &&
      besideIsOrdinary() &&
      !!inner &&
      Object.entries(inner).every(
        ([key, value]) =>
          ORDINARY_BATCH_INNER_KEYS.has(key) &&
          (key !== "sourceDocumentIds" || isIdList(value))
      ) &&
      ops.length <= ORDINARY_COMPOSITE_MAX_OPS &&
      ops.every((raw) => {
        const op = asBag(raw);
        return !!op && isPlainCreateOp(op, p.workspaceId);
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
  if (inner !== data && !besideIsOrdinary()) return false;
  if (!Object.keys(inner).every((k) => ORDINARY_PAYLOAD_KEYS.has(k))) {
    return false;
  }
  // The executor writes to the id the payload names: it is the one judged.
  if (inner.id !== undefined && inner.id !== p.targetId) return false;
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

/**
 * Is every one of these the raw text THIS capture stored? Read on the
 * documents' own rows, where the capture door marks them
 * (`intakeSource`): the session the request is filed in, and the key of the
 * very plan this request applies (`capturePlanKey`, the tie
 * `stageExecuteSources` itself uses; its day is not compared, a request may be
 * decided later). Owned by the person the request is for, who is the approver,
 * and not yet the source of any record.
 */
async function isThisCapturesRaw(
  p: OrdinaryProposalRow,
  userId: string,
  ids: string[]
): Promise<boolean> {
  if (!p.sessionId || p.subjectUserId !== userId) return false;
  const ops = asBag(p.data)?.operations;
  if (!Array.isArray(ops)) return false;
  const plan = capturePlanKey(ops, [])?.split(":")[2];
  if (!plan) return false;

  const db = await getDb();
  const rows = await db
    .select({ metadata: documents.metadata })
    .from(documents)
    .where(
      and(
        inArray(documents.id, ids),
        eq(documents.userId, userId),
        isNull(documents.deletedAt)
      )
    );
  const isRaw = (metadata: unknown) => {
    const source = asBag(asBag(metadata)?.intakeSource);
    const keys = source?.planKeys;
    return (
      source?.kind === "text" &&
      source.sessionId === p.sessionId &&
      Array.isArray(keys) &&
      keys.some((key) => String(key).split(":")[2] === plan)
    );
  };
  if (rows.length !== ids.length || !rows.every((r) => isRaw(r.metadata))) {
    return false;
  }
  const [already] = await db
    .select({ id: links.id })
    .from(links)
    .where(
      and(
        eq(links.fromType, "document"),
        inArray(links.fromId, ids),
        eq(links.linkType, "produced"),
        liveLinkWhere()
      )
    )
    .limit(1);
  return !already;
}

/**
 * The half of the shape that needs the pod: does the approval write exactly
 * the names judged, and does a create leave every existing record alone?
 *
 * The approval renames a near-miss property onto a field of the kind and makes
 * a field of an unknown one (`reconcileApprovedProperties`), so each name must
 * already be a field, read through the same kind and space the executor reads.
 * A create under an id that names a record lands on that record.
 *
 * And a document the approval links to what it creates is one this request's
 * own capture kept ({@link isThisCapturesRaw}). And a new record joins no
 * project: its members would read it.
 */
async function changesOnlyWhatWasJudged(
  p: OrdinaryProposalRow,
  userId: string
): Promise<boolean> {
  const data = asBag(p.data) ?? {};
  const db = await getDb();

  const linked = [
    ...new Set(
      [data, asBag(data.data)].flatMap(
        (bag) => (bag?.sourceDocumentIds as string[] | undefined) ?? []
      )
    ),
  ];
  if (linked.length > 0 && !(await isThisCapturesRaw(p, userId, linked))) {
    return false;
  }

  // A new record joins the request's project, or its session's.
  if (
    (isCompositeProposalData(p.data as never) ||
      (p.targetType === "entity" && p.proposalType === "create")) &&
    (await joinsAProject(db, p, userId))
  ) {
    return false;
  }

  const profiles = new ProfileResolutionService(db);

  const areFields = async (
    profileId: string,
    workspaceId: string | null,
    names: string[]
  ) => {
    const fields = new Set(
      (await profiles.getEffectiveProperties(profileId, workspaceId)).map(
        (f) => f.slug
      )
    );
    return names.every((name) => fields.has(name));
  };
  // `undefined` names nothing; anything but a plain object cannot be judged.
  const namesOf = (properties: unknown): string[] | null => {
    if (properties === undefined) return [];
    const bag = asBag(properties);
    return bag ? Object.keys(bag) : null;
  };
  const createsWithFields = async (
    profileSlug: unknown,
    properties: unknown,
    workspaceId: string | null
  ) => {
    const names = namesOf(properties);
    if (!names) return false;
    if (names.length === 0) return true;
    if (typeof profileSlug !== "string") return false;
    const kind = await profiles.resolveProfile(
      profileSlug,
      userId,
      workspaceId
    );
    // By its slug, so the identity signals were read for the kind applied.
    return (
      kind?.slug === profileSlug &&
      (await areFields(kind.id, workspaceId, names))
    );
  };

  if (isCompositeProposalData(p.data as never)) {
    for (const raw of data.operations as unknown[]) {
      const op = asBag(raw)!;
      if (
        !(await createsWithFields(op.profileSlug, op.properties, p.workspaceId))
      ) {
        return false;
      }
    }
    return true;
  }

  if (p.targetType !== "entity") return true;
  const inner = asBag(data.data) ?? data;
  const recordOf = async (id: string) =>
    (
      await db
        .select({
          profileId: entities.profileId,
          workspaceId: entities.workspaceId,
        })
        .from(entities)
        .where(eq(entities.id, id))
        .limit(1)
    )[0];

  if (p.proposalType === "create") {
    if (typeof inner.id === "string" && (await recordOf(inner.id))) {
      return false;
    }
    return createsWithFields(
      inner.profileSlug,
      inner.properties,
      resolveMaterializedEntityWorkspaceId(inner, p.workspaceId)
    );
  }

  const names = namesOf(inner.properties);
  if (!names) return false;
  if (names.length === 0) return true;
  const record = p.targetId ? await recordOf(p.targetId) : undefined;
  return (
    !!record?.profileId &&
    areFields(record.profileId, p.workspaceId ?? record.workspaceId, names)
  );
}

/** The connection a request is, when it is a person's app token. */
export interface OrdinaryCaller {
  clientId: string;
  appName: string;
  /** What a pod admin lets people approve inside this app, now. */
  decides: readonly AppDecidesGroup[];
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
  const trust = await podAppTrustNow(app.oauthClientId);
  if (!trust) return { ok: false, why: "app_not_trusted" };
  return {
    ok: true,
    caller: {
      clientId: app.oauthClientId,
      appName: app.name,
      decides: trust.decides,
    },
  };
}

/**
 * What an admitted request is, one name each, returned with every yes: what
 * the choice of the kinds an app may decide narrows by
 * (`APP_DECIDES_GROUP_OF_KIND`).
 */
export const ORDINARY_KINDS = [
  "records",
  "documents",
  "runs",
  "steps",
  "imports",
] as const;
export type OrdinaryKind = (typeof ORDINARY_KINDS)[number];

/**
 * The one kind of a request, by its door. Said of any request: it admits
 * nothing (a batch of creates is `records`, whatever door filed it).
 */
export function ordinaryKindOf(
  p: Pick<OrdinaryProposalRow, "targetType" | "proposalType" | "data">
): OrdinaryKind {
  if (isRunDoor(p)) return "runs";
  if (isStepDoor(p)) return "steps";
  if (isImportDoor(p)) return "imports";
  return p.targetType === "document" &&
    !isCompositeProposalData(p.data as never)
    ? "documents"
    : "records";
}

/**
 * The group a pod admin's choice holds this request by: its kind's, and
 * "imports" for a batch that adds several records, whatever door filed it.
 */
function groupOfRequest(
  kind: OrdinaryKind,
  p: Pick<OrdinaryProposalRow, "data">
): AppDecidesGroup {
  const ops = asBag(p.data)?.operations;
  return kind === "records" && Array.isArray(ops) && ops.length > 1
    ? "imports"
    : APP_DECIDES_GROUP_OF_KIND[kind];
}

/** Everything a verdict is asked with. */
interface OrdinaryVerdictArgs {
  proposal: OrdinaryProposalRow;
  userId: string;
  ctx: { agentUserId?: string | null };
  roster: boolean;
}

/**
 * WHO and WHERE, the half a yes and a no share: the connection holds the
 * in-app right on this proposal's own space (D3), it is this person's own
 * connection of an app a pod admin trusts now, and the person may decide this
 * proposal themselves.
 */
async function mayDecideHere(
  args: OrdinaryVerdictArgs,
  purpose: "approve" | "reject"
): Promise<
  { ok: true; caller: OrdinaryCaller } | { ok: false; why: OrdinaryRefusal }
> {
  const { proposal: p } = args;
  // A pod-wide proposal is in no granted space: never here.
  if (!p.workspaceId) return { ok: false, why: "not_granted_here" };
  const grant = getRequestGrant();
  const placed = await withProposalTargetPlace(p);
  try {
    assertMayDecideProposal("approve_ordinary", purpose, grant, {
      workspaceId: p.workspaceId,
      targetProjectIds: placed.targetProjectIds,
      targetId: p.targetId,
    });
  } catch {
    return { ok: false, why: "not_granted_here" };
  }
  // What the app may not read, it does not refuse unseen.
  if (
    purpose === "reject" &&
    !grant?.scopes.some((s) =>
      permits(s, {
        subject: "proposal",
        action: "read",
        qualifier: null,
        workspaceId: p.workspaceId,
        entityId: p.targetId ?? null,
        projectIds: placed.targetProjectIds?.length
          ? [...placed.targetProjectIds]
          : null,
      })
    )
  ) {
    return { ok: false, why: "not_readable_here" };
  }
  const caller = await ordinaryCallerOf(args.ctx, args.userId);
  if (!caller.ok) return caller;
  const { allowed } = await computeCanReviewApproval({
    proposal: p,
    userId: args.userId,
    roster: args.roster,
    purpose,
    actingAgentUserId: null,
  });
  return allowed ? caller : { ok: false, why: "not_yours_to_decide" };
}

/**
 * Does saying no to this request destroy something? The reject door deletes a
 * file uploaded with it, forgets a stranger's answers to a public form and
 * drops the writes an agent is waiting on; a request that already applied some
 * of its items leaves them half done. Reopening brings none of that back.
 */
async function aNoDestroys(p: OrdinaryProposalRow): Promise<boolean> {
  if (`${p.targetType}/${p.proposalType}` === "agent/held_writes") return true;
  if (stagedSourceBlobFrom(p.data) || hasAppliedItems(p.data)) return true;
  if (!p.agentUserId) return false;
  // A public form files as its own agent (`scrubGuestPayloads` reads the same).
  const db = await getDb();
  const [filer] = await db
    .select({ agentType: users.agentType })
    .from(users)
    .where(eq(users.id, p.agentUserId))
    .limit(1);
  return !filer || (filer.agentType ?? "").startsWith("form:");
}

/**
 * Is this request an app's person token that may refuse ONLY with the in-app
 * right? Then the REST reject door takes this lane; any other key keeps the
 * plain one (`proposal.reject`).
 */
export function refusesWithATap(): boolean {
  const grant = getRequestGrant();
  if (!grant || !appSignInPublicId()) return false;
  const holds = (action: string) =>
    grant.scopes.some((s) =>
      s.permissions.some((perm) =>
        patternMatches(perm, { subject: "proposal", action })
      )
    );
  return !holds("reject") && holds("approve_ordinary");
}

/** May the person refuse THIS proposal inside the app, with one tap? */
export async function inAppRefusalVerdict(
  args: OrdinaryVerdictArgs
): Promise<
  { ok: true; caller: OrdinaryCaller } | { ok: false; why: OrdinaryRefusal }
> {
  const { proposal: p } = args;
  if (p.status !== ProposalStatus.PENDING) {
    return { ok: false, why: "not_pending" };
  }
  if (!getRequestGrant() || !appSignInPublicId()) {
    return { ok: false, why: "not_an_app_person" };
  }
  const decides = await mayDecideHere(args, "reject");
  if (!decides.ok) return decides;
  if (await aNoDestroys(p)) return { ok: false, why: "refusal_destroys" };
  return decides;
}

/**
 * May the person approve THIS proposal inside the app, with one tap?
 * The only function that answers; the door and the read both call it. A yes
 * names the request's one kind.
 */
export async function ordinaryApprovalVerdict(
  args: OrdinaryVerdictArgs
): Promise<
  | { ok: true; caller: OrdinaryCaller; kind: OrdinaryKind }
  | { ok: false; why: OrdinaryRefusal }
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
  // One branch per kind: a door with its own rule never falls to another's.
  const kind = ordinaryKindOf(p);
  const shaped =
    kind === "runs"
      ? isOrdinaryRunShape(p)
      : kind === "steps"
        ? isOrdinaryStepShape(p)
        : kind === "imports"
          ? isOrdinaryImportShape(p)
          : isOrdinaryShape(p);
  if (!shaped) return refuse("not_ordinary");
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
  // A run started, or let go on, has nothing to put back (see the header): it
  // answers to its own rule below instead. Every other door must be undoable.
  if (
    kind !== "runs" &&
    kind !== "steps" &&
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
  const decides = await mayDecideHere(args, "approve");
  if (!decides.ok) return decides;
  const group = groupOfRequest(kind, p);
  if (!decides.caller.decides.includes(group)) return refuse("turned_off_here");
  // These read the pod, so only a caller who may decide gets this far: what the
  // approval would write, what a run could reach, what an import would touch.
  if (
    (kind === "records" || kind === "documents") &&
    !(await changesOnlyWhatWasJudged(p, args.userId))
  ) {
    return refuse("not_ordinary");
  }
  if (kind === "runs" && !(await isOrdinaryRun(p, args.userId))) {
    return refuse("run_needs_the_sheet");
  }
  if (kind === "steps" && !(await isOrdinaryStep(p, args.userId))) {
    return refuse("step_needs_the_sheet");
  }
  if (kind === "imports" && !(await isOrdinaryImport(p, args.userId))) {
    return refuse("import_needs_the_sheet");
  }
  return { ...decides, kind };
}

/**
 * `personality/create | update | archive` — the approval half of an AGENT's
 * personality ask (`services/personalities/propose-personality.ts`, founder
 * decision 689e87e9). The agent only asked; the person who approves writes
 * it, through the ONE writer the person's own door uses
 * (`applyPersonalityUpsert` / `applyPersonalityArchive`), as themself.
 *
 * The write and the proposal's APPROVED mark are two statements. A retry after
 * a failed mark finds the row already as proposed: it is settled, not written
 * again and not refused.
 *
 * Three refusals, each leaving the proposal pending and writing nothing:
 *   1. a STALE edit: a field the edit covers changed since it was filed
 *      (`__editBase`, `assertUnchangedSinceBase`: CONFLICT), or the
 *      personality was archived or removed since;
 *   2. a create whose slug is now taken, live OR archived: never overwritten,
 *      never revived (CONFLICT);
 *   3. an approver who may not write it: a pod-wide one needs a pod admin, a
 *      personal one its owner — the agent's PERSON, never the agent
 *      (`assertMayWritePersonality` on the approver, FORBIDDEN).
 */

import { TRPCError } from "@trpc/server";
import { db, eq } from "@synap/database";
import { personalities, type PersonalityRow } from "@synap/database/schema";
import {
  registerProposalExecutor,
  type ProposalExecutorResult,
} from "../execution-registry.js";
import { reportApproved, storedProposalFields } from "./shared.js";
import {
  PersonalityWriteRefused,
  applyPersonalityArchive,
  applyPersonalityUpsert,
  assertMayWritePersonality,
  personalityAlreadyWritten,
  targetRow,
} from "../../../services/personalities/personalities.js";
import {
  assertUnchangedSinceBase,
  isEditBase,
} from "../../../services/proposals/edit-base.js";
import {
  isPersonalityProposalApproved,
  markPersonalityProposalApproved,
} from "../../../services/personalities/propose-personality.js";

type Act = "create" | "update" | "archive";

function refused(err: unknown): never {
  if (err instanceof PersonalityWriteRefused)
    throw new TRPCError({ code: err.code, message: err.message });
  throw err;
}

function conflict(message: string): never {
  throw new TRPCError({ code: "CONFLICT", message });
}

/** The scope the proposal names; anything else cannot be applied. */
function scopeOf(fields: Record<string, unknown>): "person" | "pod" {
  if (fields.scope === "person" || fields.scope === "pod") return fields.scope;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: "This personality proposal names no scope; it cannot be applied.",
  });
}

/**
 * Whose personality it is: a `person` one is the agent's PERSON's (the row's
 * `subjectUserId`), never the agent's; a `pod` one is no one's.
 */
function ownerOf(
  scope: "person" | "pod",
  proposal: { subjectUserId?: string | null; agentUserId: string | null }
): string | null {
  if (scope === "pod") return null;
  const owner = proposal.subjectUserId ?? null;
  if (!owner || owner === proposal.agentUserId)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "This personality proposal names no person to own it; an agent never owns a personality.",
    });
  return owner;
}

/** The row an edit or an archive names, as it stands now. */
async function namedRow(
  fields: Record<string, unknown>,
  scope: "person" | "pod",
  owner: string | null
): Promise<PersonalityRow> {
  const id = typeof fields.id === "string" ? fields.id : null;
  const [row] = id
    ? await db
        .select()
        .from(personalities)
        .where(eq(personalities.id, id))
        .limit(1)
    : [];
  // The row the proposal named, and still the one its slug and owner name.
  if (
    !row ||
    row.slug !== fields.slug ||
    row.scope !== scope ||
    (row.ownerUserId ?? null) !== owner
  )
    return conflict(
      "This personality no longer exists as it was proposed. Nothing was written."
    );
  return row;
}

async function apply(
  act: Act,
  fields: Record<string, unknown>,
  proposal: { subjectUserId?: string | null; agentUserId: string | null },
  approverId: string
): Promise<PersonalityRow> {
  const scope = scopeOf(fields);
  const owner = ownerOf(scope, proposal);
  // 3. The APPROVER may write it (a pod admin; the owner of a personal one).
  await assertMayWritePersonality(approverId, scope, owner).catch(refused);
  const { id: _id, __editBase, __before: _before, ...write } = fields;
  const payload = {
    ...write,
    scope,
    ownerUserId: owner,
  } as Parameters<typeof applyPersonalityUpsert>[0];

  if (act === "create") {
    // 2. A slug taken since it was filed, live or archived: never overwritten.
    const taken = await targetRow({
      slug: String(fields.slug ?? ""),
      scope,
      ownerUserId: owner,
    });
    if (taken && personalityAlreadyWritten(taken, payload)) return taken;
    if (taken)
      conflict(
        taken.archivedAt
          ? `An archived personality now holds "${taken.slug}". Nothing was written; restoring it is a person's choice.`
          : `A personality "${taken.slug}" was made since this was proposed. Nothing was written.`
      );
    return applyPersonalityUpsert(payload, approverId);
  }

  const row = await namedRow(fields, scope, owner);
  if (act === "archive") {
    await applyPersonalityArchive(
      { slug: row.slug, scope, ownerUserId: owner },
      approverId
    );
    return row;
  }

  // 1. A stale edit: archived since, or a field it covers moved.
  if (row.archivedAt)
    conflict(
      `"${row.slug}" was archived since this edit was proposed. Nothing was written.`
    );
  if (!isEditBase(__editBase))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This personality edit carries no base version; it cannot be applied safely.",
    });
  if (personalityAlreadyWritten(row, payload)) return row;
  assertUnchangedSinceBase("personality", row, __editBase);
  return applyPersonalityUpsert(payload, approverId);
}

type ExecuteContext = Parameters<
  Parameters<typeof registerProposalExecutor>[0]["execute"]
>[0];

/** Apply the approved ask as the approver, then settle the proposal. */
async function approve(
  act: Act,
  { proposal, userId, input, deps }: ExecuteContext
): Promise<ProposalExecutorResult> {
  if (await isPersonalityProposalApproved(input.proposalId))
    return { success: true, alreadyApproved: true };

  const row = await apply(
    act,
    storedProposalFields(proposal),
    proposal,
    userId
  );

  await markPersonalityProposalApproved({
    proposalId: input.proposalId,
    approverId: userId,
    data: proposal.data,
    personalityId: row.id,
  });
  reportApproved(deps, proposal, input.proposalId);
  deps.emitProposalReviewed(
    input.proposalId,
    proposal.workspaceId,
    "approved",
    userId
  );
  return {
    success: true,
    effect: { applied: "verified", rows: 1, subject: "personalities" },
  };
}

export function registerPersonalityExecutors(): void {
  registerProposalExecutor({
    key: "personality/create",
    execute: (ctx) => approve("create", ctx),
  });
  registerProposalExecutor({
    key: "personality/update",
    execute: (ctx) => approve("update", ctx),
  });
  registerProposalExecutor({
    key: "personality/archive",
    execute: (ctx) => approve("archive", ctx),
  });
}

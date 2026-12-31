/**
 * An AGENT proposes a personality (founder decision 689e87e9, 22 Dec 2026,
 * option A): create, edit or archive. A personality's instructions are prompt
 * text every agent that wears it follows, so an agent's write is ALWAYS a
 * proposal a person decides: the three doors (`personality/create | update |
 * archive`) are on the human-gate floor (`HUMAN_GATE_EVENT_KEYS`), which no
 * grant, rule, posture or optimistic pod (`@internal`) widens. A person's own
 * write stays direct on the signed-in tRPC door (`personalities.upsert` /
 * `archive`); this file serves the MCP tools and the Hub routes.
 *
 * THIS FILE NEVER WRITES `personalities`. It files through the gate
 * (`checkPermissionOrPropose`), and only the approval
 * (`routers/proposals/executors/personality.ts`) applies, through the one
 * writer the person's door uses (tripwire `personality-writes-person-only`).
 * A gate that answered "execute" for one of these doors would be a broken
 * floor: it is refused here, never applied.
 *
 * WHAT IS STORED (the approval replays it, the reading draws it):
 *   - every field the write sets, whole (an edit is merged onto the row as it
 *     stands, so the replay is the full shape the reviewer saw);
 *   - an edit's base (`__editBase`, `services/proposals/edit-base.ts`): the
 *     fingerprint of each field when it was filed; the approval refuses when
 *     any of them changed since;
 *   - the fields as they stood (`__before`, an edit or an archive): what the
 *     person compares against, and what an archive takes away.
 * `_`-prefixed keys are plumbing to the field grid (`changes.ts`).
 *
 * WHOSE IT IS: a `person` personality is the agent's PERSON's (the key's
 * person, `userId`), never the agent's; a `pod` one needs that person to be a
 * pod admin, as on the person's own door. Checked again on the APPROVER.
 */

import { checkPermissionOrPropose } from "../../utils/permission-check.js";
import { stableStringify } from "../../utils/stable-stringify.js";
import { editBaseOf } from "../proposals/edit-base.js";
import {
  PersonalitySlugSchema,
  PersonalityUpsertInputSchema,
  PersonalityWriteRefused,
  assertMayWritePersonality,
  targetRow,
  type PersonalityUpsertInput,
} from "./personalities.js";
import { db, eq, proposals, transitionProposal } from "@synap/database";
import { ProposalStatus, type PersonalityRow } from "@synap/database/schema";

/** The fields a write sets: an edit's base and its `__before` cover each one. */
export const PERSONALITY_WRITE_FIELDS = [
  "name",
  "icon",
  "description",
  "instructions",
  "skills",
  "contextRefs",
  "toolEmphasis",
  "modelTier",
  "writeMode",
  "worker",
] as const satisfies readonly (keyof PersonalityRow)[];

/** The row's write fields, as the stored `__before` and the replay read them. */
export function personalityWriteFields(
  row: PersonalityRow
): Record<(typeof PERSONALITY_WRITE_FIELDS)[number], unknown> {
  return Object.fromEntries(
    PERSONALITY_WRITE_FIELDS.map((f) => [f, row[f] ?? null])
  ) as Record<(typeof PERSONALITY_WRITE_FIELDS)[number], unknown>;
}

export type PersonalityProposalResult =
  | { status: "proposed"; proposalId: string; slug: string }
  | { status: "denied"; reason: string };

interface ProposeBase {
  /** The person the call acts for (the key's person). */
  userId: string;
  /** The asking agent. Required: a person writes on the signed-in door. */
  agentUserId: string | null | undefined;
  reasoning?: string | null;
  sessionId?: string | null;
}

const PERSON_DOOR =
  "A person changes a personality signed in, on the pod's Personalities page. This door files an agent's proposal, and needs an agent key.";

function requireAgent(agentUserId: string | null | undefined): string {
  if (!agentUserId) throw new PersonalityWriteRefused(PERSON_DOOR, "FORBIDDEN");
  return agentUserId;
}

/** The row `userId` names by slug and scope (their own, or the pod's). */
async function rowFor(
  userId: string,
  slug: string,
  scope: "person" | "pod"
): Promise<PersonalityRow | null> {
  return targetRow({
    slug: PersonalitySlugSchema.parse(slug),
    scope,
    ownerUserId: scope === "person" ? userId : null,
  });
}

/**
 * The gate's answer as the door's: proposed or denied. An "execute" answer is
 * a broken floor (`HUMAN_GATE_EVENT_KEYS`): refused, never applied.
 */
function outcome(
  perm: Awaited<ReturnType<typeof checkPermissionOrPropose>>,
  door: string,
  slug: string
): PersonalityProposalResult {
  if ("denied" in perm && perm.denied)
    return { status: "denied", reason: perm.reason };
  if ("proposalId" in perm)
    return { status: "proposed", proposalId: perm.proposalId, slug };
  throw new Error(
    `The gate answered "execute" for ${door}, which always waits for a person. Nothing was written.`
  );
}

/** An agent asks to make a personality that does not exist yet. */
export async function proposePersonalityCreate(
  input: ProposeBase & { personality: PersonalityUpsertInput }
): Promise<PersonalityProposalResult> {
  const agentUserId = requireAgent(input.agentUserId);
  const parsed = PersonalityUpsertInputSchema.parse(input.personality);
  await assertMayWritePersonality(input.userId, parsed.scope);
  const existing = await rowFor(input.userId, parsed.slug, parsed.scope);
  if (existing)
    throw new PersonalityWriteRefused(
      existing.archivedAt
        ? `An archived personality already holds "${parsed.slug}". A person restores it; pick another slug to make a new one.`
        : `A personality "${parsed.slug}" already exists. Propose an edit of it (update) instead.`,
      "CONFLICT"
    );
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId,
    subjectType: "personality",
    action: "create",
    // The key's grant never decides it: the person does (an agent asks).
    proposeBeyondGrant: true,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    data: { ...parsed },
  });
  return outcome(perm, "personality.create", parsed.slug);
}

/** What an edit may change: any write field; the rest is kept as it stands. */
export type PersonalityEditPatch = Partial<
  Omit<PersonalityUpsertInput, "slug" | "scope">
>;

/** An agent asks to edit a live personality (fields left out are kept). */
export async function proposePersonalityUpdate(
  input: ProposeBase & {
    slug: string;
    scope: "person" | "pod";
    patch: PersonalityEditPatch;
  }
): Promise<PersonalityProposalResult> {
  const agentUserId = requireAgent(input.agentUserId);
  await assertMayWritePersonality(input.userId, input.scope);
  const row = await rowFor(input.userId, input.slug, input.scope);
  if (!row || row.archivedAt)
    throw new PersonalityWriteRefused(
      `No live personality "${input.slug}" to edit.`,
      "NOT_FOUND"
    );
  const now = personalityWriteFields(row);
  const merged = PersonalityUpsertInputSchema.parse({
    ...now,
    ...Object.fromEntries(
      Object.entries(input.patch).filter(([, v]) => v !== undefined)
    ),
    slug: row.slug,
    scope: row.scope,
  });
  const changes = PERSONALITY_WRITE_FIELDS.filter(
    // Key order never counts: jsonb returns `{id,kind}`, the parse `{kind,id}`.
    (f) => stableStringify(merged[f] ?? null) !== stableStringify(now[f])
  );
  if (changes.length === 0)
    throw new PersonalityWriteRefused(
      `This edit changes nothing in "${row.slug}".`,
      "CONFLICT"
    );
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId,
    subjectType: "personality",
    action: "update",
    proposeBeyondGrant: true,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    data: {
      id: row.id,
      ...merged,
      __editBase: editBaseOf(row, PERSONALITY_WRITE_FIELDS),
      __before: now,
    },
  });
  return outcome(perm, "personality.update", row.slug);
}

/** An agent asks to archive a live personality (the row stays; restorable). */
export async function proposePersonalityArchive(
  input: ProposeBase & { slug: string; scope: "person" | "pod" }
): Promise<PersonalityProposalResult> {
  const agentUserId = requireAgent(input.agentUserId);
  await assertMayWritePersonality(input.userId, input.scope);
  const row = await rowFor(input.userId, input.slug, input.scope);
  if (!row || row.archivedAt)
    throw new PersonalityWriteRefused(
      `No live personality "${input.slug}" to archive.`,
      "NOT_FOUND"
    );
  const perm = await checkPermissionOrPropose({
    userId: input.userId,
    agentUserId,
    subjectType: "personality",
    action: "archive",
    proposeBeyondGrant: true,
    ...(input.reasoning ? { reasoning: input.reasoning } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    data: {
      id: row.id,
      slug: row.slug,
      scope: row.scope,
      name: row.name,
      __before: personalityWriteFields(row),
    },
  });
  return outcome(perm, "personality.archive", row.slug);
}

// ── The approval's bookkeeping (`executors/personality.ts`) ────────────────

/** The approval already ran: a re-approve writes nothing. */
export async function isPersonalityProposalApproved(
  proposalId: string
): Promise<boolean> {
  const [row] = await db
    .select({ status: proposals.status })
    .from(proposals)
    .where(eq(proposals.id, proposalId))
    .limit(1);
  return row?.status === ProposalStatus.APPROVED;
}

/** Settle an approved personality proposal, naming the row it wrote. */
export async function markPersonalityProposalApproved(input: {
  proposalId: string;
  approverId: string;
  data: unknown;
  personalityId: string;
}): Promise<void> {
  await transitionProposal(db, {
    to: ProposalStatus.APPROVED,
    set: {
      reviewedBy: input.approverId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
      data: {
        ...((input.data as Record<string, unknown>) ?? {}),
        materialized: { personalityId: input.personalityId },
      },
    },
    where: eq(proposals.id, input.proposalId),
  });
}

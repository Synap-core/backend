/**
 * An old space that several templates could have made: the pod cannot tell
 * which one updates it (`templateGuessOf`), so a person says it, once.
 *
 *   spacesToName       those spaces, each with the templates it may be.
 *   nameSpaceTemplate  records the one the person picked, and nothing else: no
 *                      template is applied. The update is then offered like any
 *                      other, and asks about what the space lacks.
 */
import { TRPCError } from "@trpc/server";
import {
  db,
  eq,
  isNull,
  workspaces,
  writeTemplateState,
  WorkspaceIdentityConflictError,
} from "@synap/database";
import type { SpaceToName } from "@synap-core/types/package-updates";

import {
  templateGuessOf,
  templatesOfSubtype,
} from "../template-apply/template-guess.js";

const columns = {
  id: workspaces.id,
  name: workspaces.name,
  settings: workspaces.settings,
  packageSlug: workspaces.packageSlug,
  provisioningProposalId: workspaces.provisioningProposalId,
};
type Row = Parameters<typeof templateGuessOf>[0] & { id: string; name: string };

function toName(space: Row): SpaceToName | null {
  const guess = templateGuessOf(space);
  return guess?.several
    ? {
        workspaceId: space.id,
        name: space.name,
        templates: templatesOfSubtype(guess.slug),
      }
    : null;
}

export async function spacesToName(
  readable: (workspaceId: string) => boolean
): Promise<SpaceToName[]> {
  const rows = await db
    .select(columns)
    .from(workspaces)
    .where(isNull(workspaces.archivedAt));
  return rows.filter((w) => readable(w.id)).flatMap((w) => toName(w) ?? []);
}

export async function nameSpaceTemplate(input: {
  userId: string;
  workspaceId: string;
  slug: string;
  readable: (workspaceId: string) => boolean;
}): Promise<void> {
  const [row] = input.readable(input.workspaceId)
    ? await db
        .select(columns)
        .from(workspaces)
        .where(eq(workspaces.id, input.workspaceId))
        .limit(1)
    : [];
  if (!row)
    throw new TRPCError({ code: "NOT_FOUND", message: "No such space." });
  if (!toName(row)?.templates.some((t) => t.slug === input.slug))
    throw new TRPCError({
      code: "CONFLICT",
      message: `"${row.name}" no longer waits for this choice. Nothing was changed.`,
    });
  try {
    await writeTemplateState(
      db,
      input.workspaceId,
      { slug: input.slug },
      { userId: input.userId }
    );
    // The trace an install leaves: without it the slug reads as a guess, and
    // the person is asked again.
    await db
      .update(workspaces)
      .set({ provisioningProposalId: input.slug })
      .where(eq(workspaces.id, input.workspaceId));
  } catch (err) {
    if (!(err instanceof WorkspaceIdentityConflictError)) throw err;
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "Another space already uses this template, and a template has one space. Nothing was changed.",
      cause: err,
    });
  }
}

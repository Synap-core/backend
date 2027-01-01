/**
 * THE TARGET OF AN EXPLICIT-TARGET EFFECT (R3), read once for every effect
 * that names one (`notify`, `resume`, `close_ask`, `run_flow`,
 * `start_playbook`): whose it is (the owner the effect acts for and the log
 * is filed under), its space, and its own name in the person's words (a
 * session's title, a goal's name, a question's label), never a type and an
 * id. Null when the target does not exist (any more): the effect then has
 * nothing to do.
 */
import {
  and,
  apiKeys,
  automationRuns,
  automations,
  db,
  entities,
  eq,
  focusSessions,
  isNull,
  playbookRuns,
  projectTracks,
} from "@synap/database";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import type { ExpectedOutput } from "@synap/playbooks";
import type { EffectTarget } from "@synap/jobs/utils/reaction-effects.js";

export interface EffectTargetFacts {
  ownerUserId: string;
  workspaceId: string | null;
  /** Its own name; null when it has none (the words then say "it"). */
  name: string | null;
}

/**
 * A slot target's two parts: its session and its key (`slotSubjectId`,
 * `<session id>/<slot key>`). Null for anything else. Pure.
 */
export function slotTargetParts(
  target: EffectTarget
): { sessionId: string; slotKey: string } | null {
  if (target.subjectType !== "slot") return null;
  const at = target.subjectId.indexOf("/");
  if (at <= 0 || at === target.subjectId.length - 1) return null;
  return {
    sessionId: target.subjectId.slice(0, at),
    slotKey: target.subjectId.slice(at + 1),
  };
}

/** The slot a key names in this list: by key first, then by label. Pure. */
export function slotNamed(
  outputs: readonly ExpectedOutput[],
  key: string
): ExpectedOutput | null {
  return (
    outputs.find((o) => o?.key === key) ??
    outputs.find((o) => o?.label === key) ??
    null
  );
}

export async function readEffectTarget(
  target: EffectTarget
): Promise<EffectTargetFacts | null> {
  switch (target.subjectType) {
    case "entity": {
      const [row] = await db
        .select({
          userId: entities.userId,
          workspaceId: entities.workspaceId,
          title: entities.title,
        })
        .from(entities)
        .where(
          and(eq(entities.id, target.subjectId), isNull(entities.deletedAt))
        )
        .limit(1);
      return row
        ? {
            ownerUserId: row.userId,
            workspaceId: row.workspaceId,
            name: row.title?.trim() || null,
          }
        : null;
    }
    case "track": {
      const [row] = await db
        .select({ userId: projectTracks.userId, name: projectTracks.name })
        .from(projectTracks)
        .where(eq(projectTracks.id, target.subjectId))
        .limit(1);
      return row
        ? {
            ownerUserId: row.userId,
            workspaceId: null,
            name: row.name?.trim() || null,
          }
        : null;
    }
    case "focus_session": {
      const [row] = await db
        .select({
          userId: focusSessions.userId,
          workspaceId: focusSessions.workspaceId,
          title: focusSessions.title,
          goal: focusSessions.goal,
        })
        .from(focusSessions)
        .where(eq(focusSessions.id, target.subjectId))
        .limit(1);
      return row
        ? {
            ownerUserId: row.userId,
            workspaceId: row.workspaceId,
            name: resolveSessionTitle(row) || null,
          }
        : null;
    }
    case "playbook_run": {
      const [row] = await db
        .select({
          createdBy: playbookRuns.createdBy,
          workspaceId: playbookRuns.workspaceId,
          sessionId: playbookRuns.sessionId,
        })
        .from(playbookRuns)
        .where(eq(playbookRuns.id, target.subjectId))
        .limit(1);
      if (!row) return null;
      const session = row.sessionId
        ? await readEffectTarget({
            subjectType: "focus_session",
            subjectId: row.sessionId,
          })
        : null;
      return {
        ownerUserId: session?.ownerUserId ?? row.createdBy,
        workspaceId: row.workspaceId,
        name: session?.name ?? null,
      };
    }
    case "slot": {
      const parts = slotTargetParts(target);
      if (!parts) return null;
      const [row] = await db
        .select({
          userId: focusSessions.userId,
          workspaceId: focusSessions.workspaceId,
          expectedOutputs: focusSessions.expectedOutputs,
        })
        .from(focusSessions)
        .where(eq(focusSessions.id, parts.sessionId))
        .limit(1);
      if (!row) return null;
      const slot = slotNamed(
        Array.isArray(row.expectedOutputs)
          ? (row.expectedOutputs as ExpectedOutput[])
          : [],
        parts.slotKey
      );
      return slot
        ? {
            ownerUserId: row.userId,
            workspaceId: row.workspaceId,
            name: slot.label?.trim() || null,
          }
        : null;
    }
    case "automation": {
      const [row] = await db
        .select({
          userId: automations.createdBy,
          workspaceId: automations.workspaceId,
          name: automations.name,
        })
        .from(automations)
        .where(eq(automations.id, target.subjectId))
        .limit(1);
      return row
        ? {
            ownerUserId: row.userId,
            workspaceId: row.workspaceId,
            name: row.name?.trim() || null,
          }
        : null;
    }
    case "automation_run": {
      const [row] = await db
        .select({
          userId: automations.createdBy,
          workspaceId: automationRuns.workspaceId,
          name: automations.name,
        })
        .from(automationRuns)
        .innerJoin(automations, eq(automations.id, automationRuns.automationId))
        .where(eq(automationRuns.id, target.subjectId))
        .limit(1);
      return row
        ? {
            ownerUserId: row.userId,
            workspaceId: row.workspaceId,
            name: row.name?.trim() || null,
          }
        : null;
    }
    case "apiKey": {
      // Its name and its person only: no key material is read.
      const [row] = await db
        .select({
          userId: apiKeys.userId,
          workspaceId: apiKeys.workspaceId,
          name: apiKeys.keyName,
        })
        .from(apiKeys)
        .where(eq(apiKeys.id, target.subjectId))
        .limit(1);
      return row
        ? {
            ownerUserId: row.userId,
            workspaceId: row.workspaceId,
            name: row.name?.trim() || null,
          }
        : null;
    }
    // A proposal is never an explicit-target effect's target yet; nor a link
    // (links plan L3: R3b's release_link effect reads its own target).
    case "proposal":
    case "link":
      return null;
  }
}

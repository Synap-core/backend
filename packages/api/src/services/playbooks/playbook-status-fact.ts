/**
 * THE ONE DOOR that owes `playbook.status_changed.completed`, in the SAME
 * transaction as the write of `playbooks.status` (`oweEvent`). Every writer of
 * that column calls it, and only for a status that really moved:
 *
 *   - `routers/playbooks.ts`: `update` (a `status` input) and `archive`;
 *   - `services/reversibility/safe-revert.ts`: an undone creation archives it;
 *   - `services/extensions/switch.ts`: a pack switched off pauses its playbooks,
 *     switched on resumes them.
 *
 * Creation is not a change (nothing was started yet). The fact carries the
 * playbook and the two statuses, no title or content. Its reader is
 * `builtin:left-playbook-retires-its-starts`.
 */
import { oweEvent, type OweExecutor, type OwedEvent } from "@synap/events";

export interface PlaybookStatusChange {
  playbookId: string;
  from: string;
  to: string;
}

export async function owePlaybookStatusChanges(
  tx: OweExecutor,
  input: {
    changes: readonly PlaybookStatusChange[];
    userId: string;
    workspaceId: string | null;
    agentUserId?: string | null;
  }
): Promise<OwedEvent[]> {
  const owed: OwedEvent[] = [];
  for (const c of input.changes) {
    if (c.from === c.to) continue;
    owed.push(
      await oweEvent(tx, {
        subjectType: "playbook",
        action: "status_changed",
        subjectId: c.playbookId,
        userId: input.userId,
        workspaceId: input.workspaceId,
        ...(input.agentUserId ? { agentUserId: input.agentUserId } : {}),
        data: {
          playbookId: c.playbookId,
          fromStatus: c.from,
          toStatus: c.to,
        },
        delivery: "full",
      })
    );
  }
  return owed;
}

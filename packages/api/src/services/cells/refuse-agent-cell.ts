/**
 * The refusal of the cell doors that never ask the permission check.
 *
 * The check (`checkPermissionOrPropose`) is the one judge of an agent's write,
 * as for a view or a document: granted, the cell is written; ask, a proposal
 * (founder, 30 Dec 2026). `defineCell` judges nobody. A door that writes a cell
 * WITHOUT asking the check calls this first, so an agent cannot reach the
 * writer unjudged: Cell Studio's save and the package mapper every install
 * goes through. `__tripwires__/widget-definitions-one-writer.test.ts` holds
 * every caller of the writer to one judge.
 */
import { TRPCError } from "@trpc/server";
import { getActingAgentUserId } from "@synap/database";

/** Throws FORBIDDEN while an agent is acting. */
export function refuseAgentCell(cellName: string): void {
  if (!getActingAgentUserId()) return;
  throw new TRPCError({
    code: "FORBIDDEN",
    message:
      `An agent cannot write the cell '${cellName}' through this door. Define it ` +
      `with synap_create_cell (REST: POST /api/hub/cells/define): it is made ` +
      `at once or filed as a proposal, as the pod's settings say.`,
  });
}

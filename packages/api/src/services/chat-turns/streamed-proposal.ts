/**
 * WHO IS SHOWN a request an AI turn filed (`ai:proposal`, the turn's frames).
 *
 * An ordinary request is shown to the room the turn runs in. A personal one
 * (`personal-proposal-targets.ts`, @synap/database) is its person's alone: the
 * room hears nothing of it, and the sender of the turn reads it only when it
 * is theirs; else they are told its id and one word (`filer-view.ts`).
 */

import { createLogger } from "@synap-core/core";
import {
  db,
  eq,
  isAnothersPersonalRequest,
  isPersonalRequest,
  personalRequestDataSql,
  proposals,
} from "@synap/database";
import { filerWord } from "../proposals/filer-view.js";

const logger = createLogger({ module: "chat-turns" });

/** What a turn's stream says of a request it filed. */
export interface TurnProposal {
  proposalId: string;
  toolName: string;
  description: string;
  /** The session it belongs to, when its row has one. */
  sessionId?: string;
}

export interface StreamedProposal {
  proposal: TurnProposal;
  /** May the whole room be told? Otherwise the sender alone. */
  inRoom: boolean;
}

/**
 * The request as the turn's sender may read it, stamped with the session it
 * belongs to (`proposals.session_id`, an optional hint: the client can open
 * that session without a second read), and whether the room may hear of it.
 * One that cannot be read is told to the sender alone, by its id.
 */
export async function streamedProposal(
  filed: TurnProposal,
  senderId: string
): Promise<StreamedProposal> {
  const idOnly = (description: string): StreamedProposal => ({
    proposal: { proposalId: filed.proposalId, toolName: "", description },
    inRoom: false,
  });
  try {
    const [row] = await db
      .select({
        sessionId: proposals.sessionId,
        targetType: proposals.targetType,
        proposalType: proposals.proposalType,
        subjectUserId: proposals.subjectUserId,
        workspaceId: proposals.workspaceId,
        createdBy: proposals.createdBy,
        status: proposals.status,
        data: personalRequestDataSql(),
      })
      .from(proposals)
      .where(eq(proposals.id, filed.proposalId))
      .limit(1);
    if (!row) return idOnly("");
    // Asked in the sender's own turn, on somebody else's account.
    if (isAnothersPersonalRequest(row, senderId))
      return idOnly(filerWord(row.status));
    return {
      proposal: row.sessionId ? { ...filed, sessionId: row.sessionId } : filed,
      inRoom: !isPersonalRequest(row),
    };
  } catch (err) {
    logger.warn(
      { err, proposalId: filed.proposalId },
      "could not read a request a turn filed; its id is told to the sender alone"
    );
    return idOnly("");
  }
}

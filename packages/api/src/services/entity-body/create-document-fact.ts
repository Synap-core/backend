/**
 * A document's create and its `document.create.completed`, in ONE transaction.
 *
 * `DocumentRepository.create` appends its own echo of that type (the push the
 * open pages live on) and takes no receipt, so the echo is appended under the
 * owed fact's id and time (`echoAs`): it is the fact's one `events` row, and
 * the delivery adopts it.
 */
import {
  EntityBodyService,
  type EventRepository,
  type SetBodyParams,
  type SetBodyResult,
  type db,
} from "@synap/database";
import { dispatchOwed, oweEvent } from "@synap/events";
import { randomUUID } from "node:crypto";
import { commitEntityWrite, echoAs } from "../entities/entity-fact.js";

/**
 * Run `create` in one transaction and owe the document's create there, then
 * deliver it. `documentIdOf` names the document made; none = nothing is owed.
 */
export async function createDocumentOwingFact<T>(
  database: Pick<typeof db, "transaction">,
  fact: {
    userId: string;
    /**
     * The space the document is saved in, and the session that wrote it.
     * Required, so a door cannot forget them: a fact with no space starts no
     * automation. Null only where there is none.
     */
    workspaceId: string | null;
    sessionId: string | null;
    agentUserId?: string | null;
  },
  create: (tx: typeof db, events: EventRepository) => Promise<T>,
  documentIdOf: (made: T) => string | undefined
): Promise<T> {
  const id = randomUUID();
  const at = new Date();
  const { result, afterCommit } = await commitEntityWrite(
    database as typeof db,
    async (tx, events) => {
      const made = await create(
        tx as unknown as typeof db,
        echoAs(events, "document.create.completed", { id, at })
      );
      const documentId = documentIdOf(made);
      const owed = documentId
        ? await oweEvent(tx, {
            id,
            at,
            subjectType: "document",
            action: "create",
            subjectId: documentId,
            userId: fact.userId,
            workspaceId: fact.workspaceId,
            agentUserId: fact.agentUserId ?? null,
            sessionId: fact.sessionId,
            data: {},
            delivery: "full",
          })
        : null;
      return { made, owed };
    }
  );
  await afterCommit();
  if (result.owed) await dispatchOwed(result.owed);
  return result.made;
}

/** The one body door (`EntityBodyService.setBody`), owing a new document's create. */
export function setBodyOwingFact(
  database: Pick<typeof db, "transaction">,
  params: SetBodyParams,
  /** The session that writes the body; null when there is none. */
  sessionId: string | null
): Promise<SetBodyResult> {
  return createDocumentOwingFact(
    database,
    {
      userId: params.userId,
      workspaceId: params.workspaceId ?? null,
      sessionId,
    },
    (tx, events) => new EntityBodyService(tx, events).setBody(params),
    (body) => body.documentId
  );
}

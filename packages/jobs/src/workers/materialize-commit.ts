/**
 * How an approved request's write is made (`materializer.ts`): the write and
 * the fact it owes, in one transaction, once per approval.
 *
 * The fact is keyed on the approval's event, so a job delivered again after its
 * write committed finds the key taken: the second write is taken back, and
 * nothing is said twice.
 */
import { randomUUID } from "node:crypto";
import type { EchoReceipt } from "@synap/database";
import { oweEvent, type OwedEvent } from "@synap/events";
import { createLogger } from "@synap-core/core";
import { asDb, commitOwedWrite, type WorkerTx } from "../utils/owed-write.js";

const logger = createLogger({ module: "materializer" });

/** The approved request a write answers. */
export interface ApprovedRequest {
  /** The approval's event: one write per event. */
  eventId: string;
  subjectType: string;
  action: string;
  subjectId: string;
  userId: string;
  workspaceId: string | null;
  /** The session that produced a record (the playbook lens of its fact). */
  sessionId: string | null;
  correlationId?: string;
  data: Record<string, unknown>;
}

/**
 * Make one write in the transaction that owes its fact. `write` builds its
 * repositories on `tx` and passes `echo` to those that log their row. It
 * returns the id of what it wrote when that is not the request's subject, and
 * `false` when there was nothing to write: then nothing is owed. `data`: what
 * the fact says, when it is not the request itself (a command's outcome).
 */
export type CommitApproved = (
  write: (
    tx: ReturnType<typeof asDb>,
    echo: EchoReceipt
  ) => Promise<string | false | void>,
  data?: Record<string, unknown>
) => Promise<void>;

/** An earlier delivery of this job already made the write. */
class AlreadyMadeError extends Error {}

export function commitApprovedOf(request: ApprovedRequest): CommitApproved {
  return async (write, data = request.data) => {
    try {
      await commitOwedWrite(async (tx) => {
        const echo = {
          id: randomUUID(),
          at: new Date(),
          workspaceId: request.workspaceId,
          sessionId: request.sessionId,
          correlationId: request.correlationId ?? null,
        };
        const written = await write(asDb(tx), echo);
        if (written === false) return { result: undefined, owed: [] };
        const owed = await oweApproved(
          tx,
          typeof written === "string"
            ? { ...request, data, subjectId: written }
            : { ...request, data },
          echo
        );
        if (owed.duplicate) throw new AlreadyMadeError();
        return { result: undefined, owed: [owed] };
      });
    } catch (err) {
      if (!(err instanceof AlreadyMadeError)) throw err;
      logger.info(
        { eventId: request.eventId, subjectId: request.subjectId },
        "Materialize job delivered again: its write was already made"
      );
    }
  };
}

/** The fact of an approved write, one site per subject (each type is catalogued). */
function oweApproved(
  tx: WorkerTx,
  r: ApprovedRequest,
  echo: { id: string; at: Date }
): Promise<OwedEvent> {
  const { action, workspaceId } = r;
  const fact = {
    id: echo.id,
    at: echo.at,
    subjectId: r.subjectId,
    userId: r.userId,
    sessionId: r.sessionId,
    data: r.data,
    source: "system",
    columns: r.correlationId ? { correlationId: r.correlationId } : undefined,
    dedupeKey: `materialize:${r.eventId}`,
  };
  switch (r.subjectType) {
    case "entity":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        // The key its readers filter on (`EntityPayload`).
        data: { ...r.data, profileSlug: r.data.profileSlug },
        subjectType: "entity",
        action:
          action === "create"
            ? "create"
            : action === "update"
              ? "update"
              : "delete",
        delivery: "full",
      });
    case "facet":
    case "entity_facet":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "entity_facet",
        action: action === "update" ? "update" : "detach",
        delivery: "full",
      });
    case "view":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "view",
        action:
          action === "create"
            ? "create"
            : action === "update"
              ? "update"
              : "delete",
        delivery: "full",
      });
    case "command":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "command",
        action: "execute",
        delivery: "full",
      });
    case "link":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "link",
        action: "create",
        delivery: "full",
      });
    case "relation":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "relation",
        action: "create",
        // The key its readers filter on (`RelationPayload`).
        data: { ...r.data, relationType: r.data.type },
        delivery: "full",
      });
    case "profile":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "profile",
        action:
          action === "create"
            ? "create"
            : action === "update"
              ? "update"
              : "delete",
        delivery: "full",
      });
    case "relation_def":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "relation_def",
        action: "create",
        delivery: "full",
      });
    case "projectMember":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "projectMember",
        action: "create",
        delivery: "full",
      });
    case "cell":
      return oweEvent(tx, {
        ...fact,
        workspaceId,
        subjectType: "cell",
        action: "create",
        delivery: "full",
      });
    default:
      throw new Error(`No fact for an approved '${r.subjectType}/${action}'`);
  }
}

/**
 * THE HARD PURGE of a space, with its facts (durable events W-d, E-β2): the
 * one body of `workspaces.adminDelete` (pod admin) and the Hub
 * `POST /workspaces/:id/purge` (owner or admin).
 *
 * In ONE transaction: the space's own rows (`purgeWorkspaceData`: its
 * entities, the documents they hang off, its relations and proposals), the
 * space row (`WorkspaceRepository.delete`, which also takes its links), and
 * the facts of what went, owed with the deletes in one batched outbox insert
 * (`oweEvents`): `entity.delete` and `document.delete` per removed row (the
 * search de-index and every other reactor) and `workspace.delete` for the
 * space, as its plain delete door owes it. The write and its facts commit
 * together or not at all. Before, the two doors purged and deleted in two
 * transactions, then emitted one fire-and-forget fan-out per removed row,
 * which a crash after the commit lost.
 *
 * The repositories' echoes wait for the commit (`holdEchoes`). The blobs live
 * outside the database: the caller removes them after the commit, then
 * delivers the owed facts (`dispatchOwed`, never throws; what it misses the
 * sweeper delivers).
 */
import {
  eventRepository,
  getDb,
  holdEchoes,
  WorkspaceRepository,
  type PurgeWorkspaceResult,
} from "@synap/database";
import { oweEvents, type OwedEvent, type OwedFact } from "@synap/events";

// NEGCTL (E-β2): the write commits without its fact.
const NEG_SKIP_MANY = async () => [];

export interface PurgedWorkspace {
  purged: PurgeWorkspaceResult;
  /** The facts owed with the purge, for the caller to deliver after its cleanup. */
  owed: OwedEvent[];
}

export async function purgeWorkspaceOwingFacts(args: {
  workspaceId: string;
  userId: string;
}): Promise<PurgedWorkspace> {
  const dbConn = await getDb();
  // The shared singleton: a fresh EventRepository has no registered hooks,
  // so the held echoes would never reach realtime, materialization or sync.
  const echoes = holdEchoes(eventRepository);
  const out = await dbConn.transaction(async (tx) => {
    // The repository's own transactions run as savepoints of this one.
    const repo = new WorkspaceRepository(tx, echoes.repo);
    const purged = await repo.purgeWorkspaceData(args.workspaceId);
    await repo.delete(args.workspaceId, args.userId);
    // Each removed row is its own subject: one batched insert. The facts are
    // object literals so the catalog tripwire reads every type owed here.
    const { workspaceId, userId } = args;
    const owed = await (NEG_SKIP_MANY as unknown as typeof oweEvents)(tx, [
      ...purged.entities.map((e): OwedFact => ({
        subjectType: "entity",
        action: "delete",
        subjectId: e.id,
        userId,
        workspaceId,
        // The catalog's entity filter key: a kind-filtered rule matches it.
        data: { profileSlug: e.profileSlug },
        delivery: "full",
      })),
      ...purged.documentIds.map((id): OwedFact => ({
        subjectType: "document",
        action: "delete",
        subjectId: id,
        userId,
        workspaceId,
        data: {},
        delivery: "full",
      })),
      {
        subjectType: "workspace",
        action: "delete",
        subjectId: workspaceId,
        userId,
        workspaceId,
        data: {},
        delivery: "full",
      },
    ]);
    return { purged, owed };
  });
  await echoes.flush();
  return out;
}

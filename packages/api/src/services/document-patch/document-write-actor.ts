import { ownerAndActor } from "@synap/database";

/**
 * WHO a new document version's fact names: `userId` is the person (the events
 * row's user, the read floor), `agentUserId` the agent that wrote the words.
 * A person's write names that person and no agent; the pod's own write and an
 * agent's name the document's owner. A key with no agent identity files the
 * person as its "agent": no agent is named for it.
 */
export async function documentWriteActor(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  documentOwnerId: string,
  author: { kind: "ai" | "system" | "user"; id: string }
): Promise<{ userId: string; agentUserId: string | null }> {
  if (author.kind === "user") return { userId: author.id, agentUserId: null };
  if (author.kind === "system") {
    return { userId: documentOwnerId, agentUserId: null };
  }
  const { ownerId, agentUserId } = await ownerAndActor(
    database,
    documentOwnerId,
    author.id
  );
  return {
    userId: ownerId,
    agentUserId: agentUserId === ownerId ? null : agentUserId,
  };
}

/**
 * What the connection's person may do with a record a sync item matched
 * (`matchVerdicts`). A record they read and may not change is the match:
 * nothing is written on it and nothing is made. The connection's own exact
 * link keeps such a record theirs to find, whatever they may read.
 */
import { matchVerdicts, type db } from "@synap/database";

export async function roleVerdict(
  database: typeof db,
  owner: string,
  entityId: string,
  linked: boolean
): Promise<"own" | "held" | "none"> {
  const verdicts = await matchVerdicts(
    database,
    owner,
    [entityId],
    linked ? { ownLinked: new Set([entityId]) } : {}
  );
  return verdicts.get(entityId) ?? "none";
}

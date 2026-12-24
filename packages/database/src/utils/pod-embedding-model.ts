/**
 * The pod's embedding model (`pod_settings.settings.intelligenceDefaults
 * .embeddingModelId`), set by `intelligence.setPodDefaults`.
 *
 * Every caller that asks the IS for a vector (the embedding workers, the query
 * side of recall and vector search) sends this id as `model`, so the IS runs
 * the embedding on the pod's OWN provider that lists it (BYOK). Unset ⇒
 * `undefined` ⇒ no `model` is sent and the IS uses its own default, exactly as
 * before the setting was read.
 *
 * The save door only accepts a model whose vectors match the ones the pod
 * stores (`api` `services/intelligence/embedding-model-choice.ts`), so this
 * reader never has to check compatibility.
 *
 * A FAILED read throws (never folded into "unset"): an embedding job retries,
 * and the query side reports its search as degraded.
 *
 * Used by packages/jobs workers that cannot import from packages/api.
 */

import { podSettings } from "../schema/pod-settings.js";
import { db as defaultDb } from "../client-pg.js";

type SelectDb = Pick<typeof defaultDb, "select">;

export async function readPodEmbeddingModel(
  database: SelectDb = defaultDb
): Promise<string | undefined> {
  const [row] = await database
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  const defaults = (row?.settings as { intelligenceDefaults?: unknown })
    ?.intelligenceDefaults;
  if (!defaults || typeof defaults !== "object") return undefined;
  const id = (defaults as { embeddingModelId?: unknown }).embeddingModelId;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

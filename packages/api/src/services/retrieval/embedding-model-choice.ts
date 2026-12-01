/**
 * Which embedding model a pod may choose (`intelligenceDefaults
 * .embeddingModelId`, written by `intelligence.setPodDefaults`).
 *
 * The id is `<providerId>/<model id>`, the format of every selectable model
 * (`services/chat-turns/enabled-models.ts`; the pod admin picker saves it). A
 * bare model id is also read, as the IS reads both (`findHostingProvider`).
 * It is sent to the IS as `model` on every embedding request
 * (`readPodEmbeddingModel`, `@synap/database`), and the IS runs it on that
 * provider of the pod, with its key: bring your own key (founder, 28 Nov 2026).
 *
 * Two facts bound the choice:
 *   1. Every stored vector is `vector(1536)` (`entity_vectors`,
 *      `document_passages`, `knowledge_facts`): a model that answers another
 *      size cannot be written at all.
 *   2. Every stored vector was made by `text-embedding-3-small`. A query vector
 *      from another model, even of the same size, lies in another space: its
 *      distances to the stored rows mean nothing, and search would rank
 *      garbage without any error.
 *
 * Decision (named, overridable): the smallest safe option is to REFUSE, at
 * save, any model whose vectors would not match the stored ones, rather than
 * re-index the pod. So today a pod may choose WHICH of its providers (which
 * key) runs `text-embedding-3-small` (a provider may list it as
 * `openai/text-embedding-3-small`, as OpenRouter does). Another model becomes
 * choosable once a re-index exists that rebuilds every stored vector with it.
 */

import { db as defaultDb, eq } from "@synap/database";
import { aiProviders } from "@synap/database/schema";

/** The size of every stored vector column. */
export const STORED_EMBEDDING_DIMENSIONS = 1536;

/** The model every stored vector was made with. */
export const STORED_EMBEDDING_MODEL = "text-embedding-3-small";

/**
 * Output sizes of embedding models we know, by bare id. Only used to name the
 * reason of a refusal; an unknown model is refused all the same (rule 2).
 */
const KNOWN_EMBEDDING_DIMENSIONS: Readonly<Record<string, number>> = {
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,
  "mistral-embed": 1024,
  "nomic-embed-text": 768,
  "nomic-embed-text-v1.5": 768,
  "voyage-3": 1024,
  "voyage-3-large": 1024,
  "embed-english-v3.0": 1024,
  "embed-multilingual-v3.0": 1024,
  "gemini-embedding-001": 3072,
  "text-embedding-004": 768,
};

/** `openai/text-embedding-3-small` → `text-embedding-3-small`. */
export function bareEmbeddingModelId(modelId: string): string {
  const id = modelId.trim();
  const slash = id.lastIndexOf("/");
  return slash === -1 ? id : id.slice(slash + 1);
}

export type EmbeddingModelProblemCode =
  | "EMBEDDING_MODEL_NOT_SERVED"
  | "EMBEDDING_DIMENSION_MISMATCH"
  | "EMBEDDING_REINDEX_REQUIRED";

export interface EmbeddingModelProblem {
  code: EmbeddingModelProblemCode;
  /** One plain sentence, shown to the person as is. */
  message: string;
}

/** The fields of an `ai_providers` row this check reads. */
export interface EmbeddingProviderRow {
  providerId: string;
  name: string;
  enabled: boolean;
  /** The row holds a pod-wide key (`encrypted_api_key` is set). */
  hasKey: boolean;
  models: ReadonlyArray<{ id: string }>;
}

/**
 * The provider and its own model id that `modelId` names, the way the IS
 * resolves it (`findHostingProvider`): `<providerId>/<model id>` first, then an
 * exact model id on any provider. Only providers that are on and hold a key
 * count. Undefined: none serves it.
 */
export function resolveEmbeddingModel(
  modelId: string,
  providers: readonly EmbeddingProviderRow[]
): { provider: EmbeddingProviderRow; rawId: string } | undefined {
  const id = modelId.trim();
  const usable = providers.filter((p) => p.enabled && p.hasKey);
  for (const provider of usable) {
    const rawId = id.slice(provider.providerId.length + 1);
    if (
      id.startsWith(`${provider.providerId}/`) &&
      provider.models.some((m) => m.id === rawId)
    ) {
      return { provider, rawId };
    }
  }
  for (const provider of usable) {
    if (provider.models.some((m) => m.id === id)) {
      return { provider, rawId: id };
    }
  }
  return undefined;
}

/**
 * Why `modelId` may not be the pod's embedding model, or null when it may.
 * Pure: the caller reads the provider rows.
 */
export function embeddingModelChoiceProblem(
  modelId: string,
  providers: readonly EmbeddingProviderRow[]
): EmbeddingModelProblem | null {
  const id = modelId.trim();
  const hosted = resolveEmbeddingModel(id, providers);
  if (!hosted) {
    return {
      code: "EMBEDDING_MODEL_NOT_SERVED",
      message: `No provider of this pod that is on and has a key offers the model "${id}". Add it to a provider's models first.`,
    };
  }

  const bare = bareEmbeddingModelId(hosted.rawId);
  if (bare === STORED_EMBEDDING_MODEL) return null;

  const dimensions = KNOWN_EMBEDDING_DIMENSIONS[bare];
  if (dimensions !== undefined && dimensions !== STORED_EMBEDDING_DIMENSIONS) {
    return {
      code: "EMBEDDING_DIMENSION_MISMATCH",
      message: `"${id}" makes vectors of ${dimensions} numbers; this pod stores vectors of ${STORED_EMBEDDING_DIMENSIONS}, so its search could not use them. Choose ${STORED_EMBEDDING_MODEL} on one of your providers.`,
    };
  }
  return {
    code: "EMBEDDING_REINDEX_REQUIRED",
    message: `This pod's search is built with ${STORED_EMBEDDING_MODEL}; vectors from "${id}" would not compare with it, and changing the model needs a re-index, which is not available yet. Choose ${STORED_EMBEDDING_MODEL} on one of your providers.`,
  };
}

type SelectDb = Pick<typeof defaultDb, "select">;

/** {@link embeddingModelChoiceProblem} over this pod's `ai_providers` rows. */
export async function checkEmbeddingModelChoice(
  modelId: string,
  database: SelectDb = defaultDb
): Promise<EmbeddingModelProblem | null> {
  const rows = await database
    .select({
      providerId: aiProviders.providerId,
      name: aiProviders.name,
      enabled: aiProviders.enabled,
      encryptedApiKey: aiProviders.encryptedApiKey,
      models: aiProviders.models,
    })
    .from(aiProviders)
    .where(eq(aiProviders.enabled, true));
  return embeddingModelChoiceProblem(
    modelId,
    rows.map((r) => ({
      providerId: r.providerId,
      name: r.name,
      enabled: r.enabled,
      hasKey: Boolean(r.encryptedApiKey),
      models: Array.isArray(r.models) ? r.models : [],
    }))
  );
}

/**
 * Which embedding model a pod may choose (`embeddingModelChoiceProblem`).
 *
 * Pins the three refusals that keep search whole: a model no usable provider
 * of the pod lists, a model whose vectors are another size than the stored
 * `vector(1536)`, and a same-size model from another vector space (stored
 * vectors are `text-embedding-3-small`). The accepted case is the BYOK one:
 * `text-embedding-3-small` on the pod's own provider, under the id it lists.
 */

import { describe, expect, it } from "vitest";
import {
  bareEmbeddingModelId,
  embeddingModelChoiceProblem,
  type EmbeddingProviderRow,
} from "./embedding-model-choice.js";

const provider = (
  models: string[],
  over: Partial<EmbeddingProviderRow> = {}
): EmbeddingProviderRow => ({
  providerId: "mine",
  name: "My OpenRouter",
  enabled: true,
  hasKey: true,
  models: models.map((id) => ({ id })),
  ...over,
});

describe("embeddingModelChoiceProblem", () => {
  it("accepts text-embedding-3-small on the pod's own provider, with or without a routing prefix", () => {
    expect(
      embeddingModelChoiceProblem("text-embedding-3-small", [
        provider(["text-embedding-3-small"]),
      ])
    ).toBeNull();
    expect(
      embeddingModelChoiceProblem("openai/text-embedding-3-small", [
        provider(["openai/text-embedding-3-small"]),
      ])
    ).toBeNull();
  });

  it("refuses a model no provider that is on and has a key lists", () => {
    const listed = ["text-embedding-3-small"];
    for (const rows of [
      [],
      [provider(["other-model"])],
      [provider(listed, { enabled: false })],
      [provider(listed, { hasKey: false })],
    ]) {
      expect(
        embeddingModelChoiceProblem("text-embedding-3-small", rows)?.code
      ).toBe("EMBEDDING_MODEL_NOT_SERVED");
    }
  });

  it("refuses a model whose vectors are another size than the stored 1536", () => {
    const problem = embeddingModelChoiceProblem("text-embedding-3-large", [
      provider(["text-embedding-3-large"]),
    ]);
    expect(problem?.code).toBe("EMBEDDING_DIMENSION_MISMATCH");
    expect(problem?.message).toContain("3072");
    expect(problem?.message).toContain("1536");
  });

  it("refuses a same-size model from another vector space, and an unknown one", () => {
    for (const id of ["text-embedding-ada-002", "my-local-embedder"]) {
      expect(embeddingModelChoiceProblem(id, [provider([id])])?.code).toBe(
        "EMBEDDING_REINDEX_REQUIRED"
      );
    }
  });
});

describe("bareEmbeddingModelId", () => {
  it("drops a routing prefix", () => {
    expect(bareEmbeddingModelId("openai/text-embedding-3-small")).toBe(
      "text-embedding-3-small"
    );
    expect(bareEmbeddingModelId(" text-embedding-3-small ")).toBe(
      "text-embedding-3-small"
    );
  });
});

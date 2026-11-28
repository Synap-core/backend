/**
 * Which embedding model a pod may choose (`embeddingModelChoiceProblem`).
 *
 * Pins the three refusals that keep search whole: a model no usable provider
 * of the pod lists, a model whose vectors are another size than the stored
 * `vector(1536)`, and a same-size model from another vector space (stored
 * vectors are `text-embedding-3-small`). The accepted case is the BYOK one:
 * `text-embedding-3-small` on the pod's own provider, named the way the pod
 * admin picker saves it, `<providerId>/<model id>` (a bare id also resolves,
 * as in the IS's `findHostingProvider`).
 */

import { describe, expect, it } from "vitest";
import {
  bareEmbeddingModelId,
  embeddingModelChoiceProblem,
  resolveEmbeddingModel,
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
  it("accepts text-embedding-3-small on the pod's own provider, named <providerId>/<model id>", () => {
    expect(
      embeddingModelChoiceProblem("mine/text-embedding-3-small", [
        provider(["text-embedding-3-small"]),
      ])
    ).toBeNull();
    // OpenRouter lists it with its routing prefix.
    expect(
      embeddingModelChoiceProblem("mine/openai/text-embedding-3-small", [
        provider(["openai/text-embedding-3-small"]),
      ])
    ).toBeNull();
    // A bare id resolves too, as in the IS.
    expect(
      embeddingModelChoiceProblem("text-embedding-3-small", [
        provider(["text-embedding-3-small"]),
      ])
    ).toBeNull();
  });

  it("refuses a model no provider that is on and has a key offers", () => {
    const listed = ["text-embedding-3-small"];
    for (const rows of [
      [],
      [provider(["other-model"])],
      [provider(listed, { enabled: false })],
      [provider(listed, { hasKey: false })],
    ]) {
      expect(
        embeddingModelChoiceProblem("mine/text-embedding-3-small", rows)?.code
      ).toBe("EMBEDDING_MODEL_NOT_SERVED");
    }
    // Named on a provider that is off: another provider listing the same
    // model does not make "off/<model>" served.
    expect(
      embeddingModelChoiceProblem("off/text-embedding-3-small", [
        provider(listed, { providerId: "off", enabled: false }),
        provider(listed, { providerId: "mine" }),
      ])?.code
    ).toBe("EMBEDDING_MODEL_NOT_SERVED");
  });

  it("refuses a model whose vectors are another size than the stored 1536", () => {
    const problem = embeddingModelChoiceProblem("mine/text-embedding-3-large", [
      provider(["text-embedding-3-large"]),
    ]);
    expect(problem?.code).toBe("EMBEDDING_DIMENSION_MISMATCH");
    expect(problem?.message).toContain("3072");
    expect(problem?.message).toContain("1536");
  });

  it("refuses a same-size model from another vector space, and an unknown one", () => {
    for (const id of ["text-embedding-ada-002", "my-local-embedder"]) {
      expect(
        embeddingModelChoiceProblem(`mine/${id}`, [provider([id])])?.code
      ).toBe("EMBEDDING_REINDEX_REQUIRED");
    }
  });
});

describe("resolveEmbeddingModel", () => {
  it("a bare legacy id whose own text has a slash resolves on the provider that lists it", () => {
    // No provider is named "openai": the id is read as a bare model id.
    const hosted = resolveEmbeddingModel("openai/text-embedding-3-small", [
      provider(["openai/text-embedding-3-small"], { providerId: "openrouter" }),
    ]);
    expect(hosted?.provider.providerId).toBe("openrouter");
    expect(hosted?.rawId).toBe("openai/text-embedding-3-small");
  });

  it("names the provider and its own model id", () => {
    const rows = [
      provider(["openai/text-embedding-3-small"], { providerId: "openrouter" }),
    ];
    const hosted = resolveEmbeddingModel(
      "openrouter/openai/text-embedding-3-small",
      rows
    );
    expect(hosted?.provider.providerId).toBe("openrouter");
    expect(hosted?.rawId).toBe("openai/text-embedding-3-small");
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

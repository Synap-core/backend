/**
 * A typed domain on the REAL search engine: the record that is that site is
 * found. Kept as a url only, the engine holds one glued word
 * ("httpsmysitecom"), which "mysite.com" never prefixes; the indexer's host
 * alias is what finds it.
 */
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  EntityIndexer,
  getTypesenseAdminClient,
  searchService,
} from "@synap/search";

process.env.TYPESENSE_API_KEY ??= "ci-typesense";
process.env.TYPESENSE_ADMIN_API_KEY ??= "ci-typesense";

const userId = randomUUID();
const id = randomUUID();

const entityIndexer = new EntityIndexer();

// A draft's targeted run has neither an engine nor an API: nothing to prove
// there. Where the API runs (API e2e) a missing engine is a red, not a skip.
const up = (port: number) =>
  fetch(`http://localhost:${port}/health`).then(
    (r) => r.ok,
    () => false
  );
const runnable = (await up(8108)) || (await up(4000));
if (!runnable) process.stdout.write("own-host search: no engine, skipped\n");

const documents = () =>
  getTypesenseAdminClient().collections("entities").documents();

afterAll(async () => {
  if (!runnable) return;
  await documents().delete({ filter_by: `userId:=${userId}` });
});

describe.skipIf(!runnable)("a typed domain", () => {
  it("finds the record titled otherwise whose address it is", async () => {
    const at = new Date();
    const doc = await entityIndexer.toSearchDocument({
      id,
      title: "My Site",
      content: null,
      preview: null,
      userId,
      workspaceId: null,
      createdAt: at,
      updatedAt: at,
      properties: { url: "https://mysite.com" },
    } as never);
    await documents().upsert(doc);

    const found = await searchService.search({
      query: "mysite.com",
      userId,
      collections: ["entities"],
      limit: 5,
    });
    expect(found.failedCollections ?? []).toEqual([]);
    expect(found.results.map((r) => (r.document as { id: string }).id)).toEqual(
      [id]
    );
  });

  // What a full reindex costs per batch (it writes 200 at a time): printed.
  it("imports one batch of 200 and says how long it took", async () => {
    const at = new Date();
    const from = performance.now();
    const batch = await entityIndexer.toSearchDocuments(
      Array.from({ length: 200 }, () => ({
        id: randomUUID(),
        title: "Batch row",
        content: "word ".repeat(400),
        preview: null,
        userId,
        workspaceId: null,
        createdAt: at,
        updatedAt: at,
        properties: { url: "https://batch.example" },
      })) as never
    );
    const result = await documents().import(batch, { action: "upsert" });
    const took = Math.round(performance.now() - from);
    process.stdout.write(`search reindex, one batch of 200: ${took} ms\n`);
    expect(result.filter((r) => !r.success)).toEqual([]);
  });
});

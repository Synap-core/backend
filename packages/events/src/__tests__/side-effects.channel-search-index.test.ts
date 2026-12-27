/**
 * A channel's create, update or delete reaches the search index through the
 * same reactor as every other collection, naming the collection the indexer
 * knows (`channels`), not the old table name `chat_threads` (finding f038f9b1:
 * the indexing service has no `chat_threads` indexer, so a channel was found
 * only after a full reindex).
 *
 * NEGATIVE CONTROL: map `chatThread` / `channel` back to `chat_threads` and
 * this goes red.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// The real core module is spread under its mock: it reads its config on load.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

const send = vi.fn(async (..._args: unknown[]) => "job-id");

vi.mock("../boss.js", () => ({ getBoss: () => ({ send }) }));
vi.mock("../outbound-webhook-subscribers.js", () => ({
  hasOutboundWebhookSubscriber: async () => false,
}));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
  config: { server: { vectorSearchEnabled: false } },
}));

const { fanOutSideEffects } = await import("../side-effects.js");

const CHANNEL = "44444444-4444-4444-8444-444444444444";

function searchJobs() {
  return send.mock.calls
    .filter((c) => c[0] === "search-index")
    .map((c) => c[1] as Record<string, unknown>);
}

beforeEach(() => send.mockClear());

describe("a channel event is indexed in the `channels` collection", () => {
  for (const subjectType of ["chatThread", "channel"]) {
    for (const [action, operation] of [
      ["create", "upsert"],
      ["update", "upsert"],
      ["delete", "delete"],
    ] as const) {
      it(`${subjectType}.${action} enqueues a ${operation} on channels`, async () => {
        await fanOutSideEffects({
          subjectType,
          action,
          subjectId: CHANNEL,
          userId: "user-1",
          workspaceId: "ws-1",
          data: {},
        });
        expect(searchJobs()).toEqual([
          expect.objectContaining({
            collection: "channels",
            operation,
            documentId: CHANNEL,
          }),
        ]);
      });
    }
  }
});

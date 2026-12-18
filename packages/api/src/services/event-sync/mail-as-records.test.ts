/**
 * Mail as records (plan 8b0929c2 W3b; founder rule, 17 Dec 2026: every Gmail
 * item lands first as its own record, what is extracted from it links back).
 *
 * SEAM: the REAL registered Google `email.thread` handler (its built-in
 * `channel/thread` mapping, read through the one reader) and the REAL shape
 * writer; only the capability door is faked. Asserted: what a thread becomes
 * (a channel record with every message, bodies joined from the full-content
 * read) and which full-content reads a page costs.
 *
 * The runner's landing order and chain are held by connection-sync.test.ts;
 * the channel + message write itself by land-channel-records.pglite.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ executeCapability: vi.fn() }));

vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));

import "./google-sync-kinds.js";
import {
  getSyncKinds,
  SyncReadError,
  type SyncFetchRequest,
  type SyncKindContext,
  type SyncKindHandler,
} from "./sync-kind-registry.js";
import { readKindMapping, syncKindMappingSchema } from "./sync-mapping.js";
import { GOOGLE_THREAD_MAPPING } from "./google-sync-mappings.js";

function threadHandler(): SyncKindHandler {
  const found = getSyncKinds("google").find((x) => x.kind === "email.thread");
  if (!found) throw new Error("no google email.thread handler");
  return found;
}

const PROMOTIONS = {
  key: "promotions",
  label: "Promotions",
  when: [
    { any: "messages", path: "labelIds", contains: "CATEGORY_PROMOTIONS" },
  ],
};

function ctx(exclude: unknown[] = []): SyncKindContext {
  return {
    provider: "google",
    kind: "email.thread",
    owner: "owner-1",
    workspaceId: null,
    connectionId: "conn-1",
    kindConfig: { enabled: true, windowDays: 90, itemLimit: 200, sources: [] },
    toolId: "tool-1",
    toolMetadata: { sync: { enabled: true, kinds: { "email.thread": {} } } },
    // The person's rules: the connection's own record, never the tool row.
    connectionSync: { state: {}, intake: { exclude } },
  };
}

const STEADY: SyncFetchRequest = {
  mode: "steady",
  since: "2026-12-01T00:00:00.000Z",
  windowStart: "2026-09-17T00:00:00.000Z",
  windowEnd: "2027-03-15T00:00:00.000Z",
  pageToken: null,
  pageSize: 200,
};

/** A `gmail_list_threads` item: one received message, then the owner's reply. */
function listed(id: string, labels: string[] = ["INBOX"]) {
  return {
    id,
    messages: [
      {
        id: `${id}-1`,
        internalDate: "1784000000000",
        labelIds: labels,
        headers: [
          { name: "From", value: "Ana Lima <ana@acme-corp.io>" },
          { name: "To", value: "Owner <owner@perso.me>" },
          { name: "Cc", value: "Sam <sam@gmail.com>, no-reply@acme-corp.io" },
          { name: "Subject", value: "Proposal" },
        ],
      },
      {
        id: `${id}-2`,
        internalDate: "1784000500000",
        labelIds: ["SENT"],
        headers: [
          { name: "From", value: "Owner <owner@perso.me>" },
          { name: "To", value: "ana@acme-corp.io" },
          { name: "Subject", value: "Re: Proposal" },
        ],
      },
    ],
  };
}

/** Its `gmail_get_thread` read (format=full). */
function full(id: string) {
  return {
    id,
    messages: [
      { id: `${id}-1`, body: "Here is the proposal.", bodyFormat: "text" },
      { id: `${id}-2`, body: "", bodyFormat: "none" },
    ],
  };
}

function run(result: unknown) {
  return { kind: "run", skillId: "s", result, ackState: "applied" };
}

beforeEach(() => {
  h.executeCapability.mockReset();
});

describe("the email.thread mapping is a channel/thread, read through the one reader", () => {
  it("the built-in mapping parses as channel/thread with its full-content read", () => {
    const read = readKindMapping("google", "email.thread", {});
    expect(read.status).toBe("built-in");
    const mapping = syncKindMappingSchema.parse(GOOGLE_THREAD_MAPPING);
    expect([mapping.shape, mapping.form]).toEqual(["channel", "thread"]);
    expect(mapping.form === "thread" && mapping.read.detail).toEqual({
      verb: "gmail_get_thread",
      params: { id: "{id}", maxChars: 50000 },
      into: "detail",
    });
  });

  it("a channel/thread declaration without its full-content read is not valid", () => {
    const read: Record<string, unknown> = {
      ...(GOOGLE_THREAD_MAPPING as { read: Record<string, unknown> }).read,
    };
    delete read.detail;
    const declared = readKindMapping("google", "email.thread", {
      sync: {
        kinds: {
          "email.thread": { mapping: { ...GOOGLE_THREAD_MAPPING, read } },
        },
      },
    });
    expect(declared.status).toBe("invalid");
  });
});

describe("a thread becomes its own record, then its people", () => {
  it("lands every message, direction from SENT, the body joined by message id; the title is the subject", () => {
    const { graph } = threadHandler().mapItems(
      [{ ...listed("t1"), detail: full("t1") }],
      ctx()
    );
    expect(graph.records).toEqual([
      {
        source: "gmail",
        externalId: "t1",
        title: "Proposal",
        counterparts: [
          { email: "ana@acme-corp.io", name: "Ana Lima" },
          { email: "sam@gmail.com", name: "Sam" },
        ],
        messages: [
          {
            externalId: "t1-1",
            text: "Here is the proposal.",
            sentAt: new Date(1784000000000).toISOString(),
            direction: "inbound",
            sender: { email: "ana@acme-corp.io", name: "Ana Lima" },
          },
          {
            externalId: "t1-2",
            // An empty body is a body: it is written.
            text: "",
            sentAt: new Date(1784000500000).toISOString(),
            direction: "outbound",
            sender: { email: "owner@perso.me", name: "Owner" },
          },
        ],
      },
    ]);
  });

  it("each person is extracted from the LAST message they appear in", () => {
    const { graph } = threadHandler().mapItems(
      [{ ...listed("t1"), detail: full("t1") }],
      ctx()
    );
    const from = Object.fromEntries(
      graph.entities.map((e) => [e.ref, e.extractedFrom])
    );
    expect(from).toEqual({
      // Ana wrote t1-1 and was written to in t1-2.
      "person:ana@acme-corp.io": { source: "gmail", externalId: "t1-2" },
      "company:acme-corp.io": { source: "gmail", externalId: "t1-2" },
      "person:sam@gmail.com": { source: "gmail", externalId: "t1-1" },
    });
  });

  it("with no full-content read, the bodies are unread (null), never empty", () => {
    const { graph } = threadHandler().mapItems([listed("t1")], ctx());
    expect(graph.records?.[0]?.messages.map((m) => m.text)).toEqual([
      null,
      null,
    ]);
  });
});

describe("a page costs one full-content read per thread let in, only on a run that writes them", () => {
  it("reads each thread whole, except the ones a rule skips", async () => {
    h.executeCapability.mockImplementation(
      async ({
        verbId,
        parameters,
      }: {
        verbId: string;
        parameters: Record<string, unknown>;
      }) =>
        verbId === "gmail_list_threads"
          ? run({
              threads: [
                listed("t1"),
                listed("t-promo", ["CATEGORY_PROMOTIONS"]),
                { id: "t-broken", error: "403" },
              ],
              nextPageToken: null,
            })
          : run(full(String(parameters.id)))
    );
    const page = await threadHandler().fetchPage(ctx([PROMOTIONS]), {
      ...STEADY,
      records: true,
    });
    const reads = h.executeCapability.mock.calls
      .map((c) => c[0] as { verbId: string; parameters: { id?: string } })
      .filter((c) => c.verbId === "gmail_get_thread")
      .map((c) => c.parameters);
    expect(reads).toEqual([{ id: "t1", maxChars: 50000 }]);
    expect(page.items).toHaveLength(3);
    expect((page.items[0] as { detail?: unknown }).detail).toEqual(full("t1"));
    expect(page.items[1]).not.toHaveProperty("detail");
  });

  it("a run that does not write records reads no body", async () => {
    h.executeCapability.mockResolvedValue(
      run({ threads: [listed("t1")], nextPageToken: null })
    );
    await threadHandler().fetchPage(ctx(), STEADY);
    expect(h.executeCapability).toHaveBeenCalledTimes(1);
  });

  it("one thread's failed read skips that thread, counted under the mapping's rule", async () => {
    h.executeCapability.mockImplementation(
      async ({ verbId }: { verbId: string }) =>
        verbId === "gmail_list_threads"
          ? run({ threads: [listed("t1")], nextPageToken: null })
          : {
              kind: "error",
              message: "Gmail answered 404",
              errorClass: "provider",
            }
    );
    const page = await threadHandler().fetchPage(ctx(), {
      ...STEADY,
      records: true,
    });
    const mapped = threadHandler().mapItems(page.items, ctx());
    expect(mapped.graph.records ?? []).toEqual([]);
    expect(mapped.skippedBy).toEqual({ "skip_when:detail.error": 1 });
  });

  it("a read no thread would escape (the verb not allowed) fails the kind where the person sees it", async () => {
    h.executeCapability.mockImplementation(
      async ({ verbId }: { verbId: string }) =>
        verbId === "gmail_list_threads"
          ? run({ threads: [listed("t1")], nextPageToken: null })
          : { kind: "deny", reason: "pack not enabled" }
    );
    const err = await threadHandler()
      .fetchPage(ctx(), { ...STEADY, records: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("permission");
  });
});

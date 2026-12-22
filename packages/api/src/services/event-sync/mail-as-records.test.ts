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
import { DETAIL_CONCURRENCY, detailReadClock } from "./declared-sync-kind.js";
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
      graph.entities
        .filter((e) => e.profileSlug !== "mail")
        .map((e) => [e.ref, e.extractedFrom])
    );
    expect(from).toEqual({
      // Ana wrote t1-1 and was written to in t1-2.
      "person:ana@acme-corp.io": { source: "gmail", externalId: "t1-2" },
      "company:acme-corp.io": { source: "gmail", externalId: "t1-2" },
      "person:sam@gmail.com": { source: "gmail", externalId: "t1-1" },
    });
  });

  it("each message whose body was read is also its own mail record, keyed by the provider's message id, extracted from that message", () => {
    const { graph } = threadHandler().mapItems(
      [{ ...listed("t1"), detail: full("t1") }],
      ctx()
    );
    const mail = graph.entities.filter((e) => e.profileSlug === "mail");
    expect(mail).toEqual([
      {
        ref: "mail:t1-1",
        profileSlug: "mail",
        title: "Proposal",
        properties: {
          body: "Here is the proposal.",
          provider: "gmail",
          externalId: "t1-1",
          threadId: "t1",
          direction: "inbound",
          from: "ana@acme-corp.io",
          fromName: "Ana Lima",
          sentAt: new Date(1784000000000).toISOString(),
        },
        identity: { source: "gmail", externalId: "t1-1", url: null },
        extractedFrom: { source: "gmail", externalId: "t1-1" },
      },
      {
        ref: "mail:t1-2",
        profileSlug: "mail",
        title: "Re: Proposal",
        properties: {
          // An empty body is a body: it is a record too.
          body: "",
          provider: "gmail",
          externalId: "t1-2",
          threadId: "t1",
          direction: "outbound",
          from: "owner@perso.me",
          fromName: "Owner",
          sentAt: new Date(1784000500000).toISOString(),
        },
        identity: { source: "gmail", externalId: "t1-2", url: null },
        extractedFrom: { source: "gmail", externalId: "t1-2" },
      },
    ]);
  });

  it("the same input twice gives the same graph (stable identity, nothing random)", () => {
    const input = [{ ...listed("t1"), detail: full("t1") }];
    const once = threadHandler().mapItems(input, ctx()).graph;
    const twice = threadHandler().mapItems(input, ctx()).graph;
    expect(twice).toEqual(once);
    expect(
      once.entities
        .filter((e) => e.profileSlug === "mail")
        .map((e) => e.identity.externalId)
    ).toEqual(["t1-1", "t1-2"]);
  });

  it("a message whose body was not read is no mail record yet", () => {
    const { graph } = threadHandler().mapItems([listed("t1")], ctx());
    expect(graph.entities.filter((e) => e.profileSlug === "mail")).toEqual([]);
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

/**
 * Sources wave 9783abbc, live finding of 18 Dec 2026: a page of 100 threads,
 * 17 bodies read, then Google answered 429 and the other 83 were counted as
 * skipped (`skip_when:detail.error`), sampled, and passed by the checkpoint.
 * A rate limit is never one thread's failure.
 */
describe("a rate limit on the full-content reads is the kind's, never one thread's", () => {
  const ids = ["t1", "t2", "t3", "t4", "t5", "t6"];
  const page = () =>
    run({ threads: ids.map((id) => listed(id)), nextPageToken: null });
  // The live shape: a code skill's in-skill provider call, no class on it.
  const LIVE_429 = {
    kind: "error",
    message: "callProvider failed: provider call failed (status 429)",
  };
  let waits: number[];

  beforeEach(() => {
    waits = [];
    vi.spyOn(detailReadClock, "wait").mockImplementation(async (ms) => {
      waits.push(ms);
    });
  });

  it("a 429 on thread 3 of 6: the page fails rate_limited, no later read starts, nothing is skipped", async () => {
    const reads: string[] = [];
    h.executeCapability.mockImplementation(
      async ({
        verbId,
        parameters,
      }: {
        verbId: string;
        parameters: { id?: string };
      }) => {
        if (verbId === "gmail_list_threads") return page();
        reads.push(String(parameters.id));
        return parameters.id === "t3"
          ? LIVE_429
          : run(full(String(parameters.id)));
      }
    );
    const err = await threadHandler()
      .fetchPage(ctx(), { ...STEADY, records: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("rate_limited");
    // Waited out twice inside the run, then stopped.
    expect(reads.filter((id) => id === "t3")).toHaveLength(3);
    expect(waits).toEqual([2_000, 8_000]);
    // No read started after the limit: t5 and t6 were never asked for.
    expect(reads).not.toContain("t5");
    expect(reads).not.toContain("t6");
  });

  it("a short Retry-After is waited out inside the run, and the read goes on", async () => {
    let refused = false;
    h.executeCapability.mockImplementation(
      async ({
        verbId,
        parameters,
      }: {
        verbId: string;
        parameters: { id?: string };
      }) => {
        if (verbId === "gmail_list_threads") return page();
        if (parameters.id === "t2" && !refused) {
          refused = true;
          return {
            kind: "error",
            message: "rate limit exceeded",
            errorClass: "rate_limited",
            retryAt: new Date(detailReadClock.now() + 3_000).toISOString(),
          };
        }
        return run(full(String(parameters.id)));
      }
    );
    const read = await threadHandler().fetchPage(ctx(), {
      ...STEADY,
      records: true,
    });
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThan(2_000);
    expect(waits[0]).toBeLessThanOrEqual(3_000);
    const mapped = threadHandler().mapItems(read.items, ctx());
    expect(mapped.skippedBy ?? {}).toEqual({});
    expect(mapped.graph.records).toHaveLength(ids.length);
  });

  it("a thread the provider says is gone (404) is still that thread's: skipped under the mapping's rule", async () => {
    h.executeCapability.mockImplementation(
      async ({
        verbId,
        parameters,
      }: {
        verbId: string;
        parameters: { id?: string };
      }) =>
        verbId === "gmail_list_threads"
          ? page()
          : parameters.id === "t4"
            ? {
                kind: "error",
                message:
                  "callProvider failed: provider call failed (status 404)",
              }
            : run(full(String(parameters.id)))
    );
    const read = await threadHandler().fetchPage(ctx(), {
      ...STEADY,
      records: true,
    });
    const mapped = threadHandler().mapItems(read.items, ctx());
    expect(mapped.skippedBy).toEqual({ "skip_when:detail.error": 1 });
    expect(mapped.graph.records).toHaveLength(ids.length - 1);
    expect(waits).toEqual([]);
  });

  it(`never more than ${DETAIL_CONCURRENCY} full-content reads at once`, async () => {
    const many = Array.from({ length: 12 }, (_, i) => `m${i}`);
    let inFlight = 0;
    let most = 0;
    h.executeCapability.mockImplementation(
      async ({
        verbId,
        parameters,
      }: {
        verbId: string;
        parameters: { id?: string };
      }) => {
        if (verbId === "gmail_list_threads") {
          return run({
            threads: many.map((id) => listed(id)),
            nextPageToken: null,
          });
        }
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight -= 1;
        return run(full(String(parameters.id)));
      }
    );
    await threadHandler().fetchPage(ctx(), { ...STEADY, records: true });
    expect(DETAIL_CONCURRENCY).toBe(4);
    expect(most).toBe(DETAIL_CONCURRENCY);
  });
});

/**
 * Sources dogfood round 3 (19 Dec 2026): Google refused four reads at once on
 * every run. The width comes from the kind's stored pace (halved by each run
 * the provider rate-limited), and a wave that met a rate limit, even one waited
 * out, halves the waves after it.
 */
describe("how many full-content reads run at once follows the kind's pace", () => {
  const many = Array.from({ length: 12 }, (_, i) => `p${i}`);

  /** Reads every thread; `refuse` answers a rate limit once for that id. */
  function script(refuse: string | null = null) {
    let inFlight = 0;
    const widths: number[] = [];
    let refused = false;
    h.executeCapability.mockImplementation(
      async ({
        verbId,
        parameters,
      }: {
        verbId: string;
        parameters: { id?: string };
      }) => {
        if (verbId === "gmail_list_threads") {
          return run({
            threads: many.map((id) => listed(id)),
            nextPageToken: null,
          });
        }
        inFlight += 1;
        widths.push(inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight -= 1;
        if (parameters.id === refuse && !refused) {
          refused = true;
          return {
            kind: "error",
            message: "callProvider failed: provider call failed (status 429)",
          };
        }
        return run(full(String(parameters.id)));
      }
    );
    return widths;
  }

  function paced(detailConcurrency: number): SyncKindContext {
    const c = ctx();
    return {
      ...c,
      connectionSync: {
        state: { pace: { rateLimitStreak: 2, detailConcurrency } },
        intake: { exclude: [] },
      },
    };
  }

  beforeEach(() => {
    vi.spyOn(detailReadClock, "wait").mockResolvedValue();
  });

  it("a kind paced down to one read at once never reads two together", async () => {
    const widths = script();
    await threadHandler().fetchPage(paced(1), { ...STEADY, records: true });
    expect(widths).toHaveLength(many.length);
    expect(Math.max(...widths)).toBe(1);
  });

  it("a rate limit waited out in the first wave halves the waves after it", async () => {
    const widths = script("p0");
    await threadHandler().fetchPage(ctx(), { ...STEADY, records: true });
    // The first wave ran four at once; after its rate limit, two at most.
    expect(Math.max(...widths.slice(0, 4))).toBe(DETAIL_CONCURRENCY);
    expect(Math.max(...widths.slice(5))).toBeLessThanOrEqual(
      DETAIL_CONCURRENCY / 2
    );
  });
});

/**
 * Declared sync mappings (decision D7, plan 8b0929c2, W3a): the ONE reader of
 * `metadata.sync.kinds.<kind>.mapping`, its path language, and the Google kinds
 * run through it.
 *
 * SEAM: the REAL registered Google handlers (side-effect import) and the REAL
 * shape writers; only the capability door is faked, so what is asserted is the
 * verb each read asks for and the graph each record becomes.
 *
 * Behaviour unchanged for a row that declares no mapping is held by the suites
 * that predate the mapping (connection-sync, map-gcal-to-graph,
 * map-gmail-and-contacts, run-event-sync, connectors/sync-kinds); this suite
 * proves a row that DOES declare one is read as declared.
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
import {
  fillParams,
  readKindMapping,
  readPath,
  readText,
  syncKindMappingSchema,
} from "./sync-mapping.js";
import {
  GOOGLE_CONTACT_MAPPING,
  GOOGLE_EVENT_MAPPING,
  GOOGLE_THREAD_MAPPING,
} from "./google-sync-mappings.js";
import { emptySyncGraph, mergeSyncGraph } from "./sync-graph.js";

function handler(kind: string): SyncKindHandler {
  const found = getSyncKinds("google").find((x) => x.kind === kind);
  if (!found) throw new Error(`no google ${kind} handler`);
  return found;
}

function ctxFor(
  kind: string,
  kindEntry: Record<string, unknown> = {},
  sources: string[] = []
): SyncKindContext {
  return {
    provider: "google",
    kind,
    owner: "owner-1",
    workspaceId: null,
    connectionId: "conn-1",
    kindConfig: { enabled: true, windowDays: 90, itemLimit: 200, sources },
    toolId: "tool-1",
    toolMetadata: { sync: { enabled: true, kinds: { [kind]: kindEntry } } },
  };
}

const INITIAL: SyncFetchRequest = {
  mode: "initial",
  since: null,
  windowStart: "2026-09-17T00:00:00.000Z",
  windowEnd: "2027-03-15T00:00:00.000Z",
  pageToken: null,
  pageSize: 200,
};
const SINCE = "2026-12-01T00:00:00.000Z";
const STEADY: SyncFetchRequest = { ...INITIAL, mode: "steady", since: SINCE };

function answer(result: Record<string, unknown>) {
  h.executeCapability.mockResolvedValue({
    kind: "run",
    skillId: "s",
    result,
    ackState: "applied",
  });
}

function lastCall(): { verbId: string; parameters: Record<string, unknown> } {
  const calls = h.executeCapability.mock.calls;
  return calls[calls.length - 1]![0] as {
    verbId: string;
    parameters: Record<string, unknown>;
  };
}

beforeEach(() => {
  h.executeCapability.mockReset();
});

// ── Path language ───────────────────────────────────────────────────────────────

describe("path language", () => {
  const record = {
    start: { date: "2026-12-24" },
    headers: [
      { name: "To", value: "a@x.io" },
      { name: "from", value: "Ana <ana@x.io>" },
    ],
    emails: [
      { value: "second@x.io" },
      { value: "  first@x.io ", metadata: { primary: true } },
    ],
    phones: [{ value: "+331" }],
  };

  it("walks, takes the first alternative with text, and trims", () => {
    expect(readText(record, "start.dateTime|start.date|start")).toBe(
      "2026-12-24"
    );
    expect(
      readText({ start: " 2026-01-01T10:00:00Z " }, "start.dateTime|start")
    ).toBe("2026-01-01T10:00:00Z");
    expect(readText(record, "start")).toBeUndefined();
  });

  it("selects an element by an equal field, case-insensitively", () => {
    expect(readPath(record, "headers[name=From].value")).toBe("Ana <ana@x.io>");
    expect(readPath(record, "headers[name=Cc].value")).toBeUndefined();
  });

  it("prefers the flagged element, else the first", () => {
    expect(readText(record, "emails[metadata.primary?].value")).toBe(
      "first@x.io"
    );
    expect(readText(record, "phones[metadata.primary?].value")).toBe("+331");
  });

  it("fills params, keeps a whole variable's type and drops an unfilled one", () => {
    expect(
      fillParams(
        {
          q: "newer_than:{windowDays}d",
          n: "{pageSize}",
          t: "{pageToken}",
          f: true,
        },
        { windowDays: 90, pageSize: 50, pageToken: null }
      )
    ).toEqual({ q: "newer_than:90d", n: 50, f: true });
  });
});

// ── The reader ──────────────────────────────────────────────────────────────────

describe("an event mapping may declare a series (Sources wave 9783abbc, defect 9)", () => {
  it("accepts series {id, rule?}, refuses an unknown key in it; Google declares recurringEventId", () => {
    const parsed = syncKindMappingSchema.parse(GOOGLE_EVENT_MAPPING) as {
      record: { series?: { id: string; rule?: string } };
    };
    expect(parsed.record.series).toEqual({ id: "recurringEventId" });
    const withRule = {
      ...GOOGLE_EVENT_MAPPING,
      record: {
        ...(GOOGLE_EVENT_MAPPING as { record: object }).record,
        series: { id: "seriesId", rule: "rrule" },
      },
    };
    expect(syncKindMappingSchema.safeParse(withRule).success).toBe(true);
    const bad = {
      ...GOOGLE_EVENT_MAPPING,
      record: {
        ...(GOOGLE_EVENT_MAPPING as { record: object }).record,
        series: { id: "seriesId", every: "week" },
      },
    };
    expect(syncKindMappingSchema.safeParse(bad).success).toBe(false);
  });
});

describe("readKindMapping", () => {
  it("runs the built-in mapping when the row declares none (the old metadata.sync shape)", () => {
    const read = readKindMapping("google", "email.thread", {
      sync: {
        enabled: true,
        kinds: { "email.thread": { enabled: true, windowDays: 90 } },
      },
    });
    expect(read).toEqual({
      status: "built-in",
      mapping: syncKindMappingSchema.parse(GOOGLE_THREAD_MAPPING),
      exclude: [],
    });
  });

  it("reads a declared mapping under a dotted kind key", () => {
    const declared = {
      ...GOOGLE_THREAD_MAPPING,
      read: { ...GOOGLE_THREAD_MAPPING.read, pageMax: 10 },
    };
    const read = readKindMapping("google", "email.thread", {
      sync: { kinds: { "email.thread": { mapping: declared } } },
    });
    expect(read.status).toBe("declared");
    expect(read.status === "declared" && read.mapping.read.pageMax).toBe(10);
  });

  it("reads the same type under `mail` and `email.thread` (an intake type has one name, the old key an alias)", () => {
    const builtIn = {
      status: "built-in",
      mapping: syncKindMappingSchema.parse(GOOGLE_THREAD_MAPPING),
      exclude: [],
    };
    // Stored `connection_sync_state` rows keep the old key; a row may declare either.
    expect(readKindMapping("google", "mail", {})).toEqual(builtIn);
    const declared = {
      ...GOOGLE_THREAD_MAPPING,
      read: { ...GOOGLE_THREAD_MAPPING.read, pageMax: 7 },
    };
    for (const [asked, declaredUnder] of [
      ["email.thread", "mail"],
      ["mail", "email.thread"],
    ] as const) {
      const read = readKindMapping("google", asked, {
        sync: { kinds: { [declaredUnder]: { mapping: declared } } },
      });
      expect(read.status).toBe("declared");
      expect(read.status === "declared" && read.mapping.read.pageMax).toBe(7);
    }
  });

  it("says invalid, never built-in, for a declaration that does not validate", () => {
    const read = readKindMapping("google", "event", {
      sync: {
        kinds: {
          event: { mapping: { version: 1, shape: "event", form: "record" } },
        },
      },
    });
    expect(read.status).toBe("invalid");
  });

  it("says invalid for a declaration of another shape than the kind writes", () => {
    const read = readKindMapping("google", "event", {
      sync: { kinds: { event: { mapping: GOOGLE_CONTACT_MAPPING } } },
    });
    expect(read).toMatchObject({ status: "invalid", verb: "contacts_list" });
  });

  it("says none for a kind with no mapping at all", () => {
    expect(readKindMapping("notion", "page", {})).toEqual({ status: "none" });
  });
});

// ── The Google kinds, read and written through the mapping ─────────────────────

describe("google kinds with no declared mapping (built-in)", () => {
  it("event: reads calendar_list on the window, steady adds updatedMin, the cursor names the calendar", async () => {
    answer({ events: [], nextPageToken: "p2" });
    const page = await handler("event").fetchPage(ctxFor("event"), INITIAL);
    expect(lastCall()).toMatchObject({
      verbId: "calendar_list",
      parameters: {
        timeMin: INITIAL.windowStart,
        timeMax: INITIAL.windowEnd,
        maxResults: 200,
      },
    });
    expect(lastCall().parameters).not.toHaveProperty("updatedMin");
    expect(lastCall().parameters).not.toHaveProperty("calendarId");
    expect(page.nextPageToken).toBe(
      JSON.stringify({ calendar: 0, token: "p2" })
    );

    answer({ events: [], nextPageToken: null });
    const next = await handler("event").fetchPage(
      ctxFor("event", {}, ["a", "b"]),
      {
        ...STEADY,
        pageToken: JSON.stringify({ calendar: 0, token: "p2" }),
      }
    );
    expect(lastCall().parameters).toEqual({
      calendarId: "a",
      timeMin: INITIAL.windowStart,
      timeMax: INITIAL.windowEnd,
      maxResults: 200,
      pageToken: "p2",
      updatedMin: SINCE,
    });
    expect(next.nextPageToken).toBe(
      JSON.stringify({ calendar: 1, token: null })
    );
  });

  it("email.thread: newer_than on the first run, after:<epoch> on a steady one, clamped to 100", async () => {
    answer({ threads: [], nextPageToken: null });
    await handler("email.thread").fetchPage(ctxFor("email.thread"), INITIAL);
    expect(lastCall().verbId).toBe("gmail_list_threads");
    expect(lastCall().parameters).toEqual({
      query: "newer_than:90d",
      maxResults: 100,
    });
    await handler("email.thread").fetchPage(ctxFor("email.thread"), STEADY);
    expect(lastCall().parameters.query).toBe(
      `after:${Math.floor(Date.parse(SINCE) / 1000)}`
    );
    await handler("email.thread").fetchPage(ctxFor("email.thread"), {
      ...STEADY,
      since: "not a date",
    });
    expect(lastCall().parameters.query).toBe("newer_than:90d");
  });

  it("contact: reads contacts_list and passes the provider page token through", async () => {
    answer({ contacts: [], nextPageToken: "c2" });
    const page = await handler("contact").fetchPage(ctxFor("contact"), {
      ...INITIAL,
      pageToken: "c1",
    });
    expect(lastCall()).toMatchObject({
      verbId: "contacts_list",
      parameters: { maxResults: 200, pageToken: "c1" },
    });
    expect(page.nextPageToken).toBe("c2");
  });

  it("states the profiles each kind writes and can open upstream", () => {
    expect([
      handler("event").profileSlugs,
      handler("event").openableProfileSlugs,
    ]).toEqual([["event", "person", "company"], ["event"]]);
    expect(handler("contact").openableProfileSlugs).toEqual([]);
    expect(handler("email.thread").profileSlugs).toEqual([
      "mail",
      "person",
      "company",
    ]);
  });
});

describe("one chain per item: its own record, then what is extracted from it", () => {
  it("marks the attendees extracted from their event, never the event itself", () => {
    const { graph } = handler("event").mapItems(
      [
        {
          id: "ev-1",
          summary: "Acme sync",
          start: { dateTime: "2026-09-01T10:00:00Z" },
          attendees: [{ email: "jelle@acme-corp.io" }],
        },
      ],
      ctxFor("event")
    );
    const byRef = new Map(graph.entities.map((e) => [e.ref, e]));
    expect(byRef.get("event:ev-1")?.extractedFrom).toBeUndefined();
    const item = { source: "google", externalId: "ev-1" };
    expect(byRef.get("person:jelle@acme-corp.io")?.extractedFrom).toEqual(item);
    expect(byRef.get("company:acme-corp.io")?.extractedFrom).toEqual(item);
  });

  it("a contact's person is its record; its company is extracted", () => {
    const { graph } = handler("contact").mapItems(
      [
        {
          resourceName: "people/c1",
          names: [{ displayName: "Jelle Bets" }],
          emailAddresses: [{ value: "jelle@acme-corp.io" }],
        },
      ],
      ctxFor("contact")
    );
    const person = graph.entities.find((e) => e.profileSlug === "person");
    expect(person?.extractedFrom).toBeUndefined();
    expect(
      graph.entities.find((e) => e.profileSlug === "company")?.extractedFrom
    ).toEqual({ source: "google", externalId: "people/c1" });
  });

  it("a page that holds a person as a record AND as an extraction keeps it as a record", () => {
    const person = (extracted: boolean) => ({
      ref: "person:jelle@acme-corp.io",
      profileSlug: "person",
      title: "Jelle",
      properties: {},
      identity: {
        source: "email",
        externalId: "jelle@acme-corp.io",
        url: null,
      },
      ...(extracted
        ? { extractedFrom: { source: "google", externalId: "ev-1" } }
        : {}),
    });
    const graph = emptySyncGraph();
    mergeSyncGraph(graph, { entities: [person(true)], relations: [] });
    mergeSyncGraph(graph, { entities: [person(false)], relations: [] });
    expect(graph.entities).toHaveLength(1);
    expect(graph.entities[0]!.extractedFrom).toBeUndefined();
  });
});

describe("every skip is counted by its rule or its cause", () => {
  it("names the author's rule and a missing id or start; a thread the owner did not write in is still its own record", () => {
    const events = handler("event").mapItems(
      [
        {
          id: "ev-ok",
          summary: "Kept",
          start: { dateTime: "2026-09-01T10:00:00Z" },
        },
        {
          id: "ev-x",
          status: "cancelled",
          start: { dateTime: "2026-09-01T10:00:00Z" },
        },
        { id: "ev-y", status: "cancelled", start: {} },
        { summary: "no id", start: { dateTime: "2026-09-01T10:00:00Z" } },
      ],
      ctxFor("event")
    );
    expect(events.skipped).toBe(3);
    // One order (intakeOutcome): the author's rule, the person's rules, then
    // the writer. A cancelled record with no start is the author's rule's.
    expect(events.skippedBy).toEqual({
      "skip_when:status=cancelled": 2,
      incomplete: 1,
    });

    const threads = handler("email.thread").mapItems(
      [
        {
          id: "t-1",
          messages: [
            {
              id: "m1",
              labelIds: ["INBOX"],
              headers: [{ name: "From", value: "news@shop.example" }],
            },
          ],
        },
        { id: "t-2", error: "403" },
      ],
      ctxFor("email.thread")
    );
    expect(threads.skippedBy).toEqual({ "skip_when:error": 1 });
    // The mail lands as a channel; no one is extracted from it.
    expect(threads.graph.records?.map((r) => r.externalId)).toEqual(["t-1"]);
    expect(threads.graph.entities).toEqual([]);
  });
});

describe("a google kind whose tool row DECLARES a mapping", () => {
  const declaredContact = {
    ...GOOGLE_CONTACT_MAPPING,
    read: {
      verb: "contacts_search",
      collection: "people",
      pageMax: 30,
      params: { pageSize: "{pageSize}", cursor: "{pageToken}", label: "work" },
    },
    record: {
      id: "id",
      idProperty: "contactRef",
      name: "fullName",
      email: "mails[kind=work].address",
      url: "link",
    },
  };

  it("reads the declared verb with the declared params", async () => {
    answer({ people: [{ id: "x" }], nextPageToken: null });
    const page = await handler("contact").fetchPage(
      ctxFor("contact", { mapping: declaredContact }),
      { ...INITIAL, pageToken: "k1" }
    );
    expect(lastCall()).toMatchObject({
      verbId: "contacts_search",
      parameters: { pageSize: 30, cursor: "k1", label: "work" },
    });
    expect(page.items).toEqual([{ id: "x" }]);
  });

  it("writes the record through the declared field paths", () => {
    const { graph, skipped, skippedBy } = handler("contact").mapItems(
      [
        {
          id: "r-1",
          fullName: "Ana Lima",
          mails: [
            { kind: "home", address: "ana@perso.me" },
            { kind: "WORK", address: "Ana@Acme-Corp.io" },
          ],
          link: "https://contacts.example/r-1",
        },
        { id: "r-2", fullName: "No identity" },
      ],
      ctxFor("contact", { mapping: declaredContact })
    );
    expect(skipped).toBe(1);
    expect(skippedBy).toEqual({ no_identity: 1 });
    const person = graph.entities.find((e) => e.profileSlug === "person");
    expect(person).toMatchObject({
      ref: "person:ana@acme-corp.io",
      title: "Ana Lima",
      properties: {
        email: "ana@acme-corp.io",
        contactRef: "r-1",
        source: "google",
      },
      identity: {
        source: "google",
        externalId: "r-1",
        url: "https://contacts.example/r-1",
      },
    });
  });

  it("fails the kind with a validation failure when the declaration is not valid", async () => {
    const ctx = ctxFor("event", {
      mapping: { ...GOOGLE_EVENT_MAPPING, record: { id: "id" } },
    });
    const err = await handler("event")
      .fetchPage(ctx, INITIAL)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SyncReadError);
    expect((err as SyncReadError).failure.errorClass).toBe("validation");
    expect(h.executeCapability).not.toHaveBeenCalled();
    expect(() => handler("event").mapItems([], ctx)).toThrow(SyncReadError);
  });
});

import { describe, it, expect } from "vitest";
import {
  mapGcalToGraph,
  gcalTime,
  isAllDayStart,
  normalizeEventTitle,
  startBucketWindow,
  type GCalItem,
} from "./map-gcal-to-graph.js";
import { emptySyncGraph, mergeSyncGraph } from "./sync-graph.js";
import { eventRefreshPatch } from "./event-refresh.js";

// Literal `events.list` item shape (fields per the Calendar v3 Events resource).
const timed: GCalItem = {
  id: "gcal_abc123",
  status: "confirmed",
  summary: "Sync with Acme",
  start: { dateTime: "2026-07-16T15:30:00Z" },
  end: { dateTime: "2026-07-16T16:15:00Z" },
  location: "Paris office",
  hangoutLink: "https://meet.google.com/abc-defg-hij",
  htmlLink: "https://www.google.com/calendar/event?eid=Z2NhbF9hYmMxMjM",
  description: "Quarterly review",
  attendees: [
    { email: "jelle@acme-corp.io", displayName: "Jelle Bets" },
    { email: "owner@perso.me", self: true },
    { email: "room-a@resource.calendar.google.com", resource: true },
  ],
};

describe("gcalTime / isAllDayStart", () => {
  it("reads dateTime, date, and bare strings", () => {
    expect(gcalTime({ dateTime: "2026-07-16T15:30:00Z" })).toBe(
      "2026-07-16T15:30:00Z"
    );
    expect(gcalTime({ date: "2026-07-16" })).toBe("2026-07-16");
    expect(gcalTime("2026-07-16T15:30:00Z")).toBe("2026-07-16T15:30:00Z");
    expect(gcalTime(undefined)).toBeUndefined();
    expect(gcalTime({})).toBeUndefined();
  });

  it("flags all-day only for date-without-time", () => {
    expect(isAllDayStart({ date: "2026-07-16" })).toBe(true);
    expect(isAllDayStart({ dateTime: "2026-07-16T15:30:00Z" })).toBe(false);
    expect(isAllDayStart("2026-07-16T15:30:00Z")).toBe(false);
    expect(isAllDayStart(undefined)).toBe(false);
  });
});

describe("Layer-2 dedup helpers", () => {
  it("normalizes titles (case, trim, inner whitespace)", () => {
    expect(normalizeEventTitle("  Sync   With Acme ")).toBe("sync with acme");
    expect(normalizeEventTitle(null)).toBe("");
  });

  it("buckets timed events to the hour and recurring occurrences apart", () => {
    const w = startBucketWindow("2026-07-16T15:47:12Z", false)!;
    expect(w.gte).toBe("2026-07-16T15:00:00.000Z");
    expect(w.lt).toBe("2026-07-16T16:00:00.000Z");
    const next = startBucketWindow("2026-07-23T15:00:00Z", false)!;
    expect(next.gte).not.toBe(w.gte);
  });

  it("buckets all-day events to the day; null on unparseable", () => {
    const w = startBucketWindow("2026-08-01", true)!;
    expect(w.gte).toBe("2026-08-01T00:00:00.000Z");
    expect(w.lt).toBe("2026-08-02T00:00:00.000Z");
    expect(startBucketWindow("not-a-date", false)).toBeNull();
  });
});

describe("mapGcalToGraph — timed event with corporate attendee", () => {
  const g = mapGcalToGraph(timed)!;
  const byRef = Object.fromEntries(g.graph.entities.map((e) => [e.ref, e]));
  const event = byRef["event:gcal_abc123"]!;

  it("shapes the event for event-sync and keys it on the Google event id", () => {
    expect(g.googleEventId).toBe("gcal_abc123");
    expect(event.profileSlug).toBe("event");
    expect(event.title).toBe("Sync with Acme");
    expect(event.properties).toMatchObject({
      googleEventId: "gcal_abc123",
      source: "google",
      startDate: "2026-07-16T15:30:00Z",
      endDate: "2026-07-16T16:15:00Z",
      calendarLink: "https://meet.google.com/abc-defg-hij",
      location: "Paris office",
      isAllDay: false,
      attendees: [{ email: "jelle@acme-corp.io", name: "Jelle Bets" }],
    });
  });

  it("carries the API's htmlLink as the external link url (never built)", () => {
    expect(event.identity).toEqual({
      source: "google",
      externalId: "gcal_abc123",
      url: "https://www.google.com/calendar/event?eid=Z2NhbF9hYmMxMjM",
    });
  });

  it("mints the attendee person (email identity) and corporate company", () => {
    expect(byRef["person:jelle@acme-corp.io"]).toMatchObject({
      profileSlug: "person",
      title: "Jelle Bets",
      properties: { email: "jelle@acme-corp.io" },
      identity: {
        source: "email",
        externalId: "jelle@acme-corp.io",
        url: null,
      },
    });
    expect(byRef["company:acme-corp.io"]).toMatchObject({
      profileSlug: "company",
      title: "Acme Corp",
      properties: { website: "https://acme-corp.io" },
    });
  });

  it("links attended_by, relates_to and works_at with existing relation slugs", () => {
    expect(g.graph.relations).toEqual(
      expect.arrayContaining([
        {
          sourceRef: "event:gcal_abc123",
          targetRef: "person:jelle@acme-corp.io",
          type: "attended_by",
        },
        {
          sourceRef: "event:gcal_abc123",
          targetRef: "company:acme-corp.io",
          type: "relates_to",
        },
        {
          sourceRef: "person:jelle@acme-corp.io",
          targetRef: "company:acme-corp.io",
          type: "works_at",
        },
      ])
    );
    expect(g.graph.relations).toHaveLength(3);
  });

  it("drops the owner (self) and the meeting room (resource)", () => {
    expect(
      g.graph.entities
        .filter((e) => e.profileSlug === "person")
        .map((e) => e.ref)
    ).toEqual(["person:jelle@acme-corp.io"]);
  });
});

describe("mapGcalToGraph — all-day event, consumer attendee", () => {
  const g = mapGcalToGraph({
    id: "gcal_allday",
    summary: "Company offsite",
    start: { date: "2026-08-01" },
    end: { date: "2026-08-02" },
    attendees: [{ email: "sam@gmail.com", displayName: "Sam Doe" }],
  })!;

  it("keys on DATE granularity, no company for a consumer mailbox", () => {
    expect(g.isAllDay).toBe(true);
    expect(g.graph.entities.map((e) => e.profileSlug).sort()).toEqual([
      "event",
      "person",
    ]);
    expect(g.graph.relations).toEqual([
      {
        sourceRef: "event:gcal_allday",
        targetRef: "person:sam@gmail.com",
        type: "attended_by",
      },
    ]);
  });

  it("stores a null url when the API gave no htmlLink", () => {
    expect(g.graph.entities[0]!.identity.url).toBeNull();
  });
});

describe("mapGcalToGraph — degenerate", () => {
  it("returns null without an id, without a start, or when cancelled", () => {
    expect(
      mapGcalToGraph({
        summary: "x",
        start: { dateTime: "2026-01-01T00:00:00Z" },
      })
    ).toBeNull();
    expect(mapGcalToGraph({ id: "x", summary: "no start" })).toBeNull();
    expect(
      mapGcalToGraph({
        id: "c",
        status: "cancelled",
        start: { dateTime: "2026-01-01T00:00:00Z" },
      })
    ).toBeNull();
  });

  it("falls back to email local-part when no display name is given", () => {
    const g = mapGcalToGraph({
      id: "e",
      start: { dateTime: "2026-01-01T00:00:00Z" },
      attendees: [{ email: "founder@startup.xyz" }],
    })!;
    const person = g.graph.entities.find((e) => e.profileSlug === "person")!;
    expect(person.title).toBe("founder");
  });
});

describe("a recurring event lands as ONE record (Sources wave 9783abbc, defect 9)", () => {
  const WEEK = 7 * 86_400_000;
  const now = Date.now();
  // 11 occurrences of one weekly series, 5 past and 6 upcoming, read one per
  // item (`singleEvents: true`), each with its own attendee.
  const occurrences: GCalItem[] = Array.from({ length: 11 }, (_, i) => {
    const start = new Date(now + (i - 5) * WEEK + 3_600_000);
    return {
      id: `wash_${i}`,
      recurringEventId: "wash",
      summary: "Laver ses cheveux",
      start: { dateTime: start.toISOString() },
      end: { dateTime: new Date(start.getTime() + 1_800_000).toISOString() },
      htmlLink: `https://www.google.com/calendar/event?eid=${i}`,
      attendees: [{ email: `guest${i % 2}@acme-corp.io` }],
    };
  });

  function fold(items: GCalItem[]) {
    const graph = emptySyncGraph();
    for (const item of items)
      mergeSyncGraph(graph, mapGcalToGraph(item)!.graph);
    return graph;
  }

  it("11 occurrences sharing a series give one event, dated by the next upcoming one", () => {
    const graph = fold(occurrences);
    const events = graph.entities.filter((e) => e.profileSlug === "event");
    expect(events).toHaveLength(1);
    const next = (occurrences[5]!.start as { dateTime: string }).dateTime;
    expect(events[0]).toMatchObject({
      ref: "event:wash",
      identity: { source: "google", externalId: "wash" },
      properties: {
        recurring: true,
        seriesId: "wash",
        googleEventId: "wash",
        startDate: next,
        nextOccurrence: next,
      },
    });
    // Everyone who attends any occurrence read.
    expect(
      (events[0]!.properties.attendees as Array<{ email: string }>)
        .map((a) => a.email)
        .sort()
    ).toEqual(["guest0@acme-corp.io", "guest1@acme-corp.io"]);
  });

  it("the order occurrences arrive in never changes the date", () => {
    const reversed = fold([...occurrences].reverse());
    const event = reversed.entities.find((e) => e.profileSlug === "event")!;
    expect(event.properties.startDate).toBe(
      (occurrences[5]!.start as { dateTime: string }).dateTime
    );
  });

  it("a series with no upcoming occurrence shows its latest one", () => {
    const past = fold(occurrences.slice(0, 5));
    const event = past.entities.find((e) => e.profileSlug === "event")!;
    expect(event.properties.startDate).toBe(
      (occurrences[4]!.start as { dateTime: string }).dateTime
    );
  });

  it("an event with no series is unchanged: its own id, no series fields", () => {
    const one = mapGcalToGraph(timed)!;
    const event = one.graph.entities.find((e) => e.profileSlug === "event")!;
    expect(event.ref).toBe("event:gcal_abc123");
    expect(event.properties).not.toHaveProperty("recurring");
    expect(event.properties).not.toHaveProperty("seriesId");
  });
});

describe("eventRefreshPatch: a refresh writes only what changed (defect 4)", () => {
  it("an event read again unchanged writes nothing; a moved one writes its new time", () => {
    const stored = { startDate: "2026-07-16T15:30:00Z", location: "Paris" };
    expect(eventRefreshPatch(stored, { ...stored })).toEqual({});
    expect(
      eventRefreshPatch(stored, {
        ...stored,
        startDate: "2026-07-17T15:30:00Z",
      })
    ).toEqual({ startDate: "2026-07-17T15:30:00Z" });
  });

  it("a series keeps its stored next occurrence over a later one read on another page", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    const stored = {
      recurring: true,
      startDate: "2026-12-20T09:00:00Z",
      nextOccurrence: "2026-12-20T09:00:00Z",
    };
    const later = {
      recurring: true,
      startDate: "2026-12-27T09:00:00Z",
      nextOccurrence: "2026-12-27T09:00:00Z",
    };
    expect(eventRefreshPatch(stored, later, now)).toEqual({});
    // Once the stored one has passed, the next upcoming one replaces it.
    expect(
      eventRefreshPatch(stored, later, Date.parse("2026-12-21T00:00:00Z"))
    ).toEqual({
      startDate: "2026-12-27T09:00:00Z",
      nextOccurrence: "2026-12-27T09:00:00Z",
    });
  });
});

/**
 * TRIPWIRE `event-streams-declared`: every catalogued event type belongs to
 * exactly one stream (product, work, dev, system), declared ONCE on its
 * subject type in `@synap-core/types/events` (`EVENT_STREAM_BY_SUBJECT`).
 *
 * WHY. The read door `readEvents({ streams })` (`@synap/database/read-events`)
 * turns a stream into its subject types; a subject with no stream would make
 * its events invisible to every stream read, and a future per-stream table
 * (design option L2, pod document 4bf699b6) could not route them. With
 * `emitted-types-catalogued.test.ts` (every type a door writes is catalogued)
 * this makes the chain whole: an emitted type is catalogued, a catalogued type
 * has a stream.
 *
 * TO FIX A RED: add the subject to `EVENT_STREAM_BY_SUBJECT`
 * (packages/types/src/events/streams.ts) with the stream it belongs to.
 */

import { describe, expect, it } from "vitest";
import {
  EVENT_STREAMS,
  EVENT_STREAM_BY_SUBJECT,
  eventStreamOfSubject,
} from "@synap-core/types/events";
import { OperationalEventTypes } from "@synap/events/event-types";

interface CatalogEntry {
  type: string;
  subject: { type: string };
}

/** The catalogued types whose subject has no declared stream. */
function typesWithoutStream(catalog: Record<string, CatalogEntry>): string[] {
  return Object.values(catalog)
    .filter((e) => eventStreamOfSubject(e.subject.type) === undefined)
    .map((e) => `${e.type} (subject "${e.subject.type}")`)
    .sort();
}

describe("event-streams-declared", () => {
  it("the catalog is read (not an empty scan)", () => {
    expect(Object.keys(OperationalEventTypes).length).toBeGreaterThan(100);
  });

  it("every catalogued event type has a stream", () => {
    expect(
      typesWithoutStream(
        OperationalEventTypes as unknown as Record<string, CatalogEntry>
      )
    ).toEqual([]);
  });

  it("every declared stream is one of EVENT_STREAMS", () => {
    const known = new Set<string>(EVENT_STREAMS);
    const bad = Object.entries(EVENT_STREAM_BY_SUBJECT).filter(
      ([, s]) => !known.has(s)
    );
    expect(bad).toEqual([]);
  });

  it("the check sees a subject with no stream (self-test)", () => {
    expect(
      typesWithoutStream({
        X: { type: "nowhere.create.completed", subject: { type: "nowhere" } },
        Y: { type: "entity.create.completed", subject: { type: "entity" } },
      })
    ).toEqual(['nowhere.create.completed (subject "nowhere")']);
  });

  it("an inherited key is not a declaration", () => {
    expect(eventStreamOfSubject("toString")).toBeUndefined();
    expect(eventStreamOfSubject("constructor")).toBeUndefined();
  });
});

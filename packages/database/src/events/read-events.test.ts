import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { subjectTypesOfStreams } from "@synap-core/types/events";
import { events } from "../schema/index.js";
import {
  EVENTS_EPOCH,
  eventsReadWhere,
  readEvents,
  type EventsRead,
} from "./read-events.js";

const dialect = new PgDialect();
const render = (read: EventsRead) => dialect.sqlToQuery(eventsReadWhere(read));

const since = new Date("2026-12-01T00:00:00Z");
const until = new Date("2026-12-08T00:00:00Z");

describe("readEvents: the one read door of the events log", () => {
  it("always bounds the window from below by a parameter", () => {
    const q = render({ since });
    expect(q.sql).toMatch(/"events"\."timestamp" >= \$1/);
    expect(q.params).toEqual([since.toISOString()]);
  });

  it("adds the exclusive upper bound when given", () => {
    const q = render({ since, until });
    expect(q.sql).toMatch(/"events"\."timestamp" < \$2/);
  });

  it("refuses a missing or invalid since at runtime", () => {
    expect(() =>
      eventsReadWhere({ since: undefined as unknown as Date })
    ).toThrow(TypeError);
    expect(() => eventsReadWhere({ since: new Date("nope") })).toThrow(
      TypeError
    );
  });

  it("requires since at compile time", () => {
    // @ts-expect-error `since` is required: a read with no window plans every chunk.
    const read: EventsRead = { types: ["entity.create.completed"] };
    expect(read).toBeDefined();
  });

  it("narrows by type", () => {
    const q = render({ since, types: ["a.b.completed", "c.d.completed"] });
    expect(q.sql).toMatch(/"events"\."type" in \(\$2, \$3\)/);
    expect(q.params.slice(1)).toEqual(["a.b.completed", "c.d.completed"]);
  });

  it("narrows by stream through the subject types declared once", () => {
    const q = render({ since, streams: ["dev"] });
    expect(q.sql).toMatch(/"events"\."subject_type" in \(/);
    expect(q.params.slice(1)).toEqual(subjectTypesOfStreams(["dev"]));
    expect(q.params).toContain("repo_snapshot");
    expect(q.params).not.toContain("entity");
  });

  it("an empty selector list selects nothing, never everything", () => {
    expect(render({ since, types: [] }).sql).toMatch(/false/);
    expect(render({ since, streams: [] }).sql).toMatch(/false/);
  });

  it("hands the reader the source, its columns and the predicate", () => {
    const seen = readEvents({ since: EVENTS_EPOCH }, (ev) => ev); // read-guard: a test of the door's shape
    expect(seen.from).toBe(events);
    expect(seen.c.timestamp).toBe(events.timestamp);
    expect(dialect.sqlToQuery(seen.where).params).toEqual([
      new Date(0).toISOString(),
    ]);
  });
});

/**
 * The fact catalog's own invariants (durable-events plan, lane E3): what every
 * entry of `OperationalEventTypes` declares, and what the two serving doors
 * hand out. Completeness against the emit doors is the tripwire
 * `__tripwires__/emitted-types-catalogued.test.ts`; this file checks that the
 * entries are coherent and served whole.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { validateEventPattern } from "@synap-core/types/events";
import {
  FACT_CLASSES,
  FACT_REACHES,
  factPayloadJsonSchema,
  filterKeysOf,
  type FactPayloadSchema,
} from "@synap-core/types/fact-catalog";
import {
  OperationalEventTypes,
  getEventCatalog,
  getFactCatalog,
  isValidEventType,
  type EventDefinition,
} from "../event-types.js";
import { LoggedEventTypes } from "../logged-event-types.js";

const entries = Object.entries(
  OperationalEventTypes as Record<string, EventDefinition>
);
const logged = new Set(Object.keys(LoggedEventTypes));

describe("fact catalog entries", () => {
  it("is non-empty and holds both halves", () => {
    expect(entries.length).toBeGreaterThan(150);
    expect(logged.size).toBeGreaterThan(50);
    for (const key of logged) expect(entries.map(([k]) => k)).toContain(key);
  });

  it("names each type once", () => {
    const types = entries.map(([, e]) => e.type);
    expect(new Set(types).size).toBe(types.length);
  });

  it.each(entries)("%s declares every field", (_key, e) => {
    expect(e.subject.type).toMatch(/^[A-Za-z_]+$/);
    expect(e.subject.id.length).toBeGreaterThan(0);
    expect(FACT_CLASSES).toContain(e.class);
    expect(FACT_REACHES).toContain(e.reach);
    expect(e.source).toMatch(
      /^(pod|connector:[\w*-]+|observation:[\w-]+|satellite:[\w-]+)$/
    );
    // The payload converts: this is what every reader is served.
    expect(factPayloadJsonSchema(e.payload)).toMatchObject({
      type: "object",
    });
  });

  it.each(entries)(
    "%s: waitable only for a fact that reaches the fan-out",
    (_key, e) => {
      if (e.waitable) {
        expect(e.class).toBe("fact");
        expect(e.reach).toBe("fan-out");
      }
    }
  );

  it.each(entries.filter(([, e]) => e.reach === "fan-out"))(
    "%s reaches the fan-out, so it is authorable as a trigger",
    (_key, e) => {
      expect(() => validateEventPattern(e.type)).not.toThrow();
    }
  );

  it('the logged half is all `reach: "log"` (so the parity tripwire may skip it)', () => {
    for (const [key, e] of entries)
      if (logged.has(key)) expect(e.reach, key).toBe("log");
  });

  it("every catalogued type is a known event type", () => {
    for (const [, e] of entries)
      expect(isValidEventType(e.type), e.type).toBe(true);
  });
});

describe("filterKeysOf derives the scalar top-level keys", () => {
  it("keeps scalars and lists of scalars, drops objects", () => {
    const schema: FactPayloadSchema = z.looseObject({
      a: z.string(),
      b: z.number().optional(),
      c: z.array(z.string()),
      d: z.object({ x: z.string() }),
      e: z.enum(["x", "y"]).nullable(),
      f: z.unknown(),
    });
    expect(filterKeysOf(schema)).toEqual(["a", "b", "c", "e"]);
  });
});

describe("served catalog", () => {
  const all = getFactCatalog();
  const picker = getEventCatalog();

  it("getFactCatalog serves every entry, whole", () => {
    expect(all.length).toBe(entries.length);
    for (const e of all) {
      expect(e.value).toBe(e.type);
      expect(Array.isArray(e.filterKeys)).toBe(true);
      expect(e.payloadSchema).toMatchObject({ type: "object" });
      expect("payload" in e).toBe(false);
      expect(e.subject.id.length).toBeGreaterThan(0);
    }
    // JSON-safe: it crosses tRPC and the MCP read as is.
    expect(JSON.parse(JSON.stringify(all))).toEqual(all);
  });

  it("getEventCatalog (the pickers) serves only what can fire", () => {
    expect(picker.length).toBe(
      entries.filter(([, e]) => e.reach === "fan-out").length
    );
    expect(picker.every((e) => e.reach === "fan-out")).toBe(true);
    expect(picker.some((e) => e.type === "feed.new_item.completed")).toBe(
      false
    );
    expect(picker.some((e) => e.type === "workspaceMember.add.completed")).toBe(
      false
    );
  });

  it("keeps a hand-declared filterKeys list, derives the others", () => {
    const updated = all.find((e) => e.type === "entity.update.completed")!;
    expect(updated.filterKeys).toContain("previous.<fieldName>");
    const closed = all.find(
      (e) => e.type === "focus_session.closed.completed"
    )!;
    expect(closed.filterKeys).toEqual(
      expect.arrayContaining(["closedAs", "playbookId", "projectId"])
    );
  });
});

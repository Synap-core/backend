/**
 * The fact catalog's own invariants (durable-events plan, lane E3): what every
 * entry of `OperationalEventTypes` declares, and what the two serving doors
 * hand out. Completeness against the emit doors is the tripwire
 * `packages/api/src/__tripwires__/emitted-types-catalogued.test.ts`; this file checks that the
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
  catalogEntryOf,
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

  /** Acts outside the pod: the first word is the provider. */
  const families = entries.filter(([, e]) => e.type.startsWith("*."));

  it.each(
    entries.filter(([, e]) => e.reach === "fan-out" && !e.type.startsWith("*."))
  )("%s reaches the fan-out, so it is authorable as a trigger", (_key, e) => {
    expect(() => validateEventPattern(e.type)).not.toThrow();
  });

  it("an act outside the pod is heard, and never a trigger: a rule that sends could answer its own send", () => {
    expect(families.map(([, e]) => e.type).sort()).toEqual([
      "*.action.completed",
      "*.send.completed",
    ]);
    for (const [, e] of families) {
      expect(e.reach).toBe("fan-out");
      expect(e.reachesMatcher).toBe(false);
      const member = e.type.replace("*", "linkedin");
      expect(catalogEntryOf(member)?.type).toBe(e.type);
      expect(() => validateEventPattern(member)).toThrow();
    }
    expect(catalogEntryOf("linkedin.transition.completed")).toBeUndefined();
  });

  it('the logged half is all `reach: "log"` (so the parity tripwire may skip it)', () => {
    for (const [key, e] of entries)
      if (logged.has(key)) expect(e.reach, key).toBe("log");
  });

  it("a type is a valid event type to emit only when it reaches the fan-out", () => {
    for (const [, e] of entries)
      expect(isValidEventType(e.type), e.type).toBe(e.reach === "fan-out");
  });

  /**
   * A trigger's `filters` narrow on a `data` key. A declared filter key the
   * payload does not carry is a filter that never matches. The matcher's own
   * specials (read from the config or the previous state, not from `data`)
   * are named here, and only here.
   */
  const MATCHER_SPECIALS = new Set(["feedMinRelevanceScore", "<fieldName>"]);
  const isMatcherSpecial = (k: string) =>
    MATCHER_SPECIALS.has(k) ||
    k.startsWith("previous.") ||
    k.startsWith("changed.");

  it.each(entries.filter(([, e]) => e.filterKeys?.length))(
    "%s: every declared filter key is a payload key or a named matcher special",
    (_key, e) => {
      const props = Object.keys(
        (factPayloadJsonSchema(e.payload).properties ?? {}) as object
      );
      const strays = (e.filterKeys ?? []).filter(
        (k) => !props.includes(k) && !isMatcherSpecial(k)
      );
      expect(
        strays,
        `${e.type} declares filter keys its payload (${props.join(", ") || "none"}) does not carry: add them to the schema (@synap-core/types/fact-catalog) or drop them.`
      ).toEqual([]);
    }
  );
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

  it("serves reachesMatcher as a boolean, false only for a fan-out type no door scopes to a space", () => {
    for (const e of all) expect(typeof e.reachesMatcher).toBe("boolean");
    const noTrigger = all.filter(
      (e) => e.reach === "fan-out" && !e.reachesMatcher
    );
    expect(noTrigger.map((e) => e.type).sort()).toEqual(
      entries
        .filter(([, e]) => e.reachesMatcher === false)
        .map(([, e]) => e.type)
        .sort()
    );
    expect(noTrigger.length).toBeGreaterThan(0);
    for (const e of all.filter((x) => x.reach === "log"))
      expect(e.reachesMatcher, e.type).toBe(false);
  });

  it("getEventCatalog (the pickers) serves only the facts that can fire a trigger", () => {
    expect(picker.length).toBe(
      entries.filter(
        ([, e]) =>
          e.reach === "fan-out" &&
          e.reachesMatcher !== false &&
          e.class === "fact"
      ).length
    );
    expect(
      picker.every(
        (e) => e.reach === "fan-out" && e.reachesMatcher && e.class === "fact"
      )
    ).toBe(true);
    // Emitted with no workspace everywhere: reactions get it, no trigger can.
    for (const t of [
      "apiKey.update.completed",
      "channel_message.update.completed",
      "channel_message.delete.completed",
      "inbox_item.analyzed.completed",
    ])
      expect(
        picker.some((e) => e.type === t),
        t
      ).toBe(false);
    // A projection signal (sync progress) is a refresh hint, not a trigger.
    expect(
      all.find((e) => e.class === "projection-signal"),
      "there is at least one signal"
    ).toBeDefined();
    for (const e of all.filter((x) => x.class === "projection-signal"))
      expect(
        picker.some((p) => p.type === e.type),
        e.type
      ).toBe(false);
    expect(
      picker.some((e) => e.type === "external_webhook.received.completed")
    ).toBe(true);
    expect(picker.some((e) => e.type === "feed.new_item.completed")).toBe(
      false
    );
    expect(picker.some((e) => e.type === "workspaceMember.add.completed")).toBe(
      false
    );
  });

  it("hands out copies: editing a served entry never edits the catalog", () => {
    const first = getFactCatalog();
    const e = first.find((x) => x.type === "entity.create.completed")!;
    e.filterKeys.push("sabotage");
    (e.payloadSchema as { type: string }).type = "sabotage";
    e.subject.type = "sabotage";
    const again = getFactCatalog().find(
      (x) => x.type === "entity.create.completed"
    )!;
    expect(again.filterKeys).not.toContain("sabotage");
    expect(again.payloadSchema.type).toBe("object");
    expect(again.subject.type).toBe("entity");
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

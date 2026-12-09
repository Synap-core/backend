/**
 * `synap_load_skill("event-catalog")`: the fact catalog as the AI reads it,
 * built from `getFactCatalog()` (no stored copy). Driven through the real
 * catalog, so a field that stops reaching the read fails here.
 */
import { describe, expect, it } from "vitest";
import { getFactCatalog } from "@synap/events/event-types";
import {
  EVENT_CATALOG_REF,
  eventCatalogPrefix,
  renderEventCatalog,
} from "./event-catalog-read.js";

describe("event-catalog ref", () => {
  it("parses the bare ref and a prefix, and nothing else", () => {
    expect(eventCatalogPrefix(EVENT_CATALOG_REF)).toBe("");
    expect(eventCatalogPrefix("event-catalog/focus_session")).toBe(
      "focus_session"
    );
    expect(eventCatalogPrefix("catalog")).toBeNull();
    expect(eventCatalogPrefix("event-catalogue")).toBeNull();
  });
});

describe("renderEventCatalog", () => {
  const all = renderEventCatalog("");

  it("lists every catalogued type once", () => {
    const types = getFactCatalog().map((e) => e.type);
    expect(types.length).toBeGreaterThan(150);
    for (const t of types) expect(all).toContain(`\`${t}\``);
    expect(all).toContain(`${types.length} event types`);
  });

  it("carries reach, waitable, subject, filter keys and payload keys", () => {
    const closed = all
      .split("\n")
      .find((l) => l.includes("`focus_session.closed.completed`"))!;
    expect(closed).toContain("fires reactions");
    expect(closed).toContain("waitable");
    expect(closed).toContain("subject focus_session (the session)");
    expect(closed).toContain("filter: ");
    expect(closed).toContain("closedAs");
    const logged = all
      .split("\n")
      .find((l) => l.includes("`workspaceMember.add.completed`"))!;
    expect(logged).toContain("logged only");
    expect(logged).not.toContain("waitable");
    expect(logged).toContain("not read yet");
  });

  it("narrows to a prefix, and says so when nothing matches", () => {
    const sessions = renderEventCatalog("focus_session");
    expect(sessions).toContain("`focus_session.slot_answered.completed`");
    expect(sessions).not.toContain("`entity.create.completed`");
    expect(renderEventCatalog("nothing_here")).toContain(
      'No event type starts with "nothing_here"'
    );
  });
});

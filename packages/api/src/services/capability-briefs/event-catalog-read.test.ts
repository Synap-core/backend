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
  const index = renderEventCatalog("");
  const everyLine = (prefixes: string[]) =>
    prefixes.map((p) => renderEventCatalog(p)).join("\n");

  it("the bare ref is a small index: domains with counts, no event lines", () => {
    const types = getFactCatalog().map((e) => e.type);
    expect(types.length).toBeGreaterThan(150);
    expect(index).toContain(`${types.length} event types`);
    expect(index).toContain("**Focus sessions**");
    expect(index).toContain("focus_session (");
    expect(index).toContain("event-catalog/<prefix>");
    // No per-type line, and a fraction of the whole (~11k tokens).
    expect(index).not.toContain("`focus_session.closed.completed`");
    expect(index.length).toBeLessThan(8000);
  });

  it("each prefix of the index, read together, lists every catalogued type once", () => {
    const types = getFactCatalog().map((e) => e.type);
    const prefixes = [...new Set(types.map((t) => t.split(".")[0]!))];
    // As the index names them: a type with no dot is its own prefix.
    const all = everyLine(
      prefixes.map((p) => (types.includes(p) ? p : `${p}.`))
    );
    for (const t of types) expect(all).toContain(`\`${t}\``);
  });

  it("carries reach, waitable, subject, filter keys and payload keys", () => {
    const sessions = renderEventCatalog("focus_session");
    const closed = sessions
      .split("\n")
      .find((l) => l.includes("`focus_session.closed.completed`"))!;
    expect(closed).toContain("fires reactions");
    expect(closed).toContain("waitable");
    expect(closed).toContain("subject focus_session (the session)");
    expect(closed).toContain("filter: ");
    expect(closed).toContain("closedAs");
    const logged = renderEventCatalog("workspaceMember")
      .split("\n")
      .find((l) => l.includes("`workspaceMember.add.completed`"))!;
    expect(logged).toContain("logged only");
    expect(logged).not.toContain("waitable");
    expect(logged).toContain("not read yet");
    const noWorkspace = renderEventCatalog("apiKey")
      .split("\n")
      .find((l) => l.includes("`apiKey.update.completed`"))!;
    expect(noWorkspace).toContain("reactions only, no trigger");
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

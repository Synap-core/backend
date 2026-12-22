/**
 * `/start/projects`' proposals. Each row rules out a wrong outcome: a
 * template for an answer that was not given, a template proposed twice, a
 * card for a template the catalog does not hold, more cards than the count.
 */
import { describe, expect, it } from "vitest";
import {
  pickTemplateCards,
  PROJECT_CARD_COUNT,
  proposeFirstProjects,
} from "./projects-model";

describe("proposeFirstProjects", () => {
  it("proposes the intent's own template first, because of the intent", () => {
    expect(proposeFirstProjects({ intent: "crm", toolNames: [] })).toEqual([
      { slug: "crm", because: "intent" },
    ]);
  });

  it("adds a template a tool already on the pod points to", () => {
    expect(
      proposeFirstProjects({ intent: "crm", toolNames: ["GitHub read"] })
    ).toEqual([
      { slug: "crm", because: "intent" },
      { slug: "builder", because: "tools" },
    ]);
  });

  it("a template the intent and a tool both name is proposed once", () => {
    const out = proposeFirstProjects({
      intent: "builder",
      toolNames: ["GitHub issues", "GitHub merge"],
    });
    expect(out).toEqual([{ slug: "builder", because: "intent" }]);
  });

  it("an unknown or absent intent proposes nothing from it", () => {
    expect(proposeFirstProjects({ intent: "life-os", toolNames: [] })).toEqual(
      []
    );
    expect(proposeFirstProjects({ intent: null, toolNames: [] })).toEqual([]);
  });

  it("never more than the count", () => {
    const out = proposeFirstProjects({
      intent: "operations",
      toolNames: ["github", "postiz", "apollo", "stripe"],
    });
    expect(out).toHaveLength(PROJECT_CARD_COUNT);
  });

  it("is deterministic", () => {
    const input = { intent: "crm", toolNames: ["postiz"] };
    expect(proposeFirstProjects(input)).toEqual(proposeFirstProjects(input));
  });
});

describe("pickTemplateCards", () => {
  const catalog = [{ slug: "builder" }, { slug: "crm" }];

  it("keeps proposal order and each card's reason", () => {
    expect(
      pickTemplateCards(catalog, [
        { slug: "crm", because: "intent" },
        { slug: "builder", because: "tools" },
      ])
    ).toEqual([
      { entry: { slug: "crm" }, because: "intent" },
      { entry: { slug: "builder" }, because: "tools" },
    ]);
  });

  it("never draws a template the catalog does not hold", () => {
    expect(
      pickTemplateCards(catalog, [{ slug: "operations", because: "intent" }])
    ).toEqual([]);
  });
});

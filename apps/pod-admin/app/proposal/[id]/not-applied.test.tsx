/**
 * AN APPROVED REQUEST SAYS WHAT OF IT DID NOT APPLY, rendered on its page.
 *
 * The pod's receipt (`data.materialized.receipt`) names an update left out
 * because its record was gone, and a landed record whose stage did not move.
 * The page must say each one, "Not applied: <item> — <reason>", by the name
 * a person knows the item by; with everything applied it draws nothing.
 * Rendered with react-dom/server (pod-admin's vitest runs in node).
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NotApplied } from "./NotApplied";

const data = {
  operations: [
    { op: "create_entity", ref: "note", title: "Visit report" },
    { op: "create_entity", ref: "acme", title: "Acme SA" },
    { op: "update_entity", ref: "bob", entityId: "e-bob" },
  ],
  materialized: {
    receipt: [
      { key: "note", opIndex: 0, op: "create_entity", state: "landed" },
      {
        key: "acme",
        opIndex: 1,
        op: "create_entity",
        state: "linked",
        notApplied: ["Its stage did not move to Won."],
      },
      {
        key: "bob",
        opIndex: 2,
        op: "update_entity",
        state: "skipped",
        reason: "The record was deleted.",
      },
    ],
  },
};

const render = (d: unknown) =>
  renderToStaticMarkup(createElement(NotApplied, { data: d }));

describe("the approved request's page says what did not apply", () => {
  it("names each part that did not apply, and why", () => {
    const html = render(data);
    expect(html).toContain("data-not-applied");
    expect(html).toContain("Not applied");
    expect(html).toContain("Acme SA — Its stage did not move to Won.");
    expect(html).toContain("bob — The record was deleted.");
    expect(html).not.toContain("Visit report");
  });

  it("everything applied: nothing drawn", () => {
    expect(
      render({
        materialized: {
          receipt: [{ key: "note", op: "create_entity", state: "landed" }],
        },
      })
    ).toBe("");
  });
});

/**
 * A record's fields read in the vocabulary's own case: "Target surface",
 * never "TARGET SURFACE" (founder review e870b7f6, a design's page). Drawn
 * from the shared plan, through the real rows.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { planEntityFields } from "@synap-core/types/property-render";
import { FieldList } from "./field-list";

describe("FieldList", () => {
  it("draws each label as written, never upper-cased", () => {
    const plan = planEntityFields({
      definitions: [
        {
          id: "d1",
          slug: "target-surface",
          valueType: "string",
          uiHints: { label: "Target surface" },
        },
        {
          id: "d2",
          slug: "design-scope",
          valueType: "string",
          uiHints: { label: "Scope" },
        },
      ],
      values: {
        "target-surface": "pod admin › Backups",
        "design-scope": "page",
      },
      header: { title: "Backups status page" },
    });
    const html = renderToStaticMarkup(<FieldList plan={plan} />);
    const terms = html.match(/<dt\b[^>]*>/g) ?? [];
    // Non-vacuity: the two labels are drawn.
    expect(terms).toHaveLength(2);
    for (const dt of terms) expect(dt).not.toMatch(/\buppercase\b/);
    expect(html).toContain("pod admin › Backups");
  });
});

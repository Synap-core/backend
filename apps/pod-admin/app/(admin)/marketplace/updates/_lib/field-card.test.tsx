/**
 * A field the catalog alone changed has one box: ticked, it takes the
 * catalog's; a no given before opens unticked. An edit the catalog did not
 * touch asks nothing.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { PackageUpdateField } from "./contract";
import { en } from "./copy";
import { FieldCard } from "./field-card";
import type { ChoiceId } from "./updates-model";

const draw = (field: Partial<PackageUpdateField>, choice?: ChoiceId) =>
  renderToStaticMarkup(
    <FieldCard
      field={{
        key: "description",
        label: "Description",
        state: "updates",
        base: "old",
        desired: "new",
        live: "old",
        ...field,
      }}
      recommended={null}
      choice={choice}
      edited={undefined}
      onChoose={() => {}}
      onEdit={() => {}}
    />
  );
const box = (html: string) => {
  const input = /<input[^>]*type="checkbox"[^>]*>/.exec(html)?.[0];
  return input ? /checked/.test(input) : null;
};

describe("FieldCard", () => {
  it("what the catalog alone changed is ticked, and says what a no does once unticked", () => {
    expect(box(draw({}))).toBe(true);
    expect(draw({})).not.toContain(en["field.take.no"]);
    expect(box(draw({}, "mine"))).toBe(false);
    expect(draw({}, "mine")).toContain(en["field.take.no"]);
  });

  it("one refused before opens unticked, and can be taken", () => {
    const refused = { state: "yours", base: "new", saidNo: true } as const;
    expect(box(draw(refused))).toBe(false);
    expect(box(draw(refused, "catalog"))).toBe(true);
    expect(draw(refused)).not.toContain(en["field.yours"]);
  });

  it("their own edit asks nothing", () => {
    const html = draw({ state: "yours", base: "new", live: "mine" });
    expect(box(html)).toBeNull();
    expect(html).toContain(en["field.yours"]);
  });
});

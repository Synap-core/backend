/**
 * The boxes an update asks with: a yes that also changes other spaces says so
 * under its own line, beside the reason, and no other line does.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChoiceBoxes } from "./choice-boxes";
import { en } from "./copy";

const CHOICES = [
  { id: "a", label: "Here", note: "New in the template", suggested: false },
  {
    id: "b",
    label: "There too",
    note: "You changed it",
    suggested: false,
    reachesOthers: true as const,
  },
];
const draw = (reaches?: string) =>
  renderToStaticMarkup(
    <ChoiceBoxes
      title="Tick"
      reaches={reaches}
      choices={CHOICES}
      ticked={new Set()}
      disabled={false}
      onTick={() => {}}
    />
  );

describe("ChoiceBoxes", () => {
  it("says it under the line that reaches other spaces, after its reason", () => {
    const out = draw(en["space.reaches"]);
    expect(out.split(en["space.reaches"])).toHaveLength(2);
    expect(out.indexOf(en["space.reaches"])).toBeGreaterThan(
      out.indexOf("You changed it")
    );
  });

  it("a page where every line does says it nowhere", () => {
    expect(draw()).not.toContain(en["space.reaches"]);
  });
});

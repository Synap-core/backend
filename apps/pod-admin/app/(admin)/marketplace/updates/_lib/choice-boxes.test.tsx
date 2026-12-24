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
const draw = (
  reaches: string,
  choices: Parameters<typeof ChoiceBoxes>[0]["choices"] = CHOICES
) =>
  renderToStaticMarkup(
    <ChoiceBoxes
      title="Tick"
      reaches={reaches}
      foldTitle={(n) => `Said no (${n})`}
      choices={choices}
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

  it("folds, closed and below, what somebody already said no to", () => {
    const out = draw("", [{ ...CHOICES[0]!, saidNo: true }, CHOICES[1]!]);
    const [open, folded] = out.split("<details");
    expect(open).toContain("There too");
    expect(open).not.toContain("Here");
    expect(folded).toContain("Said no (1)");
    expect(folded).toContain("Here");
    expect(folded).not.toMatch(/^[^>]*open/);
  });

  it("with only refused lines it asks nothing, and with none there is no fold", () => {
    const out = draw(
      "",
      CHOICES.map((c) => ({ ...c, saidNo: true as const }))
    );
    expect(out).toContain("Said no (2)");
    expect(out).not.toContain("<legend");
    expect(draw("")).not.toContain("<details");
  });
});

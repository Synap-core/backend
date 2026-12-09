/**
 * The cell page's Settings form (`SettingsForm`): its first field edits the
 * cell's DESCRIPTION and nothing else, and nothing generates code from it, so
 * it is labelled "Description" and says where the code is changed (review
 * round, 8 Dec 2026: it read "What this cell should do", which promised an
 * instruction the page never follows).
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsForm } from "./cell-version-inspector";
import { en } from "./copy";

const FORM = {
  name: "Deal card",
  description: "Shows a deal.",
  source: "<p>deal</p>",
  props: "",
  reads: "",
};

const draw = (editable: boolean) =>
  renderToStaticMarkup(
    <SettingsForm
      form={FORM}
      set={() => () => {}}
      problems={{}}
      editable={editable}
      ready
      failed={false}
      onRetry={() => {}}
      selected={3}
      dirty={false}
      onDiscard={() => {}}
    />
  );

describe("the cell's Settings form", () => {
  it("labels the field it edits: Description, with where the code changes", () => {
    const out = draw(true);
    expect(out).toContain(`>${en["cells.form.description"]}<`);
    expect(out).toContain(en["cells.form.descriptionNote"]);
    expect(out).not.toContain("What this cell should do");
  });
});

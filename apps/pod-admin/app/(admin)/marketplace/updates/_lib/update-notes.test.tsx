/**
 * The update review page's "What's new": a renderer bundle's release notes
 * (`plan.notes`, what the newest version brings), shown as written; nothing
 * when the plan carries none. The page passes the plan's notes straight
 * through (read from its source: the page itself has no render test).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { UpdateNotes } from "./update-notes";
import { en } from "./copy";

describe("UpdateNotes", () => {
  // Catches: notes a plan carries never reaching the review page.
  it("lists each note, as written, under its heading", () => {
    const out = renderToStaticMarkup(
      <UpdateNotes notes={["Tables are rebuilt.", "Maps draw places."]} />
    );
    expect(out).toContain(en["review.notes"]);
    expect(out).toContain("<li>Tables are rebuilt.</li>");
    expect(out).toContain("<li>Maps draw places.</li>");
  });

  it("says nothing when the plan carries no notes", () => {
    expect(renderToStaticMarkup(<UpdateNotes notes={undefined} />)).toBe("");
    expect(renderToStaticMarkup(<UpdateNotes notes={[]} />)).toBe("");
  });

  it("the review page passes the plan's notes to it", () => {
    const page = readFileSync(
      new URL("../[slug]/page.tsx", import.meta.url),
      "utf8"
    );
    expect(page).toContain("<UpdateNotes notes={plan.notes} />");
  });
});

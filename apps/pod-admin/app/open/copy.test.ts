import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogProblems, createT } from "@synap-core/types/i18n";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { en, fr } from "./copy";

describe("/open's catalogs", () => {
  it("translates every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });

  it("names the document's modes Read · Source, and the bar's link button for what it does", () => {
    const t = createT("en", { en, fr });
    expect(t("document.mode.read")).toBe("Read");
    expect(t("document.mode.source")).toBe("Source");
    expect(t("document.mark.live")).toBe("Live");
    // It copies a link that asks for a sign-in: it shares nothing by itself.
    expect(t("reader.copyLink")).toBe("Copy link");
    expect(createT("fr", { en, fr })("reader.copyLink")).toBe("Copier le lien");
  });
});

/**
 * The hint "You can read it here. Edit it in the Synap app." and every line
 * with its meaning ("Reply in the Synap app", "a copy to read", "Editing here
 * comes with Synap's renderers") left pod admin, in every locale (founder,
 * 4 Dec 2026). The scan reads every source file of the app, comments
 * stripped, so a copy in a `copy.ts`, a `frame-copy.ts` or a JSX literal is
 * caught wherever it is added. What it does NOT see: the same meaning in
 * other words, or a sentence built from parts.
 */
describe("the read-here / edit-in-the-app hint is gone from pod admin", () => {
  const APP = join(fileURLToPath(new URL(".", import.meta.url)), "..");
  const files: { path: string; body: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === ".next") continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
        files.push({
          path: relative(APP, full),
          body: stripComments(readFileSync(full, "utf8"), "ts"),
        });
      }
    }
  };
  walk(APP);
  const HINT =
    /read it here|Edit it in the Synap app|Reply in the Synap app|copy to read|Editing here comes with|lire ici|Modifiez-le dans l’application|copie à lire|L’édition ici vient/i;

  it("scans the app, its catalogs included (guards against a broken walker)", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files.some((f) => f.path === join("open", "copy.ts"))).toBe(true);
    expect(
      files.some(
        (f) => f.path === join("_lib", "object", "content", "frame-copy.ts")
      )
    ).toBe(true);
    // The pattern still sees a literal sample of what it hunts.
    expect("You can read it here. Edit it in the Synap app.").toMatch(HINT);
    expect("Vous pouvez le lire ici.").toMatch(HINT);
  });

  it("no file says it, in English or in French", () => {
    expect(files.filter((f) => HINT.test(f.body)).map((f) => f.path)).toEqual(
      []
    );
  });
});

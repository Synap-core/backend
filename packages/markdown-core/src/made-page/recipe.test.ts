import { describe, expect, it } from "vitest";
import {
  PAGE_TYPES,
  defaultRecipe,
  DEFAULT_PAPER,
  isPdfRecipe,
  lookOfRecipe,
  paperOfPdf,
  parsePaper,
  parseRecipe,
  recipeKey,
  recipeOfLook,
} from "./recipe.js";

describe("parseRecipe", () => {
  it.each(PAGE_TYPES)("%s: its default reads back as itself", (type) => {
    const recipe = defaultRecipe(type);
    expect(parseRecipe(recipe)).toEqual({ ok: true, recipe });
  });

  it("a setting left out takes its default", () => {
    const parsed = parseRecipe({
      type: "page",
      template: "update",
      settings: { width: "wide" },
    });
    expect(parsed).toMatchObject({
      ok: true,
      recipe: {
        settings: {
          theme: "paper",
          width: "wide",
          cover: "title",
          contents: false,
        },
      },
    });
  });

  it.each([
    [{ type: "poster", template: "blank" }],
    // A template of another type.
    [{ type: "page", template: "pitch" }],
    [{ type: "page", template: "report", settings: { width: "huge" } }],
    [{ type: "page", template: "report", settings: { contents: "yes" } }],
    [{ type: "page", template: "report", settings: { notes: true } }],
    [{ type: "page", template: "report", settings: ["wide"] }],
    [null],
  ])("refuses %j", (raw) => {
    expect(parseRecipe(raw).ok).toBe(false);
  });
});

describe("recipeKey", () => {
  it("is the same whatever the order of the settings", () => {
    const { settings, ...rest } = defaultRecipe("page");
    const reversed = Object.fromEntries(Object.entries(settings).reverse());
    expect(recipeKey({ ...rest, settings: reversed })).toBe(
      recipeKey(defaultRecipe("page"))
    );
    expect(
      recipeKey({ ...rest, settings: { ...settings, width: "wide" } })
    ).not.toBe(recipeKey(defaultRecipe("page")));
  });
});

describe("the PDFs made while a PDF was a type", () => {
  const pdf = (template: string, settings: Record<string, unknown> = {}) => ({
    type: "pdf",
    template,
    settings,
  });

  it.each([
    ["blank", false],
    ["report", true],
    ["memo", false],
    ["brief", false],
  ])("%s reads as the page of that template", (template, contents) => {
    expect(parseRecipe(pdf(template, { paper: "letter" }))).toEqual({
      ok: true,
      recipe: {
        type: "page",
        template,
        settings: { theme: "paper", width: "narrow", cover: "title", contents },
      },
    });
  });

  it("the name and date it showed are the cover's", () => {
    expect(parseRecipe(pdf("memo", { byline: true }))).toMatchObject({
      recipe: { settings: { cover: "byline" } },
    });
  });

  it("keeps the paper it was laid out for; any other recipe has none", () => {
    expect(paperOfPdf(pdf("memo", { paper: "letter", byline: true }))).toEqual({
      ...DEFAULT_PAPER,
      paper: "letter",
    });
    expect(paperOfPdf(pdf("memo", { paper: "a9" }))).toEqual(DEFAULT_PAPER);
    expect(paperOfPdf(pdf("memo"))).toEqual(DEFAULT_PAPER);
    expect(paperOfPdf(defaultRecipe("page"))).toBeNull();
    expect(isPdfRecipe(defaultRecipe("page"))).toBe(false);
    expect(parseRecipe(pdf("poster")).ok).toBe(false);
  });

  it("the paper is read strictly", () => {
    expect(parsePaper({})).toEqual(DEFAULT_PAPER);
    expect(parsePaper({ paper: "a9" })).toBeNull();
    expect(parsePaper({ colour: "red" })).toBeNull();
    expect(parsePaper("a4")).toBeNull();
  });
});

describe("the looks of pages made before recipes", () => {
  it.each(["page", "report", "slides"])("%s is a valid recipe", (look) => {
    const recipe = recipeOfLook(look)!;
    expect(parseRecipe(recipe)).toEqual({ ok: true, recipe });
    expect(lookOfRecipe(recipe)).toBe(look);
  });

  it("another look, or a template no look made, has none", () => {
    expect(recipeOfLook("poster")).toBeNull();
    expect(recipeOfLook("toString")).toBeNull();
    expect(
      lookOfRecipe({ ...defaultRecipe("page"), template: "memo" })
    ).toBeNull();
  });
});

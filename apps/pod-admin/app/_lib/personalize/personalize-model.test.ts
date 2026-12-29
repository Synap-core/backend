import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import {
  PAGE_TYPES,
  defaultRecipe,
  settingsOf,
  templatesOf,
} from "../object/content/made-page";
import { NO_PEOPLE } from "../object/share/page-people-model";
import { PERSONALIZE_CATALOGS, en } from "./copy";
import {
  PANEL_START,
  currentRecipe,
  myTemplateShown,
  pageToUpdate,
  panelMove,
  panelStart,
  saveProblem,
  whoSees,
  type MadePage,
  type NotSaved,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import { optionKey, settingKey } from "./words";

const run = (moves: PanelMove[], from: PanelState = PANEL_START) =>
  moves.reduce(panelMove, from);

describe("the recipe on screen", () => {
  it("each type keeps its own while another is looked at", () => {
    const s = run([
      { do: "template", template: "update" },
      { do: "setting", key: "width", value: "wide" },
      { do: "type", type: "slides" },
      { do: "template", template: "recap" },
      { do: "type", type: "page" },
    ]);
    expect(currentRecipe(s)).toMatchObject({
      type: "page",
      template: "update",
      settings: { width: "wide" },
    });
    expect(s.recipes.slides.template).toBe("recap");
    expect(s.recipes.pdf).toEqual(defaultRecipe("pdf"));
  });

  it("one of the person's own templates brings its whole recipe, type included", () => {
    const recipe = {
      ...defaultRecipe("pdf"),
      template: "memo" as const,
    };
    expect(currentRecipe(run([{ do: "recipe", recipe }]))).toEqual(recipe);
  });
});

describe("undo and redo", () => {
  it("walk the settings back and forward, each type's own", () => {
    const s = run([
      { do: "template", template: "update" },
      { do: "type", type: "slides" },
      { do: "setting", key: "theme", value: "ink" },
      // Picked again as it is: nothing to undo.
      { do: "setting", key: "theme", value: "ink" },
    ]);
    const once = run([{ do: "undo" }], s);
    expect(once.recipes.slides).toEqual(defaultRecipe("slides"));
    expect(once.recipes.page.template).toBe("update");
    const twice = run([{ do: "undo" }], once);
    // The page's own change, shown on the page.
    expect(currentRecipe(twice)).toEqual(defaultRecipe("page"));
    expect(run([{ do: "undo" }], twice)).toBe(twice);
    const again = run([{ do: "redo" }, { do: "redo" }], twice);
    expect(again.recipes).toEqual(s.recipes);
    expect(again.type).toBe("slides");
  });

  it("a new change forgets what was undone", () => {
    const s = run([
      { do: "template", template: "update" },
      { do: "undo" },
      { do: "template", template: "blank" },
    ]);
    expect(run([{ do: "redo" }], s)).toBe(s);
  });
});

describe("a save that saved nothing", () => {
  const save: PanelMove = { do: "save" };
  const refused = (why: NotSaved): PanelMove => ({ do: "notSaved", why });
  const wide: PanelMove = { do: "setting", key: "width", value: "wide" };

  it("stays on the preview with its reason, until the next try", () => {
    for (const why of ["failed", "notAllowed"] as const) {
      const s = run([{ do: "preview" }, save, refused(why), wide]);
      expect(s).toMatchObject({ step: "preview", saving: null });
      expect(saveProblem(s)).toBe(why);
      expect(saveProblem(run([save], s))).toBeNull();
    }
  });

  it("changed by hand: the yes is for the recipe it was about, and no other", () => {
    const asked = run([save, refused("edited")]);
    expect(saveProblem(asked)).toBe("replace");
    expect(saveProblem(run([wide], asked))).toBe("moved");
    expect(saveProblem(run([{ do: "type", type: "pdf" }], asked))).toBe(
      "moved"
    );
    expect(saveProblem(run([wide, { do: "undo" }], asked))).toBe("replace");
    // The answer came after the settings moved.
    expect(saveProblem(run([save, wide, refused("edited")]))).toBe("moved");
  });

  it("another page picked to update starts clean", () => {
    const s = run([
      save,
      refused("edited"),
      { do: "update", recipe: defaultRecipe("pdf") },
    ]);
    expect(s).toMatchObject({ step: "preview", type: "pdf" });
    expect(saveProblem(s)).toBeNull();
  });
});

describe("where the panel opens", () => {
  it("on the preview, when the address names a recipe", () => {
    const recipe = defaultRecipe("slides");
    expect(panelStart(recipe)).toMatchObject({
      step: "preview",
      type: "slides",
    });
    expect(panelStart(null).step).toBe("start");
  });

  it("again: its pages if it has some, never over a save under way", () => {
    const at = run([{ do: "preview" }]);
    const reopen = (pages: boolean): PanelMove => ({ do: "reopen", pages });
    expect(run([reopen(false)], at).step).toBe("preview");
    expect(run([reopen(true)], at).step).toBe("start");
    expect(run([{ do: "save" }, reopen(true)], at).step).toBe("preview");
    // Sharing the document as it is was a visit.
    expect(run([{ do: "document" }, reopen(false)]).step).toBe("start");
  });
});

describe("the page a save would update", () => {
  const recipe = defaultRecipe("page");
  const page = (over: Partial<MadePage>): MadePage => ({
    pageId: "p9",
    recipe: { ...recipe, settings: { ...recipe.settings, width: "wide" } },
    mine: true,
    public: "live",
    ...over,
  });

  it("is the person's own of the same type and template, whatever its settings", () => {
    expect(pageToUpdate(recipe, [page({})])?.pageId).toBe("p9");
    expect(pageToUpdate(recipe, [page({ mine: false })])).toBeNull();
    expect(
      pageToUpdate(recipe, [
        page({ recipe: { ...recipe, template: "update" } }),
        page({ recipe: defaultRecipe("pdf") }),
      ])
    ).toBeNull();
    expect(pageToUpdate(recipe, [])).toBeNull();
  });
});

describe("the person's own templates", () => {
  it("one is chosen only while the screen shows exactly its recipe", () => {
    const mine = [{ id: "a", name: "A", recipe: defaultRecipe("slides") }];
    expect(myTemplateShown(mine, defaultRecipe("slides"))?.id).toBe("a");
    expect(myTemplateShown(mine, defaultRecipe("page"))).toBeNull();
  });
});

describe("who can see it now", () => {
  const see = (
    publicCopy: Parameters<typeof whoSees>[0]["publicCopy"],
    over: Partial<Parameters<typeof whoSees>[0]> = {}
  ) =>
    whoSees({
      inSpace: true,
      publicCopy,
      people: NO_PEOPLE,
      ...over,
    });

  it("anyone, while a public copy is live, even while Stop is asked", () => {
    expect(see("live").audience).toBe("anyone");
    expect(see("confirmStop").audience).toBe("anyone");
  });

  it("the space, or the person alone; sure only once the pod said so", () => {
    expect(see("off")).toEqual({
      audience: "space",
      sure: true,
      people: NO_PEOPLE,
    });
    expect(see("policyOff", { inSpace: false })).toEqual({
      audience: "owner",
      sure: true,
      people: NO_PEOPLE,
    });
    for (const unknown of ["checking", "unread", "notAllowed"] as const) {
      expect(see(unknown).sure, unknown).toBe(false);
    }
    expect(see(null).sure).toBe(false);
  });

  it("counts the people it was shared with by name; not known is never none", () => {
    const people = { joined: 2, invited: 1 };
    expect(see("off", { people })).toMatchObject({ sure: true, people });
    // Anyone with the link can open it: the names add nothing.
    expect(see("live", { people }).people).toEqual(NO_PEOPLE);
    expect(see("off", { people: null }).sure).toBe(false);
  });
});

describe("words", () => {
  it("the French catalog holds every English key and parses", () => {
    expect(catalogProblems(PERSONALIZE_CATALOGS)).toEqual([]);
  });

  it("every template, setting and option has words", () => {
    const missing = PAGE_TYPES.flatMap((type) => [
      ...templatesOf(type).map((template) => `template.${template}`),
      ...settingsOf(type).flatMap((field) => [
        settingKey(field),
        ...(field.type === "enum"
          ? field.options.map((option) => optionKey(field, option))
          : []),
      ]),
    ]).filter((key) => !(key in en));
    expect(missing).toEqual([]);
  });
});

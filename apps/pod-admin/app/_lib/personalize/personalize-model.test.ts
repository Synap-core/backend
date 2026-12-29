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
  isAsShown,
  myTemplateShown,
  pageOnScreen,
  panelMove,
  whoSees,
  type MadePage,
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

describe("making", () => {
  const recipe = currentRecipe(PANEL_START);

  it("leads where it was asked to: saved, or on to Share", () => {
    for (const then of ["made", "share"] as const) {
      const s = run([
        { do: "make", then },
        { do: "madeIt", pageId: "p1", recipe },
      ]);
      expect(s.step).toBe(then);
      expect(pageOnScreen(s, null)?.pageId).toBe("p1");
    }
  });

  it("a failure keeps the page made before, and where the retry leads", () => {
    const s = run([
      { do: "make", then: "made" },
      { do: "madeIt", pageId: "p1", recipe },
      { do: "make", then: "share" },
      { do: "failed" },
    ]);
    expect(s).toMatchObject({ step: "failed", then: "share" });
    expect(s.made?.pageId).toBe("p1");
  });

  it("a page changed by hand asks first, and keeps where the make leads", () => {
    const s = run([{ do: "make", then: "share" }, { do: "edited" }]);
    expect(s).toMatchObject({ step: "edited", then: "share" });
  });
});

describe("while the full page is open over what the panel says", () => {
  const recipe = currentRecipe(PANEL_START);
  const wide: PanelMove = { do: "setting", key: "width", value: "wide" };

  it("what was said of one recipe is over with the next: type, setting, undo", () => {
    for (const said of ["failed", "edited"] as const) {
      const s = run([wide, { do: "make", then: "made" }, { do: said }]);
      expect(s.step).toBe(said);
      for (const next of [
        { do: "type", type: "pdf" },
        { do: "template", template: "update" },
        { do: "undo" },
      ] as PanelMove[])
        expect(run([next], s).step).toBe("personalize");
    }
  });

  it("a page being made goes on, whatever is opened or pressed meanwhile", () => {
    const making = run([{ do: "make", then: "made" }]);
    expect(run([{ do: "personalize" }], making).step).toBe("making");
    expect(run([wide], making).step).toBe("making");
    const share = run([{ do: "share" }], making);
    expect(share).toMatchObject({ step: "making", then: "share" });
    const done = { do: "madeIt", pageId: "p1", recipe } as const;
    expect(run([done], share).step).toBe("share");
  });

  it("settings moved while it was made: it is kept, and they are not called saved", () => {
    const s = run([
      { do: "make", then: "made" },
      wide,
      { do: "madeIt", pageId: "p1", recipe },
    ]);
    expect(s.step).toBe("personalize");
    expect(s.made).toEqual({ pageId: "p1", recipe });
  });

  it("changed by hand is asked only over the recipe it was about", () => {
    const asked = run([{ do: "make", then: "made" }]);
    expect(run([{ do: "edited" }], asked).step).toBe("edited");
    expect(run([wide, { do: "edited" }], asked).step).toBe("personalize");
  });

  it("nothing saved, and never read: kept to be said, until the next try", () => {
    const making = run([{ do: "make", then: "made" }]);
    const said = (moves: PanelMove[]) => run(moves, making).notSaved;
    // The answer came after the settings moved, or before.
    expect(said([wide, { do: "edited" }])).toBe(true);
    expect(said([{ do: "edited" }, wide])).toBe(true);
    expect(said([wide, { do: "failed" }, { do: "undo" }])).toBe(true);
    // Read in the panel, where Back to settings leads on.
    expect(said([{ do: "failed" }, { do: "personalize" }, wide])).toBe(false);
    expect(said([wide, { do: "edited" }, { do: "make", then: "made" }])).toBe(
      false
    );
    expect(said([wide, { do: "madeIt", pageId: "p1", recipe }])).toBe(false);
  });
});

describe("the page on screen", () => {
  const recipe = defaultRecipe("page");
  const older = {
    ...recipe,
    settings: { ...recipe.settings, width: "wide" },
  };
  const page = (over: Partial<MadePage>): MadePage => ({
    pageId: "p9",
    recipe: older,
    mine: true,
    public: "live",
    ...over,
  });

  it("is the one the pod holds, though this browser never made it, and says its settings are older", () => {
    const shown = pageOnScreen(PANEL_START, [page({})])!;
    expect(shown.pageId).toBe("p9");
    expect(isAsShown(shown, PANEL_START)).toBe(false);
    const back = run([{ do: "setting", key: "width", value: "wide" }]);
    expect(isAsShown(shown, back)).toBe(true);
  });

  it("is never someone else's page, nor another template's", () => {
    expect(pageOnScreen(PANEL_START, [page({ mine: false })])).toBeNull();
    expect(
      pageOnScreen(PANEL_START, [
        page({ recipe: { ...recipe, template: "update" } }),
      ])
    ).toBeNull();
    expect(pageOnScreen(PANEL_START, null)).toBeNull();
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
      exists: true,
      inSpace: true,
      publicCopy,
      people: NO_PEOPLE,
      ...over,
    });

  it("nobody only once the pod said there is no page; before that, not checked", () => {
    expect(see(null, { exists: false }).audience).toBe("nobody");
    expect(see(null, { exists: null }).audience).toBe("unread");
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

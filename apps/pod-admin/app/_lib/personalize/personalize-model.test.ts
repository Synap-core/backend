import { describe, expect, it } from "vitest";
import { catalogProblems } from "@synap-core/types/i18n";
import {
  PAGE_PAPER,
  PAGE_TYPES,
  defaultRecipe,
  settingsOf,
  templatesOf,
  type PageSettingField,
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
  saveProblem as problemOf,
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
  });

  it("one of the person's own templates brings its whole recipe, type included", () => {
    const recipe = {
      ...defaultRecipe("slides"),
      template: "recap" as const,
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
  const save: PanelMove = { do: "save", pageId: null };
  /** No page of its own yet, unless given. */
  const saveProblem = (s: PanelState, pages: MadePage[] = []) =>
    problemOf(s, pages);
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
    expect(saveProblem(run([{ do: "type", type: "slides" }], asked))).toBe(
      "moved"
    );
    expect(saveProblem(run([wide, { do: "undo" }], asked))).toBe("replace");
    // The answer came after the settings moved.
    expect(saveProblem(run([save, wide, refused("edited")]))).toBe("moved");
  });

  it("the yes is for the page it was about, never another of the same settings", () => {
    const recipe = defaultRecipe("page");
    const page = (pageId: string): MadePage => ({
      pageId,
      recipe,
      mine: true,
      public: "off",
      pdf: false,
      changedAt: new Date(0),
    });
    const pages = [page("a"), page("b")];
    // A is being saved; the person goes to B before the answer.
    const s = run([
      { do: "update", pageId: "a", recipe },
      { do: "save", pageId: "a" },
      { do: "start" },
      { do: "update", pageId: "b", recipe },
      refused("edited"),
    ]);
    expect(pageToUpdate(s, pages)?.pageId).toBe("b");
    expect(saveProblem(s, pages)).toBe("moved");
    const onA = run([
      { do: "update", pageId: "a", recipe },
      { do: "save", pageId: "a" },
      refused("edited"),
    ]);
    expect(saveProblem(onA, pages)).toBe("replace");
  });

  it("reopened after it: the preview and its reason, before the pages", () => {
    const s = run([save, refused("failed"), { do: "reopen", pages: true }]);
    expect(s.step).toBe("preview");
    expect(saveProblem(s)).toBe("failed");
  });

  it("the page already picked keeps what was changed since", () => {
    const pick = {
      do: "update",
      pageId: "p1",
      recipe: defaultRecipe("page"),
    } as const;
    const s = run([pick, wide, { do: "reopen", pages: true }, pick]);
    expect(s.step).toBe("preview");
    expect(currentRecipe(s).settings.width).toBe("wide");
    // Slides looked at meanwhile.
    const back = run([{ do: "type", type: "slides" }, pick], s);
    expect(currentRecipe(back)).toEqual(currentRecipe(s));
    // Another one, or another template since: that page's own recipe.
    const other = run([{ ...pick, pageId: "p2" }], s);
    expect(currentRecipe(other).settings.width).toBe("narrow");
  });

  it("another page picked to update starts clean", () => {
    const s = run([
      save,
      refused("edited"),
      { do: "update", pageId: "p2", recipe: defaultRecipe("slides") },
    ]);
    expect(s).toMatchObject({ step: "preview", type: "slides" });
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
    expect(run([{ do: "save", pageId: null }, reopen(true)], at).step).toBe(
      "preview"
    );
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
    pdf: false,
    changedAt: new Date(0),
    ...over,
  });

  it("is the person's own of the same type and template, whatever its settings", () => {
    expect(pageToUpdate(PANEL_START, [page({})])?.pageId).toBe("p9");
    expect(pageToUpdate(PANEL_START, [page({ mine: false })])).toBeNull();
    expect(
      pageToUpdate(PANEL_START, [
        page({ recipe: { ...recipe, template: "update" } }),
        page({ recipe: defaultRecipe("slides") }),
      ])
    ).toBeNull();
    expect(pageToUpdate(PANEL_START, [])).toBeNull();
  });

  it("a PDF of before is updated only when it is picked, and only as what it was", () => {
    const old = page({ pageId: "old", pdf: true });
    const now = page({ pageId: "now" });
    expect(pageToUpdate(PANEL_START, [old])).toBeNull();
    expect(pageToUpdate(PANEL_START, [old, now])?.pageId).toBe("now");
    const picked = run([{ do: "update", pageId: "old", recipe: old.recipe }]);
    expect(pageToUpdate(picked, [now, old])?.pageId).toBe("old");
    const memo = run([{ do: "template", template: "memo" }], picked);
    expect(pageToUpdate(memo, [now, old])).toBeNull();
    // "Make another": the pick is over.
    const another = run([{ do: "start" }, { do: "choose" }], picked);
    expect(pageToUpdate(another, [now, old])?.pageId).toBe("now");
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
    const words = (field: PageSettingField) => [
      settingKey(field),
      ...(field.type === "enum"
        ? field.options.map((option) => optionKey(field, option))
        : []),
    ];
    const missing = [
      ...PAGE_TYPES.flatMap((type) => [
        ...templatesOf(type).map((template) => `template.${template}`),
        ...templatesOf(type).map((template) => `template.${template}.for`),
        ...settingsOf(type).flatMap(words),
      ]),
      ...PAGE_PAPER.flatMap(words),
    ].filter((key) => !(key in en));
    expect(missing).toEqual([]);
  });
});

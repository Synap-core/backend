/**
 * THE RECIPE of a made page: which type, which template, which settings. One
 * declaration, beside the renderer that draws it (`./render.ts`); the pod's
 * door validates with it, pod admin's panel draws its controls from it.
 *
 * A setting is a field of the shared form vocabulary
 * (`@synap-core/types/form-spec`: `enum`, `boolean`), named by KEYS: the
 * words are each surface's catalog.
 */

export const PAGE_TYPES = ["page", "slides", "pdf"] as const;
export type PageType = (typeof PAGE_TYPES)[number];

/** The templates of each type; `blank` = the document's text, no layout of its own. */
export const PAGE_TEMPLATES = {
  page: ["blank", "report", "update", "onepager"],
  slides: ["blank", "pitch", "status", "recap"],
  pdf: ["blank", "report", "memo", "brief"],
} as const satisfies Record<PageType, readonly string[]>;
export type PageTemplate = (typeof PAGE_TEMPLATES)[PageType][number];

export type PageSettingField =
  | {
      key: string;
      type: "enum";
      options: readonly string[];
      default: string;
    }
  | { key: string; type: "boolean"; default: boolean };

const THEME = {
  key: "theme",
  type: "enum",
  options: ["paper", "ink"],
  default: "paper",
} as const;

/**
 * Who wrote the document, and when. OFF until the person asks: a made page can
 * be published, and nobody's name goes public by default. A page says it in its
 * `cover` (its panel is at its control budget).
 */
const BYLINE = { key: "byline", type: "boolean", default: false } as const;

export const PAGE_SETTINGS = {
  page: [
    THEME,
    {
      key: "width",
      type: "enum",
      options: ["narrow", "wide"],
      default: "narrow",
    },
    {
      key: "cover",
      type: "enum",
      options: ["none", "title", "byline"],
      default: "title",
    },
    { key: "contents", type: "boolean", default: false },
  ],
  slides: [
    { key: "size", type: "enum", options: ["16:9", "4:3"], default: "16:9" },
    THEME,
    /** Shows a paragraph that starts with "Notes:" under its slide; off, it is left out. */
    { key: "notes", type: "boolean", default: false },
    BYLINE,
  ],
  pdf: [
    {
      key: "paper",
      type: "enum",
      options: ["a4", "a4-landscape", "letter", "letter-landscape"],
      default: "a4",
    },
    {
      key: "margins",
      type: "enum",
      options: ["narrow", "normal", "wide"],
      default: "normal",
    },
    /** What runs at the top of every page. */
    {
      key: "header",
      type: "enum",
      options: ["none", "title", "numbers", "both"],
      default: "both",
    },
    BYLINE,
  ],
} as const satisfies Record<PageType, readonly PageSettingField[]>;

export type PageSettings = Readonly<Record<string, string | boolean>>;

export interface PageRecipe {
  type: PageType;
  template: PageTemplate;
  /** Every setting of the type, in its declared order. */
  settings: PageSettings;
}

export function isPageType(value: unknown): value is PageType {
  return (
    typeof value === "string" &&
    (PAGE_TYPES as readonly string[]).includes(value)
  );
}

export function templatesOf(type: PageType): readonly PageTemplate[] {
  return PAGE_TEMPLATES[type];
}

export function settingsOf(type: PageType): readonly PageSettingField[] {
  return PAGE_SETTINGS[type];
}

/** What a type starts from. */
export function defaultRecipe(type: PageType): PageRecipe {
  return {
    type,
    template: ({ page: "report", slides: "pitch", pdf: "report" } as const)[
      type
    ],
    settings: Object.fromEntries(
      settingsOf(type).map((f) => [f.key, f.default])
    ),
  };
}

export type ParsedRecipe =
  { ok: true; recipe: PageRecipe } | { ok: false; problem: string };

/**
 * A recipe read strictly: a type, template, setting or value this list does
 * not declare is a problem, never dropped. A setting left out takes its
 * default, so the answer always holds every setting of its type.
 */
export function parseRecipe(raw: unknown): ParsedRecipe {
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, problem: "Not a recipe." };
  }
  const { type, template, settings } = raw as Record<string, unknown>;
  if (!isPageType(type)) {
    return {
      ok: false,
      problem: `Unknown type. Valid: ${PAGE_TYPES.join(", ")}.`,
    };
  }
  const templates = templatesOf(type);
  if (!(templates as readonly unknown[]).includes(template)) {
    return {
      ok: false,
      problem: `Unknown template for ${type}. Valid: ${templates.join(", ")}.`,
    };
  }
  if (
    settings !== undefined &&
    (typeof settings !== "object" ||
      settings === null ||
      Array.isArray(settings))
  ) {
    return { ok: false, problem: "Settings must be an object." };
  }
  const given = new Map(Object.entries(settings ?? {}));
  const out: Record<string, string | boolean> = {};
  for (const field of settingsOf(type)) {
    const value = given.has(field.key) ? given.get(field.key) : field.default;
    given.delete(field.key);
    const fits =
      field.type === "boolean"
        ? typeof value === "boolean"
        : typeof value === "string" && field.options.includes(value);
    if (!fits) {
      return { ok: false, problem: `Not a value of "${field.key}".` };
    }
    out[field.key] = value as string | boolean;
  }
  const [unknown] = given.keys();
  if (unknown !== undefined) {
    return { ok: false, problem: `${type} has no such setting: ${unknown}.` };
  }
  return {
    ok: true,
    recipe: { type, template: template as PageTemplate, settings: out },
  };
}

/** Two recipes with the same key draw the same page. */
export function recipeKey(recipe: PageRecipe): string {
  return JSON.stringify([
    recipe.type,
    recipe.template,
    settingsOf(recipe.type).map((f) => recipe.settings[f.key]),
  ]);
}

/**
 * Pages made before recipes (Dec 2026) stored one `look`. Each is a recipe
 * now, so they are still found, and made again as they were.
 */
const LOOK_RECIPES: Readonly<Record<string, PageRecipe>> = {
  page: {
    type: "page",
    template: "blank",
    settings: {
      theme: "paper",
      width: "narrow",
      cover: "none",
      contents: false,
    },
  },
  report: {
    type: "page",
    template: "report",
    settings: {
      theme: "paper",
      width: "narrow",
      cover: "title",
      contents: true,
    },
  },
  slides: {
    type: "slides",
    template: "blank",
    settings: { size: "16:9", theme: "paper", notes: false, byline: false },
  },
};

export function recipeOfLook(look: unknown): PageRecipe | null {
  return typeof look === "string" && Object.hasOwn(LOOK_RECIPES, look)
    ? LOOK_RECIPES[look]!
    : null;
}

/** The old look whose page a recipe makes again; null when none did. */
export function lookOfRecipe(recipe: PageRecipe): string | null {
  return (
    Object.entries(LOOK_RECIPES).find(
      ([, r]) => r.type === recipe.type && r.template === recipe.template
    )?.[0] ?? null
  );
}

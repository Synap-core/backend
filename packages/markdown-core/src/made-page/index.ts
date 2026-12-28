/**
 * A page made from a document: its recipe (type, template, settings) and the
 * one pure renderer that draws it. The pod stores what it returns; pod
 * admin's panel previews with the same function.
 */
export {
  PAGE_SETTINGS,
  PAGE_TEMPLATES,
  PAGE_TYPES,
  defaultRecipe,
  isPageType,
  lookOfRecipe,
  parseRecipe,
  recipeKey,
  recipeOfLook,
  settingsOf,
  templatesOf,
  type PageRecipe,
  type PageSettingField,
  type PageSettings,
  type PageTemplate,
  type PageType,
  type ParsedRecipe,
} from "./recipe.js";
export {
  PAGE_VARIABLES,
  countSpeakerNotes,
  isPageLanguage,
  pageDate,
  renderPage,
  type PageLanguage,
  type PageVariables,
  type RenderPageInput,
} from "./render.js";

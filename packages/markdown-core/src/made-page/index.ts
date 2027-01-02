/**
 * A page made from a document: its recipe (type, template, settings) and the
 * one pure renderer that draws it. The pod stores what it returns; pod
 * admin's panel previews with the same function.
 */
export {
  DEFAULT_PAPER,
  PAGE_PAPER,
  PAGE_SETTINGS,
  PAGE_TEMPLATES,
  PAGE_TYPES,
  defaultRecipe,
  isPageType,
  isPdfRecipe,
  lookOfRecipe,
  paperOfPdf,
  parsePaper,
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
  PAGE_TOP,
  PAGE_VARIABLES,
  countSpeakerNotes,
  forPaper,
  isPageLanguage,
  pageDate,
  pageOutline,
  renderPage,
  sheetSize,
  type PageLanguage,
  type PagePlace,
  type PageVariables,
  type RenderPageInput,
} from "./render.js";
export { afterDoctype, printRequest } from "./print.js";
export { shownViews } from "./shown-views.js";
export {
  drawParagraph,
  linesKey,
  tableKey,
  tieParagraphs,
  type DrawParagraphInput,
  type DrawnAtom,
  type DrawnParagraph,
  type PageText,
  type TiedText,
  type TiedUnit,
} from "./draw-paragraphs.js";

/**
 * Slides a person edits by hand: the deck, what can be done to it, and the
 * one drawing the pod stores and the editor shows.
 */
export {
  DECK_COLORS,
  MAX_DECK_CHARS,
  MAX_OBJECTS,
  MAX_SLIDES,
  MIN_SIDE,
  SHAPES,
  SLIDE_HEIGHTS,
  SLIDE_WIDTH,
  TEXT_STYLES,
  readDeck,
  sameDeck,
  slideName,
  type Deck,
  type DeckColor,
  type DeckSize,
  type ReadDeck,
  type Shape,
  type ShapeObject,
  type ItemObject,
  type Slide,
  type SlideObject,
  type TableObject,
  type TextObject,
  type TextStyle,
  type UnknownObject,
  type ViewObject,
} from "./model.js";
export {
  addObject,
  addSlide,
  duplicateSlide,
  freshSlideId,
  moveObjects,
  moveSlide,
  pasteObjects,
  placeObject,
  removeObjects,
  removeSlide,
  resizedBox,
  restack,
  rotateObject,
  setLines,
  setTextStyle,
  slideHeight,
  turned,
  updateObjects,
  type Box,
  type Handle,
  type NewObject,
} from "./ops.js";
export {
  DECK_CSS,
  objectBody,
  objectClass,
  objectStyle,
  renderDeck,
  slideHtml,
} from "./render.js";
export { safeHref } from "../made-page/escape.js";
export { deckFromMade } from "./from-made.js";
export {
  sourceKey,
  type MadeInput as MadeDeckInput,
} from "../structure/made-markup.js";
export * from "../structure/text.js";
export {
  embedOf,
  type Kept,
  type PlacedEmbed,
  type PlacedItem,
  type PlacedView,
} from "../structure/embed.js";

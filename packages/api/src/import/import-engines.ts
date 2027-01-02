/**
 * How a deep import draws records out of a note: `draw` (today's: the AI
 * draws, the import's rules fold) or `units` (segment first: the pod cuts the
 * note into units, the AI labels each, plan 4ad38d8f). The first is the
 * default. A leaf module: the route codecs and the run manifest read it.
 */
export const IMPORT_ENGINES = ["draw", "units"] as const;

export type ImportEngineName = (typeof IMPORT_ENGINES)[number];

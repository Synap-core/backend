/**
 * A new project that is the twin of a SPACE, or a new space that is the twin
 * of a project.
 *
 * Why: a space got a project beside it, with the same records and nothing
 * said ("Voile & océan" and "Plongée & océan"). A space is the home of one main
 * thing and never ends; a project is the home of the work on a big thing. The
 * person decides: never a refusal, but the sentence stands where they approve.
 *
 * NEVER STORED ON THE REQUEST. A request filed in a shared space is read by
 * everybody who reviews there, and the twin may be somebody's private space.
 * So the pod asks again for each person who looks, with their own rights, and
 * hands the answer beside the request (`placeDoubles`), never in its data.
 * Pure and browser-safe.
 */

export type PlaceDoubleReason = "doubles_space" | "doubles_project";

export interface PlaceDouble {
  why: PlaceDoubleReason;
  /** The space or the project that is already there. */
  id: string;
  name: string;
  /** The new thing's own name, when the request creates several. */
  newName?: string;
}

/** What it says to a person, on the card and in every reply. THE one copy. */
export function placeDoubleSentence(double: PlaceDouble): string {
  return double.why === "doubles_space"
    ? `This doubles your space "${double.name}", which is already the home of this. Something that should become true is a goal; one piece of work is a session.`
    : `This has the name of your project "${double.name}". A space is the home of one main thing and never ends; the work on something stays in its project.`;
}

/** The pod's answer for this reader, off a proposal read (`placeDoubles`). */
export function readPlaceDoubles(row: unknown): PlaceDouble[] {
  const given = (row as { placeDoubles?: unknown } | null)?.placeDoubles;
  if (!Array.isArray(given)) return [];
  return given.filter(
    (d): d is PlaceDouble =>
      (d?.why === "doubles_space" || d?.why === "doubles_project") &&
      typeof d.id === "string" &&
      typeof d.name === "string"
  );
}

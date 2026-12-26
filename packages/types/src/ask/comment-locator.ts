/**
 * WHERE on a designed surface a comment is pinned: the ONE shape, shared by the
 * comment anchor (api `utils/message-anchor.ts`) and a slot's anchor
 * (`./slot-anchor.ts`).
 */
import { z } from "zod";

/** Longest frame / block / story id and `contentVersion` a locator carries. */
export const COMMENT_LOCATOR_TOKEN_MAX = 200;

const locatorToken = (what: string) =>
  z
    .string()
    .trim()
    .min(1, `${what} is empty`)
    .max(
      COMMENT_LOCATOR_TOKEN_MAX,
      `${what} is longer than ${COMMENT_LOCATOR_TOKEN_MAX} characters`
    );

const locatorFraction = (axis: "x" | "y") =>
  z
    .number()
    .min(0, `point.${axis} is a fraction of the frame, from 0 to 1`)
    .max(1, `point.${axis} is a fraction of the frame, from 0 to 1`);

/** What every pin carries, whatever surface it sits on. */
const locatorPlace = {
  /** The viewport the commenter saw the surface at. */
  viewport: z.enum(["desktop", "tablet", "phone"]),
  /** Where on the frame or story, as fractions: survives resizing. */
  point: z
    .object({ x: locatorFraction("x"), y: locatorFraction("y") })
    .strict(),
  /** The design revision or the component's source hash the commenter saw;
   *  a later reader marks the pin stale when it differs (the stale mark, like
   *  a document anchor's `revision`). */
  contentVersion: locatorToken("contentVersion"),
  /** A pod file (its id) holding the crop around the pin. Shape only: a
   *  reader fetches it through the file door, under that reader's own floor. */
  screenshot: z
    .string()
    .uuid("screenshot is a pod file id (a uuid)")
    .optional(),
};

/**
 * WHERE on a designed surface an entity comment is pinned (Design app board
 * annotations, plan 48854969 §10.1). A pin sits EITHER on a design (a frame,
 * optionally one block in it) OR on a story (a component or page story),
 * never both: each branch is strict, so a design pin naming a `storyId` (or a
 * story pin naming a frame) is refused.
 */
export const CommentLocatorSchema = z.discriminatedUnion("surface", [
  z
    .object({
      surface: z.literal("design"),
      frameId: locatorToken("frameId"),
      blockId: locatorToken("blockId").optional(),
      ...locatorPlace,
    })
    .strict(),
  z
    .object({
      surface: z.literal("story"),
      storyId: locatorToken("storyId"),
      ...locatorPlace,
    })
    .strict(),
]);
export type CommentLocator = z.infer<typeof CommentLocatorSchema>;

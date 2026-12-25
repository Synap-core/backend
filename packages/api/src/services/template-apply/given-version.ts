/**
 * A space never goes back to an older template because the catalog was read.
 *
 * Catalog versions are content hashes with no order, so "older" cannot be
 * computed from two of them. What can be known: when a space is given a body,
 * the version the catalog offered AT THAT MOMENT is not newer than what the
 * space was given. It is kept beside it (`settings.template.given`), per
 * template (the space's own and each extension). A later read of the catalog
 * that still answers that version has nothing newer; any other version was
 * published since.
 *
 * It says nothing about a body a caller SENDS: that one is applied as sent.
 */
import { TRPCError } from "@trpc/server";
import { createLogger } from "@synap-core/core";
import {
  and,
  db,
  eq,
  writeTemplateState,
  type TemplateState,
} from "@synap/database";
import { cpCatalogCache } from "@synap/database/schema";

import { officialCatalogCondition } from "../capabilities/catalog-cache-query.js";

const logger = createLogger({ module: "template-apply/given-version" });

/**
 * The version the pod's catalog lists for a template: `null` when it lists
 * none, `undefined` when that could not be read.
 */
export async function catalogVersionNow(
  slug: string
): Promise<string | null | undefined> {
  try {
    const [row] = await db
      .select({ version: cpCatalogCache.version })
      .from(cpCatalogCache)
      .where(
        and(
          officialCatalogCondition(),
          eq(cpCatalogCache.kind, "template"),
          eq(cpCatalogCache.slug, slug)
        )
      )
      .limit(1);
    return row?.version ?? null;
  } catch (err) {
    logger.warn({ err, slug }, "template apply: catalog version unreadable");
    return undefined;
  }
}

/**
 * Keep what `slug` was given here, and what the catalog offered then. Best
 * effort: without it a later catalog read is not held back, and nothing else
 * is lost.
 */
export async function recordGiven(
  workspaceId: string,
  slug: string,
  given: { version: string; catalog: string | null | undefined }
): Promise<void> {
  const { version, catalog } = given;
  try {
    await writeTemplateState(db, workspaceId, (current) => ({
      given: {
        ...current?.given,
        [slug]: { version, ...(catalog === undefined ? {} : { catalog }) },
      },
    }));
  } catch (err) {
    logger.warn(
      { err, workspaceId, slug },
      "template apply: the version given was not recorded (non-fatal)"
    );
  }
}

/**
 * May what the catalog answers be older than what the space was given?
 * `offered` absent = the catalog gave no version (the copy built into the
 * image answered).
 */
export function mayBeOlder(input: {
  slug: string;
  state: Pick<TemplateState, "given"> | null | undefined;
  /** The version recorded for this template, finished or not. */
  recordedVersion: string | null | undefined;
  offered: string | null | undefined;
}): boolean {
  const given = input.state?.given?.[input.slug];
  if (!input.offered) return !!given || !!input.recordedVersion;
  return (
    !!given &&
    input.offered !== given.version &&
    input.offered === given.catalog
  );
}

/** The refusal: it says so, and nothing was written. */
export class OlderCatalogError extends TRPCError {
  constructor(
    readonly slug: string,
    readonly workspaceId: string
  ) {
    super({
      code: "CONFLICT",
      message: `This space was given a version of "${slug}" that the catalog does not offer here, and what the catalog offers may be older. Send that version again, or try once the catalog has it. Nothing was written.`,
    });
    this.name = "OlderCatalogError";
  }
}

/** The `OlderCatalogError` in an error's cause chain, or null. */
export function olderCatalogInCause(err: unknown): OlderCatalogError | null {
  let cursor: unknown = err;
  for (let depth = 0; cursor instanceof Error && depth < 6; depth++) {
    if (cursor instanceof OlderCatalogError) return cursor;
    cursor = cursor.cause;
  }
  return null;
}

/**
 * Is `slug` there and finished on this space, as its own template or as an
 * extension? Then only a person's update, or a body sent to it, changes it.
 */
export function isFinishedHere(
  state: TemplateState | null | undefined,
  slug: string
): boolean {
  if (!state) return false;
  if (state.slug === slug) return state.state === "active";
  const pack = state.packs?.find((p) => p.slug === slug);
  // A version is only ever earned by an apply that ended. What a later one
  // could not add (`notAdded`) is the person's update to finish, no reason for
  // an install that only needs it to touch it.
  return !!pack?.version && !pack.started;
}

/**
 * Does an approved body still stand over the catalog's? `stands` while the
 * catalog offers what it offered when the body was sent. `moved` = it offers
 * another version since: that newer one is what an approval re-syncs to, and
 * the body is outdated. `unsaid` = the request does not say.
 */
export async function approvedBodyStanding(
  slug: string | undefined,
  request: { catalogVersionThen?: unknown }
): Promise<"stands" | "moved" | "unsaid"> {
  if (!slug || request.catalogVersionThen === undefined) return "unsaid";
  return (await catalogVersionNow(slug)) === request.catalogVersionThen
    ? "stands"
    : "moved";
}

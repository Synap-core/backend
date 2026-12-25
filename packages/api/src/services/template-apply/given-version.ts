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

/** A body somebody sent to be applied, as `givenFor` reads it. */
export interface SentBody {
  /** The version label it came with: a catalog copy carries its own hash. */
  label?: string;
}

/**
 * What to keep of a version given to a space. `version` is always the content's
 * own (`appliedPackageVersion`), never a label.
 *
 * Only a body SENT to be applied may be ahead of the catalog. The live catalog
 * tells which: it gives this very version = this pod's copy is behind
 * (`newer`); it gives another one, and the body is an exact catalog copy = an
 * old page's, an ordinary update awaits it; else nobody can tell, and it is
 * protected. `undefined`: nothing was learned here (nobody sent it, or the
 * catalog could not be read).
 */
async function givenFor(input: {
  slug: string;
  version: string;
  sent: SentBody | undefined;
  /** What this pod's catalog offers now, when already read. */
  offered?: string;
}): Promise<Given | undefined> {
  const { slug, version, sent } = input;
  if (!sent) return undefined;
  const catalog = input.offered ?? (await catalogVersionNow(slug));
  if (catalog === undefined) return undefined;
  if (catalog === null || catalog === version) return { version, catalog };
  const { currentVersion } = await import("./catalog-copy.js");
  const live = await currentVersion(slug);
  if (live === version) return { version, catalog, newer: true };
  if (live !== null && sent.label === version) return { version };
  return { version, catalog };
}

type Given = NonNullable<TemplateState["given"]>[string];

/**
 * Keep what `slug` was given here. The same version given again by a door that
 * learned nothing about it (an app finishing what a sent body began) leaves
 * what is known of it. Best effort: without it a later catalog read is not
 * held back, and nothing else is lost.
 */
export async function recordGiven(
  workspaceId: string,
  input: Parameters<typeof givenFor>[0]
): Promise<void> {
  const { slug, version } = input;
  try {
    const given = await givenFor(input);
    await writeTemplateState(db, workspaceId, (current) =>
      !given && current?.given?.[slug]?.version === version
        ? null
        : { given: { ...current?.given, [slug]: given ?? { version } } }
    );
  } catch (err) {
    logger.warn(
      { err, workspaceId, slug },
      "template apply: the version given was not recorded (non-fatal)"
    );
  }
}

/**
 * A person chose the catalog's version for this space: `apply` brings it, and
 * from now on the space follows the catalog again. When `apply` stops before
 * it gave the space anything, what held the catalog back is put back: the next
 * start must not apply what the person did not get.
 */
export async function followCatalogAgain<T>(
  workspaceId: string,
  slug: string,
  apply: () => Promise<T>
): Promise<T> {
  let held: Given | undefined;
  await writeTemplateState(db, workspaceId, (current) => {
    held = current?.given?.[slug];
    return held
      ? { given: { ...current!.given, [slug]: { version: held.version } } }
      : null;
  });
  try {
    return await apply();
  } catch (err) {
    await writeTemplateState(db, workspaceId, (current) =>
      held && current?.given?.[slug]?.version === held.version
        ? { given: { ...current.given, [slug]: held } }
        : null
    );
    throw err;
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
      message: `This space was given a version of "${slug}" that the catalog does not offer here, and what the catalog offers may be older. Send that version again, try once the catalog has it, or let a pod admin choose the catalog's version for this space. Nothing was written.`,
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
 * Is `slug` there on this space, as its own template or as an extension: did
 * an apply of it ever end? A version is only earned by one that did. A LATER
 * update that stopped or could not add everything changes nothing here: it is
 * the person's to finish, and an install that only needs it does not touch it.
 */
export function isFinishedHere(
  state: TemplateState | null | undefined,
  slug: string
): boolean {
  if (!state) return false;
  if (state.slug === slug) return state.state === "active" || !!state.version;
  return !!state.packs?.find((p) => p.slug === slug)?.version;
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

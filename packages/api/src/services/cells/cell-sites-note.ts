/**
 * What allowing a website lets out, in plain words for the person who decides.
 * We check a site's name, not where it leads: any site allowed can receive what
 * the cell reads on the pod, and what every frame is told.
 *
 * OUR WORDS ONLY. A kind the platform ships is named by the label the code gives
 * it, never by the stored one (`kindWords`). Any other kind's name was written by somebody, an agent included, so it is shown
 * as a name, in quotes, and only when it is a short plain one: it can never
 * read as our sentence.
 */
import {
  and,
  eq,
  getDb,
  inArray,
  isNull,
  or,
  profiles,
  ProfileScope,
  SYSTEM_PROFILE_SLUGS,
} from "@synap/database";
import {
  storedDeclaredReads,
  type CellBridgeDeclaredRead,
} from "@synap-core/types/cell-bridge";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import type { DbOrTx } from "./place-cell-on-view.js";

/**
 * What every frame has, whatever it reads: the host's init names the space and
 * the object it is on and carries the page's search (`CellFrameInitContext`:
 * `workspaceId`, `workspaceName`, `anchor`, `narrow`), and what a person types
 * in the cell is the cell's.
 */
const ALWAYS_KNOWN =
  "which space and page it is on, what you search for there and what you type in it";

/** Letters, digits and spaces, 40 at most: no quote, line break or direction mark. */
const PLAIN_NAME = /^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u;
const NAME_MAX = 40;
/** More names than this is a text of the author's: the rest are not named. */
const NAMES_MAX = 3;

/** The kind a read of records is held to; null when it is held to none. */
function kindOf(read: CellBridgeDeclaredRead): string | null {
  const named = read.params?.profileSlug;
  return typeof named === "string" && named !== "*" ? named : null;
}

const readsRecords = (read: CellBridgeDeclaredRead) =>
  /^(entities|lifecycle)\./.test(read.op);

/** What one read brings, in the words a person uses. */
function thingRead(read: CellBridgeDeclaredRead, kinds: KindWords): string {
  if (readsRecords(read)) {
    const kind = kindOf(read);
    if (kind === null) return "your records";
    return kinds.get(kind) ?? "records of another kind";
  }
  if (/^documents?\./.test(read.op)) return "your documents";
  if (/^views\./.test(read.op)) return "your views";
  return "other things on your pod";
}

/** How a kind a read names is said. Slug not in the map: another kind. */
type KindWords = ReadonlyMap<string, string>;

/**
 * The words for the kinds among `slugs`.
 *
 * SHIPPED, so named by our own label, only when every row a cell in this space
 * could mean by that slug is the one the platform seeded: `origin` is stamped by
 * the writer and no caller sets it. A space's own kind that reuses the slug makes
 * it somebody's kind, and a renamed built-in still reads as we call it.
 */
async function kindWords(
  slugs: readonly string[],
  workspaceId: string | null,
  reader?: Pick<DbOrTx, "select">
): Promise<KindWords> {
  if (slugs.length === 0) return new Map();
  const db = reader ?? (await getDb());
  const rows = await db
    .select({
      slug: profiles.slug,
      label: profiles.displayName,
      origin: profiles.origin,
      scope: profiles.scope,
      workspaceId: profiles.workspaceId,
    })
    .from(profiles)
    .where(
      and(
        inArray(profiles.slug, [...slugs]),
        eq(profiles.isActive, true),
        workspaceId
          ? or(
              isNull(profiles.workspaceId),
              eq(profiles.workspaceId, workspaceId)
            )
          : isNull(profiles.workspaceId)
      )
    );
  const words = new Map<string, string>();
  let named = 0;
  for (const slug of slugs) {
    const own = rows.filter((r) => r.slug === slug);
    const made = own.filter(
      (r) =>
        !SYSTEM_PROFILE_SLUGS.has(slug) ||
        r.origin !== "core" ||
        r.scope !== ProfileScope.SYSTEM ||
        r.workspaceId !== null
    );
    if (own.length > 0 && made.length === 0) {
      words.set(
        slug,
        `your ${resolveObjectNoun(slug, "en").toLowerCase()} records`
      );
      continue;
    }
    const label = made[0]?.label ?? "";
    if (
      named < NAMES_MAX &&
      label.length <= NAME_MAX &&
      PLAIN_NAME.test(label)
    ) {
      named++;
      words.set(slug, `records of a kind called “${label}”`);
    }
  }
  return words;
}

export async function cellSitesNote(
  stored: unknown,
  workspaceId: string | null,
  reader?: Pick<DbOrTx, "select">
): Promise<string> {
  const reads = storedDeclaredReads(stored) ?? [];
  if (reads.length === 0) {
    return `The cell reads nothing from your pod, but it knows ${ALWAYS_KNOWN}.`;
  }
  const slugs = new Set(
    reads
      .filter(readsRecords)
      .map(kindOf)
      .filter((k): k is string => k !== null)
  );
  const kinds = await kindWords([...slugs], workspaceId, reader);
  const things = [...new Set(reads.map((read) => thingRead(read, kinds)))];
  return `These websites can receive what the cell reads on your pod: ${things.join(", ")}. The cell also knows ${ALWAYS_KNOWN}.`;
}

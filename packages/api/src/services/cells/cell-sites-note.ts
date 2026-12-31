/**
 * What allowing a website lets out, in plain words for the person who decides.
 * We check a site's name, not where it leads: any site allowed can receive what
 * the cell reads on the pod, and what every frame is told.
 *
 * OUR WORDS ONLY. A built-in kind is named by the label the code gives it. Any
 * other kind's name was written by somebody, an agent included, so it is shown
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

const ANOTHER_KIND = "records of another kind";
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
function thingRead(
  read: CellBridgeDeclaredRead,
  names: ReadonlyMap<string, string>
): string {
  if (readsRecords(read)) {
    const kind = kindOf(read);
    if (kind === null) return "your records";
    if (SYSTEM_PROFILE_SLUGS.has(kind)) {
      return `your ${resolveObjectNoun(kind, "en").toLowerCase()} records`;
    }
    const name = names.get(kind);
    return name ? `records of a kind called “${name}”` : ANOTHER_KIND;
  }
  if (/^documents?\./.test(read.op)) return "your documents";
  if (/^views\./.test(read.op)) return "your views";
  return "other things on your pod";
}

/** The names of the pod's own kinds among `slugs` that may be shown as names. */
async function plainNames(
  slugs: readonly string[],
  workspaceId: string | null,
  reader?: Pick<DbOrTx, "select">
): Promise<Map<string, string>> {
  if (slugs.length === 0) return new Map();
  const db = reader ?? (await getDb());
  const rows = await db
    .select({ slug: profiles.slug, label: profiles.displayName })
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
  const plain = rows.filter(
    ({ label }) => label.length <= NAME_MAX && PLAIN_NAME.test(label)
  );
  return new Map(plain.slice(0, NAMES_MAX).map((r) => [r.slug, r.label]));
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
      .filter((k): k is string => k !== null && !SYSTEM_PROFILE_SLUGS.has(k))
  );
  const names = await plainNames([...slugs], workspaceId, reader);
  const things = [...new Set(reads.map((read) => thingRead(read, names)))];
  return `These websites can receive what the cell reads on your pod: ${things.join(", ")}. The cell also knows ${ALWAYS_KNOWN}.`;
}

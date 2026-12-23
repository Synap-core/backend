/**
 * The automations a capability gave: `capabilities.metadata.automationsGiven`.
 *
 * One its definition lists and the space lacks is either new or deleted by a
 * person, and the two look the same. A re-apply makes the first and leaves the
 * second, which the update's page offers with an unticked box.
 *
 *   given  — it was made here once: missing now, a person deleted it;
 *   unsure — missing on a container older than this record: nobody can tell.
 *
 * A name in neither is new. No record at all: every missing one is unsure.
 *
 * A pod-wide container also makes its automations in each space that installs
 * it: those are kept as `<space id>:<name>`. With none of a space's on the
 * record, this is its first time there, and everything is made.
 */
import { capabilities, db, drizzleSql, eq } from "@synap/database";

export const AUTOMATIONS_GIVEN_KEY = "automationsGiven" as const;
export type AutomationsGiven = Record<string, "given" | "unsure">;

export function readAutomationsGiven(
  metadata: unknown
): AutomationsGiven | undefined {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.[
    AUTOMATIONS_GIVEN_KEY
  ];
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as AutomationsGiven)
    : undefined;
}

/** How one is kept on the record of a container of `containerSpace`. */
export const givenAutomationKey = (
  at: { containerSpace: string | null; space: string | null },
  name: string
): string =>
  at.space === at.containerSpace ? name : `${at.space ?? "pod"}:${name}`;

/** Why a missing one is left; null when it is new. Names in any case. */
export function whyAutomationLeft(
  given: AutomationsGiven | undefined,
  name: string,
  /** The start of its key, where it is not made in the container's own space. */
  elsewhere = ""
): "given" | "unsure" | null {
  if (
    elsewhere &&
    !Object.keys(given ?? {}).some((n) => n.startsWith(elsewhere))
  )
    return null;
  if (!given) return "unsure";
  const key = Object.keys(given).find(
    (n) => n.toLowerCase() === name.toLowerCase()
  );
  return key ? given[key]! : null;
}

/** Change the record of one container, on its own key, with the row locked. */
export async function changeAutomationsGiven(
  containerId: string,
  change: (before: AutomationsGiven | undefined) => AutomationsGiven
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ metadata: capabilities.metadata })
      .from(capabilities)
      .where(eq(capabilities.id, containerId))
      .for("update")
      .limit(1);
    if (!row) return;
    const next = change(readAutomationsGiven(row.metadata));
    await tx
      .update(capabilities)
      .set({
        metadata: drizzleSql`jsonb_set(coalesce(${capabilities.metadata}, '{}'::jsonb), ${`{${AUTOMATIONS_GIVEN_KEY}}`}::text[], ${JSON.stringify(next)}::jsonb, true)`,
      })
      .where(eq(capabilities.id, containerId));
  });
}

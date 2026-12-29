/**
 * The setup offers a person answered "Not now" to (founder, 29 Dec 2026,
 * decision 6fa8eb11): remembered per person, so connecting a second account of
 * the same tool does not offer them again. Kept in the person's own
 * `uiPreferences.declinedSetupOffers` (a list of offer keys), MERGED like every
 * other `uiPreferences` door so the rest of the JSONB is never dropped.
 *
 * Nothing is lost by declining: an in-pod automation or playbook stays on its
 * own page, a catalog package stays in the market. Only the offer is quiet.
 */

import { z } from "zod";
import { db, eq } from "@synap/database";
import { userPreferences } from "@synap/database/schema";

/** A signed-in caller: the setup offers doors are protected procedures. */
type SignedIn = { userId: string };

/** The most keys kept: the newest win, so the list cannot grow without end. */
export const DECLINED_SETUP_OFFERS_CAP = 500;

export const SetupOfferRefSchema = z
  .object({
    kind: z.enum(["automation", "playbook", "package"]),
    id: z.string().uuid().optional(),
    slug: z.string().min(1).max(200).optional(),
  })
  .refine((o) => Boolean(o.id) !== Boolean(o.slug), {
    message: "Give exactly one of id or slug",
  });
export type SetupOfferRef = z.infer<typeof SetupOfferRefSchema>;

export const DeclineSetupOffersInputSchema = z.object({
  offers: z.array(SetupOfferRefSchema).min(1).max(50),
});

/** One identity per offer: `kind:id` in the pod, `kind:slug` from the catalog. */
export function setupOfferKey(o: {
  kind: string;
  id?: string;
  slug?: string;
}): string {
  return `${o.kind}:${o.id ?? o.slug ?? ""}`;
}

function keysOf(ui: unknown): string[] {
  const list = (ui as { declinedSetupOffers?: unknown } | null | undefined)
    ?.declinedSetupOffers;
  return Array.isArray(list)
    ? list.filter((k): k is string => typeof k === "string")
    : [];
}

/** The caller's declined offer keys. A failed read throws: it is not "none". */
export async function readDeclinedSetupOffers(
  ctx: SignedIn
): Promise<ReadonlySet<string>> {
  const row = await db.query.userPreferences.findFirst({
    where: eq(userPreferences.userId, ctx.userId),
    columns: { uiPreferences: true },
  });
  return new Set(keysOf(row?.uiPreferences));
}

/** Add these offers to the caller's declined list; the caller's own row only. */
export async function declineSetupOffers(
  ctx: SignedIn,
  offers: readonly SetupOfferRef[]
): Promise<{ declined: number }> {
  const current = await db.query.userPreferences.findFirst({
    where: eq(userPreferences.userId, ctx.userId),
    columns: { uiPreferences: true },
  });
  const ui = (current?.uiPreferences as Record<string, unknown>) ?? {};
  const added = offers.map(setupOfferKey);
  // Newest last; a key declined again moves to the end, then the oldest go.
  const kept = keysOf(ui).filter((k) => !added.includes(k));
  const next = [...kept, ...new Set(added)].slice(-DECLINED_SETUP_OFFERS_CAP);
  const nextUi = { ...ui, declinedSetupOffers: next };
  await db
    .insert(userPreferences)
    .values({
      userId: ctx.userId,
      uiPreferences: nextUi,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: { uiPreferences: nextUi, updatedAt: new Date() },
    });
  return { declined: new Set(added).size };
}

/**
 * The person's own page templates (`uiPreferences.pageTemplates`): a name on a
 * recipe, kept from the Page panel ("Save as my template"). Per user; only
 * its own key is written, so the rest of `uiPreferences` is never touched.
 */

import { db, drizzleSql, eq } from "@synap/database";
import { userPreferences } from "@synap/database/schema";
import {
  parseRecipe,
  type PageRecipe,
} from "@synap-core/markdown-core/made-page";

export interface SavedPageTemplate {
  id: string;
  name: string;
  recipe: PageRecipe;
}

export const PAGE_TEMPLATES_MAX = 24;
const KEY = "pageTemplates";

/** The kept templates; one whose recipe no longer reads is left out. */
function templatesIn(uiPreferences: unknown): SavedPageTemplate[] {
  const raw = (uiPreferences as Record<string, unknown> | null | undefined)?.[
    KEY
  ];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row: Partial<SavedPageTemplate> | null) => {
    const parsed = parseRecipe(row?.recipe);
    return parsed.ok &&
      typeof row?.id === "string" &&
      typeof row.name === "string"
      ? [{ id: row.id, name: row.name, recipe: parsed.recipe }]
      : [];
  });
}

export async function readPageTemplates(
  userId: string
): Promise<SavedPageTemplate[]> {
  const row = await db.query.userPreferences.findFirst({
    where: eq(userPreferences.userId, userId),
    columns: { uiPreferences: true },
  });
  return templatesIn(row?.uiPreferences);
}

/** Read, edit and save under one row lock: two tabs never lose a template. */
export async function editPageTemplates(
  userId: string,
  edit: (templates: SavedPageTemplate[]) => SavedPageTemplate[]
): Promise<{ templates: SavedPageTemplate[] }> {
  return db.transaction(async (tx) => {
    await tx
      .insert(userPreferences)
      .values({ userId, uiPreferences: {}, updatedAt: new Date() })
      .onConflictDoNothing({ target: userPreferences.userId });
    const [row] = await tx
      .select({ ui: userPreferences.uiPreferences })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .for("update");
    const templates = edit(templatesIn(row?.ui));
    await tx
      .update(userPreferences)
      .set({
        uiPreferences: drizzleSql`jsonb_set(coalesce(${userPreferences.uiPreferences}, '{}'::jsonb), ${`{${KEY}}`}::text[], ${JSON.stringify(templates)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(eq(userPreferences.userId, userId));
    return { templates };
  });
}

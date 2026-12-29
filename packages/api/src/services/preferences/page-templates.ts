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

/**
 * What is stored: the templates this pod reads, and the rows it does not (a
 * recipe written by a newer pod, or a setting since removed). Those are not
 * offered, and never dropped by an edit of the others.
 */
function storedIn(uiPreferences: unknown): {
  templates: SavedPageTemplate[];
  unread: unknown[];
  /** Each template's own row: it can hold more than is read (a PDF's paper). */
  rows: Map<SavedPageTemplate, unknown>;
} {
  const raw = (uiPreferences as Record<string, unknown> | null | undefined)?.[
    KEY
  ];
  const templates: SavedPageTemplate[] = [];
  const unread: unknown[] = [];
  const rows = new Map<SavedPageTemplate, unknown>();
  for (const row of Array.isArray(raw) ? raw : []) {
    const { id, name, recipe } = (row ?? {}) as Record<string, unknown>;
    const parsed = parseRecipe(recipe);
    if (parsed.ok && typeof id === "string" && typeof name === "string") {
      const template = { id, name, recipe: parsed.recipe };
      templates.push(template);
      rows.set(template, row);
    } else {
      unread.push(row);
    }
  }
  return { templates, unread, rows };
}

export async function readPageTemplates(
  userId: string
): Promise<SavedPageTemplate[]> {
  const row = await db.query.userPreferences.findFirst({
    where: eq(userPreferences.userId, userId),
    columns: { uiPreferences: true },
  });
  return storedIn(row?.uiPreferences).templates;
}

/**
 * Read, edit and save under one row lock, its own key only: two edits here
 * never lose a template. (Doors that rewrite the whole of `uiPreferences` from
 * an earlier read, such as `updateReview`, still can, as for every key.)
 */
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
    const stored = storedIn(row?.ui);
    const templates = edit(stored.templates);
    await tx
      .update(userPreferences)
      .set({
        uiPreferences: drizzleSql`jsonb_set(coalesce(${userPreferences.uiPreferences}, '{}'::jsonb), ${`{${KEY}}`}::text[], ${JSON.stringify([...templates.map((t) => stored.rows.get(t) ?? t), ...stored.unread])}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(eq(userPreferences.userId, userId));
    return { templates };
  });
}

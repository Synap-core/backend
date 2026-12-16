/**
 * Console theme — the ONE stylesheet that re-skins the Pod Console.
 *
 * A pod admin uploads a theme file (Settings › Appearance); pod-admin applies it
 * to every page, the sign-in page included. The pod only KEEPS the text, under
 * `pod_settings.settings.consoleTheme`, and answers it back:
 *
 *   get    public — the sign-in page is themed before anyone is signed in, and a
 *          theme is colours, radii and fonts, never a secret.
 *   set    pod admins only.
 *   clear  pod admins only: back to the console's own look.
 *
 * The pod does NOT trust or interpret the text. pod-admin (`lib/theme-file.ts`)
 * parses it, refuses anything but design tokens, checks contrast and re-serialises
 * it on EVERY read before a byte reaches a page; this router only bounds its size.
 * Mounted as trpc.consoleTheme.* in root.ts.
 */

import { z } from "zod";
import { db, eq, drizzleSql } from "@synap/database";
import { podSettings } from "@synap/database/schema";
import { router, publicProcedure, podAdminProcedure } from "../trpc.js";

/** The most a theme file may weigh: the same bound pod-admin enforces. */
export const CONSOLE_THEME_MAX_CHARS = 32 * 1024;

type StoredTheme = { css: string; updatedAt: string; updatedBy: string | null };

async function readTheme(): Promise<StoredTheme | null> {
  const [row] = await db
    .select({ settings: podSettings.settings })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  return (row?.settings?.consoleTheme as StoredTheme | undefined) ?? null;
}

/** Merge `{ consoleTheme }` into the singleton row (or null to remove the key). */
async function writeTheme(theme: StoredTheme | null): Promise<void> {
  const [existing] = await db
    .select({ id: podSettings.id })
    .from(podSettings)
    .orderBy(podSettings.createdAt)
    .limit(1);
  if (!existing) {
    if (theme)
      await db
        .insert(podSettings)
        .values({ settings: { consoleTheme: theme } });
    return;
  }
  await db
    .update(podSettings)
    .set({
      settings: theme
        ? drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) || ${JSON.stringify({ consoleTheme: theme })}::jsonb`
        : drizzleSql`coalesce(${podSettings.settings}, '{}'::jsonb) - 'consoleTheme'`,
      updatedAt: new Date(),
    })
    .where(eq(podSettings.id, existing.id));
}

export const consoleThemeRouter = router({
  get: publicProcedure.query(async () => {
    const theme = await readTheme();
    return theme
      ? { css: theme.css, updatedAt: theme.updatedAt }
      : { css: null, updatedAt: null };
  }),

  set: podAdminProcedure
    .input(
      z.object({ css: z.string().trim().min(1).max(CONSOLE_THEME_MAX_CHARS) })
    )
    .mutation(async ({ input, ctx }) => {
      const theme: StoredTheme = {
        css: input.css,
        updatedAt: new Date().toISOString(),
        updatedBy: ctx.userId ?? null,
      };
      await writeTheme(theme);
      return { updatedAt: theme.updatedAt };
    }),

  clear: podAdminProcedure.mutation(async () => {
    await writeTheme(null);
    return { cleared: true as const };
  }),
});

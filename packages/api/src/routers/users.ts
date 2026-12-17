/**
 * Users Router - Current User API
 *
 * Exposes the authenticated user's identity and profile data.
 */

import { TRPCError } from "@trpc/server";
import { SUPPORTED_LOCALES } from "@synap-core/types/i18n";
import { router, protectedProcedure } from "../trpc.js";
import { db, eq, setPersonTimeZone } from "@synap/database";
import { users, userPreferences } from "@synap/database/schema";
import { AccessContext, scopedDb } from "../access/index.js";
import { z } from "zod";

const FeedSourceSchema = z.object({
  id: z.string(),
  url: z.string(),
  name: z.string(),
  provider: z.enum(["direct", "custom"]),
  enabled: z.boolean(),
  topics: z.array(z.string()),
  addedAt: z.number(),
  lastFetched: z.number().optional(),
  fetchError: z.string().optional(),
});

const FeedPreferencesSchema = z.object({
  interests: z.array(z.string()),
  dislikedTopics: z.array(z.string()),
  /**
   * The user's OWN word for who they are — deliberately NOT an enum.
   *
   * Synap's promise is the user's own vocabulary; a fixed seven-value enum
   * 400'd every persona outside it ("teacher", "vigneron", "solo-dev") at the
   * API boundary, which is the opposite of agnostic. Bounded + trimmed is the
   * only constraint this value needs: nothing server-side switches on it — the
   * read door below already returns it as a plain string with a "general"
   * fallback, and no backend/relay consumer looks it up in a table. If a label
   * is ever needed, `humanizeToken` from `@synap-core/types/vocabulary` is the
   * one door — never a local label map.
   */
  persona: z.string().trim().min(1).max(64),
  // Relay-local goal for now (not used server-side beyond persistence).
  // Same reasoning as `persona`: a free, bounded string, not a fixed enum.
  goal: z.string().trim().min(1).max(64).optional(),
  frequency: z.enum(["realtime", "hourly", "daily", "weekly"]),
  sources: z.array(FeedSourceSchema),
  relevanceThreshold: z.number(),
  notifications: z.boolean(),
  autoCreateEntities: z.boolean(),
  onboardingCompleted: z.boolean(),
});

export const usersRouter = router({
  /**
   * Get the currently authenticated user's identity.
   * Returns Kratos session data merged with DB fields (name, avatarUrl, timezone, locale).
   */
  me: protectedProcedure.query(async ({ ctx }) => {
    const dbUser = await db.query.users.findFirst({
      where: eq(users.id, ctx.userId),
      columns: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        timezone: true,
        timezoneChosenAt: true,
        locale: true,
      },
    });

    return {
      id: ctx.userId,
      email: dbUser?.email ?? ctx.user?.email ?? "",
      name: dbUser?.name ?? ctx.user?.name ?? null,
      avatarUrl: dbUser?.avatarUrl ?? null,
      timezone: dbUser?.timezone ?? "UTC",
      /** True once the person chose their zone; a device then never changes it. */
      timezoneChosen: dbUser?.timezoneChosenAt != null,
      locale: dbUser?.locale ?? "en",
    };
  }),

  /**
   * Set the caller's time zone: the zone their "today", "this week" and
   * all-day dates are cut in (`users.me.timezone`, `personTimeZone`). The
   * caller's own row only. `source`:
   *   - `person` (default): they chose it; stored and marked chosen.
   *   - `device`: pod admin's sign-in fill with the browser's zone; stored
   *     only while the zone is still the default UTC and never chosen, so it
   *     never overwrites a zone the person set. Answers `kept` otherwise.
   * An IANA zone name only (`isTimeZone`, `@synap-core/types/time`).
   */
  setTimeZone: protectedProcedure
    .input(
      z.object({
        timeZone: z.string().min(1).max(64),
        source: z.enum(["person", "device"]).default("person"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await setPersonTimeZone(ctx.db, {
        userId: ctx.userId,
        timeZone: input.timeZone,
        source: input.source,
      });
      if (result.status === "refused") {
        throw new TRPCError({ code: "BAD_REQUEST", message: result.reason });
      }
      if (result.status === "no_user") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "There is no user record to store a time zone on.",
        });
      }
      return result;
    }),

  /**
   * Set the caller's language: the locale Synap's chrome is shown in, on every
   * surface (`users.me.locale`). The caller's own row only, like the other
   * self-profile writes here; one of `SUPPORTED_LOCALES`, nothing else.
   * NOT_FOUND when the caller has no user row yet: a write that stored
   * nothing never answers as if it had.
   */
  setLocale: protectedProcedure
    .input(z.object({ locale: z.enum(SUPPORTED_LOCALES) }))
    .mutation(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .update(users)
        .set({ locale: input.locale, updatedAt: new Date() })
        .where(eq(users.id, ctx.userId))
        .returning({ locale: users.locale });
      if (!row) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "There is no user record to store a language on.",
        });
      }
      return { locale: input.locale };
    }),

  /**
   * Relay feed preferences (legacy client contract).
   * Stored under user_preferences.ui_preferences.feedPreferences.
   */
  getFeedPreferences: protectedProcedure.query(async ({ ctx }) => {
    // Access-layer floored: the `user` rule ANDs the owner floor
    // (`eq(userPreferences.userId, ctx.userId)`), so only the caller's own row
    // is ever returned.
    const prefs = await scopedDb(AccessContext.from(ctx)).findFirst<
      Pick<typeof userPreferences.$inferSelect, "uiPreferences">
    >(userPreferences, { columns: { uiPreferences: true } });

    const ui = (prefs?.uiPreferences as Record<string, unknown>) ?? {};
    const stored =
      (ui.feedPreferences as Record<string, unknown> | undefined) ?? {};

    return {
      preferences: {
        interests: Array.isArray(stored.interests) ? stored.interests : [],
        dislikedTopics: Array.isArray(stored.dislikedTopics)
          ? stored.dislikedTopics
          : [],
        persona: (stored.persona as string) ?? "general",
        goal: (stored.goal as string | undefined) ?? "trend-monitoring",
        frequency: (stored.frequency as string) ?? "hourly",
        sources: Array.isArray(stored.sources) ? stored.sources : [],
        relevanceThreshold:
          typeof stored.relevanceThreshold === "number"
            ? stored.relevanceThreshold
            : 50,
        notifications:
          typeof stored.notifications === "boolean"
            ? stored.notifications
            : true,
        autoCreateEntities:
          typeof stored.autoCreateEntities === "boolean"
            ? stored.autoCreateEntities
            : false,
        onboardingCompleted:
          typeof stored.onboardingCompleted === "boolean"
            ? stored.onboardingCompleted
            : false,
      },
    };
  }),

  updateFeedPreferences: protectedProcedure
    .input(z.object({ preferences: FeedPreferencesSchema }))
    .mutation(async ({ ctx, input }) => {
      const current = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
        columns: { uiPreferences: true },
      });

      const currentUi =
        (current?.uiPreferences as Record<string, unknown>) ?? {};
      const nextUi = {
        ...currentUi,
        feedPreferences: input.preferences,
      };

      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          uiPreferences: nextUi,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            uiPreferences: nextUi,
            updatedAt: new Date(),
          },
        });

      return { success: true };
    }),
});

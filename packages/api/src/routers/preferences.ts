/**
 * Preferences Router - User preferences management
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { safeCodeHostReturnTo } from "@synap-core/types/service-marks";
import { router, protectedProcedure } from "../trpc.js";
import { AccessContext, scopedDb } from "../access/index.js";
import { userPreferences } from "@synap/database/schema";
import {
  parseRecipe,
  type PageRecipe,
} from "@synap-core/markdown-core/made-page";
import {
  ReviewPreferencesSchema,
  UpdatePreferencesInputSchema,
} from "@synap-core/types";
import {
  assertPinnableSurface,
  RailGoalPinsFullError,
  RailPinsFullError,
  railPinsFullMessage,
  readRailPins,
  writeRailPins,
  type RailPinsOp,
} from "../services/preferences/rail-pins.js";
import { externalApps, yourApps } from "../services/preferences/your-apps.js";
import { eq } from "@synap/database";
import { readConnectedPodApps } from "../services/preferences/connected-pod-apps.js";
import {
  readConsoleView,
  writeShowOperations,
} from "../services/preferences/console-view.js";
import type { Context } from "../context.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import {
  GITHUB_GRANT_MAX_REPOSITORIES,
  GithubPassError,
  readAgentGithubPush,
  setAgentGithubPush,
} from "../services/github/github-pass.js";
import {
  codeHostRefusal,
  readCodeHostConnections,
  removeCodeHostConnection,
  startCodeHostConnect,
} from "../services/github/code-host.js";
import {
  forgetCodeHostLandings,
  setCodeHostLanding,
} from "../services/github/code-host-landing.js";
import { workspacesRouter } from "./workspaces.js";
import { entitiesRouter } from "./entities.js";

/** Rows per page of the websites arm (`entities.list`'s own maximum). */
const SAVED_LINKS_PAGE = 1000;

/**
 * EVERY saved link the person can read (pod-wide bookmarks with their child
 * kinds, the Tools page's own read), page by page until the door says there
 * is no more: a tool past a window is never silently left out.
 */
async function readAllSavedLinks(ctx: Context) {
  const rows = [];
  for (let offset = 0; ; offset += SAVED_LINKS_PAGE) {
    const page = await readSavedLinksPage(ctx, offset);
    rows.push(...page.items);
    if (!page.pagination.hasMore) return rows;
  }
}

/** One page of the websites arm: the launcher's bounded read uses one. */
export function readSavedLinksPage(ctx: Context, offset: number) {
  return entitiesRouter.createCaller(ctx).list({
    profileSlug: "bookmark",
    includeDescendants: true,
    workspaceId: null,
    limit: SAVED_LINKS_PAGE,
    offset,
  });
}

/**
 * One write door for the rail pins; a full rail — or a week already holding
 * its goals — is a PRECONDITION, not a 500.
 */
async function railPinsWrite(
  userId: string,
  op: RailPinsOp,
  include: PinsInclude
) {
  try {
    return { pins: pinsFor(await writeRailPins(userId, op), include) };
  } catch (err) {
    if (err instanceof RailPinsFullError) {
      // The cap counts every pin; say how many this client does not show.
      const hidden = err.pins.length - pinsFor([...err.pins], include).length;
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: railPinsFullMessage(hidden),
      });
    }
    if (err instanceof RailGoalPinsFullError) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: err.message,
      });
    }
    throw err;
  }
}

/** The opt-in flags every rail-pins door takes (each absent ⇒ that arm stays out). */
interface PinsInclude {
  includeGoals?: boolean | undefined;
  includeDocuments?: boolean | undefined;
}

/**
 * GOAL pins ("This week", `trackId`, `profileSlug: null`) and DOCUMENT pins
 * (`documentId`, `profileSlug: null`, plan 9ad4b2fc Q5) leave every
 * response — the read's and the writes' — unless the caller asks for them
 * (`includeGoals: true` / `includeDocuments: true`, code.md 2026-10-24): a
 * shipped desktop build reads every pin as a surface and lost every rail
 * badge on a pin with no kind. Each arm is asked for on its own, so a client
 * that draws goals is never handed documents it cannot open.
 */
function pinsFor<
  P extends { trackId: string | null; documentId: string | null },
>(pins: P[], include: PinsInclude | undefined): P[] {
  return pins.filter(
    (p) =>
      (!p.trackId || include?.includeGoals) &&
      (!p.documentId || include?.includeDocuments)
  );
}

/** The flags every rail-pins door takes (absent ⇒ surface pins only). */
const includeGoals = z.boolean().optional();
const includeDocuments = z.boolean().optional();

/**
 * The document page's width (`uiPreferences.documentPage`): px, from the
 * narrowest column a page allows (480) to a very wide screen; `null` = the
 * page's default. Unknown keys are dropped (strict shape).
 */
const DocumentPagePreferencesSchema = z.object({
  width: z.number().int().min(480).max(4096).nullable(),
});

/** A recipe the person kept from the Page panel ("Save as my template"). */
export interface SavedPageTemplate {
  id: string;
  name: string;
  recipe: PageRecipe;
}

const PAGE_TEMPLATES_MAX = 24;

/** The kept templates; one whose recipe no longer reads is left out. */
function pageTemplatesOf(uiPreferences: unknown): SavedPageTemplate[] {
  const raw = (uiPreferences as { pageTemplates?: unknown } | null | undefined)
    ?.pageTemplates;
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

/** Read the person's kept templates, edit them, save them: one row lock. */
async function editPageTemplates(
  db: Context["db"],
  userId: string,
  edit: (templates: SavedPageTemplate[]) => SavedPageTemplate[]
): Promise<{ templates: SavedPageTemplate[] }> {
  return db.transaction(async (tx) => {
    await tx.insert(userPreferences).values({ userId }).onConflictDoNothing();
    const [row] = await tx
      .select({ ui: userPreferences.uiPreferences })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .for("update");
    const templates = edit(pageTemplatesOf(row?.ui));
    const nextUi = {
      ...((row?.ui as Record<string, unknown> | undefined) ?? {}),
      pageTemplates: templates,
    };
    await tx
      .update(userPreferences)
      .set({ uiPreferences: nextUi, updatedAt: new Date() })
      .where(eq(userPreferences.userId, userId));
    return { templates };
  });
}

/**
 * A code-host refusal as a TRPCError that keeps its code: `reasonCode` is the
 * Control Plane's own code when it decided (e.g. GITHUB_MINT_DISABLED,
 * POD_NOT_LIVE), else the pod's (GITHUB_POD_NOT_ENROLLED…). A coded CP 5xx
 * (424 on the Hub, as the pass) is PRECONDITION_FAILED: a failed dependency
 * the person can act on, never a masked server fault.
 */
function codeHostTrpcError(err: unknown): TRPCError {
  const r = codeHostRefusal(err);
  if (!r) {
    return err instanceof TRPCError
      ? err
      : new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: err });
  }
  const code: TRPCError["code"] =
    r.status === 403
      ? "FORBIDDEN"
      : r.status === 429
        ? "TOO_MANY_REQUESTS"
        : r.status === 412 || r.status === 424
          ? "PRECONDITION_FAILED"
          : r.status === 503
            ? "SERVICE_UNAVAILABLE"
            : r.status === 400
              ? "BAD_REQUEST"
              : "BAD_GATEWAY";
  return new TRPCError({
    code,
    message: r.message,
    cause: Object.assign(new Error(r.message), {
      reasonCode: r.cpCode ?? r.code,
    }),
  });
}

export const preferencesRouter = router({
  /**
   * The person's RAIL PINS — the intent surfaces on their rail, in order
   * (surfaces W1.7, `services/preferences/rail-pins.ts`). Per user, across
   * spaces; a space's template `sidebarItems` pipeline views are folded in as
   * suggestions until the person first edits their pins.
   *
   * GOAL pins come back only when asked — `{ includeGoals: true }` — and
   * DOCUMENT pins likewise — `{ includeDocuments: true }` ({@link pinsFor});
   * the write doors below take the same flags. A document pin carries its
   * document's `title`, read with the pin (one batched read, never stored).
   */
  railPins: protectedProcedure
    .input(z.object({ includeGoals, includeDocuments }).optional())
    .query(async ({ ctx, input }) => ({
      pins: pinsFor(await readRailPins(ctx.userId), input),
    })),

  /**
   * YOUR APPS: what the person opens and uses, in one list (founder D-B,
   * plan c727854c W5; rule `services/preferences/your-apps.ts`): their
   * pinned surfaces and documents (this router's own pins, goals left out),
   * the spaces they can open and the websites they keep as tools. Each arm is
   * read through the door that owns it, under the caller's own context, so
   * its floor is that door's: `readRailPins`, `workspaces.list`,
   * `entities.list` (pod-wide bookmarks, the Tools page's own read). A failed
   * arm fails the read: a partial list would read as "these are all".
   */
  yourApps: protectedProcedure.query(async ({ ctx }) => {
    const [pins, spaces, links, podApps] = await Promise.all([
      readRailPins(ctx.userId),
      workspacesRouter.createCaller(ctx).list(),
      readAllSavedLinks(ctx),
      readConnectedPodApps(ctx.userId),
    ]);
    return {
      /**
       * The surfaces the person opens (pins, spaces) and their websites — the
       * pre-5-Nov "Your apps". DEPRECATED as "Your apps" (founder S4: apps are
       * the external ones); kept until Relay and the desktop read
       * `externalApps`, then it goes.
       */
      apps: yourApps({ pins, spaces, links }),
      /** "Your apps" (founder S4, 5 Nov 2026): the pod apps they connected and the websites they keep as tools. */
      externalApps: externalApps({ podApps, links }),
    };
  }),

  /**
   * Pin a surface: a kind/role (`profileSlug`), a saved pipeline view of it
   * (`viewId`), a GOAL (`trackId` — "This week", D4: at most
   * `RAIL_GOAL_PINS_MAX`, a 4th is PRECONDITION_FAILED), or a DOCUMENT
   * (`documentId` — a living document on the rail, plan 9ad4b2fc P4; the
   * person pins it, nothing pins it for them, Q6). Exactly one of
   * `profileSlug` / `trackId` / `documentId`. Idempotent — pinning a pinned
   * surface keeps one pin. The surface must exist and be readable (NOT_FOUND
   * / BAD_REQUEST otherwise).
   */
  pinSurface: protectedProcedure
    .input(
      z
        .object({
          profileSlug: z.string().min(1).optional(),
          viewId: z.string().uuid().optional(),
          trackId: z.string().uuid().optional(),
          documentId: z.string().uuid().optional(),
          label: z.string().trim().min(1).max(80).optional(),
          includeGoals,
          includeDocuments,
        })
        .superRefine((v, ctx) => {
          const named = [v.profileSlug, v.trackId, v.documentId].filter(
            Boolean
          ).length;
          if (named !== 1) {
            ctx.addIssue({
              code: "custom",
              message:
                "Pin a kind (profileSlug), a goal (trackId) or a document (documentId) — exactly one.",
              path: ["trackId"],
            });
          }
          if ((v.trackId || v.documentId) && v.viewId) {
            ctx.addIssue({
              code: "custom",
              message:
                "A goal or a document pin names no view — viewId pins a kind's saved board.",
              path: ["viewId"],
            });
          }
        })
    )
    .mutation(async ({ ctx, input }) => {
      const { trackId, documentId, profileSlug, viewId, label } = input;
      if (documentId) {
        await assertPinnableSurface(ctx.userId, { documentId });
        return railPinsWrite(
          ctx.userId,
          { op: "pin", documentId, label },
          input
        );
      }
      if (trackId) {
        await assertPinnableSurface(ctx.userId, { trackId });
        return railPinsWrite(ctx.userId, { op: "pin", trackId, label }, input);
      }
      const surface = { profileSlug: profileSlug!, viewId };
      await assertPinnableSurface(ctx.userId, surface);
      return railPinsWrite(ctx.userId, { op: "pin", ...surface, label }, input);
    }),

  /** Unpin by key (`view:<id>` / `kind:<slug>` / `track:<id>` / `doc:<id>`). A suggested pin stays gone. */
  unpinSurface: protectedProcedure
    .input(
      z.object({
        key: z.string().min(1).max(200),
        includeGoals,
        includeDocuments,
      })
    )
    .mutation(({ ctx, input }) =>
      railPinsWrite(ctx.userId, { op: "unpin", key: input.key }, input)
    ),

  /**
   * Reorder: the named keys first, in order; pins not named keep their place
   * after them (a stale client never drops a pin).
   */
  reorderRailPins: protectedProcedure
    .input(
      z.object({
        keys: z.array(z.string().min(1).max(200)).max(60),
        includeGoals,
        includeDocuments,
      })
    )
    .mutation(({ ctx, input }) =>
      railPinsWrite(ctx.userId, { op: "reorder", keys: input.keys }, input)
    ),

  /**
   * Stamp "Home was on screen until now" — call it when Home LEAVES the
   * screen (unmount, window hidden). `lifecycle.home` then returns it as
   * `homeLastSeenAt` on every device, so "while you were away" follows the
   * person. Server time, owner row only (0333). Returns the stamp written.
   */
  markHomeSeen: protectedProcedure.mutation(async ({ ctx }) => {
    const now = new Date();
    await ctx.db
      .insert(userPreferences)
      .values({ userId: ctx.userId, homeLastSeenAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: { homeLastSeenAt: now, updatedAt: now },
      });
    return { homeLastSeenAt: now.toISOString() };
  }),

  /**
   * Whether the person lets their agents push to GitHub, and to which
   * repositories (0539, design 2763e190 G2b). Null = not allowed.
   */
  agentGithubPush: protectedProcedure.query(async ({ ctx }) => ({
    grant: await readAgentGithubPush(ctx.userId),
  })),

  /**
   * The person allows (repositories) or withdraws (null) their agents
   * pushing to GitHub. Person-only: every key is refused, an agent's
   * included; an agent can only ask the person.
   */
  setAgentGithubPush: protectedProcedure
    .input(
      z.object({
        repositories: z
          .array(z.string().min(3).max(201))
          .min(1)
          .max(GITHUB_GRANT_MAX_REPOSITORIES)
          .nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only the person, signed in, can let agents push to GitHub. Ask them to allow it in pod admin."
      );
      try {
        return {
          grant: await setAgentGithubPush({
            userId: ctx.userId,
            repositories: input.repositories,
          }),
        };
      } catch (err) {
        if (err instanceof GithubPassError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: err.message });
        }
        throw err;
      }
    }),

  /**
   * The person's code-host connection (GitHub), read live from the Control
   * Plane's verified record (control-plane-api `pod-code-host.ts`): who is
   * connected, on which account, and the repositories each installation
   * covers or `{ error }` (GITHUB_MINT_DISABLED while passes are off). A
   * failed read is an error, never "not connected". Person-only: every key
   * is refused, an agent's included.
   */
  codeHostConnections: protectedProcedure.query(async ({ ctx }) => {
    assertSignedInPerson(
      ctx,
      "Only the person, signed in, can read their GitHub connection."
    );
    try {
      return await readCodeHostConnections({ podUserId: ctx.userId });
    } catch (err) {
      throw codeHostTrpcError(err);
    }
  }),

  /**
   * Start connecting GitHub: the authorize URL the person opens (top-level).
   * The Control Plane's confirm page sends them back to pod admin through
   * the pod host's `/admin/code-host`. Person-only.
   */
  connectCodeHost: protectedProcedure
    .input(
      z
        .object({
          /** The pod admin page to come back to; `/sources` when absent. */
          returnTo: z.string().max(256).optional(),
        })
        .optional()
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only the person, signed in, can connect GitHub. Ask them to connect it in pod admin."
      );
      // A page that is not an allow-listed pod admin path is refused, never
      // silently swapped: the caller built a wrong link.
      const returnTo =
        input?.returnTo === undefined
          ? undefined
          : safeCodeHostReturnTo(input.returnTo);
      if (returnTo === null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "returnTo must be a page of pod admin (one leading /).",
        });
      }
      try {
        return await startCodeHostConnect({
          podUserId: ctx.userId,
          ...(returnTo ? { returnTo } : {}),
        });
      } catch (err) {
        throw codeHostTrpcError(err);
      }
    }),

  /** Remove the person's GitHub connection (one installation, or all). Person-only. */
  disconnectCodeHost: protectedProcedure
    .input(
      z.object({
        installationId: z
          .string()
          .regex(/^[1-9][0-9]{0,19}$/)
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only the person, signed in, can disconnect GitHub."
      );
      let removed: Awaited<ReturnType<typeof removeCodeHostConnection>>;
      try {
        removed = await removeCodeHostConnection({
          podUserId: ctx.userId,
          installationId: input.installationId,
        });
      } catch (err) {
        throw codeHostTrpcError(err);
      }
      // The space it brought facts into goes with it.
      await forgetCodeHostLandings({
        userId: ctx.userId,
        ...(input.installationId
          ? { installationId: input.installationId }
          : {}),
      });
      return removed;
    }),

  /**
   * Choose the space one of the person's GitHub installations brings its
   * facts into (Sources, slice BE5): the GitHub account page's "Choose a
   * space". The installation must be the caller's (read from the Control
   * Plane, never the request: NOT_FOUND otherwise) and the caller must be
   * able to write in the space (`assertWorkspaceWrite`: FORBIDDEN).
   * `connectors.sources` then reports it as the row's `workspaceId`.
   * Person-only: every key is refused, an agent's included.
   */
  setCodeHostSpace: protectedProcedure
    .input(
      z.object({
        installationId: z.string().regex(/^[1-9][0-9]{0,19}$/),
        workspaceId: z.string().uuid(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      assertSignedInPerson(
        ctx,
        "Only the person, signed in, can choose where their GitHub account brings its facts."
      );
      try {
        return await setCodeHostLanding({
          userId: ctx.userId,
          installationId: input.installationId,
          workspaceId: input.workspaceId,
        });
      } catch (err) {
        throw codeHostTrpcError(err);
      }
    }),

  /**
   * Get user preferences
   */
  get: protectedProcedure.query(async ({ ctx }) => {
    // Floored through the access layer: the `user` rule ANDs
    // `eq(userPreferences.userId, ctx.userId)` — the same owner floor this read
    // hand-rolled — so a user can only ever read their own preferences row.
    const prefs = await scopedDb(AccessContext.from(ctx)).findFirst<
      typeof userPreferences.$inferSelect
    >(userPreferences, {});

    // Return defaults if not exists
    if (!prefs) {
      return {
        userId: ctx.userId,
        theme: "system" as const,
        uiPreferences: {},
        graphPreferences: {},
        onboardingCompleted: false,
      };
    }

    return prefs;
  }),

  /**
   * Update user preferences (partial update)
   */
  update: protectedProcedure
    .input(UpdatePreferencesInputSchema)
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          ...input,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            ...input,
            updatedAt: new Date(),
          },
        });

      // Return updated preferences
      const updated = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
      });

      return updated;
    }),

  /**
   * Update theme settings
   */
  updateTheme: protectedProcedure
    .input(
      z.object({
        theme: z.enum(["light", "dark", "system"]).optional(),
        customTheme: z
          .object({
            colors: z
              .object({
                primary: z.string().optional(),
                accent: z.string().optional(),
                background: z.string().optional(),
                border: z.string().optional(),
                text: z.string().optional(),
              })
              .optional(),
            spacing: z
              .object({
                small: z.string().optional(),
                medium: z.string().optional(),
                large: z.string().optional(),
              })
              .optional(),
            radii: z
              .object({
                small: z.string().optional(),
                medium: z.string().optional(),
                large: z.string().optional(),
              })
              .optional(),
            animations: z
              .object({
                enabled: z.boolean().optional(),
                speed: z.enum(["slow", "normal", "fast"]).optional(),
              })
              .optional(),
          })
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          ...input,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            ...input,
            updatedAt: new Date(),
          },
        });

      return { success: true };
    }),

  /**
   * Update default template for an entity type
   */
  updateDefaultTemplates: protectedProcedure
    .input(
      z.object({
        entityType: z.string(),
        templateId: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Get current preferences
      const current = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
      });

      // Merge with new template
      const defaultTemplates = {
        ...((current?.defaultTemplates as Record<string, string>) || {}),
        [input.entityType]: input.templateId,
      };

      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          defaultTemplates,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            defaultTemplates,
            updatedAt: new Date(),
          },
        });

      return { success: true, defaultTemplates };
    }),

  /**
   * Update custom entity types
   */
  updateCustomEntityTypes: protectedProcedure
    .input(
      z.object({
        customEntityTypes: z.array(z.any()),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          customEntityTypes: input.customEntityTypes,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            customEntityTypes: input.customEntityTypes,
            updatedAt: new Date(),
          },
        });

      return { success: true };
    }),

  // ============================================================================
  // VIEW MODE PREFERENCES
  // ============================================================================

  /**
   * Get view mode preferences
   */
  getViewModes: protectedProcedure.query(async ({ ctx }) => {
    const prefs = await ctx.db.query.userPreferences.findFirst({
      where: eq(userPreferences.userId, ctx.userId),
    });

    const uiPrefsRecord = prefs?.uiPreferences as Record<
      string,
      unknown
    > | null;
    const viewModes = (uiPrefsRecord?.viewModes as Record<string, string>) || {
      entities: "grid",
      documents: "grid",
      views: "grid",
    };

    return viewModes;
  }),

  /**
   * Update view mode for specific context. `display` is pod admin's Views and
   * Building blocks pages: one gallery (`grid`) or list choice for all their
   * tabs, kept per person (decision 284356a7).
   */
  updateViewMode: protectedProcedure
    .input(
      z.object({
        context: z.enum(["entities", "documents", "views", "display"]),
        mode: z.enum(["grid", "list", "table"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Get current preferences
      const current = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
      });

      const currentUiPrefs = (current?.uiPreferences || {}) as Record<
        string,
        unknown
      >;
      const currentViewModes = (currentUiPrefs.viewModes || {}) as Record<
        string,
        string
      >;

      const newUiPrefs = {
        ...currentUiPrefs,
        viewModes: {
          ...currentViewModes,
          [input.context]: input.mode,
        },
      };

      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          uiPreferences: newUiPrefs,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            uiPreferences: newUiPrefs,
            updatedAt: new Date(),
          },
        });

      return { success: true, viewModes: newUiPrefs.viewModes };
    }),

  /**
   * Save how the person reviews (`uiPreferences.review`: the grouping and
   * each package's layout, founder B-4). MERGED into `uiPreferences`, like
   * `updateViewMode`: `update` replaces the whole JSONB, which would drop the
   * rail pins, view modes and feed preferences kept beside it. The caller's
   * own row only.
   */
  updateReview: protectedProcedure
    .input(ReviewPreferencesSchema)
    .mutation(async ({ ctx, input }) => {
      const current = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
        columns: { uiPreferences: true },
      });
      const nextUi = {
        ...((current?.uiPreferences as Record<string, unknown>) ?? {}),
        review: input,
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
          set: { uiPreferences: nextUi, updatedAt: new Date() },
        });
      return { review: input };
    }),

  /**
   * Save how wide the person reads documents (`uiPreferences.documentPage`:
   * the page column's width in px, set with the handles on either edge of a
   * document's column; founder, 4 Dec 2026). `null` clears it (the page's
   * default). MERGED into `uiPreferences`, like `updateReview`. Read back
   * through `preferences.get`. The caller's own row only.
   */
  updateDocumentPage: protectedProcedure
    .input(DocumentPagePreferencesSchema)
    .mutation(async ({ ctx, input }) => {
      const current = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
        columns: { uiPreferences: true },
      });
      const nextUi = {
        ...((current?.uiPreferences as Record<string, unknown>) ?? {}),
        documentPage: input,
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
          set: { uiPreferences: nextUi, updatedAt: new Date() },
        });
      return { documentPage: input };
    }),

  /**
   * The person's own page templates (`uiPreferences.pageTemplates`): a name
   * on a recipe, offered in the Page panel beside the built-in ones. Theirs
   * only, never shared.
   */
  pageTemplates: protectedProcedure.query(async ({ ctx }) => {
    const row = await ctx.db.query.userPreferences.findFirst({
      where: eq(userPreferences.userId, ctx.userId),
      columns: { uiPreferences: true },
    });
    return { templates: pageTemplatesOf(row?.uiPreferences) };
  }),

  /** Keep a recipe under a name; the same name in the same type replaces it. */
  savePageTemplate: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(60),
        type: z.string(),
        template: z.string(),
        settings: z
          .record(z.string(), z.union([z.string(), z.boolean()]))
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const parsed = parseRecipe(input);
      if (!parsed.ok) {
        throw new TRPCError({ code: "BAD_REQUEST", message: parsed.problem });
      }
      const { recipe } = parsed;
      return editPageTemplates(ctx.db, ctx.userId, (templates) => {
        const others = templates.filter(
          (t) => t.name !== input.name || t.recipe.type !== recipe.type
        );
        if (others.length >= PAGE_TEMPLATES_MAX) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `You can keep up to ${PAGE_TEMPLATES_MAX} templates. Remove one first.`,
          });
        }
        return [...others, { id: randomUUID(), name: input.name, recipe }];
      });
    }),

  removePageTemplate: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(({ ctx, input }) =>
      editPageTemplates(ctx.db, ctx.userId, (templates) =>
        templates.filter((t) => t.id !== input.id)
      )
    ),

  /**
   * Which console the caller is shown (founder, 15 Dec 2026, managed pods
   * U1): `{ podRole, showOperations, view }`. An admin always gets `admin`;
   * the owner gets `member` until their own "Show pod operations" choice is
   * on. Pod admin's proxy reads it on the server to pick the console; it
   * shapes what is OFFERED, never what is allowed (every procedure still
   * checks `isPodAdmin`). The caller's own row and role only.
   */
  consoleView: protectedProcedure.query(({ ctx }) =>
    readConsoleView(ctx.userId)
  ),

  /**
   * Save the caller's own "Show pod operations" choice
   * (`uiPreferences.console`), MERGED like `updateReview`. Anyone may save
   * it; only an owner's changes what they see (`consoleViewFor`). Returns the
   * view it now gives.
   */
  setShowOperations: protectedProcedure
    .input(z.object({ showOperations: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      await writeShowOperations(ctx.userId, input.showOperations);
      return readConsoleView(ctx.userId);
    }),

  // ============================================================================
  // INTELLIGENCE SERVICE PREFERENCES
  // ============================================================================

  /**
   * Get intelligence service preferences and available services
   */
  getIntelligenceServices: protectedProcedure.query(async ({ ctx }) => {
    const prefs = await ctx.db.query.userPreferences.findFirst({
      where: eq(userPreferences.userId, ctx.userId),
    });

    const { intelligenceServices } = await import("@synap/database/schema");

    return {
      preferences: prefs?.intelligenceServicePreferences || {},
      available: await ctx.db.query.intelligenceServices.findMany({
        where: eq(intelligenceServices.status, "active"),
        columns: {
          id: true,
          serviceId: true,
          name: true,
          capabilities: true,
          pricing: true,
        },
      }),
    };
  }),

  /**
   * Set the USER-level default companion adjunct (agent-system id).
   *
   * Stored inside the existing intelligenceServicePreferences jsonb (no
   * migration). This is a PERSONAL default for the AI entry door / companion —
   * orthogonal to the per-workspace intelligenceServiceId and NOT per-channel
   * routing. Pass `null` to clear and revert to current (workspace-default)
   * behavior.
   */
  setDefaultCompanion: protectedProcedure
    .input(
      z.object({
        agentId: z.string().min(1).nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const current = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
      });

      const currentPrefs = (current?.intelligenceServicePreferences ||
        {}) as Record<string, unknown>;

      const newPrefs = { ...currentPrefs };
      if (input.agentId) {
        newPrefs.defaultCompanionAgentId = input.agentId;
      } else {
        delete newPrefs.defaultCompanionAgentId;
      }

      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          intelligenceServicePreferences: newPrefs,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            intelligenceServicePreferences: newPrefs,
            updatedAt: new Date(),
          },
        });

      return { success: true, preferences: newPrefs };
    }),

  /** Persist how the user opens the Companion across Browser sessions. */
  setCompanionMode: protectedProcedure
    .input(
      z.object({
        mode: z.enum(["builtin", "terminal", "headless"]).nullable(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const current = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
      });
      const currentPrefs = (current?.intelligenceServicePreferences ||
        {}) as Record<string, unknown>;
      const newPrefs = { ...currentPrefs };

      if (input.mode) newPrefs.companionMode = input.mode;
      else delete newPrefs.companionMode;

      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          intelligenceServicePreferences: newPrefs,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            intelligenceServicePreferences: newPrefs,
            updatedAt: new Date(),
          },
        });

      return { success: true, preferences: newPrefs };
    }),

  /**
   * Set intelligence service for a capability
   */
  setIntelligenceService: protectedProcedure
    .input(
      z.object({
        serviceId: z.string().nullable(),
        capability: z.enum(["default", "chat", "analysis"]).default("default"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (input.serviceId) {
        const { intelligenceServices, and } = await import("@synap/database");

        // Verify service exists and is active
        const service = await ctx.db.query.intelligenceServices.findFirst({
          where: and(
            eq(intelligenceServices.serviceId, input.serviceId),
            eq(intelligenceServices.status, "active")
          ),
        });

        if (!service) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Intelligence service not found or inactive",
          });
        }
      }

      // Get current preferences
      const current = await ctx.db.query.userPreferences.findFirst({
        where: eq(userPreferences.userId, ctx.userId),
      });

      const currentPrefs = (current?.intelligenceServicePreferences ||
        {}) as Record<string, unknown>;

      // Merge or clear preference
      const newPrefs = { ...currentPrefs };
      if (input.serviceId) {
        newPrefs[input.capability] = input.serviceId;
      } else {
        delete newPrefs[input.capability];
      }

      // Upsert
      await ctx.db
        .insert(userPreferences)
        .values({
          userId: ctx.userId,
          intelligenceServicePreferences: newPrefs,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            intelligenceServicePreferences: newPrefs,
            updatedAt: new Date(),
          },
        });

      return { success: true, preferences: newPrefs };
    }),
});

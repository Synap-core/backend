/**
 * Which console a person is shown, and the level they chose to view it as
 * (decision 7020a986, 29 Dec 2026).
 *
 * The rules are `readViewAs` and `consoleViewFor`
 * (`@synap-core/types/console`): a person views as their own level (owner,
 * admin, member) or one below; as a member they get the member console. The
 * choice is one key of the person's own `user_preferences.ui_preferences` row
 * (`UIPreferences.console`): no column of its own, merged so the rail pins,
 * view modes and review layout beside it are kept.
 *
 * It shapes what pod admin OFFERS (the proxy reads it for the console role)
 * and never what the person may do: every procedure still checks
 * `isPodAdmin`, and onboarding reads the pod role, not the view.
 */

import { TRPCError } from "@trpc/server";
import { db, eq } from "@synap/database";
import { userPreferences } from "@synap/database/schema";
import type { UIPreferences } from "@synap-core/types";
import {
  consoleViewFor,
  readViewAs,
  viewAsLevels,
  type ConsoleAudience,
  type ConsoleViewAs,
  type PodAdminRoleName,
} from "@synap-core/types/console";
import { getPodAdminRole } from "../../utils/workspace-role.js";

export interface ConsoleView {
  /** `owner` / `admin` of the pod-admin space, or null. */
  podRole: PodAdminRoleName | null;
  /** The level they view the console as: their own or one below. */
  viewAs: ConsoleViewAs;
  /** The console they are shown. */
  view: ConsoleAudience;
  /** `view === "admin"`, for a pod admin image older than `viewAs`. */
  showOperations: boolean;
}

function consoleViewOf(
  podRole: PodAdminRoleName | null,
  uiPreferences: unknown
): ConsoleView {
  const viewAs = readViewAs(podRole, uiPreferences);
  const view = consoleViewFor(podRole, viewAs);
  return { podRole, viewAs, view, showOperations: view === "admin" };
}

async function readUiPreferences(
  userId: string
): Promise<UIPreferences | null> {
  const prefs = await db.query.userPreferences.findFirst({
    where: eq(userPreferences.userId, userId),
    columns: { uiPreferences: true },
  });
  return prefs?.uiPreferences ?? null;
}

/** The person's console view. A FAILED read throws, never reads as member. */
export async function readConsoleView(userId: string): Promise<ConsoleView> {
  const [podRole, ui] = await Promise.all([
    getPodAdminRole(userId),
    readUiPreferences(userId),
  ]);
  return consoleViewOf(podRole, ui);
}

/**
 * Save the level the person views as, MERGED into `uiPreferences` and into
 * its `console` key (a whole-JSONB `update` would drop what sits beside it),
 * and answer the view it gives. A level above their own is refused. Their
 * own row only.
 */
export async function writeViewAs(
  userId: string,
  viewAs: ConsoleViewAs
): Promise<ConsoleView> {
  const [podRole, current] = await Promise.all([
    getPodAdminRole(userId),
    readUiPreferences(userId),
  ]);
  if (!viewAsLevels(podRole).includes(viewAs)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You can view the console as your own role or one below it.",
    });
  }
  const nextUi: UIPreferences = {
    ...(current ?? {}),
    console: { ...(current?.console ?? {}), viewAs },
  };
  await db
    .insert(userPreferences)
    .values({ userId, uiPreferences: nextUi, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: { uiPreferences: nextUi, updatedAt: new Date() },
    });
  return consoleViewOf(podRole, nextUi);
}

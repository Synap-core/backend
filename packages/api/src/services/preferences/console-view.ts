/**
 * Which console a person is shown, and their own "Show pod operations"
 * choice (founder, 15 Dec 2026, managed pods U1/U2).
 *
 * The rule is `consoleViewFor` (`@synap-core/types/console`): an admin always
 * gets the admin console; the owner gets the member console unless their
 * choice is on; everyone else the member console. The choice is one key of
 * the person's own `user_preferences.ui_preferences` row
 * (`UIPreferences.console`): no column of its own, merged like the review
 * choice so the rail pins, view modes and review layout beside it are kept.
 *
 * It shapes what pod admin OFFERS (the proxy reads it for the console role,
 * `onboarding.startState` for the setup wizard) and never what the person may
 * do: every procedure still checks `isPodAdmin`, owners included.
 */

import { db, eq } from "@synap/database";
import { userPreferences } from "@synap/database/schema";
import type { UIPreferences } from "@synap-core/types";
import {
  consoleViewFor,
  showsOperations,
  type ConsoleAudience,
  type PodAdminRoleName,
} from "@synap-core/types/console";
import { getPodAdminRole } from "../../utils/workspace-role.js";

export interface ConsoleView {
  /** `owner` / `admin` of the pod-admin space, or null. */
  podRole: PodAdminRoleName | null;
  /** The person's own choice (meaningful for an owner only). */
  showOperations: boolean;
  /** The console they are shown. */
  view: ConsoleAudience;
}

/** The person's console view. A FAILED read throws, never reads as member. */
export async function readConsoleView(userId: string): Promise<ConsoleView> {
  const [podRole, prefs] = await Promise.all([
    getPodAdminRole(userId),
    db.query.userPreferences.findFirst({
      where: eq(userPreferences.userId, userId),
      columns: { uiPreferences: true },
    }),
  ]);
  const showOperations = showsOperations(prefs?.uiPreferences);
  return {
    podRole,
    showOperations,
    view: consoleViewFor(podRole, showOperations),
  };
}

/**
 * Save the person's own choice, MERGED into `uiPreferences` (a whole-JSONB
 * `update` would drop what sits beside it). Their own row only.
 */
export async function writeShowOperations(
  userId: string,
  showOperations: boolean
): Promise<void> {
  const current = await db.query.userPreferences.findFirst({
    where: eq(userPreferences.userId, userId),
    columns: { uiPreferences: true },
  });
  const nextUi: UIPreferences = {
    ...(current?.uiPreferences ?? {}),
    console: { showOperations },
  };
  await db
    .insert(userPreferences)
    .values({ userId, uiPreferences: nextUi, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: { uiPreferences: nextUi, updatedAt: new Date() },
    });
}

/**
 * Take a thing away as a person does, through the app's own door. A SQL
 * `delete` proves less: some doors keep the row.
 *
 * What each door does: a board, a field, a rule, a skill and a command lose
 * their row; a playbook is archived; a type is retired (its row stays, off);
 * an automation is ARCHIVED by one door and loses its row by the other; a menu
 * entry or a Home block leaves the list it is in.
 */
import type { Context } from "../types/context.js";

export type AutomationDoor = "archive" | "delete";
export const AUTOMATION_DOORS: AutomationDoor[] = ["archive", "delete"];

/** The same for a rule (Know-how, Delete). */
export async function removeRules(userId: string): Promise<void> {
  const { db, eq, skills } = await import("@synap/database");
  const { skillsRouter } = await import("../routers/skills.js");
  const rows = await db
    .select({ id: skills.id })
    .from(skills)
    .where(eq(skills.category, "rule"));
  if (rows.length === 0) throw new Error("no rule to take away");
  const caller = skillsRouter.createCaller({
    db,
    authenticated: true,
    userId,
  } as unknown as Context);
  for (const { id } of rows) await caller.delete({ id });
}

/** Every automation the person still has, or the ones of that name. */
export async function removeAutomations(
  userId: string,
  door: AutomationDoor | "pause",
  name?: string
): Promise<void> {
  const { and, automations, db, eq, ne } = await import("@synap/database");
  const { automationsRouter } = await import("../routers/automations.js");
  const rows = await db
    .select({ id: automations.id })
    .from(automations)
    .where(
      and(
        ne(automations.status, "archived"),
        ...(name ? [eq(automations.name, name)] : [])
      )
    );
  if (rows.length === 0) throw new Error("no automation to take away");
  const caller = automationsRouter.createCaller({
    db,
    authenticated: true,
    userId,
  } as unknown as Context);
  for (const { id } of rows) await caller[door]({ id });
}

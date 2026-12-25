/**
 * What an update of a space must know of a capability it names that is
 * already installed: it is left exactly as it is, whatever its version. Its
 * skills may hold a person's edits, and one a person approved is switched off
 * when its code changes; bringing it up to date has its own yes, on Updates.
 */
import { and, db, drizzleSql, eq, inArray, isNull, or } from "@synap/database";
import {
  automations,
  capabilities,
  playbooks,
  skills,
} from "@synap/database/schema";
import type { CapabilityRow } from "@synap/database/schema";

import {
  givenAutomationKey,
  readAutomationsGiven,
} from "./automations-given.js";
import {
  installedFromKeyWhere,
  isFromCatalog,
  SYNAP_CATALOG,
} from "./container-address.js";

/** The one of Synap's catalog this space uses: its own, else the pod's. */
export async function capabilityHere(
  templateKey: string,
  workspaceId: string
): Promise<CapabilityRow | undefined> {
  const rows = (await db
    .select()
    .from(capabilities)
    .where(
      and(
        installedFromKeyWhere(templateKey),
        or(
          isNull(capabilities.workspaceId),
          eq(capabilities.workspaceId, workspaceId)
        )
      )
    )) as CapabilityRow[];
  const synaps = rows.filter((c) => isFromCatalog(c, SYNAP_CATALOG));
  return synaps.find((c) => c.workspaceId === workspaceId) ?? synaps[0];
}

const namesOf = (list: unknown): string[] =>
  (Array.isArray(list) ? list : []).flatMap((i) => {
    const name = (i as { name?: unknown } | null)?.name;
    return typeof name === "string" && name ? [name] : [];
  });

/**
 * The playbooks and automations a capability's definition makes in each space
 * that sets it up, and this space does not have: left alone, the capability
 * does not make them. One a person deleted here is not named.
 */
export async function notMadeHere(
  definition: object,
  container: Pick<CapabilityRow, "workspaceId" | "metadata">,
  workspaceId: string
): Promise<string[]> {
  const makes = definition as { playbooks?: unknown; automations?: unknown };
  const missing = async (
    table: typeof playbooks | typeof automations,
    names: string[]
  ) => {
    if (names.length === 0) return [];
    const rows = await db
      .select({ name: table.name })
      .from(table)
      .where(
        and(
          eq(table.workspaceId, workspaceId),
          inArray(
            drizzleSql<string>`lower(${table.name})`,
            names.map((n) => n.toLowerCase())
          )
        )
      );
    const here = new Set(rows.map((r) => r.name.toLowerCase()));
    return names.filter((n) => !here.has(n.toLowerCase()));
  };
  const given = new Set(
    Object.keys(readAutomationsGiven(container.metadata) ?? {}).map((k) =>
      k.toLowerCase()
    )
  );
  const key = (name: string) =>
    givenAutomationKey(
      { containerSpace: container.workspaceId, space: workspaceId },
      name
    ).toLowerCase();
  return [
    ...(await missing(playbooks, namesOf(makes.playbooks))).map(
      (n) => `Playbook "${n}"`
    ),
    ...(await missing(automations, namesOf(makes.automations)))
      .filter((n) => !given.has(key(n)))
      .map((n) => `Automation "${n}"`),
  ];
}

/** Of these actions, the ones the pod does not have. */
export async function actionsNotInstalled(
  names: readonly string[]
): Promise<string[]> {
  if (names.length === 0) return [];
  const rows = await db
    .select({ name: skills.name })
    .from(skills)
    .where(inArray(skills.name, [...names]));
  const here = new Set(rows.map((r) => r.name));
  return names.filter((n) => !here.has(n));
}

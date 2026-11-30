/**
 * Pod-wide NUMBER settings the governance reads, each a `config_settings` row
 * (scope `default`, no workspace, `value: { value: n }`), seeded by 0451 with
 * the default below. A missing, revoked or out-of-range row reads as the
 * default; the closed list is what a person may set.
 *
 *   governance.own_work_fresh_hours  how long an agent's own work stays
 *                                    "fresh" for the own-organise class
 *                                    (`isOwnFreshWork`);
 *   governance.project_evidence_min  the entities an agent's project names
 *                                    as evidence before it is not MARKED
 *                                    for the reviewer (never a refusal).
 *
 * And pod-wide CHOICE settings, the same row shape with a string value
 * (`value: { value: "<option>" }`), one of a closed list of options:
 *
 *   governance.read_recipe_trust     which read-only recipes an agent may
 *                                    run without asking (0467,
 *                                    `recipeReadVerdict` in the api):
 *                                    `official` (Synap's own catalog only)
 *                                    or `official_and_mine` (also a recipe
 *                                    from a source the person added or
 *                                    their own, as they approved it).
 */

import { and, desc, eq, isNull } from "drizzle-orm";
import { OWN_ORGANISE_CLASS_PATTERN } from "@synap/governance-policy";
import { configSettings } from "../schema/config-settings.js";

type DbHandle = typeof import("../client-pg.js").db;

/** `parameterOf`: the pod switch whose rule reads the setting (Settings draws it under that switch). */
export const POD_NUMBER_SETTINGS = {
  "governance.own_work_fresh_hours": {
    default: 24,
    min: 1,
    max: 168,
    parameterOf: OWN_ORGANISE_CLASS_PATTERN,
  },
  "governance.project_evidence_min": { default: 5, min: 0, max: 50 },
} as const satisfies Record<
  string,
  { default: number; min: number; max: number; parameterOf?: string }
>;
export type PodNumberSettingKey = keyof typeof POD_NUMBER_SETTINGS;
export const POD_NUMBER_SETTING_KEYS = Object.keys(POD_NUMBER_SETTINGS) as [
  PodNumberSettingKey,
  ...PodNumberSettingKey[],
];

/** `created_by` of a seeded row (machine namespace, as the class defaults). */
export const POD_SETTING_SEED_CREATED_BY = "system:pod-setting-default";

/**
 * The pod's choice settings: each its closed options and its default (what a
 * missing, revoked or unknown value reads as). `official` is the default for
 * a new pod (the safer one: only what Synap reviewed runs without asking);
 * 0467 seeds `official_and_mine` on a pod that already had a person.
 */
export const POD_CHOICE_SETTINGS = {
  "governance.read_recipe_trust": {
    options: ["official", "official_and_mine"],
    default: "official",
  },
} as const satisfies Record<
  string,
  { options: readonly [string, ...string[]]; default: string }
>;
export type PodChoiceSettingKey = keyof typeof POD_CHOICE_SETTINGS;
export const POD_CHOICE_SETTING_KEYS = Object.keys(POD_CHOICE_SETTINGS) as [
  PodChoiceSettingKey,
  ...PodChoiceSettingKey[],
];
/** One choice setting's options, as a type. */
export type PodChoiceValue<K extends PodChoiceSettingKey> =
  (typeof POD_CHOICE_SETTINGS)[K]["options"][number];

/** Which read-only recipes run without asking (`governance.read_recipe_trust`). */
export type ReadRecipeTrust = PodChoiceValue<"governance.read_recipe_trust">;

export function isPodChoiceSettingKey(key: string): key is PodChoiceSettingKey {
  return Object.prototype.hasOwnProperty.call(POD_CHOICE_SETTINGS, key);
}

/** Is this one of the setting's options? */
export function isPodChoiceValue<K extends PodChoiceSettingKey>(
  key: K,
  value: unknown
): value is PodChoiceValue<K> {
  return (
    typeof value === "string" &&
    (POD_CHOICE_SETTINGS[key].options as readonly string[]).includes(value)
  );
}

const activeRow = (key: PodNumberSettingKey | PodChoiceSettingKey) =>
  and(
    eq(configSettings.key, key),
    eq(configSettings.scopeKind, "default"),
    isNull(configSettings.workspaceId),
    isNull(configSettings.revokedAt)
  );

function inRange(key: PodNumberSettingKey, value: unknown): value is number {
  const { min, max } = POD_NUMBER_SETTINGS[key];
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

/** The setting's value: the newest active row, else its default. */
export async function readPodNumberSetting(
  db: DbHandle,
  key: PodNumberSettingKey
): Promise<number> {
  const [row] = await db
    .select({ value: configSettings.value })
    .from(configSettings)
    .where(activeRow(key))
    .orderBy(desc(configSettings.createdAt))
    .limit(1);
  const value = (row?.value as { value?: unknown } | undefined)?.value;
  return inRange(key, value) ? value : POD_NUMBER_SETTINGS[key].default;
}

/** Every setting's value. */
export async function readPodNumberSettings(
  db: DbHandle
): Promise<Record<PodNumberSettingKey, number>> {
  const values = await Promise.all(
    POD_NUMBER_SETTING_KEYS.map((key) => readPodNumberSetting(db, key))
  );
  return Object.fromEntries(
    POD_NUMBER_SETTING_KEYS.map((key, i) => [key, values[i]!])
  ) as Record<PodNumberSettingKey, number>;
}

/**
 * Write a new version of the setting: the active row is revoked and a new one
 * written with `version + 1` and `supersedesId`, in one transaction (the
 * guideline store's versions, 0258). Called ONLY by the gov-config store-write
 * (`applyGovConfigChange`, api): the one door a person's Settings, an AI's
 * `settings.update` proposal and a recommender share. Refuses a value out of
 * range rather than storing one the read would ignore.
 */
export async function writePodNumberSetting(
  db: DbHandle,
  input: {
    key: PodNumberSettingKey;
    value: number;
    createdBy: string;
    source?: string;
  }
): Promise<{ id: string; value: number }> {
  if (!inRange(input.key, input.value)) {
    const { min, max } = POD_NUMBER_SETTINGS[input.key];
    throw new RangeError(
      `${input.key} must be a whole number from ${min} to ${max}.`
    );
  }
  return writeSettingVersion(db, input);
}

/** The one versioned write of a pod setting row (number or choice). */
async function writeSettingVersion<V extends number | string>(
  db: DbHandle,
  input: {
    key: PodNumberSettingKey | PodChoiceSettingKey;
    value: V;
    createdBy: string;
    source?: string;
  }
): Promise<{ id: string; value: V }> {
  return db.transaction(async (tx) => {
    const [previous] = await tx
      .update(configSettings)
      .set({ revokedAt: new Date() })
      .where(activeRow(input.key))
      .returning({ id: configSettings.id, version: configSettings.version });
    const [row] = await tx
      .insert(configSettings)
      .values({
        scopeKind: "default",
        key: input.key,
        value: { value: input.value },
        workspaceId: null,
        source: input.source ?? "user",
        createdBy: input.createdBy,
        version: (previous?.version ?? 0) + 1,
        supersedesId: previous?.id ?? null,
      })
      .returning({ id: configSettings.id });
    return { id: row!.id, value: input.value };
  });
}

/** The choice setting's value: the newest active row, else its default. */
export async function readPodChoiceSetting<K extends PodChoiceSettingKey>(
  db: DbHandle,
  key: K
): Promise<PodChoiceValue<K>> {
  const [row] = await db
    .select({ value: configSettings.value })
    .from(configSettings)
    .where(activeRow(key))
    .orderBy(desc(configSettings.createdAt))
    .limit(1);
  const value = (row?.value as { value?: unknown } | undefined)?.value;
  return isPodChoiceValue(key, value)
    ? value
    : (POD_CHOICE_SETTINGS[key].default as PodChoiceValue<K>);
}

/** Every choice setting's value. */
export async function readPodChoiceSettings(
  db: DbHandle
): Promise<Record<PodChoiceSettingKey, string>> {
  const values = await Promise.all(
    POD_CHOICE_SETTING_KEYS.map((key) => readPodChoiceSetting(db, key))
  );
  return Object.fromEntries(
    POD_CHOICE_SETTING_KEYS.map((key, i) => [key, values[i]!])
  ) as Record<PodChoiceSettingKey, string>;
}

/**
 * Write a new version of a choice setting, as `writePodNumberSetting` writes
 * a number (versioned, one transaction, the gov-config store-write only).
 * Refuses a value that is not one of its options.
 */
export async function writePodChoiceSetting(
  db: DbHandle,
  input: {
    key: PodChoiceSettingKey;
    value: string;
    createdBy: string;
    source?: string;
  }
): Promise<{ id: string; value: string }> {
  if (!isPodChoiceValue(input.key, input.value)) {
    throw new RangeError(
      `${input.key} must be one of: ${POD_CHOICE_SETTINGS[input.key].options.join(", ")}.`
    );
  }
  return writeSettingVersion(db, {
    key: input.key,
    value: input.value,
    createdBy: input.createdBy,
    source: input.source,
  });
}

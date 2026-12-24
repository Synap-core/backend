/**
 * The capability manifest's computer blocks: ONE leaf for where a capability
 * runs and how a computer installs, checks and removes it (installer
 * reconciliation f75fbb48 §3.5, founder 2026-11-07). The catalog
 * (`synap-app/packages/workspace-templates/schema/computer.ts` +
 * `recipe.ts`) authors these fields; `computer.ts` and `recipe.ts` here are
 * the same rule, ported as they stand there, so a manifest the catalog
 * accepts the pod accepts too.
 *
 *   placement    where: runsOn (pod | computer), prefer, platforms, labels,
 *                requires; the ONE `runsOn` enum
 *   install      per OS steps (a `tool`)          services   containers by
 *   verify       per OS check, reverifyEvery                 digest (a
 *   uninstall    per OS steps                                `service`)
 *   permissions  folders, hosts, devices          licence    SPDX expression
 *   recipes      stored media operations a tool runs
 *   loginItem    per OS: one user-level program started at login
 *   postInstall  per OS: the steps the person does once it is installed
 *   settings     what the person enters for this computer (`settings.ts`)
 *
 * The installation's kind is DERIVED ({@link installKind}): `services` makes
 * a `service`, `install.<os>` a `tool`, both is refused.
 *
 * Pure (zod only): no database, no Node API.
 */

import { z } from "zod";
import {
  COMPUTER_CAPABILITY_FIELDS,
  computerOses,
  computerPlacementProblems,
  installSchema,
  licenceSchema,
  loginItemSchema,
  permissionsSchema,
  postInstallSchema,
  placementSchema,
  servicesSchema,
  uninstallSchema,
  verifySchema,
  type ComputerOs,
} from "./computer.js";
import { recipeEffect, recipeSchema, RECIPE_PLACEHOLDER } from "./recipe.js";
import { settingRefProblem, settingsDeclarationSchema } from "./settings.js";

export * from "./computer.js";
export * from "./recipe.js";
export * from "./settings.js";
// A tool's settings as one form of the shared vocabulary (`form-spec`).
export * from "./settings-form.js";
// The built-in host capability that makes sure a location's folder exists.
export * from "./computer-files.js";
// How a capability's tools authenticate (credentialRef rule, authBinding, scopes).
export * from "./auth.js";
// How a capability presents itself before install (promise, outcomes, first run).
export * from "./presentation.js";

/** Every key this leaf adds to a capability definition. */
export const CAPABILITY_COMPUTER_KEYS = [
  ...COMPUTER_CAPABILITY_FIELDS,
  "recipes",
] as const;
export type CapabilityComputerKey = (typeof CAPABILITY_COMPUTER_KEYS)[number];

/**
 * The computer blocks of one capability, checked as the catalog checks them
 * (`computerPlacementProblems`), plus: an installable capability is a `tool`
 * or a `service`, never both; recipes run on a computer; a setting's
 * `choicesFrom` names a READ recipe of this capability that answers JSON; a
 * recipe's `{setting:<key>}` names a scalar setting it declares.
 */
export const CapabilityComputerSpecSchema = z
  .object({
    placement: placementSchema.optional(),
    install: installSchema.optional(),
    verify: verifySchema.optional(),
    uninstall: uninstallSchema.optional(),
    permissions: permissionsSchema.optional(),
    licence: licenceSchema.optional(),
    services: servicesSchema.optional(),
    recipes: z.array(recipeSchema).optional(),
    loginItem: loginItemSchema.optional(),
    postInstall: postInstallSchema.optional(),
    settings: settingsDeclarationSchema.optional(),
  } satisfies { [K in CapabilityComputerKey]-?: z.ZodTypeAny })
  .strict()
  .superRefine((spec, ctx) => {
    for (const [path, message] of computerPlacementProblems(spec))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    if (spec.recipes && !spec.placement?.runsOn.includes("computer"))
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["recipes"],
        message: 'recipes run on a computer: add placement.runsOn ["computer"]',
      });
    const recipes = spec.recipes ?? [];
    // A field's choicesFrom, and a list-of-objects sub-field's, names a
    // read recipe of this capability that answers JSON.
    const checkFrom = (
      from: { recipe: string } | undefined,
      path: Array<string | number>
    ) => {
      if (!from) return;
      const r = recipes.find((x) => x.name === from.recipe);
      if (!r || recipeEffect(r) !== "read" || r.answer !== "json")
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...path, "choicesFrom", "recipe"],
          message: r
            ? `the recipe ${r.name} lists the choices: it declares effect "read" and answer "json"`
            : `choicesFrom names no recipe of this capability (${from.recipe})`,
        });
    };
    spec.settings?.fields.forEach((f, i) => {
      checkFrom(f.choicesFrom, ["settings", "fields", i]);
      if (f.items?.type === "object")
        f.items.fields.forEach((sub, j) =>
          checkFrom(sub.choicesFrom, [
            "settings",
            "fields",
            i,
            "items",
            "fields",
            j,
          ])
        );
    });
    recipes.forEach((r, ri) =>
      r.steps.forEach((step, si) =>
        step.args.forEach((arg, ai) => {
          for (const m of arg.matchAll(RECIPE_PLACEHOLDER)) {
            if (!m[1]!.startsWith("setting:")) continue;
            const bad = settingRefProblem(
              spec.settings,
              m[1]!.slice("setting:".length),
              false
            );
            if (bad)
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["recipes", ri, "steps", si, "args", ai],
                message: bad,
              });
          }
        })
      )
    );
  });
export type CapabilityComputerSpec = z.infer<
  typeof CapabilityComputerSpecSchema
>;

/**
 * The computer blocks a definition declares, or null when it declares none.
 * The applier stores them on the installed capability as
 * `metadata.computer`, verbatim (recipes included).
 */
export function pickComputerSpec(
  def: Record<string, unknown>
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  for (const key of CAPABILITY_COMPUTER_KEYS)
    if (def[key] !== undefined) out[key] = def[key];
  return Object.keys(out).length > 0 ? out : null;
}

/** What a computer says about itself, for the placement check. */
export interface ComputerFacts {
  /** Node's `process.platform` as the computer reported it at enrolment. */
  os: string | null;
  /** Node's `process.arch`, when known. */
  arch: string | null;
}

/**
 * Can this capability be installed on this computer? A reason in plain words
 * when it cannot, null when it can. The capability must run on a computer,
 * be valid by the one rule (which makes it a `tool` or a `service`), and its
 * `placement` must list the computer's OS (and arch, when the platform names
 * arches). A computer whose OS is not
 * known is not refused here: its runner checks again before any step runs.
 */
export function placementRefusal(
  spec: Record<string, unknown>,
  computer: ComputerFacts
): string | null {
  const runsOn = (spec.placement as { runsOn?: unknown } | undefined)?.runsOn;
  if (!Array.isArray(runsOn) || !runsOn.includes("computer"))
    return "It runs on the pod, not on a computer.";
  const parsed = CapabilityComputerSpecSchema.safeParse(spec);
  if (!parsed.success) return "Its install steps are not valid.";
  const s = parsed.data;
  if (!computer.os) return null;
  const oses: ComputerOs[] = computerOses(s);
  if (!(oses as string[]).includes(computer.os))
    return `It does not run on this computer's system (${computer.os}).`;
  const platform = s.placement?.platforms?.find((p) => p.os === computer.os);
  const arches: readonly string[] | undefined = platform?.arch;
  if (computer.arch && arches?.length && !arches.includes(computer.arch))
    return `It does not run on this computer's processor (${computer.arch}).`;
  return null;
}

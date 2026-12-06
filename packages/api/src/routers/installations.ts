/**
 * Installations — the person's door from pod admin to the ONE install flow
 * of a tool onto one of their computers (decision 8023c577: pick the
 * computer, fill the tool's settings, consent, post-install steps, health in
 * Synap; D1: drawn in pod admin, the marketplace page and the computer page).
 *
 * Pod admin speaks tRPC with the person's session; the agent doors (Hub REST
 * `/installations*`, MCP `synap_request_installation` /
 * `synap_list_installations`) take keys. All three read and ask through the
 * SAME services, so nothing here is a second rule:
 *
 *   forCapability  where one capability can go: the person's computers, each
 *                  with whether it fits and why not (`computerChoices`), the
 *                  settings it asks for (`settingsDeclarationOf`), what the
 *                  person consents to (`installConsentFor`), and where it is
 *                  already installed (`listInstallations`).
 *   list           what is installed on the person's computers (one, or all).
 *   request        install, update (settings included), check or remove,
 *                  through `requestInstallation`. A person's ask applies at
 *                  once. A capability the pod does not have yet is checked
 *                  first (settings, the computer) against Synap's catalog
 *                  definition, then added through the one marketplace core
 *                  (`runMarketInstall`, what `marketplace.install` runs), then
 *                  asked for: one act for the person, no half-added tool when
 *                  a setting is wrong.
 *
 * Every write is a signed-in person's (never a key: an agent asks through
 * its own doors and proposes). A refusal is an ANSWER (`status: "refused"`,
 * its code, its words and, for `INVALID_SETTINGS`, each problem by setting
 * key), so the form can show it under the field it is about.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure, credentialProcedure } from "../trpc.js";
import { AccessContext } from "../access/index.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import {
  ComputerBlockError,
  settingsDeclarationOf,
  type SettingsDeclaration,
  type SettingsProblem,
} from "@synap-core/types/capability-manifest";
import {
  INSTALLATION_REQUEST_ACTIONS,
  listInstallations,
  loadInstallableCapability,
  loadPersonsComputer,
} from "../services/installations/installations.js";
import {
  computerChoices,
  describePlacement,
  listPersonsComputers,
  loadCatalogCapability,
  requestInstallation,
  type InstallationAsk,
} from "../services/installations/request-installation.js";
import { installConsentFor } from "../services/installations/install-consent.js";

const ASK_SIGNED_IN = "Install a tool on a computer while signed in.";

const KeyShape = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9.-]{0,63}$/, "a capability's catalog slug");

/** What `request` answers: the ask's outcome, without its internals. */
export type InstallationRequestAnswer =
  | {
      status: "approved";
      installationId: string;
      jobId: string | null;
      /** The capability was added to the pod from Synap's catalog first. */
      addedToPod: boolean;
    }
  | {
      status: "proposed";
      proposalId: string;
      reviewUrl: string | null;
      message: string;
    }
  | {
      status: "refused";
      code: Extract<InstallationAsk, { status: "refused" }>["code"];
      reason: string | null;
      error: string;
      problems: SettingsProblem[];
    };

function answerOf(
  out: InstallationAsk,
  addedToPod: boolean
): InstallationRequestAnswer {
  if (out.status === "approved")
    return {
      status: "approved",
      installationId: out.installationId,
      jobId: out.jobId,
      addedToPod,
    };
  if (out.status === "proposed")
    return {
      status: "proposed",
      proposalId: out.proposalId,
      reviewUrl: out.reviewUrl ?? null,
      message: out.message,
    };
  return {
    status: "refused",
    code: out.code,
    reason: out.reason ?? null,
    error: out.error,
    problems: out.problems ?? [],
  };
}

/** The owner floor the Hub read uses: the person, and the agent acting if any. */
function readerOf(ctx: {
  userId: string;
  agentUserId?: string | null;
}): AccessContext {
  return AccessContext.agent({
    userId: ctx.userId,
    agentUserId: ctx.agentUserId ?? null,
  });
}

export const installationsRouter = router({
  /**
   * Where one capability can go and what installing it asks: the person's
   * computers (each `canInstall` or `why` not), its settings, the consent
   * facts and where it is installed already. Read from the pod's copy when
   * the pod has it (what an install uses), else from Synap's catalog. A
   * catalog that cannot be read throws (a FAILED read, never "nothing");
   * a capability with nothing to install on a computer answers null.
   */
  forCapability: protectedProcedure
    .input(z.object({ capabilityKey: KeyShape }))
    .query(async ({ ctx, input }) => {
      const key = input.capabilityKey;
      const onPod = await loadInstallableCapability(key);
      const catalog = onPod ? null : await loadCatalogCapability(key);
      const manifest = onPod?.manifest ?? catalog?.installable?.manifest;
      // Nothing to install on a computer (it runs on the pod, or the
      // catalog has no such capability): an answer, not a failure.
      if (!manifest) return null;
      const placement = describePlacement(key, manifest, null);
      let settings: SettingsDeclaration | null = null;
      let settingsProblem: string | null = null;
      try {
        settings = settingsDeclarationOf(manifest);
      } catch (err) {
        if (!(err instanceof ComputerBlockError)) throw err;
        settingsProblem = err.message;
      }
      const [computers, installed] = await Promise.all([
        listPersonsComputers(ctx.userId),
        listInstallations(readerOf(ctx), { capabilityKey: key }),
      ]);
      return {
        capabilityKey: key,
        onPod: !!onPod,
        kind: onPod?.kind ?? catalog?.installable?.kind ?? "tool",
        /** Where it runs: a capability that also runs on the pod keeps the pod's own install. */
        runsOn: placement.runsOn,
        systems: placement.platforms,
        // Each with its system as `process.platform` too: the consent is
        // keyed by it (`computerChoices` carries the label only).
        computers: computerChoices(computers, manifest).map((c, i) => ({
          ...c,
          os: computers[i]!.os,
        })),
        settings,
        settingsProblem,
        consent: installConsentFor(key, manifest),
        installations: installed,
      };
    }),

  /** What is installed on the person's computers: one computer's, or all. */
  list: protectedProcedure
    .input(z.object({ computerId: z.string().min(1).max(200).optional() }))
    .query(({ ctx, input }) =>
      listInstallations(
        readerOf(ctx),
        input.computerId ? { computerId: input.computerId } : {}
      )
    ),

  /**
   * Install, update (with settings), check or remove one capability on one
   * of the person's computers. A person's ask applies. A capability the pod
   * does not have yet is checked first, then added from Synap's catalog,
   * then installed.
   */
  request: credentialProcedure
    .input(
      z
        .object({
          capabilityKey: KeyShape,
          computerId: z.string().min(1).max(200),
          action: z.enum(INSTALLATION_REQUEST_ACTIONS),
          settings: z.record(z.string(), z.unknown()).optional(),
          version: z.string().min(1).max(128).optional(),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }): Promise<InstallationRequestAnswer> => {
      assertSignedInPerson(ctx, ASK_SIGNED_IN);
      const computer = await loadPersonsComputer(ctx.userId, input.computerId);
      if (!computer)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This computer is not one of yours.",
        });
      const ask = {
        userId: ctx.userId,
        agentUserId: null,
        computer,
        capabilityKey: input.capabilityKey,
        action: input.action,
        version: input.version ?? null,
        ...(input.settings ? { settings: input.settings } : {}),
      };
      const wasOnPod = !!(await loadInstallableCapability(input.capabilityKey));
      // Checked against the catalog definition first: the settings, the
      // computer, the person's permission. Only an ask that passed all of
      // them is refused for the one reason left, "not on the pod yet".
      const first = await requestInstallation({ ...ask, fromCatalog: true });
      if (
        wasOnPod ||
        input.action !== "install" ||
        first.status !== "refused" ||
        first.code !== "NOT_INSTALLABLE"
      )
        return answerOf(first, false);
      const { runMarketInstall } =
        await import("../services/capabilities/marketplace-install.js");
      const added = await runMarketInstall({
        kind: "capability",
        slug: input.capabilityKey,
        userId: ctx.userId,
        workspaceId: null,
        agentUserId: null,
      });
      if (added.status === "proposed")
        return {
          status: "proposed",
          proposalId: added.proposalId,
          reviewUrl: added.reviewUrl,
          message:
            "Adding it to the pod waits for a review: nothing is installed until it is approved.",
        };
      return answerOf(await requestInstallation(ask), true);
    }),
});

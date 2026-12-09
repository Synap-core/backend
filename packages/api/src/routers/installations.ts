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
 *                  person consents to (`installConsentFor`) and the digest of
 *                  the blocks it was read from (`definitionDigestOf`), and
 *                  where it is already installed (`listInstallations`).
 *   list           what is installed on the person's computers (one, or all),
 *                  each with its capability's name.
 *   request        install or update (settings included), through
 *                  `requestInstallation`. A SENSITIVE ACTION (founder, 6 Dec
 *                  2026: putting a tool on a computer, or changing what it
 *                  writes and starts, takes a proof of presence): listed in
 *                  `SENSITIVE_ACTIONS`, so the step-up gate checks the proof
 *                  bound to this call, and the handler asks for the pass only
 *                  that gate mints (`assertPresencePass`). The ask names the
 *                  definition digest of the card the person read; another
 *                  definition is refused (`DEFINITION_CHANGED`). A capability
 *                  the pod does not have yet is checked first (settings, the
 *                  computer, the permission) against Synap's catalog
 *                  definition, then added through the one marketplace core
 *                  (`runMarketInstall`, what `marketplace.install` runs), then
 *                  asked for: no half-added tool when a setting is wrong, and
 *                  when the second ask fails after the addition, the answer
 *                  says the tool was added (`addedToPod`).
 *   maintain       check or remove one: everyday (a check queues a verify, a
 *                  removal takes power away), the same service.
 *
 * Every write is a signed-in person's (never a key: an agent asks through
 * its own doors and proposes). A refusal is an ANSWER (`status: "refused"`,
 * its code, its words and, for `INVALID_SETTINGS`, each problem by setting
 * key), so the form can show it under the field it is about.
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { db, eq, inArray } from "@synap/database";
import { capabilities } from "@synap/database/schema";
import { router, protectedProcedure, credentialProcedure } from "../trpc.js";
import { AccessContext } from "../access/index.js";
import { assertSignedInPerson } from "../utils/signed-in-person.js";
import { presenceInput } from "../utils/presence-input.js";
import { assertPresencePass } from "../services/presence/pass.js";
import {
  ComputerBlockError,
  settingsDeclarationOf,
  type SettingsDeclaration,
  type SettingsProblem,
} from "@synap-core/types/capability-manifest";
import {
  listInstallations,
  loadInstallableCapability,
  loadPersonsComputer,
  type ComputerRef,
  type InstallationRequestAction,
} from "../services/installations/installations.js";
import {
  computerChoices,
  describePlacement,
  listPersonsComputers,
  loadCatalogCapability,
  requestInstallation,
  type InstallationAsk,
} from "../services/installations/request-installation.js";
import {
  definitionDigestOf,
  installConsentFor,
} from "../services/installations/install-consent.js";

const ASK_SIGNED_IN = "Install a tool on a computer while signed in.";

/** The definition changed between the card the person read and the ask. */
const DEFINITION_CHANGED_MESSAGE =
  "This tool changed since you opened it: read what it does again before you install it.";

const KeyShape = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9.-]{0,63}$/, "a capability's catalog slug");

type AskCode = Extract<InstallationAsk, { status: "refused" }>["code"];

/** What `request` and `maintain` answer: the ask's outcome, without its internals. */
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
      code: AskCode | "DEFINITION_CHANGED" | "FAILED";
      reason: string | null;
      error: string;
      problems: SettingsProblem[];
      /**
       * It was added to the pod from the catalog before this refusal: the
       * pod has it now, it is not on the computer.
       */
      addedToPod: boolean;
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
    addedToPod,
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

/**
 * The computer blocks an ask for this capability would install: the pod's
 * copy when it has one (what `requestInstallation` uses), else Synap's
 * catalog definition. Null when it has nothing to install on a computer.
 */
async function blocksFor(key: string): Promise<{
  manifest: Record<string, unknown>;
  name: string;
  kind: "service" | "tool";
  onPod: boolean;
} | null> {
  const onPod = await loadInstallableCapability(key);
  if (onPod) {
    const [row] = await db
      .select({ name: capabilities.name })
      .from(capabilities)
      .where(eq(capabilities.id, onPod.capabilityId))
      .limit(1);
    return {
      manifest: onPod.manifest,
      name: row?.name ?? key,
      kind: onPod.kind,
      onPod: true,
    };
  }
  const catalog = await loadCatalogCapability(key);
  if (!catalog?.installable) return null;
  return {
    manifest: catalog.installable.manifest,
    name: catalog.name,
    kind: catalog.installable.kind,
    onPod: false,
  };
}

/** One of the signed-in person's computers, or NOT_FOUND (a stranger's reads as none). */
async function personsComputer(
  ctx: { userId: string },
  computerId: string
): Promise<ComputerRef> {
  const computer = await loadPersonsComputer(ctx.userId, computerId);
  if (!computer)
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This computer is not one of yours.",
    });
  return computer;
}

/** The ask, as the signed-in person. */
function personsAsk(
  ctx: { userId: string },
  computer: ComputerRef,
  input: {
    capabilityKey: string;
    action: InstallationRequestAction;
    version?: string;
    settings?: Record<string, unknown>;
  }
) {
  return {
    userId: ctx.userId,
    // A person's own ask: these doors refuse any key (`assertSignedInPerson`),
    // so there is never an acting agent here; an agent asks through MCP or
    // the Hub, where its ask is a proposal.
    agentUserId: null,
    computer,
    capabilityKey: input.capabilityKey,
    action: input.action,
    version: input.version ?? null,
    ...(input.settings ? { settings: input.settings } : {}),
  };
}

export const installationsRouter = router({
  /**
   * Where one capability can go and what installing it asks: the person's
   * computers (each `canInstall` or `why` not), its settings, the consent
   * facts and their definition digest, and where it is installed already.
   * The independent reads run together. A catalog that cannot be read
   * throws (a FAILED read, never "nothing"); a capability with nothing to
   * install on a computer answers null.
   */
  forCapability: protectedProcedure
    .input(z.object({ capabilityKey: KeyShape }))
    .query(async ({ ctx, input }) => {
      const key = input.capabilityKey;
      const [blocks, computers, installed] = await Promise.all([
        blocksFor(key),
        listPersonsComputers(ctx.userId),
        listInstallations(readerOf(ctx), { capabilityKey: key }),
      ]);
      // Nothing to install on a computer (it runs on the pod, or the
      // catalog has no such capability): an answer, not a failure.
      if (!blocks) return null;
      const { manifest } = blocks;
      let settings: SettingsDeclaration | null = null;
      let settingsProblem: string | null = null;
      try {
        settings = settingsDeclarationOf(manifest);
      } catch (err) {
        if (!(err instanceof ComputerBlockError)) throw err;
        settingsProblem = err.message;
      }
      const placement = describePlacement(key, manifest, null);
      // Where a location may point (the person's computers, their system,
      // online state and last-known folders with free space): read only
      // when a setting needs it, a location or a size bound by free space.
      const { needsLocationTargets, locationTargetsFor } =
        await import("../services/installations/locations.js");
      const locationTargets = needsLocationTargets(settings)
        ? await locationTargetsFor(computers)
        : null;
      return {
        capabilityKey: key,
        name: blocks.name,
        onPod: blocks.onPod,
        kind: blocks.kind,
        /** Where it runs: a capability that also runs on the pod keeps the pod's own install. */
        runsOn: placement.runsOn,
        systems: placement.platforms,
        computers: computerChoices(computers, manifest),
        settings,
        settingsProblem,
        /** The computers a location may name, with free space; null when no setting needs them. */
        locationTargets,
        consent: installConsentFor(key, manifest),
        /** Send it back with `request`: what the person read is what installs. */
        definitionDigest: definitionDigestOf(manifest),
        installations: installed,
      };
    }),

  /**
   * What is installed on the person's computers: one computer's, or all,
   * each with its capability's name on the pod (null when the pod no
   * longer has it). One read for the names, never one per row.
   */
  list: protectedProcedure
    .input(z.object({ computerId: z.string().min(1).max(200).optional() }))
    .query(async ({ ctx, input }) => {
      const rows = await listInstallations(
        readerOf(ctx),
        input.computerId ? { computerId: input.computerId } : {}
      );
      const keys = [...new Set(rows.map((r) => r.capabilityKey))];
      const names = new Map<string, string>();
      if (keys.length > 0) {
        const found = await db
          .select({ key: capabilities.templateKey, name: capabilities.name })
          .from(capabilities)
          .where(inArray(capabilities.templateKey, keys));
        for (const f of found) if (f.key) names.set(f.key, f.name);
      }
      return rows.map((r) => ({
        ...r,
        capabilityName: names.get(r.capabilityKey) ?? null,
      }));
    }),

  /**
   * Install or update (with settings) one capability on one of the
   * person's computers: a sensitive action (proof of presence, founder
   * 6 Dec 2026). A person's ask applies. The ask names the definition
   * digest of the card it was read from. A capability the pod does not have
   * yet is checked first, then added from Synap's catalog, then installed.
   */
  request: credentialProcedure
    .input(presenceInput)
    .input(
      z.object({
        capabilityKey: KeyShape,
        computerId: z.string().min(1).max(200),
        action: z.enum(["install", "update"]),
        /** `definitionDigest` of the `forCapability` answer the card showed. */
        definitionDigest: z.string().regex(/^[0-9a-f]{64}$/),
        settings: z.record(z.string(), z.unknown()).optional(),
        version: z.string().min(1).max(128).optional(),
      })
    )
    .mutation(async ({ ctx, input }): Promise<InstallationRequestAnswer> => {
      assertSignedInPerson(ctx, ASK_SIGNED_IN);
      // Only the step-up gate mints this pass, after it checked the proof
      // bound to this call (or recorded the missing one in `report` mode).
      assertPresencePass(ctx.presencePass, {
        actions: ["installations.request"],
        userId: ctx.userId,
      });
      const computer = await personsComputer(ctx, input.computerId);
      const blocks = await blocksFor(input.capabilityKey);
      if (
        !blocks ||
        definitionDigestOf(blocks.manifest) !== input.definitionDigest
      )
        return {
          status: "refused",
          code: "DEFINITION_CHANGED",
          reason: null,
          error: DEFINITION_CHANGED_MESSAGE,
          problems: [],
          addedToPod: false,
        };
      const ask = personsAsk(ctx, computer, input);
      // Checked against the catalog definition first: the settings, the
      // computer, the person's permission. Only an ask that passed all of
      // them is refused for the one reason left, "not on the pod yet".
      const first = await requestInstallation({ ...ask, fromCatalog: true });
      if (
        blocks.onPod ||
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
      // It is on the pod now, whatever the second ask answers: said, so the
      // card reloads and the person is never told nothing changed.
      try {
        return answerOf(await requestInstallation(ask), true);
      } catch (err) {
        return {
          status: "refused",
          code: "FAILED",
          reason: null,
          error:
            err instanceof Error && err.message
              ? err.message
              : "The install could not be recorded.",
          problems: [],
          addedToPod: true,
        };
      }
    }),

  /**
   * Check (verify) or remove one capability on one of the person's
   * computers. Everyday (founder, 6 Dec 2026): a check queues a verify, a
   * removal only takes power away. The same service as `request`.
   */
  maintain: credentialProcedure
    .input(
      z
        .object({
          capabilityKey: KeyShape,
          computerId: z.string().min(1).max(200),
          action: z.enum(["verify", "remove"]),
        })
        .strict()
    )
    .mutation(async ({ ctx, input }): Promise<InstallationRequestAnswer> => {
      assertSignedInPerson(ctx, ASK_SIGNED_IN);
      const computer = await personsComputer(ctx, input.computerId);
      return answerOf(
        await requestInstallation(personsAsk(ctx, computer, input)),
        false
      );
    }),
});

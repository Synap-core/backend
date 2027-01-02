/**
 * `connectors.applySetupOffers`: switch on the offers a person kept on the
 * success step, each through the door that already exists for it.
 *
 *   automation (in pod)  `automations.activate`
 *   playbook (in pod)    `playbooks.update({ status: "active" })`
 *   package (catalog)    `marketplace.install`
 *
 * NO second governance mechanism lives here. Who may switch it on, and whether
 * that becomes a proposal (an agent's key always does, `proposeAgentActivation`;
 * a package from a source that needs a review), is each door's own answer and is
 * returned as `proposed`. What the thing DOES once on is judged per verb at run
 * time by the capability gate (`capability-gate`: a verb that only reads runs by
 * itself, a write is proposed unless its approval row is `auto`), and per
 * principal for an automation (`resolveAutomationPrincipal`: an agent's flow the
 * person never approved keeps meeting the agent's ladder). `readOnly` on an offer
 * is the read's claim of which of the two it is, nothing here widens it.
 *
 * The caller names WHAT it kept (`kind` + `id`/`slug`); every one is re-matched
 * against the offers the read returns NOW, so a stale or invented id is
 * `failed`, never switched on blind.
 */

import { z } from "zod";
import type { Context } from "../../types/context.js";
import {
  countSubjects,
  listSetupOffers,
  subjectOf,
  type SetupOffer,
} from "./setup-offers.js";

export const ApplySetupOffersInputSchema = z
  .object({
    toolId: z.string().uuid().optional(),
    provider: z.string().min(1).max(100).optional(),
    capabilityId: z.string().uuid().optional(),
    sourceConfigId: z.string().uuid().optional(),
    webhookSourceId: z.string().uuid().optional(),
    /** The space the person is in: where an installed automation is added. */
    workspaceId: z.string().uuid().optional(),
    offers: z
      .array(
        z
          .object({
            kind: z.enum(["automation", "playbook", "package"]),
            id: z.string().uuid().optional(),
            slug: z.string().min(1).max(200).optional(),
            /**
             * What its WRITES do once on (founder, 27 Dec 2026): `ask_first`
             * (the default) proposes each write, `auto` lets them run. Ignored
             * for an offer that only reads (`readOnly`).
             */
            writes: z.enum(["ask_first", "auto"]).optional(),
          })
          .refine((o) => (o.kind === "package" ? !!o.slug : !!o.id), {
            message:
              "A package is named by slug, an automation or playbook by id",
          })
      )
      .min(1)
      .max(50),
  })
  .refine((v) => countSubjects(v) === 1, {
    message:
      "Give exactly one of toolId, provider, capabilityId, sourceConfigId or webhookSourceId",
  });
export type ApplySetupOffersInput = z.infer<typeof ApplySetupOffersInputSchema>;

export type WritesMode = "ask_first" | "auto";

export type AppliedOfferStatus = "applied" | "proposed" | "failed";

export interface AppliedOffer {
  kind: SetupOffer["kind"];
  id?: string;
  slug?: string;
  name: string | null;
  readOnly: boolean;
  status: AppliedOfferStatus;
  /**
   * The writes mode asked for (default `ask_first`); absent for an offer that
   * only reads, where it does not apply.
   */
  writes?: WritesMode;
  /**
   * The mode is IN EFFECT: true for a read-only offer (nothing to apply) and
   * when the door stamped it; false when it could not be applied (a package
   * install returns no row to stamp), never claimed.
   */
  writesApplied: boolean;
  /** `proposed`: the proposal waiting for the person. */
  proposalId?: string;
  /** `failed`: why, in words. */
  reason?: string;
}

/** The three doors, passed in so this module imports no router. */
export interface SetupOfferDoors {
  /**
   * `mode` null = the offer only reads: nothing to stamp. Otherwise the door
   * stamps `metadata.governance.forceProposeWrites` (true for `ask_first`)
   * BEFORE switching it on, and does not switch it on if the stamp did not land.
   */
  activateAutomation(
    id: string,
    mode: WritesMode | null
  ): Promise<{ status: string; proposalId?: string }>;
  activatePlaybook(
    id: string,
    mode: WritesMode | null
  ): Promise<{ status: string; proposalId?: string }>;
  installPackage(input: {
    kind: string;
    slug: string;
    workspaceId?: string;
  }): Promise<{ status: string; proposalId?: string }>;
}

const reasonOf = (err: unknown): string =>
  err instanceof Error && err.message
    ? err.message
    : "It could not be switched on.";

export async function applySetupOffers(
  ctx: Context,
  input: ApplySetupOffersInput,
  doors: SetupOfferDoors
): Promise<{ results: AppliedOffer[] } | "not_found"> {
  const listed = await listSetupOffers(ctx, subjectOf(input));
  if (listed === "not_found") return "not_found";
  const now: SetupOffer[] = [
    ...(listed.inPod.ok ? listed.inPod.offers : []),
    ...(listed.catalog.ok ? listed.catalog.offers : []),
  ];

  // An automation installed for a webhook source binds to it BY NAME, in ITS
  // space: so it lands there unless the caller says otherwise.
  const installSpace = input.workspaceId ?? listed.source?.workspaceId ?? null;

  const results: AppliedOffer[] = [];
  for (const asked of input.offers) {
    const offer = now.find((o) =>
      asked.kind === "package"
        ? o.level === "installable" && o.slug === asked.slug
        : o.level === "in_pod_off" && o.kind === asked.kind && o.id === asked.id
    );
    const base = {
      kind: asked.kind,
      ...(asked.id ? { id: asked.id } : {}),
      ...(asked.slug ? { slug: asked.slug } : {}),
    };
    if (!offer) {
      // Already on (a second apply of the same offer, a double tap): the
      // person's intent holds, so it is `applied`, not a false failure. Only
      // what the read still names as ON counts; an unknown id stays `failed`.
      const on =
        asked.kind !== "package" && listed.inPod.ok
          ? listed.inPod.alreadyOn?.find(
              (o) => o.kind === asked.kind && o.id === asked.id
            )
          : undefined;
      if (on) {
        results.push({
          ...base,
          name: on.name,
          readOnly: false,
          // Nothing was stamped by THIS call: never claimed.
          writesApplied: false,
          status: "applied",
        });
        continue;
      }
      results.push({
        ...base,
        name: null,
        readOnly: false,
        writesApplied: false,
        status: "failed",
        reason: "It is no longer offered for this tool. Nothing was changed.",
      });
      continue;
    }
    const mode: WritesMode | null = offer.readOnly
      ? null
      : (asked.writes ?? "ask_first");
    const writesEcho = mode ? { writes: mode } : {};
    try {
      const out =
        // By LEVEL first: a catalog automation has kind "automation" too, but
        // no row id to switch on: it is installed.
        offer.level === "installable"
          ? await doors.installPackage({
              kind: offer.catalogKind ?? "automation",
              slug: offer.slug!,
              ...(installSpace ? { workspaceId: installSpace } : {}),
            })
          : offer.kind === "automation"
            ? await doors.activateAutomation(offer.id!, mode)
            : await doors.activatePlaybook(offer.id!, mode);
      const proposed = out.status === "proposed";
      results.push({
        ...base,
        name: offer.name,
        readOnly: offer.readOnly,
        status: proposed ? "proposed" : "applied",
        ...writesEcho,
        // A package install returns no row to stamp: never claimed.
        writesApplied: offer.level === "installable" ? mode === null : true,
        ...(proposed && out.proposalId ? { proposalId: out.proposalId } : {}),
      });
    } catch (err) {
      results.push({
        ...base,
        name: offer.name,
        readOnly: offer.readOnly,
        ...writesEcho,
        writesApplied: false,
        status: "failed",
        reason: reasonOf(err),
      });
    }
  }
  return { results };
}

/**
 * finishTemplateApply — the ONE door that writes a template apply's outcome
 * markers: the version stamp and the "active" state — through the ONE
 * template-state writer (`writeTemplateState`, @synap/database), under its
 * row lock.
 *
 * WHY ONE DOOR. The stamp says "this space is at template version X", and the
 * template is layer 1 (profiles / views / bento) AND layer 2 (capabilities,
 * playbooks, automations, loops, cells, action placements, rules, skills).
 * Every door that wrote the stamp itself wrote it after layer 1, before layer 2
 * ran — so a layer 2 that failed, or only filed proposals, left a stamp that
 * claimed a convergence that never happened. Template health then read the
 * space as current, `synap templates update` skipped it, and the missing
 * playbook / button never arrived (founder pod, 2026-10-12, CRM).
 *
 * So the create/resume core (`createWorkspaceFromDefinition`) and the re-sync
 * (`reconcileWorkspaceFromDefinition`, through layer one) never stamp: they hand the version
 * back as `pendingVersionStamp`, and every door hands it here with its layer-2
 * result. Marker invariant (backend-rules): a stamp only asserts what landed.
 *
 *   converged   → stamp the version, mark the space "active", clear the record
 *   not landed  → no stamp; record WHY in `settings.template`
 *                 (awaiting-approval · partial · layer-2-not-run). Health reads
 *                 that as drifted, so the next update finishes the job.
 *   layer 2 threw → no stamp; record `failed` (layer 2) — the caller passes
 *                 `layerTwoFailed`, never an empty result bag.
 *
 * "active" means "built, nothing crashed" — a space whose layer 2 only proposed
 * is usable, and leaving it "building" would read as an in-flight build. The
 * STAMP is what means "converged". A space already "failed" keeps that record:
 * only a re-sync of it (which reopens it first) clears it.
 */

import type { TemplatePackEntry, WorkspaceSettings } from "@synap/database";
import type { TemplatePackNotAddedItem } from "@synap-core/types/workspaces/settings";
import { createLogger } from "@synap-core/core";
import { untilMovesRef } from "@synap-core/types/waits";
import { wakeWaits } from "@synap/jobs/workers/waits-wake.js";
import {
  describeLayerItem,
  layerItemParts,
  postWorkspaceLayersConverged,
} from "./capabilities/install-layers.js";
import { givenWhole } from "./template-apply/chosen-version.js";
import {
  declaredLayerTwoKinds,
  type LayerTwoKey,
} from "./template-apply/layer-two-keys.js";

export type TemplateApplyRecord = NonNullable<
  WorkspaceSettings["templateApply"]
>;

const logger = createLogger({ module: "template-apply-finisher" });

/**
 * The profile slugs a template definition declares — what a pending template
 * data change is matched on. The ONE extraction (apply, dependency, boot).
 */
export function templateProfileSlugs(definition: object | undefined): string[] {
  const profiles = (definition as { profiles?: unknown } | undefined)?.profiles;
  return (Array.isArray(profiles) ? profiles : [])
    .map((p) => (p as { slug?: unknown } | null)?.slug)
    .filter((slug): slug is string => typeof slug === "string" && !!slug);
}

/** Why a stamp is held: the pending opKeys, or the list could not be read. */
export interface DataChangeHold {
  opKeys: string[];
  unreadable: boolean;
}

/**
 * DATA CHANGES (TEMPLATE-LIFECYCLE Contract C), decided HERE for every stamp:
 * a template whose profiles a pending, consentable data change still touches
 * does not earn its version — the stamp would claim a convergence the data
 * has not made. Health keeps the space drifted and names the change
 * (`settings.template.heldForDataChanges`); `synap templates update` is where
 * a person sees it and agrees. A failed read holds too — never guess "none".
 * `null` = nothing holds the stamp.
 */
export async function dataChangeHold(
  definition: object | undefined
): Promise<DataChangeHold | null> {
  const { sql, pendingTemplateDataChanges, holdsTemplateStamp } =
    await import("@synap/database");
  try {
    const pending = await pendingTemplateDataChanges(
      sql,
      templateProfileSlugs(definition)
    );
    if (!holdsTemplateStamp(pending)) return null;
    return {
      opKeys: pending.filter((c) => !c.destructive).map((c) => c.opKey),
      unreadable: false,
    };
  } catch (err) {
    logger.warn(
      { err },
      "template apply: pending data changes unreadable — the version stamp is held"
    );
    return { opKeys: [], unreadable: true };
  }
}

/** The record of a hold (`null` patch = cleared, once a stamp lands). */
function heldPatch(hold: DataChangeHold | null) {
  return {
    heldForDataChanges: hold ? hold.opKeys : null,
    heldForDataChangesUnreadable: hold?.unreadable ? (true as const) : null,
  };
}

export interface FinishTemplateApplyInput {
  workspaceId: string;
  userId: string;
  /**
   * True when THIS apply ran the create/resume core to completion — the space
   * is "pending" and ours to mark "active". False for a re-hit of an existing
   * space (its status is not this apply's to change) and for a compose.
   */
  built: boolean;
  /** The version layer 1 materialized / reconciled to — never stamped by it. */
  pendingVersionStamp?: string;
  /**
   * An overlay pack this apply recorded in `installedPacks` without its
   * version (compose never records it): written here, on convergence only.
   */
  pendingPack?: { slug: string; version: string };
  /**
   * The `applyPackagePostWorkspace` result bag. `{}` when the template has no
   * living layers (nothing to land). `null` when this door does not run layer 2
   * at all — then a pending version is never earned here.
   */
  post: Record<string, unknown> | null;
  /**
   * Layer 2 threw (or its body could not be prepared). The finisher RECORDS
   * it — `failed`, layer 2 — under its row lock: never a stamp, never
   * "active", whatever an earlier best-effort record did or did not land.
   * `post` is ignored then: a failure is never read from a result bag.
   */
  layerTwoFailed?: { error: unknown };
  /**
   * What LAYER 1 did not converge, one line each (`layerOneUnconvergedLines`:
   * a template lifecycle the re-sync could not declare). Non-empty = not
   * converged, exactly like a layer-2 item that errored: no stamp, the space
   * is recorded `partial` with these lines among its `failures`, and health
   * reads it unfinished so the next update re-syncs it. Omitted = nothing
   * layer 1 left unconverged that it reports.
   */
  layerOneFailures?: readonly string[];
  /**
   * What waits for a person's choice or a pod admin's, one line each: not converged either,
   * but nothing was refused, so an overlay's `notAdded` leaves it out (its
   * update page asks).
   */
  choicesWaiting?: readonly string[];
  /**
   * The template definition this apply converged the space to. An UPDATE's
   * stamp (a re-hit, not a build: a first install converts nothing) and an
   * already-recorded pack's version are HELD while a consentable data change
   * touches its profiles (`dataChangeHold`); the hold is recorded on the
   * space. Omitted = no data-change check (nothing to match on).
   */
  definition?: object;
  /**
   * An OVERLAY pack composed onto a base that keeps its own template: the
   * outcome is the pack's, not the base's. A layer-2 failure or an unfinished
   * layer 2 is reported by the caller and never recorded as the base's own
   * (it would read "Not finished" on a converged space, and its "Finish
   * update" would re-sync the wrong template); a convergence records only the
   * pack's version — the base's state is never moved. What it could not add is
   * kept on the pack's own entry (`notAdded`).
   */
  overlay?: boolean;
  /** That overlay's slug: with no version there is no `pendingPack` to name it. */
  overlaySlug?: string;
}

export interface FinishTemplateApplyResult {
  state: "converged" | TemplateApplyRecord["state"] | "failed";
  versionStamped: boolean;
  /** Present when the apply did not converge — the record written. */
  templateApply?: TemplateApplyRecord;
  /** Layers converged, but the stamp is held for these data changes. */
  held?: DataChangeHold;
}

/** The longest reason a recorded line keeps (the sentence lists several). */
const REASON_MAX = 300;

/**
 * What did not land, read from the layer-2 bag: proposal ids, and one line per
 * errored item WITH its reason (`<layer>:<name>: <message>`, the same line
 * `layers[]` reports). An item that waits on the person's setup goes to
 * `needsSetup`, every other error to `failures`: the next step differs (set
 * it up, or retry), so health words them apart.
 */
function notLanded(bag: Record<string, unknown>): {
  proposals: string[];
  failures: string[];
  needsSetup: string[];
  items: TemplatePackNotAddedItem[];
} {
  const notAdded: TemplatePackNotAddedItem[] = [];
  const proposals: string[] = [];
  const failures: string[] = [];
  const needsSetup: string[] = [];
  for (const [key, value] of Object.entries(bag)) {
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const it = item as Record<string, unknown>;
      if (it.status === "error") {
        const line = describeLayerItem(key, it).slice(0, REASON_MAX);
        (it.needsSetup === true ? needsSetup : failures).push(line);
        const { name, why } = layerItemParts(it);
        notAdded.push({
          ...(name ? { name } : {}),
          why: why.slice(0, REASON_MAX),
          ...(it.needsSetup === true ? { setup: true } : {}),
        });
      }
      if (it.status === "proposed") {
        if (typeof it.proposalId === "string") proposals.push(it.proposalId);
        for (const p of Array.isArray(it.proposals) ? it.proposals : []) {
          const id =
            typeof p === "string"
              ? p
              : (p as { proposalId?: unknown } | null)?.proposalId;
          if (typeof id === "string") proposals.push(id);
        }
        for (const d of Array.isArray(it.deferred) ? it.deferred : []) {
          const id = (d as { proposalId?: unknown } | null)?.proposalId;
          if (typeof id === "string") proposals.push(id);
        }
      }
    }
  }
  return {
    proposals: [...new Set(proposals)],
    failures,
    needsSetup,
    items: notAdded,
  };
}

/**
 * The guides the package links and this pod does not have. They hold nothing
 * back (the apply converged without them), so they are said beside what could
 * not be added, never counted as a failure.
 */
function missingGuides(
  bag: Record<string, unknown> | null
): TemplatePackNotAddedItem[] {
  const guides = Array.isArray(bag?.skills) ? bag.skills : [];
  return (guides as Array<{ slug?: unknown; status?: unknown }>).flatMap((g) =>
    g?.status === "unresolved" && typeof g.slug === "string"
      ? [
          {
            name: g.slug,
            why: "This guide is not on this pod, so AIs work here without it.",
          },
        ]
      : []
  );
}

export async function finishTemplateApply(
  input: FinishTemplateApplyInput
): Promise<FinishTemplateApplyResult> {
  const result = await finishTemplateApplyOutcome(input);
  // The space may be current now: judge what waits on it (`template:<space>`)
  // at once. A wake only: the evaluator reads template health itself, and the
  // one sweeper re-reads it every 5 minutes when this send is lost.
  if (result.state === "converged") {
    await wakeWaits(
      {
        refs: [
          untilMovesRef({ kind: "template", workspaceId: input.workspaceId }),
        ],
      },
      { eventId: null }
    );
  }
  if (result.state !== "failed") await fillSpaceNeedsAfterApply(input);
  return result;
}

/**
 * The space's NEEDS after an apply (0426, founder decision D3): each need the
 * space's processes declare gets its binding (the one installed provider that
 * fills it), or stays empty with an install proposal or a choice for the
 * person (`reconcileSpaceNeeds`). The apply was the person's act, or an
 * approved proposal, so the reconcile runs as the person. Best effort: a
 * failure here is logged and never fails or un-stamps the apply.
 */
async function fillSpaceNeedsAfterApply(
  input: Pick<FinishTemplateApplyInput, "workspaceId" | "userId">
): Promise<void> {
  try {
    const { reconcileSpaceNeeds } =
      await import("./needs/space-need-coverage.js");
    const report = await reconcileSpaceNeeds({
      workspaceId: input.workspaceId,
      userId: input.userId,
    });
    if (report.steps.length > 0) {
      logger.info(
        { workspaceId: input.workspaceId, steps: report.steps },
        "template apply: the space's needs were reconciled"
      );
    }
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId },
      "template apply: the space's needs could not be reconciled — they stay as they were"
    );
  }
}

/** What a person reads when an extension's second step stopped as a whole. */
const OVERLAY_LAYER_TWO_FAILED =
  "Its processes, automations and tools were not all added: the install stopped on an error.";

/**
 * The overlay's own entry, with what this apply could not add (`[]` clears it).
 * Only an entry the compose recorded: one removed meanwhile is not brought back.
 */
function overlayPacks(
  withPack: typeof import("@synap/database").withPack,
  input: FinishTemplateApplyInput,
  packs: TemplatePackEntry[] | undefined,
  items: TemplatePackNotAddedItem[],
  /** What is left waits on the person: the apply did end. */
  ended = false,
  /** The version brought, when all that is left is their setup. */
  setupFor?: string
): { packs: TemplatePackEntry[] } | null {
  const slug = input.pendingPack?.slug ?? input.overlaySlug;
  const entry = packs?.find((p) => p.slug === slug);
  if (!entry || !(ended || items.length > 0 || entry.notAdded)) return null;
  const now = new Date().toISOString();
  return {
    packs: withPack(
      packs,
      {
        slug: entry.slug,
        ...(ended ? { started: false } : {}),
        notAdded:
          items.length > 0
            ? {
                at: now,
                by: input.userId,
                items,
                ...(setupFor ? { setupFor } : {}),
              }
            : null,
      },
      now
    ),
  };
}

async function finishTemplateApplyOutcome(
  input: FinishTemplateApplyInput
): Promise<FinishTemplateApplyResult> {
  const { workspaceId, userId, built, pendingVersionStamp, pendingPack, post } =
    input;
  if (input.overlay && input.layerTwoFailed) {
    // The cause is in the operator log (`applyLayerTwo`), never on the entry.
    const { getDb, writeTemplateState, withPack } =
      await import("@synap/database");
    await writeTemplateState(
      await getDb(),
      workspaceId,
      (current) =>
        overlayPacks(withPack, input, current?.packs, [
          { why: OVERLAY_LAYER_TWO_FAILED },
        ]),
      { userId }
    );
    return { state: "failed", versionStamped: false };
  }
  if (input.layerTwoFailed) {
    const { getDb, writeTemplateState, LAYER_TWO_FAILED_STEP } =
      await import("@synap/database");
    const cause = input.layerTwoFailed.error;
    await writeTemplateState(
      await getDb(),
      workspaceId,
      {
        state: "failed",
        failedLayer: 2,
        failedStep: LAYER_TWO_FAILED_STEP,
        error: (cause instanceof Error ? cause.message : String(cause)).slice(
          0,
          500
        ),
      },
      { userId }
    );
    return { state: "failed", versionStamped: false };
  }
  // Nothing ran and nothing is claimed (e.g. a natural compose through a door
  // with no layer 2): there is no outcome to write — and clearing a record an
  // earlier, unfinished apply left would be a lie.
  if (post === null && !built && !pendingVersionStamp && !pendingPack)
    return { state: "converged", versionStamped: false };
  const { getDb, writeTemplateState, withPack } =
    await import("@synap/database");

  const [refused, choices] = [
    input.layerOneFailures ?? [],
    input.choicesWaiting ?? [],
  ].map((lines) => lines.map((line) => line.slice(0, REASON_MAX)));
  const layerOneFailures = [...refused!, ...choices!];
  const converged =
    layerOneFailures.length === 0 &&
    (post === null
      ? !pendingVersionStamp && !pendingPack
      : postWorkspaceLayersConverged(post));
  // Read BEFORE the row lock (a dry run per pending op); applied under it.
  const hold =
    converged &&
    input.definition &&
    ((pendingVersionStamp && !built) || pendingPack)
      ? await dataChangeHold(input.definition)
      : null;
  let held: DataChangeHold | undefined;
  let versionWasHeld = false;
  const landed =
    !converged && post
      ? notLanded(post)
      : { proposals: [], failures: [], needsSetup: [], items: [] };
  const { proposals, needsSetup } = landed;
  const failures = [...layerOneFailures, ...landed.failures];
  const recordState: TemplateApplyRecord["state"] =
    post === null
      ? "layer-2-not-run"
      : failures.length > 0 || needsSetup.length > 0
        ? "partial"
        : "awaiting-approval";

  // Decided against the row the ONE writer locks (utils/template-state.ts):
  // a space recorded "failed" keeps that record — only a re-sync, which
  // reopens it before layer 2 runs, clears it.
  let failed = false;
  const written = await writeTemplateState(
    await getDb(),
    workspaceId,
    (current) => {
      const now = new Date().toISOString();
      // The hold covers the space's own stamp on an update, and a pack's
      // version only when the pack is already recorded WITH a version (its
      // update). A first install converts nothing: compose records the pack
      // (without a version) during that same install, so a recorded slug alone
      // is not an update.
      const versionHeld = !!hold && !!pendingVersionStamp && !built;
      const packHeld =
        !!hold &&
        !!pendingPack &&
        !!current?.packs?.some(
          (p) =>
            p.slug === pendingPack.slug &&
            !(!!p.firstInstall && p.firstInstall === pendingPack.version)
        );
      const pack =
        pendingPack && packHeld
          ? {
              slug: pendingPack.slug,
              version: undefined,
              started: false,
              notAdded: null,
            }
          : pendingPack;
      const guides = missingGuides(post);
      const landedPack =
        pack && guides.length > 0
          ? { ...pack, notAdded: { at: now, by: userId, items: guides } }
          : pack;
      if (versionHeld || packHeld) held = hold!;
      versionWasHeld = versionHeld;
      // Recorded with a version it earned, never before.
      const settled = (
        ends: Array<{ slug?: string | null; version?: string } | undefined>
      ) => {
        const given = ends.reduce(
          (g, e) => (e?.version ? givenWhole(g, e.slug, e.version) : g),
          current?.given
        );
        return given === current?.given ? {} : { given };
      };
      // A new hold replaces the record; the space's own stamp landing clears
      // it (a pack converging says nothing about the space's own version).
      const holdRecord =
        versionHeld || packHeld
          ? heldPatch(hold)
          : pendingVersionStamp
            ? heldPatch(null)
            : {};
      const keepOrClear = () =>
        overlayPacks(
          withPack,
          input,
          current?.packs,
          [
            ...(converged
              ? []
              : [...refused!.map((why) => ({ why })), ...landed.items]),
            ...guides,
          ],
          // It ended, and what is left waits on the person: not "stopped".
          !converged &&
            !!pack &&
            landed.failures.length === 0 &&
            needsSetup.length === 0,
          needsSetup.length > 0 &&
            failures.length === 0 &&
            proposals.length === 0
            ? pendingPack?.version
            : undefined
        );
      if (current?.state === "failed") {
        failed = true;
        // The space's own failure stands — only its own update clears it. An
        // overlay pack layered onto it whose layer 2 just converged is still
        // recorded: that is the pack's convergence, not the space's.
        return converged && pack
          ? {
              packs: withPack(current.packs, landedPack!, now),
              ...settled([pack]),
              ...(packHeld ? heldPatch(hold) : {}),
            }
          : input.overlay
            ? keepOrClear()
            : null;
      }
      if (input.overlay)
        return converged && pack
          ? {
              packs: withPack(current?.packs, landedPack!, now),
              ...settled([pack]),
              ...holdRecord,
            }
          : keepOrClear();
      if (converged) {
        // A space another door is still building stays "building" unless
        // this apply built it.
        const active = built || current?.state !== "building";
        return {
          state: active ? "active" : "building",
          // A converged space has no build to resume: its create's ledger
          // goes (a later failed re-sync must never read as "resume").
          ...(active ? { completedSteps: null } : {}),
          ...(pendingVersionStamp && !versionHeld
            ? { version: pendingVersionStamp }
            : {}),
          ...(landedPack
            ? { packs: withPack(current?.packs, landedPack, now) }
            : {}),
          ...settled([
            pack,
            versionHeld
              ? undefined
              : { slug: current?.slug, version: pendingVersionStamp },
          ]),
          ...holdRecord,
        };
      }
      return {
        state: recordState,
        pendingVersion: pendingVersionStamp ?? pendingPack?.version ?? null,
        proposals: proposals.length > 0 ? proposals : null,
        failures: failures.length > 0 ? failures : null,
        needsSetup: needsSetup.length > 0 ? needsSetup : null,
      };
    },
    { userId }
  );
  if (failed) return { state: "failed", versionStamped: false };
  if (converged)
    return {
      state: "converged",
      versionStamped: !!pendingVersionStamp && !!written && !versionWasHeld,
      ...(held ? { held } : {}),
    };
  const templateApply: TemplateApplyRecord = {
    state: recordState,
    version: pendingVersionStamp ?? pendingPack?.version ?? null,
    at: written?.at ?? new Date().toISOString(),
    ...(proposals.length > 0 ? { proposals } : {}),
    ...(failures.length > 0 ? { failures } : {}),
  };
  return { state: templateApply.state, versionStamped: false, templateApply };
}

/** The version is recorded with nothing of it applied: its owner refused it. */
export async function recordRefusedVersion(
  at: { workspaceId: string; slug: string; version: string },
  userId: string
): Promise<void> {
  const { getDb, writeTemplateState, withPack } =
    await import("@synap/database");
  await writeTemplateState(
    await getDb(),
    at.workspaceId,
    (current) => {
      const { slug, version } = at;
      if (current?.packs?.some((p) => p.slug === slug))
        return {
          packs: withPack(
            current.packs,
            { slug, version },
            new Date().toISOString()
          ),
        };
      return {
        state: "active",
        version,
        pendingVersion: null,
        proposals: null,
        failures: null,
        needsSetup: null,
      };
    },
    { userId }
  );
}

/**
 * Re-open a space whose last apply did not end — LAYER 2 failed
 * (`isFailedInLayerTwo`), a re-sync failed, or a build was left "building" —
 * for a re-sync and a re-run of layer 2. Layer 1 exists, so the space is what an unfinished apply is:
 * "layer-2-not-run" — a crash before the finisher runs still reads drifted,
 * never "failed" forever and never current. Leaving "failed" clears the
 * failure fields (the finisher refuses to overwrite "failed"); if layer 2
 * throws again, `applyPackagePostWorkspace` re-marks it.
 */
export async function reopenFailedLayerTwo(
  workspaceId: string,
  userId: string,
  version: string | undefined
): Promise<void> {
  const { getDb, writeTemplateState } = await import("@synap/database");
  await writeTemplateState(
    await getDb(),
    workspaceId,
    { state: "layer-2-not-run", pendingVersion: version ?? null },
    { userId }
  );
}

/**
 * An adopted space takes the identity of a template. Whatever version it had,
 * it has nothing of this one yet: an apply that converges earns it.
 */
export async function takeTemplateIdentity(
  workspaceId: string,
  userId: string,
  slug: string
): Promise<void> {
  const { getDb, writeTemplateState } = await import("@synap/database");
  await writeTemplateState(
    await getDb(),
    workspaceId,
    { slug, version: null },
    { userId }
  );
}

/**
 * What a boot pass CONVERGED for one template (a space's own, or an overlay
 * pack): the version it resolved, the package it resolved (to read which
 * layer-2 kinds the template declares) and the layer-2 kinds the pass itself
 * converged. The stamp is earned only when the second set covers the first.
 */
export interface BootConvergedTemplate {
  version: string;
  /** The resolved package definition (any object shape — only its keys are read). */
  templatePackage: object;
  converged: readonly LayerTwoKey[];
}

/**
 * The layer-2 kinds a template declares that a boot pass did NOT converge
 * (empty = the pass covered the whole template, and may stamp it).
 */
export function bootUncoveredLayerTwo(t: BootConvergedTemplate): LayerTwoKey[] {
  return declaredLayerTwoKinds(t.templatePackage).filter(
    (k) => !t.converged.includes(k)
  );
}

/**
 * The BOOT channel of the one finisher (D19 / D20). A boot pass converges a
 * space's own template (layer 1 + playbooks + rules, every boot) and its
 * overlay packs (layer 1 + playbooks), unattended — it never runs the rest of
 * layer 2 (capabilities, automations, loops, cells, action placements,
 * skills): that would widen what happens without a person (decision 4), and
 * cost a Control Plane round-trip per space per boot. The version is the
 * CP's WHOLE-template hash, so a boot pass may stamp it only when what it
 * converged covers every layer-2 kind the template declares
 * (`bootUncoveredLayerTwo` empty — backend-rules: a marker asserts only what
 * its comparator checked). Otherwise the stamp waits: health keeps the space
 * drifted, and `synap templates update` runs the full apply and stamps.
 *
 *   - `template`: the space's own template. Written also only when the last
 *     apply on the space is finished and no build is in flight;
 *   - `packs`: overlay packs, each under the same coverage rule.
 * The state is never changed here: a boot pass builds nothing and fails
 * nothing it would have to record.
 */
export async function finishBootConvergence(input: {
  workspaceId: string;
  userId: string;
  template?: BootConvergedTemplate;
  packs?: Array<BootConvergedTemplate & { slug: string }>;
}): Promise<{
  versionStamped: boolean;
  packsRecorded: number;
  /** The template's layer-2 kinds this pass did not converge (no stamp). */
  uncovered: LayerTwoKey[];
  /** The template's stamp is held for these data changes (Contract C). */
  held?: DataChangeHold;
  /** Packs whose version is held for a data change. */
  packsHeld: number;
}> {
  const { workspaceId, userId, template } = input;
  const uncovered = template ? bootUncoveredLayerTwo(template) : [];
  const covered = uncovered.length === 0 ? template : undefined;
  // Contract C, the same hold every stamp passes (`dataChangeHold`): a boot
  // pass is always an update of an existing space.
  const held = covered ? await dataChangeHold(covered.templatePackage) : null;
  const version = held ? undefined : covered?.version;
  const packs: Array<{ slug: string; version: string }> = [];
  const packHolds: DataChangeHold[] = [];
  for (const p of input.packs ?? []) {
    if (bootUncoveredLayerTwo(p).length > 0) continue;
    const packHold = await dataChangeHold(p.templatePackage);
    if (packHold) packHolds.push(packHold);
    else packs.push({ slug: p.slug, version: p.version });
  }
  const holds = [...(held ? [held] : []), ...packHolds];
  const hold: DataChangeHold | null =
    holds.length > 0
      ? {
          opKeys: [...new Set(holds.flatMap((h) => h.opKeys))],
          unreadable: holds.some((h) => h.unreadable),
        }
      : null;
  const done = {
    uncovered,
    packsHeld: packHolds.length,
    ...(held ? { held } : {}),
  };
  if (!version && packs.length === 0 && !hold)
    return { versionStamped: false, packsRecorded: 0, ...done };
  const { getDb, writeTemplateState, withPack, isTemplateApplyUnfinished } =
    await import("@synap/database");
  let versionStamped = false;
  await writeTemplateState(
    await getDb(),
    workspaceId,
    (current) => {
      const now = new Date().toISOString();
      // "failed" is unfinished too; "building" is another door's build.
      const stamp =
        !!version &&
        current?.state !== "building" &&
        !isTemplateApplyUnfinished(current);
      if (!stamp && packs.length === 0 && !hold) return null;
      versionStamped = stamp;
      return {
        ...(stamp ? { version } : {}),
        ...(packs.length > 0
          ? {
              packs: packs.reduce(
                (acc, pack) => withPack(acc, pack, now),
                current?.packs
              ),
            }
          : {}),
        // A new hold replaces the record; the own stamp landing clears it.
        ...(hold ? heldPatch(hold) : stamp ? heldPatch(null) : {}),
      };
    },
    { userId }
  );
  return { versionStamped, packsRecorded: packs.length, ...done };
}

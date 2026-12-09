/**
 * RUN MEDIA — a verb that hands back outside media (a generated image, a
 * rendered video) has those bytes HELD as pod files as part of the same act,
 * through the one door for outside media (`holdExternalMedia`, design "one
 * door for outside media", pod document a16285af).
 *
 * DECLARED, not coded: the skill carries `metadata.media` (catalog-authored;
 * the applier's `projectSkillMetadata` installs it and the drift comparator
 * converges it; `declaredMediaOutput` in capability-drift.ts reads it with
 * THE parser of `@synap-core/types/capability-media`). The run result names
 * the media at the declared `from` path; the HOST fetches them, after a
 * delivered run, at every tier. A skill's code never gets a byte bridge: it
 * could aim pod fetches anywhere, while here the pod fetches only what a
 * delivered run returned, under the declaration's kinds, types, hosts and
 * item cap, through its own guarded fetch.
 *
 * Called from ONE place, `runResolvedSkill` (execute-capability.ts), before
 * the write-back: both doors that run a capability (a direct run, an approved
 * proposal) go through it. NEVER THROWS: a failure here never turns a
 * delivered run into an error (a retry would make the media twice); it is
 * REPORTED on the run result (`heldMedia`), one item per media. The door is
 * loaded lazily INSIDE that guard (this module itself is light and imported
 * statically), so even a door that fails to load is a failed item per media,
 * never a missing report. A declared `linkTo` whose parameter is GIVEN and is
 * not an entity id is a `failed` link on each held item, never silence; an
 * OMITTED one asked for no link (the parameter is optional on a verb that may
 * run without a post; a required one is enforced by the gate before the run).
 *
 * BLOCKING, by design in this PR: the run's answer (and an approval's
 * executor) waits for the hold. ONE overall deadline bounds it,
 * `MEDIA_HOLD_DEADLINE_MS` (3 min) for every item of the run (at most the
 * declaration's `maxItems`, default 8, ceiling 32, in sequence) and every
 * retry: each attempt's own timeout (30 s buffered; a streamed video 30 s to
 * its headers, 60 s idle, 30 min in all) is cut to what is left, no retry
 * starts past it, and an item reached past it is reported `failed`
 * (`timeout`), never dropped. Moving a long video hold off the run is a
 * later PR of the design (3b, a job), not this seam.
 *
 * THE ACTOR is the identity the run executed as (`ctx.agentUserId`), never
 * the run's `provenance`: an approved `capability.run` replays as the
 * approving person with no agent, and `provenance` is "never read by any
 * gate" (execute-capability.ts, `runResolvedSkillInner` ctx). The file
 * create IS a gate: an agent actor there would re-gate (and, under a strict
 * policy, re-propose) a write the person already approved.
 */
import {
  MEDIA_HOLD_DEADLINE_MS,
  readCapabilityMediaOut,
  type HeldMediaReport,
} from "@synap-core/types/capability-media";
import { createLogger } from "@synap-core/core";
import { isUuid } from "@synap-core/types/property-render";
import type {
  HoldExternalMediaDeps,
  HoldExternalMediaInput,
} from "../media-copy/hold-external-media.js";
import { declaredMediaOutput } from "./capability-drift.js";

const logger = createLogger({ module: "run-media" });

/**
 * Hold the media one delivered run handed back, as its skill declares.
 * `null` when the skill declares no media (the door is not called), or the
 * run handed back none.
 */
export async function holdDeclaredRunMedia(
  args: {
    skillName: string;
    /** The run skill's `metadata` (the loaders select it: `ResolvedSkillRow`). */
    metadata: unknown;
    parameters: Record<string, unknown> | undefined;
    result: unknown;
    /** The identity the run executed as. */
    userId: string;
    workspaceId: string | null;
    agentUserId?: string | null;
    sessionId?: string | null;
  },
  deps: {
    hold?: (
      input: HoldExternalMediaInput,
      deps?: HoldExternalMediaDeps
    ) => Promise<HeldMediaReport>;
  } = {}
): Promise<HeldMediaReport | null> {
  const declared = declaredMediaOutput(
    args.metadata as Record<string, unknown> | null
  );
  if (!declared) return null;
  const { items, unreadable } = readCapabilityMediaOut(args.result, declared);
  if (items.length === 0 && unreadable === 0) return null;

  const target = declared.linkTo
    ? args.parameters?.[declared.linkTo.entityParam]
    : undefined;
  const linkTo =
    declared.linkTo && typeof target === "string" && isUuid(target)
      ? [{ entityId: target, relation: declared.linkTo.relation }]
      : [];
  // A link the run's parameters name but cannot honour: the parameter is
  // GIVEN and is not an entity id. An OMITTED one is not a failure: no link
  // was asked for (a verb whose post parameter is optional is run without
  // one; a REQUIRED parameter is enforced by the gate before the run).
  const named = target !== undefined && target !== null && target !== "";
  const unlinkable =
    declared.linkTo && linkTo.length === 0 && named
      ? {
          // No entity id to name (the parameter is what is wrong).
          target: "",
          relation: declared.linkTo.relation,
          state: "failed" as const,
          error: `the run's \`${declared.linkTo.entityParam}\` parameter is not an entity id`,
        }
      : null;

  let report: HeldMediaReport;
  try {
    const hold =
      deps.hold ??
      (await import("../media-copy/hold-external-media.js")).holdExternalMedia;
    report = await hold({
      sources: items.map((m) => ({
        url: m.url,
        kind: m.kind,
        ...(m.mime ? { mime: m.mime } : {}),
        ...(m.name ? { name: m.name } : {}),
        ...(m.role ? { role: m.role } : {}),
      })),
      actor: {
        userId: args.userId,
        workspaceId: args.workspaceId,
        ...(args.agentUserId ? { agentUserId: args.agentUserId } : {}),
        sessionId: args.sessionId ?? null,
      },
      origin: { kind: "capability", verb: args.skillName },
      deadlineMs: MEDIA_HOLD_DEADLINE_MS,
      policy: {
        kinds: declared.kinds,
        ...(declared.mimes ? { mimes: declared.mimes } : {}),
        ...(declared.maxBytes !== undefined
          ? { maxBytes: declared.maxBytes }
          : {}),
        maxItems: declared.maxItems,
        ...(declared.hosts ? { hosts: declared.hosts } : {}),
        keepSourceUrl: declared.keepSourceUrl,
        ...(declared.role ? { role: declared.role } : {}),
      },
      ...(linkTo.length ? { links: { entities: linkTo } } : {}),
    });
  } catch (err) {
    // The door never throws by contract; if it ever does (or fails to load),
    // every item is reported failed: never an empty answer for a failure.
    logger.error(
      { err, skill: args.skillName },
      "run media: the door threw (or did not load) after a delivered run"
    );
    report = {
      items: items.map((_, index) => ({
        index,
        status: "failed" as const,
        reason: "store_failed" as const,
        links: [],
      })),
      held: 0,
      reused: 0,
      proposed: 0,
      failed: items.length,
    };
  }
  if (unlinkable) {
    report = {
      ...report,
      items: report.items.map((item) =>
        item.status === "failed"
          ? item
          : { ...item, links: [...item.links, unlinkable] }
      ),
    };
  }
  return unreadable > 0 ? { ...report, unreadable } : report;
}

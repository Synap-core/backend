/**
 * Settings › Renderers: ONE pure function from what the pod answered
 * to what the card shows (`renderersCardView`): the mark, a short secondary
 * line, the quiet lines under it, ONE primary act and the ⋯ menu.
 *
 * Reads:
 *   - `renderers.status` (through `readRenderersStatus`, the object frame's
 *     parser): which bundle is installed;
 *   - `renderers.updates` (pod admins): what the pod's 10-minute pass last
 *     read: the newest version, why it waits, a hold, a refusal, a pause;
 *   - the bundle's last receipt (`packageUpdates.history`), for Undo;
 *   - `renderers.coverage`: may this pod have the full renderer NOW. The pod
 *     cannot tell by itself, so Synap is asked on arrival and on focus:
 *     Install comes first when it says yes, See plans otherwise, with
 *     Install one step away.
 * Has-an-update is the ONE rule `packageHasUpdate`; a refusal is worded by
 * the ONE reason map below, whether the person's install or the pod's own
 * pass met it.
 *
 * Acts: Install is `marketplace.install` kind `renderer-bundle`; Update,
 * Undo, Pause and Resume are the package-updates doors.
 */
import {
  RENDERER_BUNDLE_HOLD_REASONS,
  RENDERER_BUNDLE_WAIT_REASONS,
  packageHasUpdate,
  type PackageUpdateReceipt,
  type RendererBundleUpdateState,
} from "@synap-core/types/package-updates";
import {
  readRendererBundleChanges,
  rendererBundleChangesSince,
  type RendererBundleChange,
} from "@synap-core/types/renderables";
import type { RenderersStatus } from "../../../../_lib/object/content/use-object-renderer";
import { updateFailureOf } from "../../../marketplace/updates/_lib/updates-model";
import type { en } from "./copy";

/** Synap's own renderer bundle (published from app-bases `renderer-bundles/`). */
export const SYNAP_RENDERERS_SLUG = "synap-renderers";

/** Synap's own pack among the pod's packs, or null when it is not installed. */
export function synapPackOf(
  status: Pick<RenderersStatus, "packs">
): { slug: string; version: string; versionInstalledAt: string | null } | null {
  const pack = status.packs.find((p) => p.slug === SYNAP_RENDERERS_SLUG);
  return pack
    ? {
        slug: pack.slug,
        version: pack.version,
        versionInstalledAt: pack.versionInstalledAt ?? null,
      }
    : null;
}

/** Why an install of Synap's renderers did not go through. */
export type RenderersRefusal =
  | "plan_required"
  | "pod_not_enrolled"
  | "no_control_plane"
  | "insecure_control_plane"
  | "pod_not_live"
  | "needs_newer_pod"
  | "failed";

/**
 * The pod's machine reason → the refusal this card words. Every
 * `renderer_bundle_*` code the pod's fetch can throw is mapped
 * (`renderers-model.test.ts` reads them from the pod's source).
 */
const REFUSAL_BY_REASON: Readonly<Record<string, RenderersRefusal>> = {
  renderer_bundle_plan_required: "plan_required",
  renderer_bundle_pod_not_enrolled: "pod_not_enrolled",
  renderer_bundle_no_control_plane: "no_control_plane",
  renderer_bundle_insecure_control_plane: "insecure_control_plane",
  renderer_bundle_pod_not_live: "pod_not_live",
  // No words of its own: a failed Update shows the pod's sentence (`why`).
  renderer_bundle_version_gone: "failed",
  // The public part (design 543b45b7): one asked over the full bundle, or
  // under its own slug, shows the pod's sentence. "No public part" never
  // reaches the card (the pod's own refusal stands); mapped for the parity.
  renderer_bundle_public_part_refused: "failed",
  renderer_bundle_no_public_part: "failed",
  RENDERER_BUNDLE_REQUIRES_UNMET: "needs_newer_pod",
};

/** The machine reasons this card words (for the parity test). */
export const WORDED_REASONS: readonly string[] = Object.keys(REFUSAL_BY_REASON);

function refusalOfReason(code: unknown): RenderersRefusal {
  return (typeof code === "string" && REFUSAL_BY_REASON[code]) || "failed";
}

/** The refusal behind a failed install; anything untyped is `failed`. */
export function renderersRefusalOf(err: unknown): RenderersRefusal {
  const data = (err as { data?: { reasonCode?: unknown } | null } | null)?.data;
  return refusalOfReason(data?.reasonCode);
}

/** What went wrong with Update, Undo or Pause, in the words it has. */
export type RenderersActFailure =
  RenderersRefusal | "conflict" | "expired" | "failed";

/** A failed act → its words: a typed refusal first, then the update doors'. */
export function renderersActFailureOf(err: unknown): RenderersActFailure {
  const refusal = renderersRefusalOf(err);
  if (refusal !== "failed") return refusal;
  const failure = updateFailureOf(err);
  return failure === "conflict" || failure === "expired" ? failure : "failed";
}

// ─── The wire ───────────────────────────────────────────────────────────────

/** A tRPC error the pod answered 403 (not a pod admin): omit, never fail. */
export function isForbidden(err: unknown): boolean {
  const data = (err as { data?: { code?: unknown; httpStatus?: unknown } })
    ?.data;
  return data?.code === "FORBIDDEN" || data?.httpStatus === 403;
}

const isStr = (v: unknown): v is string => typeof v === "string";
const strOrNull = (v: unknown): string | null => (isStr(v) ? v : null);

/**
 * `renderers.updates` as pod admin reads it (the same narrowing as its
 * neighbour `readRenderersStatus`); null when the pod never read its control
 * plane, or the answer is not one this page knows (never a guessed "up to
 * date").
 */
export function readRenderersUpdates(
  data: unknown
): RendererBundleUpdateState | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (!isStr(d.slug)) return null;
  const refusal = d.refusal as Record<string, unknown> | null | undefined;
  const hold = d.hold as Record<string, unknown> | null | undefined;
  const holdReason = RENDERER_BUNDLE_HOLD_REASONS.find(
    (r) => r === hold?.reason
  );
  return {
    slug: d.slug,
    latestVersion: strOrNull(d.latestVersion),
    latestPublishedAt: strOrNull(d.latestPublishedAt),
    checkedAt: strOrNull(d.checkedAt),
    installedRetired: d.installedRetired === true,
    refusal:
      refusal && isStr(refusal.reasonCode) && isStr(refusal.at)
        ? {
            reasonCode: refusal.reasonCode,
            message: isStr(refusal.message) ? refusal.message : "",
            at: refusal.at,
          }
        : null,
    hold:
      hold && holdReason && isStr(hold.version) && isStr(hold.at)
        ? {
            version: hold.version,
            reason: holdReason,
            detail: isStr(hold.detail) ? hold.detail : "",
            at: hold.at,
          }
        : null,
    pausedAt: strOrNull(d.pausedAt),
    waitReason:
      RENDERER_BUNDLE_WAIT_REASONS.find((r) => r === d.waitReason) ?? null,
    applyAfter: strOrNull(d.applyAfter),
    // Release notes: the pod's one tolerant reader; `null` = none sent.
    installedChanges: readRendererBundleChanges(d.installedChanges),
    latestChanges: Array.isArray(d.latestChanges)
      ? readRendererBundleChanges(d.latestChanges)
      : null,
  };
}

// ─── The card ───────────────────────────────────────────────────────────────

export type RenderersCopyKey = keyof typeof en;

/** One line of words: a catalog key and its filled params. */
export interface RenderersLine {
  key: RenderersCopyKey;
  params?: Record<string, string>;
}

/** What this visit did, kept on the card until the next act or a reload. */
export type RenderersLast =
  | { kind: "refused"; refusal: RenderersRefusal; detail: string }
  | { kind: "proposed"; proposalId: string }
  | { kind: "installed" }
  | { kind: "undone" }
  | {
      kind: "act-failed";
      act: "update" | "undo" | "pause";
      failure: RenderersActFailure;
      detail: string;
      /** The pod's own sentence (`typedRefusalWhyOf`), when it sent one. */
      why?: string | null;
    }
  | null;

/** How the pod answered `renderers.updates` and the receipt read. */
export type RenderersUpdatesRead =
  | { read: "ok"; state: RendererBundleUpdateState | null }
  | { read: "loading" }
  | { read: "failed" }
  /** Not a pod admin: the part is omitted. */
  | { read: "forbidden" };

export type RenderersPrimary =
  | { kind: "install" }
  /** Nothing says this pod may have the full renderer: where the plans are. */
  | { kind: "see-plans" }
  | { kind: "open-request"; proposalId: string }
  | { kind: "update"; version: string }
  /** A door to Pod updates' "How to update now" card. */
  | { kind: "update-pod" }
  | { kind: "undo"; receiptId: string; version: string }
  | { kind: "resume" };

export type RenderersOverflow = "install" | "reinstall" | "pause" | "resume";

export interface RenderersCardView {
  /** Absent on a healthy row. */
  mark: { kind: "unknown" | "stale"; label: RenderersLine } | null;
  /** Short: it is cut to one line on a phone. A date, never a hash. */
  secondary: RenderersLine;
  /**
   * The machine version the line speaks of (`h-<hash>`), shown only on
   * demand (a tooltip on the line); null when the line names none.
   */
  version: string | null;
  /** Quiet lines under the row: why it waits, what was done. */
  notes: RenderersLine[];
  /** A door after the notes: Pod updates' Auto-update card. */
  door: "auto-update" | null;
  primary: RenderersPrimary | null;
  overflow: RenderersOverflow[];
  /** A refusal on screen, as an ErrorNote. `byPassAt`: the pod's own try. */
  error: {
    line: RenderersLine;
    detail: string | null;
    /**
     * The pod's own sentence for a failed act with no words here: it stands
     * in for `line`, as on the Updates review page.
     */
    why?: string | null;
    byPassAt: string | null;
    enroll: boolean;
  } | null;
  /** The updates part: drawn, a read error with retry, or omitted. */
  updates: "ok" | "failed" | "omit";
  /** A filed request, with its door. */
  proposalId: string | null;
  /**
   * The quiet door to the plans beside the primary: the licence of a pod that
   * runs the full renderer, the plans of one that lacks it while its primary
   * is something else (an update to the part every pod gets).
   */
  plansDoor: "licence" | "see-plans" | null;
  /**
   * The release notes behind a "What's new" disclosure (closed at rest): what
   * the available version brings, else the installed version's own notes.
   * null when there are none to show (the list is bounded by the definition,
   * `RENDERER_BUNDLE_MAX_CHANGES`).
   */
  whatsNew: { title: RenderersLine; changes: RendererBundleChange[] } | null;
}

/**
 * May this pod have the full renderer, as Synap answers now: `unknown` when
 * it gave no answer, never read as a no.
 */
export type RenderersCoverage =
  "loading" | "yes" | "no" | "unknown" | "not-enrolled";

export interface RenderersCardInput {
  status: RenderersStatus;
  coverage: RenderersCoverage;
  updates: RenderersUpdatesRead;
  /** The bundle's newest receipt, if any. */
  receipt: PackageUpdateReceipt | null;
  last: RenderersLast;
  now: number;
  /**
   * How a date reads: until a future instant, since a past one, and a day
   * ("11 Dec", `formatAbsoluteDate`).
   */
  when: {
    until: (iso: string) => string;
    since: (iso: string) => string;
    date: (iso: string) => string;
  };
}

const line = (
  key: RenderersCopyKey,
  params?: Record<string, string>
): RenderersLine => (params ? { key, params } : { key });

const REFUSED_KEY = (r: RenderersRefusal): RenderersCopyKey =>
  `renderers.refused.${r}` as const;

/** Why the newest version waits, in a line (null: the refusal says it). */
function waitLine(
  wait: string | null,
  applyAfter: string | null,
  input: RenderersCardInput
): RenderersLine | null {
  switch (wait) {
    case "soak":
      return applyAfter && Date.parse(applyAfter) > input.now
        ? line("renderers.update.soak", { when: input.when.until(applyAfter) })
        : line("renderers.update.soakShortly");
    case "auto_off":
      return line("renderers.update.autoOff");
    case "setting_unreadable":
      return line("renderers.update.settingUnreadable");
    case "paused":
      return line("renderers.update.paused");
    case "requires":
      return line("renderers.update.requires");
    case "kit":
      return line("renderers.update.kit");
    case "undone":
      return line("renderers.update.undone");
    case "failed":
      return line("renderers.update.failed");
    case "frozen":
      return line("renderers.update.frozen");
    case "no_owner":
      return line("renderers.update.noOwner");
    default:
      return null;
  }
}

/** The ErrorNote for this visit's failed act, if any. */
function actError(last: RenderersLast): RenderersCardView["error"] {
  if (last?.kind === "refused") {
    return {
      line: line(REFUSED_KEY(last.refusal)),
      detail: last.detail,
      byPassAt: null,
      enroll: last.refusal === "pod_not_enrolled",
    };
  }
  if (last?.kind !== "act-failed") return null;
  const f = last.failure;
  const key: RenderersCopyKey =
    f === "conflict"
      ? last.act === "undo"
        ? "renderers.undo.conflict"
        : "renderers.update.conflict"
      : f === "expired"
        ? "renderers.undo.expired"
        : f === "failed"
          ? last.act === "undo"
            ? "renderers.undo.failed"
            : last.act === "pause"
              ? "renderers.pause.failed"
              : "renderers.update.failedNow"
          : REFUSED_KEY(f);
  return {
    line: line(key),
    detail: last.detail,
    why: f === "failed" ? (last.why ?? null) : null,
    byPassAt: null,
    enroll: f === "pod_not_enrolled",
  };
}

/**
 * (what the pod answered, what this visit did) → the card. One primary per
 * state; Reinstall is a repair act in ⋯, never beside an Update (both would
 * install the newest version, and only Update keeps a receipt and Undo).
 */
export function renderersCardView(
  input: RenderersCardInput
): RenderersCardView {
  const { status, coverage, updates, receipt, last, now } = input;
  // Synap's own pack, wherever it sits among the pod's packs (decision
  // d69849d3): another pack being the default never makes this card
  // describe that pack.
  const bundle = synapPackOf(status) ?? status.bundle;
  const proposalId = last?.kind === "proposed" ? last.proposalId : null;
  const state = updates.read === "ok" ? updates.state : null;
  const ours = state?.slug === SYNAP_RENDERERS_SLUG ? state : null;
  const updatesPart: RenderersCardView["updates"] =
    updates.read === "failed"
      ? "failed"
      : updates.read === "ok"
        ? "ok"
        : "omit";

  // The pod's own refusal (the pass), when this visit has none of its own.
  // A missing plan is not a failure of the pass: it is offered, not alarmed.
  const passNeedsPlan =
    !!ours?.refusal &&
    refusalOfReason(ours.refusal.reasonCode) === "plan_required";
  const visitNeedsPlan =
    last?.kind === "refused" && last.refusal === "plan_required";
  // The answer of now beats the pass's, up to ten minutes old.
  const needsPlan =
    visitNeedsPlan ||
    coverage === "no" ||
    (coverage !== "yes" && passNeedsPlan);
  /** What to offer a pod without the full renderer. */
  const offer: Pick<RenderersCardView, "primary" | "overflow" | "notes"> =
    proposalId
      ? // A request already filed: its door, never a second Install.
        {
          primary: { kind: "open-request", proposalId },
          overflow: [],
          notes: [],
        }
      : needsPlan || coverage === "unknown" || coverage === "not-enrolled"
        ? {
            primary: { kind: "see-plans" },
            overflow: ["install"],
            notes: [
              line("renderers.plan.gives"),
              ...(needsPlan
                ? []
                : [
                    line(
                      coverage === "not-enrolled"
                        ? "renderers.plan.notEnrolled"
                        : "renderers.plan.unknown"
                    ),
                  ]),
            ],
          }
        : coverage === "loading"
          ? { primary: null, overflow: ["install"], notes: [] }
          : { primary: { kind: "install" }, overflow: [], notes: [] };
  const passError: RenderersCardView["error"] =
    ours?.refusal && !passNeedsPlan
      ? {
          line: line(REFUSED_KEY(refusalOfReason(ours.refusal.reasonCode))),
          detail: ours.refusal.message || null,
          byPassAt: ours.refusal.at,
          enroll:
            refusalOfReason(ours.refusal.reasonCode) === "pod_not_enrolled",
        }
      : null;
  const error = actError(last) ?? passError;

  if (!bundle) {
    // The pass's own first install may have been held (it needs a newer pod,
    // or it failed): said as the install's refusal.
    const hold = ours?.hold;
    const heldError: RenderersCardView["error"] =
      !error && hold && (hold.reason === "requires" || hold.reason === "failed")
        ? {
            line: line(
              REFUSED_KEY(
                hold.reason === "requires" ? "needs_newer_pod" : "failed"
              )
            ),
            detail: hold.detail || null,
            byPassAt: hold.at,
            enroll: false,
          }
        : null;
    return {
      mark: {
        kind: "unknown",
        label: line("renderers.state.none"),
      },
      secondary: line("renderers.none"),
      version: null,
      door: null,
      ...offer,
      error: error ?? heldError,
      updates: "omit",
      proposalId,
      plansDoor: null,
      whatsNew: null,
    };
  }

  if (bundle.slug !== SYNAP_RENDERERS_SLUG) {
    // Synap's pack is missing and another pack draws: since several packs
    // per pod (#1843) Synap's installs BESIDE it (the other stays the
    // default), so the card offers Install, or the request already filed.
    return {
      mark: { kind: "unknown", label: line("renderers.state.other") },
      secondary: line("renderers.other", {
        slug: bundle.slug,
        version: bundle.version,
      }),
      version: null,
      door: null,
      ...offer,
      notes: [line("renderers.other.why"), ...offer.notes],
      error,
      updates: "omit",
      proposalId,
      plansDoor: null,
      whatsNew: null,
    };
  }

  const installed = bundle.version;
  // The version reads as the day it was installed; the hash is on demand.
  const installedAt = synapPackOf(status)?.versionInstalledAt ?? null;
  const version =
    last?.kind === "installed"
      ? line("renderers.version.justInstalled")
      : installedAt
        ? line("renderers.version", { date: input.when.date(installedAt) })
        : line("renderers.version.undated");
  // The part every pod gets draws some of it; the rest is the full renderer.
  const publicPart =
    status.bundle?.slug === SYNAP_RENDERERS_SLUG &&
    status.bundle.part === "public";
  if (publicPart && coverage === "yes" && !visitNeedsPlan) {
    // Installing replaces the part: nothing else is worth a button here.
    return {
      mark: null,
      secondary: version,
      version: installed || null,
      door: null,
      ...offer,
      notes: proposalId ? [] : [line("renderers.plan.ready")],
      error,
      updates: updatesPart,
      proposalId,
      plansDoor: null,
      whatsNew: null,
    };
  }
  const paused = !!ours?.pausedAt;
  const latest = ours?.latestVersion ?? null;
  const available =
    updatesPart === "ok" && latest && packageHasUpdate(installed, latest)
      ? latest
      : null;
  const pauseItem: RenderersOverflow[] =
    updatesPart === "ok" ? [paused ? "resume" : "pause"] : [];
  const notes: RenderersLine[] = [];
  if (last?.kind === "undone") notes.push(line("renderers.undone"));
  const installedChanges = ours?.installedChanges ?? [];

  if (available) {
    const hold = ours?.hold?.version === available ? ours.hold.reason : null;
    const wait = paused ? "paused" : (hold ?? ours?.waitReason ?? null);
    const waits = waitLine(wait, ours?.applyAfter ?? null, input);
    if (waits) notes.push(waits);
    if (needsPlan || publicPart) notes.push(line("renderers.plan.gives"));
    const needsPod = wait === "requires";
    // What the update brings: the newest version's notes the installed one
    // lacks (none when the control plane sent no notes).
    const brings = ours?.latestChanges
      ? rendererBundleChangesSince(ours.latestChanges, installedChanges)
      : [];
    return {
      mark: needsPod
        ? { kind: "stale", label: line("renderers.state.needsPod") }
        : paused
          ? { kind: "unknown", label: line("renderers.state.paused") }
          : { kind: "stale", label: line("renderers.state.available") },
      // A person reads when the update was published; the hash is on demand.
      secondary: ours?.latestPublishedAt
        ? line("renderers.update.available", {
            date: input.when.date(ours.latestPublishedAt),
          })
        : line("renderers.update.available.undated"),
      version: available,
      notes,
      door: wait === "auto_off" ? "auto-update" : null,
      primary: proposalId
        ? { kind: "open-request", proposalId }
        : needsPod
          ? { kind: "update-pod" }
          : wait === "frozen"
            ? null
            : visitNeedsPlan
              ? { kind: "see-plans" }
              : { kind: "update", version: available },
      overflow: pauseItem,
      error,
      updates: updatesPart,
      proposalId,
      plansDoor: publicPart ? "see-plans" : "licence",
      whatsNew:
        brings.length > 0
          ? {
              // The update, never its hash: the hash is on demand.
              title: line("renderers.whatsNew.available"),
              changes: brings,
            }
          : null,
    };
  }

  const undoable =
    receipt &&
    receipt.slug === SYNAP_RENDERERS_SLUG &&
    !receipt.undoneAt &&
    receipt.fromVersion &&
    receipt.toVersion === installed &&
    now < Date.parse(receipt.undoUntil)
      ? receipt
      : null;
  if (undoable && updatesPart === "ok") {
    notes.push(
      line(
        undoable.source === "automatic"
          ? "renderers.updated.auto"
          : "renderers.updated.person",
        { when: input.when.since(undoable.appliedAt) }
      )
    );
  }
  if (publicPart) notes.push(...offer.notes);
  else if (needsPlan) notes.push(line("renderers.plan.gives"));
  // A pod on the public part is offered the full renderer first; Undo stays
  // on Pod updates.
  const primary: RenderersPrimary | null = proposalId
    ? { kind: "open-request", proposalId }
    : publicPart
      ? offer.primary
      : undoable && updatesPart === "ok"
        ? { kind: "undo", receiptId: undoable.id, version: installed }
        : paused
          ? { kind: "resume" }
          : needsPlan
            ? { kind: "see-plans" }
            : null;
  return {
    mark: paused
      ? { kind: "unknown", label: line("renderers.state.paused") }
      : null,
    secondary: version,
    version: installed || null,
    notes,
    door: null,
    primary,
    overflow: [
      publicPart ? "install" : "reinstall",
      ...(paused && !publicPart ? [] : pauseItem),
    ] as RenderersOverflow[],
    error,
    updates: updatesPart,
    proposalId,
    plansDoor: publicPart ? null : "licence",
    whatsNew:
      installedChanges.length > 0
        ? {
            title: line("renderers.whatsNew.installed"),
            changes: installedChanges,
          }
        : null,
  };
}

// ─── Needs attention (the place frame's strip) ─────────────────────────────

/** How `renderers.status` read, for the strip. */
export type RenderersStatusRead =
  | { read: "ok"; status: RenderersStatus }
  | { read: "loading" }
  | { read: "failed" };

/** One strip item of this tab, in this catalog's words. */
export interface RenderersAttention {
  key: string;
  tone: "down" | "stale" | "unknown";
  line: RenderersLine;
  mark: RenderersLine;
}

/** A hold that waits on a person (an undone version is their own choice). */
const ATTENTION_HOLDS: ReadonlySet<string> = new Set([
  "requires",
  "kit",
  "failed",
]);

/**
 * What on this tab needs a person: the pod's own install or update refused,
 * or a newer version held; a read that failed is its own item ("couldn't
 * check"), never "nothing to fix". Empty while a read loads, and for a
 * viewer the updates read refuses (not a pod admin).
 */
export function renderersAttention(input: {
  status: RenderersStatusRead;
  updates: RenderersUpdatesRead;
}): RenderersAttention[] {
  const items: RenderersAttention[] = [];
  const unchecked = (key: string, l: RenderersCopyKey) =>
    items.push({
      key,
      tone: "unknown",
      line: line(l),
      mark: line("attention.unchecked"),
    });
  if (input.status.read === "failed") {
    unchecked("renderers.status", "renderers.read.failed");
  }
  if (input.updates.read === "failed") {
    unchecked("renderers.updates", "renderers.updates.failed");
  }
  if (input.status.read !== "ok" || input.updates.read !== "ok") return items;
  const state = input.updates.state;
  if (state?.slug !== SYNAP_RENDERERS_SLUG) return items;
  const bundle = synapPackOf(input.status.status) ?? input.status.status.bundle;
  if (bundle && bundle.slug !== SYNAP_RENDERERS_SLUG) return items;
  if (state.refusal) {
    items.push({
      key: "renderers.refused",
      tone: "down",
      line: line("attention.refused"),
      mark: line("attention.refused.mark"),
    });
  }
  const hold = state.hold;
  if (
    hold &&
    ATTENTION_HOLDS.has(hold.reason) &&
    (!bundle || packageHasUpdate(bundle.version, hold.version))
  ) {
    items.push({
      key: "renderers.held",
      tone: "stale",
      line: line("attention.held"),
      mark: line("attention.held.mark"),
    });
  }
  return items;
}

/** A pack as a person reads it: Synap's by its name, any other by its slug. */
export function rendererPackName(
  slug: string,
  t: (key: "renderers.name") => string
): string {
  return slug === SYNAP_RENDERERS_SLUG ? t("renderers.name") : slug;
}

/** `renderers.coverage`, in this card's words. */
export function coverageOf(read: {
  covered: boolean | null;
  reasonCode: string | null;
}): RenderersCoverage {
  if (read.covered !== null) return read.covered ? "yes" : "no";
  return refusalOfReason(read.reasonCode) === "pod_not_enrolled"
    ? "not-enrolled"
    : "unknown";
}

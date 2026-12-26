/**
 * Template updates — the pure rules between the pod's plan (`packageUpdates`)
 * and what pod admin draws: which group an update sits in, the mark of each
 * field state, the choices a both-changed field offers with the one
 * recommended, what the result of a choice is, and what the decision bar
 * says. No React and no words: the pages turn these answers into the
 * folder's copy (`copy.ts`), so every rule here is tested at the seam.
 *
 * The plan itself is the pod's (one comparator, `threeWayMergeFields`): this
 * module never compares a base, a catalog and a live value to decide a
 * state. It only reads the states the pod sent.
 */

import {
  choiceKey,
  type ApplyPackageUpdateInput,
  type PackageFieldState,
  type PackageDataChange,
  type PackageUpdateChoice,
  type PackageUpdateChoiceName,
  type PackageUpdateField,
  type PackageUpdateNeeds,
  type PackageUpdatePlan,
  type PackageUpdateSummary,
} from "./contract";
import {
  packageHasUpdate,
  type SetupAccount,
} from "@synap-core/types/package-updates";

// ─── The Updates list ────────────────────────────────────────────────────────

/**
 * The list's groups: what each update needs from the person, as the pod says
 * (`needs`, `derivePackageUpdateNeeds`, ordered most to least urgent), never
 * re-derived here. One split is the page's own: an update that needs nothing
 * and carries no edit of yours is `current`, counted in one reassuring line
 * rather than listed.
 */
export type UpdateGroup = PackageUpdateNeeds | "approval" | "elsewhere";

/**
 * Most to least urgent. `approval` (the update waits on proposals a person
 * must approve first) sits after the pod's `consent` and `choice`: those are
 * answered on the Review page, this one on the proposals' own pages.
 */
export const UPDATE_GROUPS: readonly UpdateGroup[] = [
  "consent",
  "choice",
  "approval",
  "review",
  // A space no pod admin may write in: its owner accepts, or nobody can.
  "elsewhere",
  "nothing",
];

// ─── What a space's template is held on ─────────────────────────────────────

/**
 * The pod's template-health row, the fields this page reads (`workspaces.
 * templateHealth`, the same rows MCP `template_health` and the CLI serve).
 * `packageSlug` joins a row to its update.
 */
export interface TemplateHealthHold {
  packageSlug: string | null;
  state: string | null;
  /** Live pending proposals the last apply waits on. */
  awaitingApproval: readonly string[];
  /** The data changes the update is held for; `null` = none. */
  pendingDataChanges: unknown | null;
  /** An agent's pending "update this space" proposal; `null` = none. */
  updateProposal: { id: string } | null;
}

/**
 * What stops an update from applying with one click, as the pod says.
 * `consent`: it is held on changes to records a person must agree to.
 * `proposalIds`: pending proposals a person must approve first (the last
 * apply's, and an agent's update request), in that order, each once.
 */
export interface UpdateHold {
  consent: boolean;
  proposalIds: string[];
}

/**
 * The holds by package slug, read from the pod's health rows, never guessed:
 * `pendingDataChanges` is consent; `awaitingApproval` (only while `state` is
 * `awaiting-approval`: the pod reads it `layer-2-not-run` once all are
 * decided) and `updateProposal` are proposals to approve. A package with no
 * hold is absent.
 */
export function updateHolds(
  rows: readonly TemplateHealthHold[]
): Map<string, UpdateHold> {
  const out = new Map<string, UpdateHold>();
  for (const row of rows) {
    if (!row.packageSlug) continue;
    const ids = [
      ...(row.state === "awaiting-approval" ? row.awaitingApproval : []),
      ...(row.updateProposal ? [row.updateProposal.id] : []),
    ];
    const hold: UpdateHold = {
      consent: row.pendingDataChanges != null,
      proposalIds: [...new Set(ids)],
    };
    if (!hold.consent && hold.proposalIds.length === 0) continue;
    // Two spaces on one template: the holds add up.
    const prev = out.get(row.packageSlug);
    out.set(
      row.packageSlug,
      prev
        ? {
            consent: prev.consent || hold.consent,
            proposalIds: [
              ...new Set([...prev.proposalIds, ...hold.proposalIds]),
            ],
          }
        : hold
    );
  }
  return out;
}

export type UpdateHolds = ReadonlyMap<string, UpdateHold>;

/**
 * The group an update sits in. The pod's `needs` leads; a hold only moves an
 * update that would read "Ready" or a choice: consent outranks the rest (the
 * pod's own order), then approval.
 */
export function updateGroupOf(
  s: Pick<PackageUpdateSummary, "needs" | "counts"> &
    Partial<Pick<PackageUpdateSummary, "slug" | "comparedBy" | "waitsFor">>,
  holds?: UpdateHolds
): UpdateGroup | "current" {
  if (s.waitsFor) return "elsewhere";
  const hold = s.slug ? holds?.get(s.slug) : undefined;
  if (hold?.consent) return "consent";
  if (hold && hold.proposalIds.length > 0 && s.needs !== "consent") {
    if (s.needs === "review" || s.needs === "nothing") return "approval";
  }
  if (s.needs === "nothing" && s.counts.yours === 0) return "current";
  return s.needs;
}

export interface UpdateGroupItems {
  group: UpdateGroup;
  items: PackageUpdateSummary[];
}

/**
 * The list's sections: empty groups omitted (OMIT, ui-composition §2), each
 * sorted by name so a reload keeps rows in place; `current` counted apart.
 */
export function groupUpdates(
  list: readonly PackageUpdateSummary[],
  holds?: UpdateHolds
): {
  groups: UpdateGroupItems[];
  current: PackageUpdateSummary[];
} {
  const by = new Map<UpdateGroup | "current", PackageUpdateSummary[]>();
  for (const s of list) {
    const g = updateGroupOf(s, holds);
    by.set(g, [...(by.get(g) ?? []), s]);
  }
  const byName = (a: PackageUpdateSummary, b: PackageUpdateSummary) =>
    a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug);
  return {
    groups: UPDATE_GROUPS.flatMap((group) => {
      const items = by.get(group);
      return items ? [{ group, items: [...items].sort(byName) }] : [];
    }),
    current: [...(by.get("current") ?? [])].sort(byName),
  };
}

/** Groups whose updates wait on something: the tab's and Home's count. */
const WAITING: ReadonlySet<UpdateGroup> = new Set([
  "consent",
  "choice",
  "approval",
  "review",
]);

/**
 * The updates still waiting, in the list's order: the tab count, and the
 * Review page's queue ("2 of 4", previous, next).
 */
export function waitingUpdates(
  list: readonly PackageUpdateSummary[],
  holds?: UpdateHolds
): PackageUpdateSummary[] {
  return groupUpdates(list, holds)
    .groups.filter((g) => WAITING.has(g.group))
    .flatMap((g) => g.items);
}

/**
 * The updates with nothing to choose (the batch primary, one yes for all of
 * them): field updates only. A space or capability update (`comparedBy: "package"`) is
 * opened and applied on its own page, never in a batch.
 */
export function updatesNeedingNothing(
  list: readonly PackageUpdateSummary[],
  holds?: UpdateHolds
): PackageUpdateSummary[] {
  return (
    groupUpdates(list, holds)
      .groups.find((g) => g.group === "review")
      ?.items.filter((s) => s.comparedBy === "field") ?? []
  );
}

/**
 * An update applied as a whole (a space's template, a capability): no field
 * cards, no "Stop updates", no Undo; the pod's door adds what the new version
 * brings and keeps the pod's edits.
 */
export function isWholePackage(
  p: Pick<PackageUpdatePlan, "comparedBy">
): boolean {
  return p.comparedBy === "package";
}

export interface QueuePosition {
  /** 1-based. */
  index: number;
  total: number;
  previous: string | null;
  next: string | null;
}

/** Where `slug` sits among the waiting updates, or null when it is not one. */
export function queuePosition(
  list: readonly PackageUpdateSummary[],
  slug: string,
  holds?: UpdateHolds
): QueuePosition | null {
  const queue = waitingUpdates(list, holds);
  const i = queue.findIndex((s) => s.slug === slug);
  if (i === -1) return null;
  return {
    index: i + 1,
    total: queue.length,
    previous: queue[i - 1]?.slug ?? null,
    next: queue[i + 1]?.slug ?? null,
  };
}

/** The next waiting update after `slug` once it is decided, or null. */
export function nextAfter(
  list: readonly PackageUpdateSummary[],
  slug: string,
  holds?: UpdateHolds
): string | null {
  return waitingUpdates(list, holds).find((s) => s.slug !== slug)?.slug ?? null;
}

// ─── Marks ───────────────────────────────────────────────────────────────────

/**
 * A mark's tone. `choose` is the needs-you accent (ochre), `catalog` the
 * catalog's change, `consent` a change to records (warning); `yours` and
 * `same` are quiet.
 */
export type MarkTone = "choose" | "catalog" | "yours" | "same" | "consent";
export type MarkGlyph =
  "merge" | "arrive" | "pen" | "equal" | "records" | "alert" | "approval";

export interface Mark {
  tone: MarkTone;
  glyph: MarkGlyph;
}

const FIELD_MARKS: Readonly<Record<PackageFieldState, Mark>> = {
  both: { tone: "choose", glyph: "merge" },
  updates: { tone: "catalog", glyph: "arrive" },
  yours: { tone: "yours", glyph: "pen" },
  same: { tone: "same", glyph: "equal" },
};

/** The mark of a field state: the same on the list, the page and Home. */
export function fieldMark(state: PackageFieldState): Mark {
  return FIELD_MARKS[state];
}

const GROUP_MARKS: Readonly<Record<UpdateGroup | "current", Mark>> = {
  choice: FIELD_MARKS.both,
  consent: { tone: "consent", glyph: "records" },
  approval: { tone: "choose", glyph: "approval" },
  review: FIELD_MARKS.updates,
  elsewhere: { tone: "same", glyph: "alert" },
  nothing: FIELD_MARKS.yours,
  current: FIELD_MARKS.same,
};

/** A package whose catalog the pod could not read ("Can't check"). */
export const UNREADABLE_MARK: Mark = { tone: "consent", glyph: "alert" };

/** The mark of a whole update, from the group it sits in. */
export function groupMark(group: UpdateGroup | "current"): Mark {
  return GROUP_MARKS[group];
}

/** The summary reads what needs the person first, what is the same last. */
const SUMMARY_ORDER: readonly PackageFieldState[] = [
  "both",
  "updates",
  "yours",
  "same",
];

/** Every state with a count above zero, in the summary's order. */
export function stateCounts(
  counts: Record<PackageFieldState, number>
): { state: PackageFieldState; count: number }[] {
  return SUMMARY_ORDER.flatMap((state) =>
    counts[state] > 0 ? [{ state, count: counts[state] }] : []
  );
}

// ─── Values ──────────────────────────────────────────────────────────────────

/** A short value fits one line; longer text reads as a diff. */
const SHORT_MAX_CHARS = 160;

/**
 * How a field's three values are drawn: `short` side by side in three lanes,
 * `text` as a text diff with tabs, `structured` (lists, objects) as a code
 * diff of their JSON, since struck-through structure is unreadable.
 */
export type FieldShape = "short" | "text" | "structured";

function valuesOf(field: PackageUpdateField): unknown[] {
  return [field.base, field.desired, field.live, field.merged].filter(
    (v) => v !== undefined
  );
}

export function fieldShape(field: PackageUpdateField): FieldShape {
  const values = valuesOf(field);
  if (values.some((v) => v !== null && typeof v === "object")) {
    return "structured";
  }
  const long = values.some(
    (v) =>
      typeof v === "string" && (v.length > SHORT_MAX_CHARS || v.includes("\n"))
  );
  return long ? "text" : "short";
}

/** A value as text: strings as they are, structure as indented JSON. */
export function valueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value, null, 2);
}

/** Two values are the same when their text is (the pod compares deeply). */
export function sameValue(a: unknown, b: unknown): boolean {
  return valueText(a) === valueText(b);
}

// ─── Choices ─────────────────────────────────────────────────────────────────

/** The four answers a both-changed field offers. `edit` sends `{value}`. */
export type ChoiceId = PackageUpdateChoiceName | "edit";

const CHOICE_ORDER: readonly ChoiceId[] = [
  "catalog",
  "combine",
  "mine",
  "edit",
];

/**
 * Why "Combine both" cannot be picked: the field is not text (no line merge),
 * the two edits touch the same lines, or combining gives one side's value.
 */
export type CombineBlock =
  "notText" | "conflict" | "sameAsCatalog" | "sameAsMine";

export interface ChoiceOption {
  id: ChoiceId;
  recommended: boolean;
  /** Set when the option cannot be picked, with the reason to say. */
  blocked: CombineBlock | null;
}

/** Why "Combine both" is not on offer, or null when it is. */
export function combineBlock(field: PackageUpdateField): CombineBlock | null {
  if (field.merged === undefined) return "notText";
  if (field.merged === null) return "conflict";
  if (sameValue(field.merged, field.desired)) return "sameAsCatalog";
  if (sameValue(field.merged, field.live)) return "sameAsMine";
  return null;
}

/**
 * True when the person's edit is already inside the catalog's value: the
 * merge of the two IS the catalog's (the facecam-edit case). Words only;
 * which choice to recommend is the pod's (`plan.recommended`).
 */
export function catalogHasYourEdit(field: PackageUpdateField): boolean {
  return combineBlock(field) === "sameAsCatalog";
}

/**
 * The recommended choice of a both-changed field: the pod's, or none (the
 * person decides, and the page says so). Never derived here: the pod has
 * the one rule (`catalog` when your edit is in the catalog's text, `combine`
 * when the two merge without overlapping).
 */
export function recommendedChoice(
  field: PackageUpdateField,
  fromPod: PackageUpdateChoiceName | undefined
): ChoiceId | null {
  if (field.state !== "both" || !fromPod) return null;
  // A recommendation the field cannot take is not shown as one.
  if (fromPod === "combine" && combineBlock(field) !== null) return null;
  return fromPod;
}

/**
 * The options of a both-changed field, the recommended one first, the others
 * in a fixed order so a person who reads two fields finds them in one place.
 */
export function choiceOptions(
  field: PackageUpdateField,
  recommended: ChoiceId | null
): ChoiceOption[] {
  const order = recommended
    ? [recommended, ...CHOICE_ORDER.filter((c) => c !== recommended)]
    : CHOICE_ORDER;
  return order.map((id) => ({
    id,
    recommended: id === recommended,
    blocked: id === "combine" ? combineBlock(field) : null,
  }));
}

/** Can the person answer it: all but what is the same, or only their edit. */
const isAsked = (f: PackageUpdateField): boolean =>
  f.state === "both" || f.state === "updates" || !!f.saidNo;

/** Every field of the plan a person may answer, keyed `<rowId>:<field>`. */
export function choiceFields(
  plan: Pick<PackageUpdatePlan, "rows">
): { key: string; rowId: string; field: PackageUpdateField }[] {
  return plan.rows.flatMap((row) =>
    row.fields.filter(isAsked).map((field) => ({
      key: choiceKey(row.rowId, field.key),
      rowId: row.rowId,
      field,
    }))
  );
}

/** The choices the page opens with: each field's recommended one, if any. */
export function initialChoices(
  plan: Pick<PackageUpdatePlan, "rows" | "recommended">
): Record<string, ChoiceId> {
  const out: Record<string, ChoiceId> = {};
  for (const { key, field } of choiceFields(plan)) {
    const rec = recommendedChoice(field, plan.recommended?.[key]);
    if (rec) out[key] = rec;
  }
  return out;
}

/**
 * The starting text of "Edit the result": both changes combined when they
 * combine, else the catalog's (the person writes from the newer text).
 */
export function editStart(field: PackageUpdateField): string {
  return typeof field.merged === "string"
    ? field.merged
    : valueText(field.desired);
}

/** The box of a field the catalog alone changed: does it take the catalog's? */
export const takesCatalog = (
  field: PackageUpdateField,
  choice: ChoiceId | undefined
): boolean =>
  field.state === "updates" ? choice !== "mine" : choice === "catalog";

/** What a field holds after the update, for the choice made (or none). */
export function resultOf(
  field: PackageUpdateField,
  choice: ChoiceId | undefined,
  edited?: string
): unknown {
  switch (field.state) {
    case "updates":
    case "yours":
      return takesCatalog(field, choice) ? field.desired : field.live;
    case "same":
      return field.live;
    case "both":
      if (choice === "catalog") return field.desired;
      if (choice === "combine") return field.merged ?? field.live;
      if (choice === "edit") return edited ?? editStart(field);
      return field.live;
  }
}

// ─── The decision ────────────────────────────────────────────────────────────

/**
 * Why the primary cannot be pressed yet, the first that holds. `records`: a
 * whole-package update runs only with every change to records agreed (the
 * pod refuses it otherwise; a field update runs without the unticked ones).
 */
export type DecisionBlock = "choices" | "version" | "records";

/**
 * The changes to records a person can agree to: a destructive one is never
 * run by an update (an operator step, `needsPodAdmin`), so it has no box.
 */
export function consentableDataChanges(
  plan: Pick<PackageUpdatePlan, "dataChanges">
): PackageDataChange[] {
  return (plan.dataChanges?.items ?? []).filter((c) => !c.destructive);
}

export interface Decision {
  /** Fields whose value on the pod changes. */
  changing: number;
  /** Fields that stay as the person wrote them (theirs, or "Keep mine"). */
  keeping: number;
  /** Labels of both-changed fields with no choice yet. */
  missing: string[];
  /** The primary's verb: `update` writes; `keep` only records the choice. */
  primary: "update" | "keep";
  blocked: DecisionBlock | null;
  /** Changes to records the person left unticked: the update runs without. */
  recordsSkipped: number;
}

export function decisionOf(
  plan: Pick<
    PackageUpdatePlan,
    "rows" | "dataChanges" | "latestVersion" | "comparedBy"
  >,
  chosen: Readonly<Record<string, ChoiceId>>,
  edits: Readonly<Record<string, string>>,
  accepted: ReadonlySet<string>
): Decision {
  let changing = 0;
  let keeping = 0;
  const missing: string[] = [];
  for (const row of plan.rows) {
    for (const field of row.fields) {
      const key = choiceKey(row.rowId, field.key);
      const choice = chosen[key];
      if (field.state === "both" && !choice) missing.push(field.label);
      if (
        choice === "mine" ||
        (field.state === "yours" && choice !== "catalog")
      ) {
        keeping += 1;
      }
      if (field.state === "same") continue;
      if (field.state === "both" && !choice) continue;
      if (!sameValue(resultOf(field, choice, edits[key]), field.live)) {
        changing += 1;
      }
    }
  }
  const consentable = consentableDataChanges(plan);
  const ticked = consentable.filter((c) => accepted.has(c.id)).length;
  if (isWholePackage(plan)) {
    return {
      changing: 0,
      keeping: 0,
      missing: [],
      // There is always something to apply: the catalog's new version.
      primary: "update",
      blocked: !plan.latestVersion
        ? "version"
        : ticked < consentable.length
          ? "records"
          : null,
      recordsSkipped: 0,
    };
  }
  const blocked: DecisionBlock | null =
    missing.length > 0 ? "choices" : !plan.latestVersion ? "version" : null;
  return {
    changing,
    keeping,
    missing,
    primary: changing > 0 || ticked > 0 ? "update" : "keep",
    blocked,
    recordsSkipped: consentable.length - ticked,
  };
}

/**
 * A version as a person may read it, or null: a content fingerprint
 * (`h-1a2b3c`) names nothing to them, so it is never shown.
 */
export function readableVersion(version: string | null): string | null {
  return version && !/^h-[0-9a-f]+$/i.test(version) ? version : null;
}

/**
 * Does this update have anything to say before its review: the catalog's
 * notes, fields that changed, a capability's actions? A space's template has
 * none of them, so its first step was an empty box.
 */
export function hasNews(
  plan: Pick<PackageUpdatePlan, "notes" | "counts" | "actions">
): boolean {
  return (
    (plan.notes?.length ?? 0) > 0 ||
    plan.actions !== undefined ||
    stateCounts(plan.counts).length > 0
  );
}

/** Nothing new: it has all of this version but what waits for a key or an account. */
export const onlyWaitsForSetup = (
  plan: Pick<
    PackageUpdatePlan,
    "waitsForSetup" | "unfinished" | "installedVersion" | "latestVersion"
  >
): boolean =>
  !!plan.waitsForSetup &&
  !plan.unfinished &&
  !packageHasUpdate(plan.installedVersion, plan.latestVersion);

/**
 * What it still waits for. `missing`: the pod looked, and it is not there; the
 * first is the next move, on its add-on's own page. `unchecked`: the pod could
 * not look, so it is not called missing. `others`: named, with no page known.
 */
export function setupLeft(
  plan: Pick<PackageUpdatePlan, "setup" | "waitsForSetup">
): { missing: SetupAccount[]; unchecked: SetupAccount[]; others: string[] } {
  const setup = plan.setup ?? [];
  return {
    missing: setup.filter((a) => a.ready === false),
    unchecked: setup.filter((a) => a.ready === undefined),
    others: (plan.waitsForSetup ?? []).filter(
      (need) => !setup.some((a) => a.need === need)
    ),
  };
}

/** It waited, and the pod sees all of it there now: only the update is left. */
export const setupIsThere = (plan: PackageUpdatePlan): boolean =>
  onlyWaitsForSetup(plan) &&
  Object.values(setupLeft(plan)).every((left) => left.length === 0);

/** A space's box is drawn for a change, a box, or boxes that were not read. */
export const spacesToShow = (plan: Pick<PackageUpdatePlan, "spaces">) =>
  (plan.spaces ?? []).filter(
    (s) => s.changes.length > 0 || s.choices?.length !== 0
  );

/**
 * It only waits, and updating it now touches nothing else: no record, no
 * listed change, and no box. What could not be read is not "nothing".
 */
export const nothingButSetup = (plan: PackageUpdatePlan): boolean =>
  onlyWaitsForSetup(plan) &&
  !plan.dataChanges &&
  !plan.forAdmin?.length &&
  !plan.waitingForOthers &&
  !!plan.spaces &&
  spacesToShow(plan).length === 0;

/** The rows whose content the update writes over a person's edit. */
const REPLACED_ROWS = [
  "updatePreview.automationsReplaced",
  "updatePreview.choicesChanged",
  "updatePreview.layerTwoReplaced",
];

/**
 * What the page may promise about a person's edits. The pod lists what the
 * update writes over: automations, and the labels of a field's choices. A
 * space it could not read has no list to point to.
 */
export function editsOf(
  plan: Pick<PackageUpdatePlan, "spaces">
): "kept" | "replaced" | "unread" {
  const paths = (plan.spaces ?? []).flatMap((s) =>
    s.changes.map((c) => c.path)
  );
  if (paths.includes("updatePreview.unread")) return "unread";
  return paths.some((p) => REPLACED_ROWS.includes(p)) ? "replaced" : "kept";
}

type WithBoxes = Pick<PackageUpdatePlan, "spaces" | "choices">;

/** Every box of the page, over all its spaces. */
const boxesOf = (plan: WithBoxes) =>
  [plan, ...(plan.spaces ?? [])].flatMap((s) => s.choices ?? []);

/**
 * The ticks after the page was read again: theirs stay, and a box that is new
 * on it opens as it would have on a fresh page. One somebody refused meanwhile
 * is folded now, and nobody sends a tick they do not see: it goes.
 */
export function ticksAfterReload(
  ticked: ReadonlySet<string>,
  before: WithBoxes,
  now: WithBoxes
): ReadonlySet<string> {
  const known = new Set(boxesOf(before).map((c) => c.id));
  const fresh = [...initialAccepted(now)].filter((id) => !known.has(id));
  const folded = new Set(
    boxesOf(before).flatMap((c) => (c.saidNo ? [c.id] : []))
  );
  const refused = new Set(
    boxesOf(now).flatMap((c) => (c.saidNo && !folded.has(c.id) ? [c.id] : []))
  );
  return new Set([...ticked].filter((id) => !refused.has(id)).concat(fresh));
}

/** Does it still ask something: a new box, or one their yes did not settle? */
export const stillAsks = (plan: WithBoxes): boolean =>
  boxesOf(plan).some((c) => !c.saidNo);

/**
 * Where an update stands after a yes, by the read that follows every answer.
 * A pod has no plan for a finished one ("not found"); a plan read again means
 * it is still open. `unread`: that read failed, which says neither.
 */
export type AfterYes = "done" | "open" | "unread";

export function afterYesOf(
  answeredAt: number,
  read: { error: unknown; dataUpdatedAt: number }
): AfterYes {
  if (read.error)
    return updateFailureOf(read.error) === "gone" ? "done" : "unread";
  return read.dataUpdatedAt > answeredAt ? "open" : "unread";
}

/** The boxes ticked when the page opens: only what nobody changed. */
export function initialAccepted(plan: WithBoxes): ReadonlySet<string> {
  return new Set(
    boxesOf(plan)
      .filter((c) => c.suggested && !c.saidNo)
      .map((c) => c.id)
  );
}

/**
 * The apply door's input for what the page shows chosen. Every both-changed
 * field carries its choice; the others take the pod's default (`updates` →
 * the catalog's, `yours` stays).
 */
export function applyInput(
  plan: Pick<
    PackageUpdatePlan,
    "slug" | "latestVersion" | "rows" | "dataChanges" | "spaces" | "choices"
  >,
  chosen: Readonly<Record<string, ChoiceId>>,
  edits: Readonly<Record<string, string>>,
  accepted: ReadonlySet<string> = new Set(),
  /** The folded boxes ("Said no before") whose fold was opened. */
  unfolded: ReadonlySet<string> = new Set()
): ApplyPackageUpdateInput {
  const choices: Record<string, PackageUpdateChoice> = {};
  for (const { key, field } of choiceFields(plan)) {
    const choice = chosen[key];
    if (!choice) continue;
    choices[key] =
      choice === "edit" ? { value: edits[key] ?? editStart(field) } : choice;
  }
  const consentable = consentableDataChanges(plan);
  const boxes = boxesOf(plan);
  const read = !!plan.choices || !!plan.spaces?.some((s) => s.choices);
  return {
    slug: plan.slug,
    expectedVersion: plan.latestVersion ?? "",
    choices,
    // Only the ids of what the person ticked, and never a destructive one.
    ...(consentable.length > 0
      ? {
          acceptDataChanges: consentable
            .filter((c) => accepted.has(c.id))
            .map((c) => c.id),
        }
      : {}),
    // A list says the person chose. A space whose boxes could not be read is
    // in none: it was not shown (the page says so), and stays a question.
    ...(read
      ? {
          acceptItems: boxes.map((c) => c.id).filter((id) => accepted.has(id)),
          shownItems: boxes
            .filter(
              (c) => !c.saidNo || unfolded.has(c.id) || accepted.has(c.id)
            )
            .map((c) => c.id),
        }
      : {}),
  };
}

/** The same answer, as the owner of one space gives it: their boxes alone. */
export const ownerInput = (
  workspaceId: string,
  input: ApplyPackageUpdateInput
) => ({
  workspaceId,
  slug: input.slug,
  expectedVersion: input.expectedVersion,
  ...(input.acceptItems ? { acceptItems: input.acceptItems } : {}),
  ...(input.shownItems ? { shownItems: input.shownItems } : {}),
});

// ─── Failures ────────────────────────────────────────────────────────────────

/**
 * What a failed read, apply or undo means for the page. `conflict`: the
 * catalog moved since the page loaded (apply, 409: reload), or a field the
 * update changed was edited again since (undo). `gone`: no such update or
 * receipt here. `expired`: an undo after its 30 days. Anything else is a
 * failure with Try again, never "no updates".
 */
export type UpdateFailure = "conflict" | "gone" | "expired" | "failed";

export function updateFailureOf(error: unknown): UpdateFailure {
  if (!error || typeof error !== "object") return "failed";
  const data = (error as { data?: { code?: unknown; httpStatus?: unknown } })
    .data;
  const code = data?.code;
  const status = data?.httpStatus;
  if (code === "CONFLICT" || status === 409) return "conflict";
  if (code === "NOT_FOUND" || status === 404) return "gone";
  // Undo after its 30 days.
  if (code === "PRECONDITION_FAILED" || status === 412) return "expired";
  return "failed";
}

/**
 * What a refused apply shows. `stale`: the page is behind the pod, so it is
 * read again (with the pod's own sentence when it sent one, else the catalog
 * moved). `failed`: the pod's sentence when it is one for a person.
 */
export function applyRefusalOf(error: unknown): {
  kind: "stale" | "failed";
  why: string | null;
} {
  const why = typedRefusalWhyOf(error);
  const reason = (error as { data?: { reasonCode?: unknown } } | null)?.data
    ?.reasonCode;
  if (why)
    return { kind: reason === "PAGE_OUT_OF_DATE" ? "stale" : "failed", why };
  return {
    kind: updateFailureOf(error) === "conflict" ? "stale" : "failed",
    why: null,
  };
}

/**
 * The pod's own sentence for a TYPED refusal (it carries a `reasonCode`):
 * the one place that reads it, so every update surface (the review page, the
 * Renderers card) shows the same reason the same way. `null` for an untyped
 * failure: its message is a log line, not words for a person.
 */
export function typedRefusalWhyOf(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const data = (error as { data?: { reasonCode?: unknown } }).data;
  const message = (error as { message?: unknown }).message;
  return typeof data?.reasonCode === "string" &&
    data.reasonCode.length > 0 &&
    typeof message === "string" &&
    message.length > 0
    ? message
    : null;
}

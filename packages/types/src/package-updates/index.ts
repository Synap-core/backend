/**
 * Package updates — the ONE contract for "what would updating an installed
 * package do, field by field, and what did it do".
 *
 * Every field of an installed package has three values: the catalog's when it
 * was installed (`base`), the catalog's now (`desired`) and the pod's own
 * (`live`). The pod compares them with ONE comparator (`threeWayMergeFields`,
 * `@synap/api` `services/capabilities/market-source.ts`) and names the result
 * with one of four states. Every surface (pod admin, the CLI, Relay, MCP) reads
 * the state from the pod's plan and draws it with `PACKAGE_FIELD_STATE_LABELS`
 * (`@synap-core/types/vocabulary`): no surface compares values itself.
 *
 * Shared by the pod's doors (Hub REST `/package-updates`, tRPC
 * `packageUpdates.*`) and their readers. Pure: zod and data, no I/O.
 */

import { z } from "zod";
import type { ProposalReviewChange } from "../proposals/index.js";
import type { RendererBundleChange } from "../renderables/renderer-bundle.js";

/**
 * What the comparison says about one field:
 *   updates — the catalog changed it and the pod did not: it takes the
 *             catalog's value once a person says yes;
 *   yours   — the pod changed it and the catalog did not: nothing to decide;
 *   both    — both changed it, to different values: a person chooses;
 *   same    — nothing differs, or the pod's edit equals the catalog's value.
 */
export const PACKAGE_FIELD_STATES = [
  "updates",
  "yours",
  "both",
  "same",
] as const;
export type PackageFieldState = (typeof PACKAGE_FIELD_STATES)[number];

/**
 * What an update needs from a person, the group it is listed under:
 *   consent — it would change existing records (a space update's data change);
 *   choice  — at least one field changed on both sides;
 *   review  — only catalog changes: a person's yes is all it waits for;
 *   nothing — the catalog moved, but every field is the same or the pod's own.
 * Ordered most to least urgent; `derivePackageUpdateNeeds` is the one rule.
 */
export const PACKAGE_UPDATE_NEEDS = [
  "consent",
  "choice",
  "review",
  "nothing",
] as const;
export type PackageUpdateNeeds = (typeof PACKAGE_UPDATE_NEEDS)[number];

/** How many fields of a package are in each state. */
export type PackageFieldCounts = Record<PackageFieldState, number>;

/** The kinds of installed row a plan compares field by field. */
export const PACKAGE_UPDATE_ROW_KINDS = [
  "view",
  "skill",
  "automation",
  "agent",
] as const;
export type PackageUpdateRowKind = (typeof PACKAGE_UPDATE_ROW_KINDS)[number];

// ─── THE rule: does an installed package have an update? ────────────────────

/**
 * Does the catalog hold a newer version of a package than the one the pod
 * last converged to? THE one rule, for every installed kind (workspace,
 * overlay pack, capability, view, skill, automation, agent template) and every
 * surface (pod
 * admin's Updates, the CLI's `market update`, template health, MCP).
 *
 * A version is the Control Plane's CONTENT HASH of the published definition
 * (`h-<12 hex>`: `definitionVersion`, or `h-` + `capabilityContentHash` for a
 * capability, minted once at publish), stamped on the pod only when its
 * reconcile converged. So two content-hash versions that differ are an
 * update. A rare hand-authored semver is an update only when the catalog's is
 * strictly newer (a downgrade is never offered). Null-safe: no stamp, or no
 * catalog version, is "not known to have an update" (`false`) — a caller that
 * must tell "not compared" apart reads `PackageStanding.hasUpdate`, which is
 * `null` then.
 */
export function packageHasUpdate(
  installed: string | null | undefined,
  latest: string | null | undefined
): boolean {
  if (!installed || !latest || installed === latest) return false;
  if (installed.startsWith("h-") || latest.startsWith("h-")) return true;
  const parts = (v: string): number[] =>
    v
      .replace(/^v/, "")
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parts(latest);
  const b = parts(installed);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/**
 * A capability's stamp is the FULL content hash (`metadata.contentHash`); the
 * catalog's version of it is `h-` + its first 12 characters. Put a stamp in
 * version form before `packageHasUpdate` compares it. A value already in
 * version form passes through.
 */
export function contentHashVersion(
  hash: string | null | undefined
): string | null {
  if (!hash) return null;
  return hash.startsWith("h-") ? hash : `h-${hash.slice(0, 12)}`;
}

/** Every kind of installed package the standing covers. */
export const INSTALLED_PACKAGE_KINDS = [
  "workspace",
  "capability",
  "view",
  "skill",
  "automation",
  "agent",
  "renderer-bundle",
] as const;
export type InstalledPackageKind = (typeof INSTALLED_PACKAGE_KINDS)[number];

/**
 * How an update of a package is decided and applied:
 *   field   — row by row, field by field (`threeWayMergeFields`): view, skill,
 *             automation, agent template. The plan lists every field with its
 *             state.
 *   package — as a whole, through the kind's own template door (a space's
 *             template apply, a capability's reconcile, a renderer bundle's
 *             install), which adds what the new version brings and keeps the
 *             pod's edits. The plan has no field rows.
 */
export const PACKAGE_UPDATE_COMPARED_BY = ["field", "package"] as const;
export type PackageUpdateComparedBy =
  (typeof PACKAGE_UPDATE_COMPARED_BY)[number];

/** Which kinds are updated as a whole. */
export function packageUpdateComparedBy(kind: string): PackageUpdateComparedBy {
  return kind === "workspace" ||
    kind === "capability" ||
    kind === "renderer-bundle"
    ? "package"
    : "field";
}

/**
 * One installed package and its verdict under `packageHasUpdate`: one entry
 * per package (slug + kind), whatever number of rows it installed.
 */
export interface PackageStanding {
  slug: string;
  kind: InstalledPackageKind;
  name: string;
  /** The version the pod last converged to; null = never stamped. */
  installedVersion: string | null;
  /** The catalog's version now; null = not in the pod's copy of the catalog. */
  latestVersion: string | null;
  /**
   * true / false = compared by `packageHasUpdate`. null = NOT compared (no
   * stamp, no catalog version, the catalog unreadable): `reason` says why.
   * Never a defaulted false.
   */
  hasUpdate: boolean | null;
  /** An extension switched off wherever it is installed: never an update. */
  off?: true;
  reason?: string;
  /**
   * A space has all of this version but what waits on its person (a key, an
   * account), one line each. Not an update; accepting it finishes the space
   * once that is set up.
   */
  waitsForSetup?: string[];
}

/** Who may accept a space's update when no pod admin may. */
export type PackageUpdateWaitsFor = "owner" | "nobody";

/** One row of `GET /package-updates` / `packageUpdates.list`. */
export interface PackageUpdateSummary {
  slug: string;
  /** The catalog kind of the package (`workspace`, `capability`, `skill`, …). */
  kind: string;
  /** Field by field, or as a whole package (`packageUpdateComparedBy`). */
  comparedBy: PackageUpdateComparedBy;
  name: string;
  /** The version the pod's rows last converged to; null when never recorded. */
  installedVersion: string | null;
  latestVersion: string | null;
  counts: PackageFieldCounts;
  /** Records the update would change (space updates only; 0 otherwise). */
  dataChanges: number;
  needs: PackageUpdateNeeds;
  /**
   * A space's update no pod admin may accept, none being in the space: its
   * owner may (`owner`), or nobody on the pod may (`nobody`). Absent = a pod
   * admin may.
   */
  waitsFor?: PackageUpdateWaitsFor;
  /** The pod path that opens the review page (`/open/update/<slug>`). */
  reviewUrl: string;
}

/**
 * `GET /package-updates` / `packageUpdates.list`: every installed package
 * whose catalog version moved, and every one whose catalog could not be read
 * (named with the reason, never folded into "nothing waiting").
 */
/** An old space several templates could have made: a person says which. */
export interface SpaceToName {
  workspaceId: string;
  name: string;
  templates: Array<{ slug: string; name: string }>;
}

/** An account a space waits for, and the add-on whose page takes it. */
export interface SetupAccount {
  /** The add-on's catalog key. */
  key: string;
  /** Its name ("Apify"). */
  name: string;
  /** What it asks for, as the person says it ("Apify API token"). */
  need: string;
  /** It is there now. Absent = the pod could not check. */
  ready?: boolean;
}

/** A space that has all of a template but what waits on its person's setup. */
export interface SpaceToSetUp {
  workspaceId: string;
  name: string;
  /** The template, or the extension: its page finishes the space. */
  slug: string;
  /** What it waits for, as the person says it ("Apify API token"). */
  needs: string[];
}

/**
 * What a private space's update brings to every space: a pod admin's half of
 * it. Never says which space.
 */
export interface PackageUpdatePart {
  id: string;
  /** What nobody touched: a yes takes all of it. */
  lines: string[];
  /** What a person of the space removed or changed, or may have. */
  choices?: PackageUpdateItemChoice[];
}

/**
 * The most boxes one answer may name. A page sends EVERY box it showed, over
 * all the spaces of a template (up to 500 of each sort in each space), so a
 * low cap refuses every yes. This one only bounds the request: both lists at
 * their longest stay under the 10 MB a pod reads.
 */
export const PACKAGE_UPDATE_BOXES_MAX = 20_000;
const boxIds = (longest: number) =>
  z
    .array(z.string().min(1).max(longest))
    .max(PACKAGE_UPDATE_BOXES_MAX)
    .optional();

export const answerPackageUpdatePartInputSchema = z.object({
  id: z.string().min(1).max(64),
  answer: z.enum(["yes", "no"]),
  /** The `choices` they ticked, and those that were on their page. */
  acceptItems: boxIds(64),
  shownItems: boxIds(64),
});
export type AnswerPackageUpdatePartInput = z.input<
  typeof answerPackageUpdatePartInputSchema
>;

/**
 * `added` with the owner's half done; `agreed`, it comes with the owner's own
 * yes; `already`, another admin answered first and it is done;
 * `already-waits`, they did and the owner's part still waits; `unfinished`,
 * still offered; `partly`, kept, and the boxes they did not see still wait.
 */
export interface PackageUpdatePartResult {
  outcome:
    | "added"
    | "agreed"
    | "left-out"
    | "already"
    | "already-waits"
    | "partly"
    | "unfinished";
  warning?: string;
}

export interface PackageUpdateList {
  /** What waits for a pod admin alone, from spaces none of them is in. */
  parts: PackageUpdatePart[];
  updates: PackageUpdateSummary[];
  unreadable: Array<{
    slug: string;
    kind: string;
    name: string;
    reason: string;
  }>;
  /**
   * Spaces the pod cannot name the template of, for the person who may say it
   * (`packageUpdates.nameTemplate`). Absent = none, or the pod's own read.
   */
  spacesToName?: SpaceToName[];
  /**
   * Spaces that wait only for a key or an account, for a pod admin who is in
   * them. Not updates, and in no count. Absent = none, or the pod's own read.
   */
  spacesToSetUp?: SpaceToSetUp[];
  /**
   * How many more items have a new version but are not this person's to
   * update: in a private space, or somebody's own. Only their number is told.
   */
  waitingForOthers?: number;
  /**
   * Every installed package with its verdict (`packageHasUpdate`), the ones
   * with no update included: what a reader lists as "up to date" or "can't
   * check" reads it here instead of comparing versions itself.
   */
  installed: PackageStanding[];
}

/** One pending change to existing records a space update would run. */
export interface PackageDataChange {
  /** The op key `acceptDataChanges` names. */
  id: string;
  /** One plain sentence. */
  sentence: string;
  /** How many records it changes; null when the count failed (never 0). */
  affected: number | null;
  /** Never run by an update: an operator step. */
  destructive: boolean;
  /**
   * What changes, drawn as before → after (finding 4e4b2858). Absent when the
   * op has no from → to shape, or its dry run failed: `sentence` then says it.
   */
  preview?: DataChangePreview;
}

/**
 * A name the pod shows for a kind slug, a field key or a stored value: its
 * label (the profile's display name, the property def's label, the option's
 * label), else the raw token. `key` is always the raw token.
 */
export interface DataChangeLabel {
  key: string;
  label: string;
}

/** A kind's name, with its plural for counts ("31 posts"). */
export interface DataChangeKindLabel extends DataChangeLabel {
  plural: string;
}

/** A capped list of record titles (the pod sends at most 25), and how many more. */
export interface DataChangeSamples {
  titles: string[];
  more: number;
}

/** One side of a change: the kind, what on it is selected, how many. */
export interface DataChangeSide {
  kind: DataChangeKindLabel;
  /** The status the records sit at, or the field the change reads or writes. */
  detail: { as: "status" | "field"; label: DataChangeLabel } | null;
  count: number;
}

/**
 * Records the change looks at and leaves as they are, grouped by why.
 * `fieldsSet`: they already hold a value under each of `fields` (a post
 * already dated, in a series and a campaign stays a post).
 */
export interface DataChangeKeptGroup {
  reason: "fieldsSet";
  fields: DataChangeLabel[];
  count: number;
  samples: DataChangeSamples;
}

/** The shapes a preview draws; each has its own words on every surface. */
export const DATA_CHANGE_PREVIEW_KINDS = [
  "rekind",
  "renameField",
  "renameKind",
  "translateValues",
] as const;
export type DataChangePreviewKind = (typeof DATA_CHANGE_PREVIEW_KINDS)[number];

/**
 * One data change as before → after. `from.count` records change (the
 * engine's own dry-run count); `kept.count` more are looked at and left as
 * they are, so `from.count + kept.count` is everything the change looked at.
 */
export interface DataChangePreview {
  change: DataChangePreviewKind;
  from: DataChangeSide;
  to: DataChangeSide;
  /** Titles of the records that change. */
  samples: DataChangeSamples;
  /** translateValues only: each old value, the new one, and how many hold it. */
  values?: Array<{
    from: DataChangeLabel;
    to: DataChangeLabel;
    count: number;
  }>;
  kept: { count: number; groups: DataChangeKeptGroup[] } | null;
}

/** One compared field of one installed row. */
export interface PackageUpdateField {
  /** The row field name (`body`, `description`, `flowDefinition`, …). */
  key: string;
  /** Its words for a person (`resolvePackageFieldLabel`). */
  label: string;
  state: PackageFieldState;
  /** The catalog's value when installed (or last decided). */
  base: unknown;
  /** The catalog's value now. */
  desired: unknown;
  /** The pod's value now. */
  live: unknown;
  /**
   * `both` text fields only: the line-level 3-way merge of the two edits, or
   * null when they overlap (D2: "Combine both" is offered only without an
   * overlap). Absent for every other field.
   */
  merged?: string | null;
  /** `both` text fields only: the two edits touch the same lines. */
  overlap?: boolean;
  /**
   * `yours` only: a person said no to the catalog's value, and the catalog
   * has the same since. Folded, still theirs to take.
   */
  saidNo?: true;
}

/**
 * Something on the pod that calls a capability action an update removes or
 * whose arguments it changes: an automation (a capability node naming it) or
 * a playbook (its tools, or a stage's).
 */
export interface CapabilityActionBreak {
  /** The action (the verb's name). */
  action: string;
  change: "removed" | "arguments";
  usedBy: Array<{ kind: "automation" | "playbook"; id: string; name: string }>;
}

/**
 * A capability update said as actions (`comparedBy: "package"` has no field
 * rows): the catalog's actions against the pod's live ones. `breaking` lists
 * only the removed or re-argued actions something on the pod uses.
 */
export interface CapabilityActionChanges {
  added: string[];
  changed: string[];
  removed: string[];
  breaking: CapabilityActionBreak[];
}

/** One change of a space update the person takes or leaves (a tick box). */
/**
 * A new requirement on a step of a kind, and how many records standing in that
 * step it makes wait once the update is applied, counted by the pod's own
 * waiting-on derivation. A count that could not be made says `unread`, never 0.
 */
export interface UpdateRequirementWait {
  /** The kind, by the template's name for it. */
  kind: string;
  /** The step, by its label. */
  state: string;
  /** What the step now requires, by its label. */
  requirement: string;
  /** How many of the reader's records in that step lack it. */
  waiting?: number;
  /** More stand in the step than were counted: `waiting` is a floor. */
  atLeast?: true;
  /** Why they could not be counted. */
  unread?: string;
}

/**
 * A field whose name the template changed. `follows`: the update renames it
 * (it still had a name the template gave before); `kept`: the person's own
 * name stays.
 */
export interface UpdateFieldLabel {
  kind: string;
  from: string;
  to: string;
  outcome: "follows" | "kept";
}

export interface PackageUpdateItemChoice {
  /** Sent back in `acceptItems` when ticked. */
  id: string;
  label: string;
  note?: string;
  /** Start ticked: the template named it and nobody changed it since. */
  suggested: boolean;
  /** A yes also changes it in the other spaces that use it: the page says so. */
  reachesOthers?: true;
  /**
   * They said no to it before, and the template says the same since: folded,
   * still theirs to tick, and never counted as a choice.
   */
  saidNo?: true;
}

/** `GET /package-updates/:slug` / `packageUpdates.get`. */
export interface PackageUpdatePlan {
  slug: string;
  kind: string;
  /** `package`: no field rows; the update applies as a whole (see the type). */
  /** As the list's: no pod admin may accept it. */
  waitsFor?: PackageUpdateWaitsFor;
  comparedBy: PackageUpdateComparedBy;
  name: string;
  installedVersion: string | null;
  latestVersion: string | null;
  /** The catalog's change notes since the installed version, when it has any. */
  notes?: string[];
  /**
   * Capability only: its actions added, changed and removed, and what on the
   * pod uses one that may break; `{unread}` when they could not be compared
   * (never read as "nothing changes"). Absent for every other kind.
   */
  actions?:
    | ({ state: "read" } & CapabilityActionChanges)
    | { state: "unread"; reason: string };
  rows: Array<{
    rowKind: PackageUpdateRowKind;
    rowId: string;
    name: string;
    fields: PackageUpdateField[];
  }>;
  /**
   * A space update's changes to existing records (the conversion engine's
   * pending ops, as `/packages/preflight` reports them). The person agrees by
   * sending each consentable item's `id` in `acceptDataChanges`. A
   * `destructive` item is never run by an update: it is an operator step on
   * pod admin (`needsPodAdmin`).
   */
  dataChanges?: {
    count: number;
    items: PackageDataChange[];
    needsPodAdmin: boolean;
  };
  /**
   * Space template only: what the update changes on each space that holds it
   * (added, renamed, updated, and the person's own edits it keeps), the same
   * lines an agent's request shows. A space that could not be read says so in
   * its lines, never an empty list.
   */
  spaces?: Array<{
    workspaceId: string;
    name: string;
    changes: ProposalReviewChange[];
    /**
     * Changes to what the space already holds (a new name), each the person's
     * to take: written only when its id is sent in `acceptItems`.
     */
    choices?: PackageUpdateItemChoice[];
    /**
     * Records a new step requirement makes wait (also among `changes`, in
     * words). Absent: none, or a pod that does not read them yet.
     */
    waits?: UpdateRequirementWait[];
    /** Field names the template changed (also among `changes`, in words). */
    labels?: UpdateFieldLabel[];
  }>;
  /**
   * Capability only: its skills the new version lets more people or agents use,
   * each the person's to take, like a space's `choices`. Absent = not read.
   */
  choices?: PackageUpdateItemChoice[];
  /**
   * Read for the owner of one space (`packageUpdates.getForSpace`): what this
   * update changes for every space, one line each. Their yes leaves it, and it
   * waits for a pod admin. Absent = read as a pod admin.
   */
  forAdmin?: string[];
  /** With `forAdmin`: what was already said of the two halves. */
  answered?: { owner?: "yes"; admin?: "yes" | "no" };
  /**
   * Why the last update did not finish, in one sentence (the automations that
   * are missing by name); with `forAdmin`, why one both answered did not.
   */
  unfinished?: string;
  /** What a space of it still waits for: a key, an account, by its name. */
  waitsForSetup?: string[];
  /** The same by add-on, where the pod knows it: where to set each one up. */
  setup?: SetupAccount[];
  /**
   * The choice the pod recommends per `both` field, keyed `<rowId>:<field>`:
   * `catalog` when the pod's edit is already inside the catalog's text,
   * `combine` when the two edits merge without overlapping. Absent = no
   * recommendation; a person decides.
   */
  recommended?: Record<string, PackageUpdateChoiceName>;
  /** As the list's: items of this package that are not this person's. */
  waitingForOthers?: number;
  counts: PackageFieldCounts;
  needs: PackageUpdateNeeds;
}

/** A named choice for one field. */
export const PACKAGE_UPDATE_CHOICE_NAMES = [
  "catalog",
  "mine",
  "combine",
] as const;
export type PackageUpdateChoiceName =
  (typeof PACKAGE_UPDATE_CHOICE_NAMES)[number];

/**
 * What to do with one field:
 *   catalog — take the catalog's value;
 *   mine    — keep the pod's value (the catalog's becomes the new starting
 *             point, D4: asked again only when the catalog changes it again);
 *   combine — write the 3-way merge (a `both` text field without overlap);
 *   {value} — write this value (the person's own edit of the result).
 */
export const packageUpdateChoiceSchema = z.union([
  z.enum(PACKAGE_UPDATE_CHOICE_NAMES),
  z.object({ value: z.unknown() }).strict(),
]);
export type PackageUpdateChoice = z.infer<typeof packageUpdateChoiceSchema>;

export const applyPackageUpdateInputSchema = z.object({
  slug: z.string().min(1),
  /** The catalog version the page showed; a newer one answers 409. */
  expectedVersion: z.string().min(1),
  /**
   * Keyed `<rowId>:<field>`. Every `both` field needs one; an `updates` field
   * defaults to `catalog`; a `yours` field may take `catalog` to go back to
   * the catalog's value.
   */
  choices: z.record(z.string(), packageUpdateChoiceSchema).default({}),
  /** A space update's data changes the person agreed to (by id). */
  acceptDataChanges: z.array(z.string()).optional(),
  /**
   * Ids of `spaces[].choices` the person ticked. Send the list (`[]` for none)
   * once they were shown: absent, nothing is changed and the update stays
   * offered until they choose.
   */
  acceptItems: boxIds(200),
  /**
   * Ids of every box that was on their page. Only one of these, left unticked,
   * is a no; any other stays a question.
   */
  shownItems: boxIds(200),
});
export type ApplyPackageUpdateInput = z.input<
  typeof applyPackageUpdateInputSchema
>;

/** "Not now" to an update of spaces: as one space's owner, or as a pod admin. */
export const notNowPackageUpdateInputSchema = z.object({
  slug: z.string().min(1),
  workspaceId: z.string().uuid().optional(),
});

/** The owner of a space accepts the update of its template, in it alone. */
export const spacePackageUpdateInputSchema = z.object({
  workspaceId: z.string().uuid(),
  slug: z.string().min(1),
});
export const applySpacePackageUpdateInputSchema =
  spacePackageUpdateInputSchema.extend({
    expectedVersion: z.string().min(1),
    acceptItems: applyPackageUpdateInputSchema.shape.acceptItems,
    shownItems: applyPackageUpdateInputSchema.shape.shownItems,
  });
export type ApplySpacePackageUpdateInput = z.input<
  typeof applySpacePackageUpdateInputSchema
>;

/**
 * One field an apply (or an undo) changed. A renderer bundle's update is one
 * change of its `version` (`rowKind: "renderer-bundle"`, `rowId` its slug):
 * Undo puts the version kept on the pod back (`renderer_bundle_versions`).
 */
export interface PackageUpdateChange {
  rowKind: PackageUpdateRowKind | "renderer-bundle";
  rowId: string;
  field: string;
  before: unknown;
  after: unknown;
}

/**
 * The receipt of one package update — kept in the pod's event log as a
 * `package.updated` event. `person` is a yes from a door, and `appliedBy` who
 * gave it; `automatic` is a renderer that updated by itself, or a start before
 * 24 December 2026.
 */
export interface PackageUpdateReceipt {
  id: string;
  slug: string;
  kind: string;
  name: string;
  fromVersion: string | null;
  toVersion: string | null;
  appliedAt: string;
  source: "person" | "automatic";
  /** Who said yes. Null when nobody did (`automatic`). */
  appliedBy: { id: string; name: string | null } | null;
  /** Applied as one (a capability): no field to name, and no Undo. */
  whole?: true;
  changes: PackageUpdateChange[];
  /** Undo refuses after this instant (D5: 30 days). */
  undoUntil: string;
  /** When it was undone, or null. */
  undoneAt: string | null;
}

/**
 * The guides (instruction skills) an install or an update brought and left
 * off: told in its answer only, never stored (names and links are this
 * reader's).
 */
export interface GuidesOff {
  /** null = they could not be read. */
  count: number | null;
  /** What the door says, links included. */
  message: string;
  /** The ones the reader may turn on, each with its page. */
  guides: Array<{ id: string; name: string; url: string }>;
  /** The part of `message` about the ones they may not; null = none. */
  forOthers: string | null;
}

/**
 * The answer of an apply or an undo. A person's write lands and returns its
 * receipt; an agent's write is filed as proposals through each row's own
 * governed `.update` door, and lands only when a person approves them.
 */
export type PackageUpdateApplyResult =
  | {
      status: "applied";
      receipt: PackageUpdateReceipt | null;
      /**
       * A whole-package update that landed but did not finish (part of a
       * space's template waits on an approval or a setup): the pod's one
       * sentence for what is left.
       */
      warning?: string;
      /** The guides it brought that are off, one entry a space. */
      guidesOff?: GuidesOff[];
    }
  | { status: "proposed"; proposalIds: string[] };

export const undoPackageUpdateInputSchema = z.object({
  receiptId: z.string().uuid(),
});

export const detachPackageInputSchema = z.object({
  kind: z.enum(PACKAGE_UPDATE_ROW_KINDS),
  id: z.string().uuid(),
});

// ─── Renderer bundle updates ────────────────────────────────────────────────

/**
 * How long a renderer bundle update waits before it applies on its own, by
 * the pod's update channel (`pod_settings.settings.updates.channel`): a bad
 * version Synap retires within that time never reaches the pod. It counts
 * from the publish of the OLDEST version newer than the installed one that
 * the pod has waited on, then the newest version applies, so frequent
 * publishes never restart it. A version Synap retired on the pod skips the
 * wait.
 */
export const RENDERER_BUNDLE_SOAK_MS = {
  fast: 60 * 60 * 1000,
  stable: 24 * 60 * 60 * 1000,
} as const;

/**
 * Why ONE version waits for the owner until a newer version or a person's
 * apply:
 *   requires — it needs what this pod does not have yet (its `requires`);
 *              tried again once after the pod restarts (an update);
 *   kit      — it drops kit exports another frame cell on this pod may use;
 *   undone   — the owner went back from it;
 *   failed   — applying it on its own failed: it is not fetched again.
 */
export const RENDERER_BUNDLE_HOLD_REASONS = [
  "requires",
  "kit",
  "undone",
  "failed",
] as const;
export type RendererBundleHoldReason =
  (typeof RENDERER_BUNDLE_HOLD_REASONS)[number];

/**
 * Why the newest version is not installed yet, as the last pass found it:
 *   soak               — it applies on its own at `applyAfter`;
 *   auto_off           — the pod's automatic updates are off;
 *   setting_unreadable — the pod's update setting could not be read;
 *   paused             — the owner paused this bundle's updates;
 *   held               — a hold on this version (`hold`);
 *   frozen             — Synap's catalog signature has the catalog paused;
 *   no_owner           — the pod has no owner to apply it as;
 *   refused            — the control plane refused the pass (`refusal`).
 */
export const RENDERER_BUNDLE_WAIT_REASONS = [
  "soak",
  "auto_off",
  "setting_unreadable",
  "paused",
  "held",
  "frozen",
  "no_owner",
  "refused",
] as const;
export type RendererBundleWaitReason =
  (typeof RENDERER_BUNDLE_WAIT_REASONS)[number];

/**
 * What the pod knows about its renderer bundle's updates
 * (`renderers.updates`), written by the after-sync pass every 10 minutes.
 * Dates are ISO strings.
 */
export interface RendererBundleUpdateState {
  slug: string;
  /** The control plane's newest version; null = never read. */
  latestVersion: string | null;
  latestPublishedAt: string | null;
  /** The last read of the control plane that answered. */
  checkedAt: string | null;
  /** Synap retired the version installed here: no wait. */
  installedRetired: boolean;
  /**
   * The last read or install refused (`reasonCode` is the pod's machine reason,
   * e.g. `renderer_bundle_plan_required`); null once one went through.
   */
  refusal: { reasonCode: string; message: string; at: string } | null;
  /** A hold on one version (see RENDERER_BUNDLE_HOLD_REASONS). */
  hold: {
    version: string;
    reason: RendererBundleHoldReason;
    detail: string;
    at: string;
  } | null;
  /** The owner paused this bundle's updates; null = updates on. */
  pausedAt: string | null;
  /** Why the newest version waits; null when nothing waits. */
  waitReason: RendererBundleWaitReason | null;
  /** When it applies on its own (`waitReason: "soak"` only). */
  applyAfter: string | null;
  /**
   * The installed version's release notes, newest first (its definition's
   * `changes`, kept on the pod); `[]` when it carries none.
   */
  installedChanges: RendererBundleChange[];
  /**
   * The newest version's release notes as the control plane's metadata read
   * sent them; null when it sent none (a control plane that does not send
   * them yet, or never read).
   */
  latestChanges: RendererBundleChange[] | null;
}

/** Pause or resume one renderer bundle's updates (`packageUpdates.pauseUpdates`). */
export const pausePackageUpdatesInputSchema = z.object({
  slug: z.string().min(1),
  paused: z.boolean(),
});

/** The events pausing and resuming write to the pod's log. */
export const PACKAGE_UPDATES_PAUSED_EVENT_TYPE = "package.updates_paused";
export const PACKAGE_UPDATES_RESUMED_EVENT_TYPE = "package.updates_resumed";

/** How long a receipt can be undone (D5). */
export const PACKAGE_UPDATE_UNDO_WINDOW_DAYS = 30;

/** The event a package update writes to the pod's log. */
export const PACKAGE_UPDATED_EVENT_TYPE = "package.updated";
/** The event an undo writes; its data names the receipt it undid. */
export const PACKAGE_UPDATE_UNDONE_EVENT_TYPE = "package.update_undone";

/** Count fields per state. */
export function countPackageFields(
  fields: ReadonlyArray<{ state: PackageFieldState }>
): PackageFieldCounts {
  const counts: PackageFieldCounts = { updates: 0, yours: 0, both: 0, same: 0 };
  for (const f of fields) counts[f.state]++;
  return counts;
}

/** THE rule for what an update needs from a person (see PACKAGE_UPDATE_NEEDS). */
export function derivePackageUpdateNeeds(
  counts: PackageFieldCounts,
  dataChanges = 0
): PackageUpdateNeeds {
  if (dataChanges > 0) return "consent";
  if (counts.both > 0) return "choice";
  if (counts.updates > 0) return "review";
  return "nothing";
}

/**
 * What a whole-package update (`comparedBy: "package"`) needs from a person:
 * its consent when it would change existing records, else a look. There are
 * no fields to choose between.
 */
export function deriveWholePackageNeeds(dataChanges = 0): PackageUpdateNeeds {
  return dataChanges > 0 ? "consent" : "review";
}

/**
 * The pod path that opens one update's review page; with `workspaceId`, the
 * one its space's owner accepts.
 */
export function packageUpdateReviewPath(
  slug: string,
  workspaceId?: string
): string {
  const path = `/open/update/${encodeURIComponent(slug)}`;
  return workspaceId ? `${path}?space=${workspaceId}` : path;
}

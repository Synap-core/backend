/**
 * The consent SAVES an AppAccess v2 (app permissions W3d, decisions 51ad8d1e
 * F1-F4 and fc37f740 design A, Q1-Q4; plan 8189ae7c §4 W3).
 *
 * The person's choice on the consent screen, the app page and the short ask
 * is a v2 access, stored FIRST (`apps.approved_access`). Before it is stored
 * it must lie within what the app ASKED and what the person may GIVE (their
 * floor), the ceiling below. Pure: no I/O; the api layer reads the ceiling
 * from the app's document and the person's spaces and projects.
 *
 * The rules (each enforced by `appAccessBeyond`):
 *  1. Every permission was asked (exactly, as the offer lists it).
 *  2. Reads in All spaces only for reads the app declared pod-wide that are
 *     a pod-wide read (D1, decision e1b59d38 "B"). All spaces includes every
 *     project (Q1). Beside them, All spaces may carry PINNED reads (founder,
 *     4 Dec 2026, option 3): reads it asked that have no pod-wide form, each
 *     held only in the spaces the app declared (`pinnedReadSpaces`).
 *  3. Reads in named spaces / projects: only places the person may give a
 *     read in. "all" projects is a live pin, always within (it is minted as
 *     the projects the person can see at each mint, `grantScopesForAccess`).
 *  4. Writes are Select only (the type has no "all"), and only in places the
 *     person may give a write in.
 *  5. Writes at the POD PLACE (rows in no space, decision 097415a5) only for
 *     writes the app declared there that are a pod-place write
 *     (`isPodPlaceWritePermission`), and only when the person may give it
 *     (`podPlaceWrites`: the api gives it to the pod's owner only).
 * Whatever passes is minted exactly (`grantScopesForAccess`); the document
 * and its grants permit the same (no phantom, pod knowledge 557a96de).
 */

import {
  isPodPlaceWritePermission,
  isPodWideReadPermission,
} from "./pod-wide.js";
import { NO_SPACE_ID } from "./grammar.js";
import { permissionWithin } from "./algebra.js";
import {
  APP_ACCESS_VERSION,
  compareAppScopes,
  grantScopesForAccess,
  isReadPermission,
  LiftTooLargeError,
  NO_APP_ACCESS,
  normalizeAppAccess,
  pinnedReadsOf,
  podPlaceWritesOf,
  scopesOfPairs,
  type AccessAllOrIds,
  type AccessPair,
  type AccessWhere,
  type AppAccess,
  type AppAccessGrantScope,
} from "./app-access.js";

// ── the ceiling: what was asked ∩ what the person may give ───────────────

/** What an app may be given by one person, read from its ask and their floor. */
export interface AppAccessCeiling {
  /** Every permission the app asked for (and declared), each exactly. */
  readonly permissions: readonly string[];
  /**
   * The asked reads that may hold in All spaces: declared pod-wide by the app
   * AND a pod-wide read (`isPodWideReadPermission`).
   */
  readonly allSpacesReads: readonly string[];
  /**
   * Where a read with no pod-wide form may hold under All spaces (pinned
   * reads): the spaces the person may read that the app DECLARED, made from
   * one of its `synap_templates`. Absent or empty: none (fail closed).
   */
  readonly pinnedReadSpaces?: readonly string[];
  /** Where the person may give a read. */
  readonly read: {
    readonly spaces: readonly string[];
    readonly projects: readonly string[];
  };
  /** Where the person may give a write. */
  readonly write: {
    readonly spaces: readonly string[];
    readonly projects: readonly string[];
  };
  /**
   * The asked writes that may hold at the POD PLACE (decision 097415a5):
   * declared there by the app (`podPlace: true`) AND a pod-place write
   * (`isPodPlaceWritePermission`), when the person may give the pod place
   * at all. Absent or empty: none (fail closed).
   */
  readonly podPlaceWrites?: readonly string[];
}

/** Why one part of an access is beyond its ceiling. */
export type AccessBeyondReason =
  /** The app did not ask for this permission. */
  | "not-asked"
  /** A read in All spaces the app did not declare pod-wide, or no pod-wide read. */
  | "not-all-spaces"
  /** A pinned read in a space the app did not declare (or the person may not read). */
  | "not-declared-space"
  /** A place the person may not give this tier in. */
  | "not-offered"
  /**
   * A write at the pod place the app did not declare there, the person may
   * not give there, or that is no pod-place write (a read, a delete, …).
   */
  | "not-pod-place";

/** One part of an access beyond its ceiling. */
export interface AccessBeyond {
  readonly reason: AccessBeyondReason;
  /** The permission, when the refusal is about one. */
  readonly permission: string | null;
  /** The place, when the refusal is about one. */
  readonly where: AccessWhere | null;
  /** The tier the place was chosen for. */
  readonly tier: "read" | "write" | null;
}

/**
 * Everything in `access` beyond `ceiling` (rules 1-5 above); `[]` = within.
 * The access is read in its canonical form (`normalizeAppAccess`), except its
 * pod-place writes, read as sent: the canonical form drops one off the list,
 * and the person's choice must be refused, never silently trimmed. A place in
 * a tier with no permission of that tier still has to be within (it grants
 * nothing, but it is what the person chose and is stored).
 */
export function appAccessBeyond(
  access: AppAccess,
  ceiling: AppAccessCeiling
): AccessBeyond[] {
  const a = normalizeAppAccess(access);
  const out: AccessBeyond[] = [];
  const asked = new Set(ceiling.permissions);
  // The pod place (rule 5): each write asked, declared there, and one on
  // the pod-place list.
  const podPlaceOk = new Set(
    (ceiling.podPlaceWrites ?? []).filter(
      (p) => asked.has(p) && isPodPlaceWritePermission(p)
    )
  );
  for (const raw of new Set(access.write.podPlace ?? [])) {
    const permission = raw.trim();
    if (!asked.has(permission))
      out.push({ reason: "not-asked", permission, where: null, tier: null });
    else if (!podPlaceOk.has(permission))
      out.push({
        reason: "not-pod-place",
        permission,
        where: { kind: "podPlace" },
        tier: "write",
      });
  }
  const allSpaces = new Set(
    ceiling.allSpacesReads.filter(
      (p) => asked.has(p) && isPodWideReadPermission(p)
    )
  );
  for (const permission of a.permissions) {
    if (!asked.has(permission))
      out.push({ reason: "not-asked", permission, where: null, tier: null });
  }
  if (a.read.spaces === "all") {
    for (const permission of a.permissions.filter(isReadPermission)) {
      if (!allSpaces.has(permission))
        out.push({
          reason: "not-all-spaces",
          permission,
          where: { kind: "pod" },
          tier: "read",
        });
    }
  }
  // Pinned reads (rule 2): each asked, each space declared by the app AND
  // one the person may read in.
  const pinned = pinnedReadsOf(a);
  const readable = new Set(ceiling.read.spaces);
  const declared = new Set(
    (ceiling.pinnedReadSpaces ?? []).filter((id) => readable.has(id))
  );
  for (const permission of pinned.permissions) {
    if (!asked.has(permission))
      out.push({ reason: "not-asked", permission, where: null, tier: null });
  }
  for (const id of pinned.spaces) {
    if (!declared.has(id))
      out.push({
        reason: "not-declared-space",
        permission: null,
        where: { kind: "space", id },
        tier: "read",
      });
  }
  const places = (
    tier: "read" | "write",
    kind: "space" | "project",
    chosen: AccessAllOrIds,
    offered: readonly string[]
  ) => {
    if (chosen === "all") return;
    const ok = new Set(offered);
    for (const id of chosen)
      if (!ok.has(id))
        out.push({
          reason: "not-offered",
          permission: null,
          where: { kind, id },
          tier,
        });
  };
  places("read", "space", a.read.spaces, ceiling.read.spaces);
  places("read", "project", a.read.projects, ceiling.read.projects);
  places("write", "space", a.write.spaces, ceiling.write.spaces);
  places("write", "project", a.write.projects, ceiling.write.projects);
  return out;
}

/**
 * The grant scopes the ceiling itself would give: the widest any access
 * within it may ever mint (the reference the never-widen tests compare
 * against). Reads in the person's readable spaces and projects, the
 * pod-wide-declared reads unpinned, writes in their writable spaces and
 * projects, the pod-place writes at the pod place. Spaces, projects and the
 * pod place never share a scope.
 */
export function ceilingScopes(
  ceiling: AppAccessCeiling
): AppAccessGrantScope[] {
  const reads = ceiling.permissions.filter(isReadPermission);
  const writes = ceiling.permissions.filter((p) => !isReadPermission(p));
  const allSpaces = ceiling.allSpacesReads.filter(
    (p) => reads.includes(p) && isPodWideReadPermission(p)
  );
  const out: AppAccessGrantScope[] = [];
  const add = (
    permissions: readonly string[],
    key: "workspaceIds" | "projectIds" | null,
    ids: readonly string[]
  ) => {
    if (permissions.length === 0) return;
    if (key === null) out.push({ permissions: [...permissions] });
    else if (ids.length > 0)
      out.push({ permissions: [...permissions], [key]: [...ids] });
  };
  add(reads, "workspaceIds", ceiling.read.spaces);
  add(reads, "projectIds", ceiling.read.projects);
  add(allSpaces, null, []);
  add(writes, "workspaceIds", ceiling.write.spaces);
  add(writes, "projectIds", ceiling.write.projects);
  add(
    (ceiling.podPlaceWrites ?? []).filter(
      (p) => writes.includes(p) && isPodPlaceWritePermission(p)
    ),
    "workspaceIds",
    [NO_SPACE_ID]
  );
  return out;
}

/**
 * What the access DOCUMENT says, read as scopes with no pod-wide filter:
 * every read where `read` says (All spaces unpinned, "all" projects as
 * `allProjects`), every write where `write` says (its pod-place writes at
 * the pod place). Compared with
 * `grantScopesForAccess` it shows a phantom (a document wider than its
 * grants, pod knowledge 557a96de); a valid access has none.
 */
export function documentScopes(
  access: AppAccess,
  allProjects: readonly string[] = []
): AppAccessGrantScope[] {
  const a = normalizeAppAccess(access);
  const reads = a.permissions.filter(isReadPermission);
  const writes = a.permissions.filter((p) => !isReadPermission(p));
  const out: AppAccessGrantScope[] = [];
  const add = (
    permissions: readonly string[],
    key: "workspaceIds" | "projectIds" | null,
    ids: AccessAllOrIds
  ) => {
    if (permissions.length === 0) return;
    if (key === null) {
      out.push({ permissions: [...permissions] });
      return;
    }
    const list = ids === "all" ? allProjects : ids;
    if (list.length > 0)
      out.push({ permissions: [...permissions], [key]: [...list] });
  };
  if (a.read.spaces === "all") {
    add(reads, null, []);
    const pinned = pinnedReadsOf(a);
    add(pinned.permissions, "workspaceIds", pinned.spaces);
  } else {
    add(reads, "workspaceIds", a.read.spaces);
    add(reads, "projectIds", a.read.projects);
  }
  add(writes, "workspaceIds", a.write.spaces);
  add(writes, "projectIds", a.write.projects);
  add(podPlaceWritesOf(a), "workspaceIds", [NO_SPACE_ID]);
  return out;
}

/** Does the access give anything at all (a permission in some place)? */
export function appAccessGivesAnything(access: AppAccess): boolean {
  const a = normalizeAppAccess(access);
  const reads = a.permissions.some(isReadPermission);
  const writes = a.permissions.some((p) => !isReadPermission(p));
  const somewhere = (ids: AccessAllOrIds) => ids === "all" || ids.length > 0;
  return (
    pinnedReadsOf(a).permissions.length > 0 ||
    podPlaceWritesOf(a).length > 0 ||
    (reads && (somewhere(a.read.spaces) || somewhere(a.read.projects))) ||
    (writes && (a.write.spaces.length > 0 || a.write.projects.length > 0))
  );
}

// ── the old pairs, derived from v2 for what still reads them ─────────────

/** One old (permission, space | pod | pod place) pair. */
export interface AccessCompatPair {
  readonly permission: string;
  /** A space, or null for a pod-wide read or a pod-place write. */
  readonly workspaceId: string | null;
  /**
   * "podPlace" on a pod-place write (decision 097415a5), the wire's explicit
   * place (`PlaceRequestLike.scope`); absent on every other pair. A reader
   * that drops it reads a write with no space: no place an app may hold
   * (fail closed).
   */
  readonly scope?: "podPlace";
}

/**
 * The old `approved_requests` pairs of a v2 access, for the readers that
 * still read them (W5 removes them): its SPACE part, each read in each read
 * space (a pod-wide pair for each read under All spaces), each write in each
 * write space. Never wider than the access (the project part is left out,
 * a pair cannot name a project). `exact`: the pairs say everything the
 * access says (it names no project, and under All spaces it has only
 * pod-wide reads, which its pairs hold as pod pairs). Pinned reads are held
 * as pairs in each of their spaces, but such pairs never lift back to this
 * access (a pod read beside a space read is a re-consent), so an access with
 * them is never `exact`: a short ask then adds through v2, never by merging
 * pairs that would drop the stored access. Pod-place writes are pairs with no
 * space and `scope: "podPlace"`, which lift back exactly.
 */
export function pairsOfAccess(access: AppAccess): {
  pairs: AccessCompatPair[];
  exact: boolean;
} {
  const a = normalizeAppAccess(access);
  const pairs: AccessCompatPair[] = [];
  let exact = true;
  for (const permission of a.permissions) {
    if (isReadPermission(permission)) {
      if (a.read.spaces === "all") {
        // All spaces (projects included, Q1): a pod pair, as today.
        if (isPodWideReadPermission(permission))
          pairs.push({ permission, workspaceId: null });
        else exact = false;
        continue;
      }
      for (const id of a.read.spaces)
        pairs.push({ permission, workspaceId: id });
      if (a.read.projects === "all" || a.read.projects.length > 0)
        exact = false;
    } else {
      for (const id of a.write.spaces)
        pairs.push({ permission, workspaceId: id });
      if (a.write.projects.length > 0) exact = false;
    }
  }
  const pinned = pinnedReadsOf(a);
  for (const permission of pinned.permissions)
    for (const id of pinned.spaces) pairs.push({ permission, workspaceId: id });
  if (pinned.permissions.length > 0) exact = false;
  for (const permission of podPlaceWritesOf(a))
    pairs.push({ permission, workspaceId: null, scope: "podPlace" });
  return { pairs, exact };
}

/**
 * The access with every DORMANT permission dropped (review of #1197): a read
 * when the access reads nowhere, a write when it writes nowhere. Such a
 * permission grants nothing today, but a place chosen later (Q4's first
 * write place) would switch it on unseen, so nothing dormant is stored.
 */
export function withoutDormantPermissions(access: AppAccess): AppAccess {
  const a = normalizeAppAccess(access);
  const reads = hasReadPlace(a);
  const writes = hasWritePlace(a);
  return {
    ...a,
    permissions: a.permissions.filter((p) =>
      isReadPermission(p) ? reads : writes
    ),
  };
}

/**
 * The v2 pre-fill of a re-consent (Q3), from the old pairs: NEVER WIDER than
 * what the pairs hold (review of #1197: one click on Allow must never widen).
 *  - Reads: when any read pair is pod-wide, All spaces with exactly the reads
 *    held pod-wide; otherwise the union of the read spaces, with only the
 *    reads held in EVERY one of them (by meaning, `permissionWithin`).
 *  - Writes: the union of the write spaces, with only the writes held in
 *    every one of them.
 *  - Pod-place writes: exactly those held at the pod place.
 * Then clamped to `ceiling` (never widens), and checked against the pairs by
 * the engine's own `permits` (`compareAppScopes`): anything wider, or too
 * large to compare, pre-fills nothing. What it leaves out the person ticks
 * again on the screen.
 */
export function reconsentProposal(
  pairs: readonly AccessPair[],
  ceiling?: AppAccessCeiling | null
): AppAccess {
  const empty = normalizeAppAccess(NO_APP_ACCESS);
  const once = <T>(xs: readonly T[]) => [...new Set(xs)];
  const spacesOf = (ps: readonly AccessPair[]) =>
    once(ps.flatMap((p) => (p.where.kind === "space" ? [p.where.id] : [])));
  const heldEverywhere = (ps: readonly AccessPair[], spaces: string[]) =>
    once(ps.map((p) => p.permission)).filter((perm) =>
      spaces.every((id) =>
        permissionWithin(
          perm,
          ps
            .filter((p) => p.where.kind === "space" && p.where.id === id)
            .map((p) => p.permission)
        )
      )
    );
  const reads = pairs.filter((p) => isReadPermission(p.permission));
  const writes = pairs.filter(
    (p) => !isReadPermission(p.permission) && p.where.kind !== "podPlace"
  );
  const podPlace = once(
    pairs.filter((p) => p.where.kind === "podPlace").map((p) => p.permission)
  );
  const podReads = once(
    reads.filter((p) => p.where.kind === "pod").map((p) => p.permission)
  );
  const readSpaces = spacesOf(reads);
  const writeSpaces = spacesOf(writes);
  let access: AppAccess = normalizeAppAccess({
    version: APP_ACCESS_VERSION,
    permissions: [
      ...(podReads.length > 0 ? podReads : heldEverywhere(reads, readSpaces)),
      ...heldEverywhere(writes, writeSpaces),
    ],
    read: {
      spaces: podReads.length > 0 ? "all" : readSpaces,
      projects: [],
    },
    write: {
      spaces: writeSpaces,
      projects: [],
      ...(podPlace.length > 0 ? { podPlace } : {}),
    },
  });
  if (ceiling) access = clampAppAccess(access, ceiling);
  access = withoutDormantPermissions(access);
  try {
    const { widens } = compareAppScopes(
      scopesOfPairs(pairs),
      grantScopesForAccess(access),
      { examples: false }
    );
    return widens.length > 0 ? empty : access;
  } catch (err) {
    if (err instanceof LiftTooLargeError) return empty;
    throw err;
  }
}

// ── the short ask: it only adds permissions (Q4) ─────────────────────────

/** Where a short ask's first write lands (Q4): the person's pick. */
export interface AccessWritePlace {
  readonly spaces: readonly string[];
  readonly projects: readonly string[];
}

/**
 * Does the access hold a write place yet (a space or a project)? The pod
 * place does not count: it holds only its own listed writes, and a write
 * added later never joins it (`addPermissionsToAccess`).
 */
export function hasWritePlace(access: AppAccess): boolean {
  return access.write.spaces.length > 0 || access.write.projects.length > 0;
}

/** Does the access hold a read place yet? */
export function hasReadPlace(access: AppAccess): boolean {
  const some = (ids: AccessAllOrIds) => ids === "all" || ids.length > 0;
  return some(access.read.spaces) || some(access.read.projects);
}

/**
 * The short ask (`synap_ask`, design A): the access with `permissions`
 * added, each in the places its tier ALREADY holds; the places do not change
 * (Q4 aside). The one exception (Q4): an app with no write place that asks a
 * write gets the write place the person picks (`writePlace`), and only then.
 * An added write NEVER joins the pod place (decision 097415a5: only the full
 * consent adds it, this round); the pod-place writes already held stay as
 * they are. A read asked by an app with no read place has nowhere to hold: it
 * is refused (`noReadPlace`). Returns the new access, or what is missing.
 */
export function addPermissionsToAccess(
  access: AppAccess,
  permissions: readonly string[],
  writePlace?: AccessWritePlace | null
):
  | { readonly access: AppAccess }
  | { readonly needsWritePlace: true }
  | { readonly noReadPlace: readonly string[] }
  | { readonly writePlaceNotNeeded: true } {
  // A permission stored with no place in its tier is dormant: it is dropped
  // first, so a first write place switches on ONLY what this ask adds
  // (review of #1197), never a write stored earlier with nowhere to hold.
  const a = withoutDormantPermissions(access);
  const added = [...new Set(permissions)].filter(
    (p) => !a.permissions.includes(p)
  );
  const asksWrite = added.some((p) => !isReadPermission(p));
  const needsWrite = asksWrite && !hasWritePlace(a);
  if (writePlace && !needsWrite) return { writePlaceNotNeeded: true };
  if (needsWrite) {
    if (
      !writePlace ||
      (writePlace.spaces.length === 0 && writePlace.projects.length === 0)
    )
      return { needsWritePlace: true };
  }
  const reads = added.filter(isReadPermission);
  if (reads.length > 0 && !hasReadPlace(a)) return { noReadPlace: reads };
  return {
    access: normalizeAppAccess({
      version: APP_ACCESS_VERSION,
      permissions: [...a.permissions, ...added],
      read: a.read,
      write:
        needsWrite && writePlace
          ? {
              spaces: [...writePlace.spaces],
              projects: [...writePlace.projects],
              ...(a.write.podPlace ? { podPlace: a.write.podPlace } : {}),
            }
          : a.write,
    }),
  };
}

// ── named, for every screen (never a raw id alone) ───────────────────────

/** A space as a screen shows it. */
export interface NamedSpace {
  readonly id: string;
  readonly name: string;
  /** The template it was made from (`workspaces.package_slug`), or null. */
  readonly templateSlug: string | null;
}

/** A project as a screen shows it. */
export interface NamedProject {
  readonly id: string;
  readonly name: string;
  /** Its home space, or null for a project in no space. */
  readonly workspaceId: string | null;
}

/** A v2 access with names: what a screen shows. */
export interface NamedAppAccess {
  readonly version: typeof APP_ACCESS_VERSION;
  readonly permissions: readonly string[];
  readonly read: {
    readonly spaces: "all" | readonly NamedSpace[];
    /** "all" under All spaces too (Q1: every project is included). */
    readonly projects: "all" | readonly NamedProject[];
    /** Under All spaces: the reads that stay in their declared spaces. */
    readonly pinned?: {
      readonly permissions: readonly string[];
      readonly spaces: readonly NamedSpace[];
    };
  };
  readonly write: {
    readonly spaces: readonly NamedSpace[];
    readonly projects: readonly NamedProject[];
    /** The writes that also hold at the pod place (rows in no space). */
    readonly podPlace?: readonly string[];
  };
}

/** One old pair a re-consent shows as "was", with its place named. */
export interface ReconsentWas {
  readonly permission: string;
  readonly place: {
    readonly kind: "space" | "pod" | "podPlace" | "project";
    /** null for the pod and the pod place. */
    readonly id: string | null;
    readonly name: string;
  };
}

/** Why a connection asks again, as a screen shows it (Q3). */
export interface ReconsentView {
  readonly reason: "widens" | "narrows" | "unplaceable" | "too-large";
  /** What it holds now, pair by pair, named. */
  readonly was: readonly ReconsentWas[];
  /** The v2 pre-fill, clamped to what the person may give now. */
  readonly proposed: NamedAppAccess;
}

/**
 * An access clamped to a ceiling: what is beyond is dropped, never added
 * (a re-consent's pre-fill). Under All spaces, a read that may not ride All
 * spaces is DROPPED (review of #1197: falling back to every readable space
 * and every project would pre-fill wider than the old pairs); pinned reads
 * keep only what was asked, in the declared spaces the person may read; the
 * pod-place writes only what was asked and may hold there
 * (`podPlaceWrites`).
 */
export function clampAppAccess(
  access: AppAccess,
  ceiling: AppAccessCeiling
): AppAccess {
  const a = normalizeAppAccess(access);
  const asked = new Set(ceiling.permissions);
  const allSpaces = new Set(
    ceiling.allSpacesReads.filter(isPodWideReadPermission)
  );
  const permissions = a.permissions.filter(
    (p) =>
      asked.has(p) &&
      (a.read.spaces !== "all" || !isReadPermission(p) || allSpaces.has(p))
  );
  const keep = (ids: AccessAllOrIds, offered: readonly string[]) =>
    ids === "all" ? "all" : ids.filter((id) => offered.includes(id));
  const pinned = pinnedReadsOf(a);
  const declared = (ceiling.pinnedReadSpaces ?? []).filter((id) =>
    ceiling.read.spaces.includes(id)
  );
  const podPlace = podPlaceWritesOf(a).filter(
    (p) => asked.has(p) && (ceiling.podPlaceWrites ?? []).includes(p)
  );
  return normalizeAppAccess({
    version: APP_ACCESS_VERSION,
    permissions,
    read: {
      spaces: keep(a.read.spaces, ceiling.read.spaces),
      projects: keep(a.read.projects, ceiling.read.projects),
      pinned: {
        permissions: pinned.permissions.filter((p) => asked.has(p)),
        spaces: pinned.spaces.filter((id) => declared.includes(id)),
      },
    },
    write: {
      spaces: a.write.spaces.filter((id) => ceiling.write.spaces.includes(id)),
      projects: a.write.projects.filter((id) =>
        ceiling.write.projects.includes(id)
      ),
      podPlace,
    },
  });
}

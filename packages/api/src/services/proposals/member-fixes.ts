/**
 * member-fixes — what a person can do, in one press, for ONE member of a
 * capture that could not be filed, read from the request's own record.
 *
 * ## Why (founder, 3 Dec 2026)
 *
 * A capture of five items stopped at the second: "Couldn't file it — the kind
 * 'Source' isn't available in Content OS. It exists in Research", then "1 of
 * 5 items filed · 1 could not be filed · 3 not tried", then a toast "Couldn't
 * approve this request. Nothing changed." The founder: apply what can be
 * applied, and for what cannot, "propose user actions to fix directly"
 * instead of text. A capture now applies every member it can
 * (`applyWhatItCan`, `materialize-composite.ts`) and records each member that
 * failed, with its class and the inputs of its fix (`data.materialized
 * .failedOps`, `stamp-materialized.ts`). This module turns one recorded
 * failure into the fixes the person can press:
 *
 *   - the kind is not usable in the request's space, and lives in another:
 *     "Make <Kind> usable in <Space>" (`share_kind`: the kind's `space_access`
 *     grant, through the kind's own door `profiles.grantAccess`, or
 *     `profiles.update` to `shared` when it is pinned to its home), or "File
 *     it in <Space where it exists> instead" (`file_elsewhere`: a revision of
 *     that member's space);
 *   - the kind exists nowhere the person can see: "Create the kind <X>"
 *     (`create_kind`, through `profiles.create`);
 *   - a connection is missing: "Connect <service>" (`connect`, a door to the
 *     connections page; nothing is written here).
 *
 * The fix itself runs in `repair-member.ts` (`proposals.repair` `member`),
 * as the person's own governed write; the card then approves the request
 * again, which files what failed and what waited, and links what already
 * landed (`resumeStoppedOperations`).
 *
 * Pure: the record is JSONB from the row, read by shape.
 */

import type { KindMissingDetail } from "../../utils/kind-missing.js";

export const MEMBER_FIX_KINDS = [
  "share_kind",
  "file_elsewhere",
  "create_kind",
  "connect",
] as const;
export type MemberFixKind = (typeof MEMBER_FIX_KINDS)[number];

/** One fix a person can press for one failed member. */
export interface MemberFix {
  kind: MemberFixKind;
  /** The kind the member names (its display name, else its slug). */
  kindName?: string;
  profileSlug?: string;
  /**
   * The space the fix acts on: the request's space for `share_kind` and
   * `create_kind`, the space where the kind exists for `file_elsewhere`.
   */
  spaceId?: string;
  spaceName?: string;
  /** `share_kind`: the space the kind lives in now. */
  fromSpaceId?: string;
  fromSpaceName?: string;
  /** `connect`: the service to connect. */
  provider?: string;
}

/** One member of the request that could not be filed, with its fixes. */
export interface ProposalMemberRepair {
  /** The member's key (`byOp` key: its ref, or `$opN`). */
  key: string;
  /** Its index in the request's operations. */
  opIndex: number;
  title?: string;
  errorClass: string;
  /** The safe sentence of why it was not filed. */
  reason: string;
  /** What the person can press, first = the one to offer first. */
  fixes: MemberFix[];
  /** The links that wait for it. */
  waiting: Array<{ key: string; title?: string }>;
}

/** Classes a connection fixes. */
export const CONNECTION_FAILURE_CLASSES = [
  "auth",
  "no_connection",
  "not_connected",
] as const;

/** One failed member, as its record entry carries it. */
export interface MemberFailureEntry {
  errorClass: string;
  kindMissing?: KindMissingDetail;
  providerRef?: string;
}

/** The fixes one failed member offers, derived from its recorded failure. */
export function deriveMemberFixes(entry: MemberFailureEntry): MemberFix[] {
  const km = entry.kindMissing;
  if (entry.errorClass === "kind_missing" && km) {
    const kindName = km.kindName ?? km.profileSlug;
    const here = {
      ...(km.workspaceId ? { spaceId: km.workspaceId } : {}),
      ...(km.workspaceName ? { spaceName: km.workspaceName } : {}),
    };
    if (km.foundIn.length === 0) {
      return [
        {
          kind: "create_kind",
          kindName,
          profileSlug: km.profileSlug,
          ...here,
        },
      ];
    }
    const fixes: MemberFix[] = [];
    // Sharing needs a space to share INTO: a request outside any space has
    // none, and only filing it elsewhere is offered.
    if (km.workspaceId) {
      const home = km.foundIn[0]!;
      fixes.push({
        kind: "share_kind",
        kindName,
        profileSlug: km.profileSlug,
        ...here,
        fromSpaceId: home.workspaceId,
        fromSpaceName: home.name,
      });
    }
    for (const where of km.foundIn) {
      fixes.push({
        kind: "file_elsewhere",
        kindName,
        profileSlug: km.profileSlug,
        spaceId: where.workspaceId,
        spaceName: where.name,
      });
    }
    return fixes;
  }
  if (
    (CONNECTION_FAILURE_CLASSES as readonly string[]).includes(
      entry.errorClass
    ) &&
    entry.providerRef
  ) {
    return [{ kind: "connect", provider: entry.providerRef }];
  }
  return [];
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A recorded `kindMissing`, re-read by shape (the row is data). */
function readKindMissingDetail(v: unknown): KindMissingDetail | undefined {
  const km = rec(v);
  const profileSlug = str(km?.profileSlug);
  if (!km || !profileSlug) return undefined;
  const foundIn = arr(km.foundIn).flatMap((f) => {
    const workspaceId = str(rec(f)?.workspaceId);
    const name = str(rec(f)?.name);
    return workspaceId && name ? [{ workspaceId, name }] : [];
  });
  return {
    profileSlug,
    ...(str(km.kindName) ? { kindName: str(km.kindName) } : {}),
    workspaceId: str(km.workspaceId) ?? null,
    ...(str(km.workspaceName) ? { workspaceName: str(km.workspaceName) } : {}),
    foundIn,
  };
}

/**
 * Every member of a request that could not be filed, with its fixes and the
 * links waiting on it — read from `data.materialized` (`failedOps`, or the
 * single `failedOp` of a run recorded before every member was), empty for a
 * request that recorded none.
 */
export function memberRepairsOf(data: unknown): ProposalMemberRepair[] {
  const d = rec(data);
  const m = rec(d?.materialized);
  if (!m || typeof m.opCount !== "number") return [];
  const failure = rec(d?.failure);
  let failed = arr(m.failedOps);
  if (failed.length === 0 && rec(m.failedOp)) {
    // A run recorded with only its first failure: its class's inputs live on
    // `data.failure`.
    failed = [
      {
        ...rec(m.failedOp),
        ...(failure?.kindMissing ? { kindMissing: failure.kindMissing } : {}),
        ...(str(failure?.providerRef)
          ? { providerRef: failure!.providerRef }
          : {}),
      },
    ];
  }
  const waiting = arr(m.waiting).flatMap((w) => {
    const key = str(rec(w)?.key);
    if (!key) return [];
    const title = str(rec(w)?.title);
    const on = arr(rec(w)?.on).filter(
      (k): k is string => typeof k === "string"
    );
    return [{ key, ...(title ? { title } : {}), on }];
  });
  return failed.flatMap((f) => {
    const o = rec(f);
    const key = str(o?.key);
    const opIndex = o?.opIndex;
    const errorClass = str(o?.errorClass) ?? "unknown";
    if (!o || !key || typeof opIndex !== "number") return [];
    const kindMissing = readKindMissingDetail(o.kindMissing);
    const providerRef = str(o.providerRef);
    const title = str(o.title);
    return [
      {
        key,
        opIndex,
        ...(title ? { title } : {}),
        errorClass,
        reason: str(o.reason) ?? "",
        fixes: deriveMemberFixes({
          errorClass,
          ...(kindMissing ? { kindMissing } : {}),
          ...(providerRef ? { providerRef } : {}),
        }),
        waiting: waiting
          .filter((w) => w.on.includes(key))
          .map(({ key: k, title: t }) => ({
            key: k,
            ...(t ? { title: t } : {}),
          })),
      },
    ];
  });
}

/**
 * What a capture that applied part of itself answers its approver: how much
 * landed, what needs the person (each failed member with the fix to offer
 * first) and how many links wait. The receipt says it in the person's words
 * ("1 of 5 filed · 1 needs you: make Source usable in Content OS").
 */
export interface ProposalPartialApply {
  /** Every item of the request. */
  total: number;
  /** Items that landed, now or in an earlier attempt. */
  filed: number;
  needsYou: Array<{
    key: string;
    title?: string;
    errorClass: string;
    fix?: MemberFix;
  }>;
  /** Links waiting for one of those items. */
  waiting: number;
}

/** {@link ProposalPartialApply} from a request's `data` (null when none). */
export function partialApplyOf(data: unknown): ProposalPartialApply | null {
  const m = rec(rec(data)?.materialized);
  const total = m?.opCount;
  if (!m || typeof total !== "number" || total <= 0) return null;
  const members = memberRepairsOf(data);
  if (members.length === 0) return null;
  const waiting = arr(m.waiting).length;
  const left =
    members.length + waiting + arr(m.notRun).length + arr(m.skipped).length;
  return {
    total,
    filed: Math.max(0, total - left),
    needsYou: members.map((member) => ({
      key: member.key,
      ...(member.title ? { title: member.title } : {}),
      errorClass: member.errorClass,
      ...(member.fixes[0] ? { fix: member.fixes[0] } : {}),
    })),
    waiting,
  };
}

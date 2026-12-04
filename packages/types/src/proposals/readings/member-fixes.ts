/**
 * The fixes of a capture's items that could not be filed (founder, 3 Dec
 * 2026: "instead of just text, it should propose user actions to fix
 * directly"), one model for every surface (wave 7 slice 6a).
 *
 * The pod says, per item, what a person can do (`proposals.repairOptions`
 * `members[].fixes`, backend `services/proposals/member-fixes.ts`): make the
 * kind usable in this space, file the item where the kind exists, create the
 * kind, or connect a service. A press of the first three sends
 * `proposals.repair` with its `member` arm (the person's own write: a grant, a
 * revision, a kind), then the surface approves the request again, which
 * files what failed and what waited; connecting a service opens the
 * connections.
 *
 * Pure and defensive: `repairOptions` is read by shape (the field is newer
 * than some clients' generated types). No words: each surface names a fix
 * from its own catalog, and offers only the fixes {@link memberFixAct} can
 * name. Moved from pod admin (`member-fix-model.ts`) on 4 Dec 2026.
 */

/** One fix as the pod offers it (`repairOptions.members[].fixes[]`). */
export interface MemberFixView {
  kind: "share_kind" | "file_elsewhere" | "create_kind" | "connect";
  kindName?: string;
  spaceId?: string;
  spaceName?: string;
  provider?: string;
}

/** What a press does: the pod fixes it (`proposals.repair` `member`), or the connections open. */
export type MemberFixAct =
  | {
      fix: "share_kind" | "file_elsewhere" | "create_kind";
      spaceId?: string;
    }
  | { connect: string };

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
const FIX_KINDS: readonly string[] = [
  "share_kind",
  "file_elsewhere",
  "create_kind",
  "connect",
];

/** `repairOptions.members` → item key → its fixes, in the pod's order. */
export function readMemberFixes(repair: unknown): Map<string, MemberFixView[]> {
  const out = new Map<string, MemberFixView[]>();
  const members = rec(repair)?.members;
  if (!Array.isArray(members)) return out;
  for (const m of members) {
    const key = str(rec(m)?.key);
    const fixes = rec(m)?.fixes;
    if (!key || !Array.isArray(fixes)) continue;
    out.set(
      key,
      fixes.flatMap((f) => {
        const o = rec(f);
        const kind = str(o?.kind);
        if (!o || !kind || !FIX_KINDS.includes(kind)) return [];
        const kindName = str(o.kindName);
        const spaceId = str(o.spaceId);
        const spaceName = str(o.spaceName);
        const provider = str(o.provider);
        return [
          {
            kind: kind as MemberFixView["kind"],
            ...(kindName ? { kindName } : {}),
            ...(spaceId ? { spaceId } : {}),
            ...(spaceName ? { spaceName } : {}),
            ...(provider ? { provider } : {}),
          },
        ];
      })
    );
  }
  return out;
}

/**
 * A fix a surface can name, with what pressing it does; a fix it cannot name
 * (a share without its kind or space, a connect without its service) is not
 * offered.
 */
export function memberFixAct(fix: MemberFixView): MemberFixAct | null {
  switch (fix.kind) {
    case "share_kind":
      return fix.kindName && fix.spaceName ? { fix: "share_kind" } : null;
    case "file_elsewhere":
      return fix.spaceName
        ? {
            fix: "file_elsewhere",
            ...(fix.spaceId ? { spaceId: fix.spaceId } : {}),
          }
        : null;
    case "create_kind":
      return fix.kindName ? { fix: "create_kind" } : null;
    case "connect":
      return fix.provider ? { connect: fix.provider } : null;
  }
}

/** The `proposals.repair` input of one member's fix, bound to the revision drawn. */
export function memberRepairInput(args: {
  proposalId: string;
  expectedRevision: number;
  key: string;
  act: Extract<MemberFixAct, { fix: string }>;
}): {
  proposalId: string;
  expectedRevision: number;
  set: Record<string, never>;
  member: {
    key: string;
    fix: "share_kind" | "file_elsewhere" | "create_kind";
    spaceId?: string;
  };
} {
  return {
    proposalId: args.proposalId,
    expectedRevision: args.expectedRevision,
    set: {},
    member: {
      key: args.key,
      fix: args.act.fix,
      ...(args.act.spaceId ? { spaceId: args.act.spaceId } : {}),
    },
  };
}

/**
 * The pod's answer to a member fix: `done` (approve now, with the revision it
 * names) or `sent_for_approval` (the person may not make it alone: it waits
 * as a request of its own). Null when unreadable.
 */
export function readMemberFixAnswer(
  answer: unknown
): { fixed: "done" | "sent_for_approval"; revision: number | null } | null {
  const a = rec(answer);
  const fixed = str(rec(a?.member)?.fixed);
  if (fixed !== "done" && fixed !== "sent_for_approval") return null;
  const revision =
    typeof a?.revision === "number" &&
    Number.isInteger(a.revision) &&
    a.revision >= 0
      ? a.revision
      : null;
  return { fixed, revision };
}

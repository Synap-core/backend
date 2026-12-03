/**
 * The fix buttons of a capture's items that could not be filed (founder,
 * 3 Dec 2026: "instead of just text, it should propose user actions to fix
 * directly").
 *
 * The pod says, per item, what a person can do (`proposals.repairOptions`
 * `members[].fixes`, `services/proposals/member-fixes.ts`): make the kind
 * usable in this space, file the item where the kind exists, create the kind,
 * or connect a service. This turns them into buttons. A press of the first
 * three sends `proposals.repair` `member` (the person's own write: a grant, a
 * revision, a kind), then the card approves the request again, which files
 * what failed and what waited; connecting a service opens the connections
 * settings.
 *
 * Pure: `repairOptions` is read by shape (the field is newer than some
 * clients' generated types).
 */

import { resolveServiceName } from "@synap-core/types/service-marks";
import { openIn } from "../../../lib/open-in";
import type { proposalPageT } from "./copy";

/** One fix as the pod offers it. */
export interface MemberFixView {
  kind: "share_kind" | "file_elsewhere" | "create_kind" | "connect";
  kindName?: string;
  spaceId?: string;
  spaceName?: string;
  provider?: string;
}

/** What a press does: the pod fixes it, or a page opens. */
export type FixAct =
  | {
      fix: "share_kind" | "file_elsewhere" | "create_kind";
      spaceId?: string;
    }
  | { href: string };

export interface FixButton {
  key: string;
  label: string;
  act: FixAct;
  /** The first fix the pod offers is the primary button. */
  primary: boolean;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;
const KINDS = ["share_kind", "file_elsewhere", "create_kind", "connect"];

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
        if (!o || !kind || !KINDS.includes(kind)) return [];
        return [
          {
            kind: kind as MemberFixView["kind"],
            ...(str(o.kindName) ? { kindName: str(o.kindName) } : {}),
            ...(str(o.spaceId) ? { spaceId: str(o.spaceId) } : {}),
            ...(str(o.spaceName) ? { spaceName: str(o.spaceName) } : {}),
            ...(str(o.provider) ? { provider: str(o.provider) } : {}),
          },
        ];
      })
    );
  }
  return out;
}

type T = ReturnType<typeof proposalPageT>;

/** The buttons for one item's fixes; a fix it cannot name is not drawn. */
export function fixButtons(fixes: MemberFixView[], t: T): FixButton[] {
  const buttons: FixButton[] = [];
  for (const fix of fixes) {
    const label =
      fix.kind === "share_kind" && fix.kindName && fix.spaceName
        ? t("fix.shareKind", { kind: fix.kindName, space: fix.spaceName })
        : fix.kind === "file_elsewhere" && fix.spaceName
          ? t("fix.fileElsewhere", { space: fix.spaceName })
          : fix.kind === "create_kind" && fix.kindName
            ? t("fix.createKind", { kind: fix.kindName })
            : fix.kind === "connect" && fix.provider
              ? t("fix.connect", { service: resolveServiceName(fix.provider) })
              : null;
    if (!label) continue;
    const act: FixAct =
      fix.kind === "connect"
        ? { href: openIn({ kind: "settings", section: "connectors" }).href }
        : {
            fix: fix.kind,
            ...(fix.kind === "file_elsewhere" && fix.spaceId
              ? { spaceId: fix.spaceId }
              : {}),
          };
    buttons.push({
      key: `${fix.kind}:${fix.spaceId ?? fix.provider ?? ""}`,
      label,
      act,
      primary: buttons.length === 0,
    });
  }
  return buttons;
}

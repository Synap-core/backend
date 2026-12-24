/**
 * The fix buttons of a capture's items that could not be filed (founder,
 * 3 Dec 2026: "instead of just text, it should propose user actions to fix
 * directly").
 *
 * Which fixes the pod offers, which of them can be named and what a press
 * does are the shared model (`readMemberFixes`, `memberFixAct`,
 * `@synap-core/types/proposals/readings`, moved there in wave 7 slice 6a).
 * This turns them into pod admin's buttons, labelled from the page's
 * catalog. Connecting a service has no button: pod admin has no page that
 * connects one for a filing yet, and a button must not lead nowhere.
 */

import {
  memberFixAct,
  type MemberFixView,
} from "@synap-core/types/proposals/readings";
import type { proposalPageT } from "./copy";

/** What a press does: the pod fixes it. */
export interface FixAct {
  fix: "share_kind" | "file_elsewhere" | "create_kind";
  spaceId?: string;
}

export interface FixButton {
  key: string;
  label: string;
  act: FixAct;
  /** The first fix the pod offers is the primary button. */
  primary: boolean;
}

type T = ReturnType<typeof proposalPageT>;

/** The buttons for one item's fixes; a fix it cannot name is not drawn. */
export function fixButtons(fixes: MemberFixView[], t: T): FixButton[] {
  const buttons: FixButton[] = [];
  for (const fix of fixes) {
    const shared = memberFixAct(fix);
    if (!shared || "connect" in shared) continue;
    const label =
      fix.kind === "share_kind"
        ? t("fix.shareKind", { kind: fix.kindName!, space: fix.spaceName! })
        : fix.kind === "file_elsewhere"
          ? t("fix.fileElsewhere", { space: fix.spaceName! })
          : t("fix.createKind", { kind: fix.kindName! });
    buttons.push({
      key: `${fix.kind}:${fix.spaceId ?? ""}`,
      label,
      act: shared,
      primary: buttons.length === 0,
    });
  }
  return buttons;
}

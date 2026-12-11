"use client";

/**
 * An agent's role, as a chip that opens its home in Permissions (polish rule
 * 5: one home per object; everywhere else a read-only chip that opens it).
 *
 * It reads the holder's one access reading (`useHolderAccess`, the query the
 * page shares with every other access mark): the role the pod names for it
 * (`reading.role`, a built-in role matched by value or a pod role by lineage)
 * when it serves one; until then, the access state as the chip's word
 * ("Limited", "Full access"), never a guess. A read the viewer may not make
 * draws nothing; a failed read draws "Couldn’t read", never "no role".
 */

import { LockKeyhole } from "lucide-react";
import Link from "next/link";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  notTheirs,
  useHolderAccess,
  type HolderRef,
} from "../../../_lib/access/access-summary";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { stateChip } from "../../../_lib/access/access-view";
import { toneTextClass } from "../../../_lib/tone";
import { agentRoleHref, readingRole, type ReadingWithRole } from "./agent-role";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function AgentRoleChip({ holder }: { holder: HolderRef }) {
  const t = useT(CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const read = useHolderAccess(holder);
  if (read.isLoading)
    return (
      <span
        aria-busy
        className="h-5 w-20 rounded-md bg-foreground/[0.06] shimmer-pulse"
      />
    );
  if (notTheirs(read.error)) return null;
  const reading = read.data as ReadingWithRole | undefined;
  if (read.error || !reading) {
    const chip = stateChip(ta, "unread");
    return (
      <span className={`text-[12px] ${toneTextClass("warning")}`}>
        {chip.label}
      </span>
    );
  }
  const role = readingRole(reading);
  const word = role?.name ?? stateChip(ta, reading.state).label;
  return (
    <Link
      href={agentRoleHref(role)}
      aria-label={t("role.open", { role: word })}
      className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-[12px] text-foreground/80 ring-1 ring-inset ring-foreground/12 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <LockKeyhole aria-hidden className="h-3 w-3 text-foreground/50" />
      {word}
    </Link>
  );
}

"use client";

/**
 * An agent's role, as a chip that opens its home in Permissions › Roles
 * (polish rule 5: one home per object; everywhere else a read-only chip that
 * opens it). The role and its words are Permissions' (`heldRoleLabel`,
 * `roleHref`, lane W3): "Normal" here is "Normal" there, a built-in role
 * held by value included; a role it was given and that has moved since
 * keeps its name, "Normal · customised" or "Normal · narrowed" (T2); only a
 * custom one held by value says "Same access as …". Access that equals no
 * role reads "Custom" and opens the roles list. Nothing known draws nothing.
 */

import { LockKeyhole } from "lucide-react";
import Link from "next/link";
import { navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { heldRoleLabel, roleHref, roleLine } from "../../../_lib/access/roles";
import { DoorChip } from "../../../_lib/object/door-chip";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { andList, areaWord } from "../../../_lib/access/access-view";
import { useRolesData } from "../../permissions/_lib/use-roles";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import type { AgentRoleFace, AgentRolesRead } from "./agent-role";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/**
 * The pod's roles and who holds each, as Permissions reads them
 * (`useRolesData`: `grantRoles.list` + `grantRoles.holders`). `null` while
 * either is read, or when one failed: a role is never claimed from half an
 * answer.
 */
export function useAgentRoles(): AgentRolesRead | null {
  const { roles, stored, held } = useRolesData({ people: false });
  if (!stored.data || !held.data) return null;
  return { roles, holders: held.data.roles, scope: held.data.scope };
}

export function AgentRoleChip({
  face,
  href: door,
  className = "inline-flex",
}: {
  face: AgentRoleFace;
  /** Where it opens instead of the role's page (a row about one agent's access). */
  href?: string;
  /** Its display (a list row hides it on a phone: `hidden sm:inline-flex`). */
  className?: string;
}) {
  const t = useT(CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  if (face.kind === "none") return null;
  const word =
    face.kind === "role"
      ? heldRoleLabel(tr, face.held, face.role)
      : tr("role.origin.custom");
  const href =
    door ??
    (face.kind === "role" ? roleHref(face.role.id) : navHref("permRoles"));
  return (
    <DoorChip
      href={href}
      Icon={LockKeyhole}
      label={word}
      ariaLabel={door ? undefined : t("role.open", { role: word })}
      className={className}
    />
  );
}

/**
 * The role at the top of May do, inside its card (`AccessPanel`'s `lead`):
 * its name (a door to its page in Permissions › Roles) and one line of what
 * it allows (`roleLine`, the words Permissions uses). The card's Change, its
 * areas and what it may never do follow: the role is said once.
 */
export function AgentRoleLead({ face }: { face: AgentRoleFace }) {
  const tr = useT(ROLES_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  if (face.kind === "none") return null;
  const name =
    face.kind === "role"
      ? heldRoleLabel(tr, face.held, face.role)
      : tr("role.origin.custom");
  const line =
    face.kind === "role"
      ? roleLine(tr, face.role, {
          area: (id) => areaWord(ta, id),
          and: (items) => andList(ta, items),
        })
      : null;
  return (
    <div className="flex items-center gap-3" data-agent-role="">
      <span
        aria-hidden
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-content3 text-foreground/80"
      >
        <LockKeyhole className="h-4 w-4" strokeWidth={1.75} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <Link
          href={
            face.kind === "role" ? roleHref(face.role.id) : navHref("permRoles")
          }
          className="self-start text-[13px] font-medium text-foreground hover:underline"
        >
          {name}
        </Link>
        {line && <span className="text-[12px] text-foreground/65">{line}</span>}
      </div>
    </div>
  );
}

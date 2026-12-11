"use client";

/**
 * An agent's role, as a chip that opens its home in Permissions › Roles
 * (polish rule 5: one home per object; everywhere else a read-only chip that
 * opens it). The role and its words are Permissions' (`heldRoleLabel`,
 * `roleHref`, lane W3): "Standard" here is "Standard" there, and an agent
 * with only the same access says "Same access as Standard". Access that
 * equals no role reads "Custom" and opens the roles list. Nothing known
 * draws nothing.
 */

import { LockKeyhole } from "lucide-react";
import Link from "next/link";
import { navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { heldRoleLabel, roleHref, roleLine } from "../../../_lib/access/roles";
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
  className = "inline-flex",
}: {
  face: AgentRoleFace;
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
    face.kind === "role" ? roleHref(face.role.id) : navHref("permRoles");
  return (
    <Link
      href={href}
      aria-label={t("role.open", { role: word })}
      className={`${className} h-6 items-center gap-1 rounded-md px-2 text-[12px] text-foreground/80 ring-1 ring-inset ring-foreground/12 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      <LockKeyhole aria-hidden className="h-3 w-3 text-foreground/50" />
      {word}
    </Link>
  );
}

/**
 * The role at the top of May do: its name (a door to its page in
 * Permissions › Roles) and one line of what it allows (`roleLine`, the words
 * Permissions uses). The areas and the Change door follow (`AccessPanel`).
 */
export function AgentRoleSummary({ face }: { face: AgentRoleFace }) {
  const t = useT(CATALOGS);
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
    <section className="flex flex-col gap-2">
      <h3 className="text-[12px] font-medium text-foreground">
        {t("role.title")}
      </h3>
      <div className="flex items-center gap-3 rounded-lg px-3 py-3 ring-1 ring-inset ring-foreground/10">
        <span
          aria-hidden
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-content3 text-foreground/80"
        >
          <LockKeyhole className="h-4 w-4" strokeWidth={1.75} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <Link
            href={
              face.kind === "role"
                ? roleHref(face.role.id)
                : navHref("permRoles")
            }
            className="self-start text-[13px] font-medium text-foreground hover:underline"
          >
            {name}
          </Link>
          {line && (
            <span className="text-[12px] text-foreground/65">{line}</span>
          )}
        </div>
      </div>
    </section>
  );
}

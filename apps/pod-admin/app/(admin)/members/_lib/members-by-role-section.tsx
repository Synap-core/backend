"use client";

/**
 * People — every human with at least one space membership, deduped, grouped
 * under their POD role, or their role in the chosen space (D4). A reader who
 * may not read pod roles (a member) gets one plain list. A row opens the
 * person's page.
 */

import { CircleUser } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { resolveMemberRoleLabel } from "@synap-core/types/vocabulary";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { filterBySearch } from "../../components/list-search";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { podRoleName } from "../../../_lib/access/roles";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import { en, fr } from "../../components/copy";
import { en as peopleEn, fr as peopleFr } from "./copy";
import {
  groupByRole,
  MEMBER_ROLES,
  POD_ROLES,
  type PodMember,
} from "./helpers";
import type { PodRole } from "./use-pod-roles";

const CATALOGS = { en, fr };
const PEOPLE_CATALOGS = { en: peopleEn, fr: peopleFr };

export function MembersByRoleSection({
  members,
  bySpace,
  podRoleOf,
  isLoading,
  isError,
  onRetry,
  onOpenMember,
  actions,
  lead,
}: {
  members: PodMember[];
  /** The members are one space's, each under the role held there. */
  bySpace: boolean;
  /** Pod roles, when the reader may read them and they are read. */
  podRoleOf?: (userId: string) => PodRole | null;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  /** Absent for a member: their rows are read-only (Lane M). */
  onOpenMember?: (member: PodMember) => void;
  actions?: ReactNode;
  /** Rows above the groups (the waiting change of owner). */
  lead?: ReactNode;
}) {
  const t = useT(CATALOGS);
  const tp = useT(PEOPLE_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const locale = useConsoleLocale();
  const search = useDebouncedQuery();
  const found = useMemo(
    () =>
      filterBySearch(members, search.query, (m) => [
        m.name,
        m.email,
        ...m.workspaces.map((w) => w.name),
      ]),
    [members, search.query]
  );
  const groups: Array<{
    key: string;
    label: string | null;
    members: PodMember[];
  }> = bySpace
    ? groupByRole(found, MEMBER_ROLES, (m) => m.primaryRole).map((g) => ({
        key: g.role,
        label: resolveMemberRoleLabel(g.role, locale),
        members: g.members,
      }))
    : podRoleOf
      ? groupByRole(found, POD_ROLES, (m) => podRoleOf(m.id) ?? "member").map(
          (g) => ({
            key: g.role,
            label: podRoleName(tr, g.role, locale),
            members: g.members,
          })
        )
      : [{ key: "all", label: null, members: found }];
  const grouped = bySpace || Boolean(podRoleOf);

  return (
    <SectionCard
      title={tp(grouped ? "list.title" : "list.title.all")}
      hint={
        grouped ? tp(bySpace ? "list.hint.space" : "list.hint.pod") : undefined
      }
      count={isLoading || isError ? undefined : members.length}
      actions={actions}
    >
      {isLoading ? (
        <ResourceRowSkeleton count={3} />
      ) : isError ? (
        <ResourceRowError
          message="Couldn't load workspace members."
          onRetry={onRetry}
        />
      ) : members.length === 0 ? (
        <ResourceRowEmpty message="No workspace members yet." />
      ) : (
        <div className="flex flex-col gap-3">
          <ListSearch
            value={search.input}
            onChange={search.setInput}
            label={t("listSearch.members")}
          />
          {lead}
          {found.length === 0 && (
            <ResourceRowEmpty
              message={t("listSearch.none", { query: search.query })}
            />
          )}
          {groups.map((group) => (
            <div key={group.key} className="flex flex-col">
              {group.label ? (
                <div className="px-3 pb-1 pt-2 type-label font-medium uppercase tracking-wider text-foreground/65">
                  {group.label} · {group.members.length}
                </div>
              ) : null}
              <div className="-mx-2 divide-y divide-foreground/[0.05]">
                {group.members.map((m) => (
                  <div
                    key={m.id}
                    data-row-id={m.id}
                    className="rounded-md transition-shadow"
                  >
                    <ResourceRow
                      Icon={CircleUser}
                      primary={m.name ?? m.email}
                      secondary={tp("list.in", {
                        email: m.email,
                        n: m.workspaceCount,
                      })}
                      onSelect={
                        onOpenMember ? () => onOpenMember(m) : undefined
                      }
                    />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

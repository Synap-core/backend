"use client";

/**
 * Roles — what someone may do, by name (founder, 10–11 Dec 2026; preview
 * `pm-roles`, `pm-roles-empty`). One table, the seven areas once as column
 * headers:
 *
 *   Built-in, for agents   the pod's presets (Standard first), fixed
 *   Custom                 the roles made here (`grantRoles.list`), each
 *                          editable on its page; none yet: an INVITE to
 *                          duplicate Standard
 *   For people             Owner, Admin, Editor, Viewer: a separate system
 *                          (their spaces' roles), read-only, opening People
 *
 * One filter chip, For (All · Agents · People, `?for=`). The one primary,
 * New role, creates the role and lands on its page (no wizard). Who holds a
 * role is drawn only where today's data proves it (`roles.ts`); a failed
 * read is said, never drawn as "no one".
 */

import { Button } from "@heroui/react";
import { Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo, type ReactNode } from "react";
import type { GrantRole } from "@synap-core/types/grants";
import { resolveMemberRoleLabel } from "@synap-core/types/vocabulary";
import { navHref } from "../../../../lib/console-nav";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { andList, areaWord } from "../../../_lib/access/access-view";
import { HolderStack } from "../../../_lib/access/holder-stack";
import { ROLES_CATALOGS } from "../../../_lib/access/roles-copy";
import {
  STANDARD_ROLE_ID,
  builtInRoles,
  isBuiltInRole,
  roleHref,
  roleLevels,
  roleLine,
  roleName,
} from "../../../_lib/access/roles";
import { FilterChip, ListToolbar } from "../../components/list-page";
import {
  PageFallback,
  PageHeader,
  PageShell,
} from "../../components/page-header";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { PERMISSIONS_CATALOGS } from "../_lib/copy";
import { RolesTable, type RolesTableGroup } from "../_lib/roles-table";
import { useCreateRole } from "../_lib/use-create-role";
import { RoleHoldersMark } from "../_lib/role-holders";
import { useRolesData } from "../_lib/use-roles";

const FOR_PARAM = "for";
type ForFilter = "agents" | "people";
const FOR_VALUES: readonly ForFilter[] = ["agents", "people"];

export default function RolesPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <RolesInner />
    </Suspense>
  );
}

function RolesInner() {
  const t = useT(PERMISSIONS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const params = useSearchParams();
  const asked = params.get(FOR_PARAM);
  const forWho: ForFilter | null = FOR_VALUES.find((v) => v === asked) ?? null;
  const words = useMemo(
    () => ({
      area: (id: Parameters<typeof areaWord>[1]) => areaWord(ta, id),
      and: (items: string[]) => andList(ta, items),
    }),
    [ta]
  );
  const {
    stored,
    held,
    members,
    custom,
    roles,
    holders,
    canManage,
    meta,
    people,
  } = useRolesData({ people: forWho !== "agents" });
  const newRole = useCreateRole(roles);

  const agentHolders = (role: GrantRole): ReactNode => (
    <RoleHoldersMark
      entry={holders.get(role.id)}
      isLoading={held.isLoading}
      isError={held.isError}
      max={3}
      withCount={false}
    />
  );

  const agentRow = (role: GrantRole) => ({
    key: role.id,
    name: roleName(tr, role),
    // Its group already says Custom: only a role seen by its maker alone is
    // marked (the exception).
    tag:
      !isBuiltInRole(role) && meta.get(role.id)?.scope === "person"
        ? tr("role.origin.mine")
        : null,
    line: roleLine(tr, role, words),
    levels: roleLevels(role),
    href: roleHref(role.id),
    holders: agentHolders(role),
  });

  const standard = builtInRoles().find((r) => r.id === STANDARD_ROLE_ID);
  const groups: RolesTableGroup[] = [];
  if (forWho !== "people") {
    groups.push({
      key: "built-in",
      label: t("roles.group.builtIn"),
      rows: builtInRoles().map(agentRow),
    });
    // Custom roles belong to the pod: everyone sees them, admins make them.
    // None yet: an INVITE for whoever may make one, else nothing (OMIT).
    if (canManage || !stored.isSuccess || custom.length > 0)
      groups.push({
        key: "custom",
        label: t("roles.group.custom"),
        rows: stored.isSuccess ? custom.map(agentRow) : [],
        after: stored.isLoading ? (
          <ResourceRowSkeleton count={1} />
        ) : stored.isError ? (
          <ResourceRowError
            message={t("home.rolesFailed")}
            onRetry={() => void stored.refetch()}
          />
        ) : custom.length === 0 ? (
          // INVITE: the person can fill it themselves.
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-[13px] font-medium text-foreground">
                {t("roles.customEmpty.title")}
              </span>
              <span className="text-[12.5px] text-foreground/65">
                {t("roles.customEmpty.body")}
              </span>
            </div>
            {standard && canManage ? (
              <Button
                size="sm"
                radius="md"
                variant="flat"
                isLoading={newRole.isPending}
                onPress={() => newRole.run(standard)}
              >
                {t("roles.customEmpty.action")}
              </Button>
            ) : null}
          </div>
        ) : null,
      });
  }
  if (forWho !== "agents") {
    groups.push({
      key: "people",
      label: t("roles.group.people"),
      rows: members.isSuccess
        ? people.map((p) => ({
            key: `member:${p.role}`,
            name: resolveMemberRoleLabel(p.role, locale),
            line: tr(`role.member.${p.role}.line`),
            levels: p.levels,
            // A person's role is changed on the person, in People.
            href: navHref("members"),
            holders:
              p.holders.length === 0 ? (
                <span className="text-foreground/45">
                  {tr("role.holders.none")}
                </span>
              ) : (
                <HolderStack
                  max={3}
                  label={tr("role.holders.people", { n: p.holders.length })}
                  holders={p.holders.map((m) => ({
                    id: m.id,
                    name: m.name ?? m.email,
                    kind: "person" as const,
                  }))}
                />
              ),
          }))
        : [],
      after: members.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : members.isError ? (
        <ResourceRowError
          message={t("home.peopleFailed")}
          onRetry={() => void members.refetch()}
        />
      ) : (
        <span className="text-[12px] text-foreground/55">
          {t("roles.peopleReadOnly")}
        </span>
      ),
    });
  }

  const agentCount =
    builtInRoles().length + (stored.isSuccess ? custom.length : 0);
  return (
    <PageShell>
      <PageHeader title={t("roles.title")} />
      <ListToolbar
        filters={
          <FilterChip
            label={t("roles.filter.for")}
            allLabel={t("roles.filter.all")}
            param={FOR_PARAM}
            value={forWho}
            options={[
              {
                id: "agents",
                label: t("roles.filter.agents"),
                count: agentCount,
              },
              {
                id: "people",
                label: t("roles.filter.people"),
                count: people.length,
              },
            ]}
          />
        }
        primary={
          canManage ? (
            <Button
              size="md"
              color="primary"
              radius="md"
              startContent={<Plus className="h-4 w-4" />}
              isLoading={newRole.isPending}
              onPress={() => newRole.run()}
            >
              {t("home.newRole")}
            </Button>
          ) : undefined
        }
      />
      {held.isError && forWho !== "people" ? (
        // ONE failed read with its way back; the rows then draw no holders.
        <div className="mb-3">
          <ResourceRowError
            message={t("home.holdersFailed")}
            onRetry={() => void held.refetch()}
          />
        </div>
      ) : null}
      <RolesTable groups={groups} />
    </PageShell>
  );
}

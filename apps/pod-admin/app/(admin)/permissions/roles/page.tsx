"use client";

/**
 * Roles — what someone may do, by name (founder, 10–11 Dec 2026; preview
 * `pm-roles`, `pm-roles-empty`). The same grid as Who can do what, with role
 * rows only (founder, 22 Dec 2026: one grid), the seven areas once as column
 * headers; on a phone, a list:
 *
 *   Built-in, for agents   the pod's presets (Normal first), fixed
 *   Custom                 the roles made here (`grantRoles.list`), each
 *                          editable on its page; none yet: an INVITE to
 *                          duplicate Normal
 *   For people             the five default rows (Owner, Admin, Editor,
 *                          Viewer, Member) then the pod's own roles for
 *                          people, each a door to its page, where its
 *                          permissions edit (Owner's is fixed)
 *
 * Each section says its own loading, failed and empty state under its head.
 * Who holds a role is one mark, never a control: a row is the one door.
 *
 * One filter chip, For (All · Agents · People, `?for=`). The one primary,
 * New role, creates the role and lands on its page (no wizard). Who holds a
 * role is drawn only where today's data proves it (`roles.ts`); a failed
 * read is said, never drawn as "no one".
 */

import { Button } from "@heroui/react";
import { Plus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState, type ReactNode } from "react";
import {
  areaLevelsOfPermissions,
  describedPermissions,
  teamRoleBase,
} from "@synap-core/types/grants";
import type { GrantRole } from "@synap-core/types/grants";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { MD_UP, useMediaQuery } from "../../../../lib/use-media-query";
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
  podRoleName,
  podRoleLevels,
  type RolesT,
} from "../../../_lib/access/roles";
import { FilterChip, ListToolbar } from "../../components/list-page";
import {
  PageFallback,
  PageHeader,
  PageShell,
} from "../../components/page-header";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { AccessGrid } from "../../components/access-grid/access-grid";
import {
  roleOnlyRows,
  toggleFolded,
  type AccessGridRow,
  type RoleSection,
} from "../../components/access-grid/who-can-model";
import { PERMISSIONS_CATALOGS } from "../_lib/copy";
import { NewRoleDialog } from "../_lib/new-role-dialog";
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
    team,
    roles,
    holders,
    canManage,
    meta,
    people,
  } = useRolesData({ people: forWho !== "agents" });
  const newRole = useCreateRole([...roles, ...team]);
  const [naming, setNaming] = useState(false);
  const wide = useMediaQuery(MD_UP);
  const [folded, setFolded] = useState<Set<string>>(() => new Set());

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
  });
  const holderMarks = new Map<string, ReactNode>();
  const sections: RoleSection[] = [];
  if (forWho !== "people") {
    for (const role of [...builtInRoles(), ...custom])
      holderMarks.set(role.id, agentHolders(role));
    sections.push({
      key: "built-in",
      label: t("roles.group.builtIn"),
      roles: builtInRoles().map(agentRow),
    });
    const customNote: ReactNode[] = [];
    const standard = builtInRoles().find((r) => r.id === STANDARD_ROLE_ID);
    // Custom roles belong to the pod: everyone sees them, admins make them.
    // None yet: an INVITE for whoever may make one, else nothing (OMIT).
    if (stored.isLoading)
      customNote.push(<ResourceRowSkeleton key="custom" count={1} />);
    else if (stored.isError)
      customNote.push(
        <ResourceRowError
          key="custom"
          message={t("home.rolesFailed")}
          onRetry={() => void stored.refetch()}
        />
      );
    else if (custom.length === 0 && canManage)
      // INVITE: the person can fill it themselves.
      customNote.push(
        <div key="custom" className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="type-caption font-medium text-foreground">
              {t("roles.customEmpty.title")}
            </span>
            <span className="type-meta text-foreground/65">
              {t("roles.customEmpty.body")}
            </span>
          </div>
          {standard ? (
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
      );
    sections.push({
      key: "custom",
      label: t("roles.group.custom"),
      roles: stored.isSuccess ? custom.map(agentRow) : [],
      note: customNote.length > 0 ? <>{customNote}</> : undefined,
    });
  }
  if (forWho !== "agents") {
    // Who holds a default row, where the pod says so: a person's role over
    // the pod (`access.list`). A custom role's holders are not readable yet.
    const podHolders = new Map(people.map((p) => [p.role as string, p]));
    const teamRow = (r: (typeof team)[number]) => {
      const key = r.row.systemKey;
      const system = key !== null;
      const held = key ? podHolders.get(key) : undefined;
      if (held && members.isSuccess)
        holderMarks.set(
          `team:${r.id}`,
          held.holders.length === 0 ? (
            <span className="text-foreground/65">
              {tr("role.holders.none")}
            </span>
          ) : (
            // One mark, not a door per avatar: the row opens the role.
            <>
              <HolderStack
                max={3}
                label={tr("role.holders.people", { n: held.holders.length })}
                holders={held.holders.map((m) => ({
                  id: m.id,
                  name: m.name,
                  kind: "person" as const,
                }))}
              />
              <span>
                {tr("role.holders.people", { n: held.holders.length })}
              </span>
            </>
          )
        );
      // A role a person made reads with what it sets no limit on.
      const permissions = system
        ? r.grant.permissions
        : describedPermissions({
            permissions: r.grant.permissions,
            base: teamRoleBase(r.grant.permissions),
          });
      return {
        key: `team:${r.id}`,
        name: system ? podRoleName(tr, key, locale) : r.name,
        line: system
          ? defaultRoleLine(tr, key)
          : roleLine(tr, { ...r, grant: { ...r.grant, permissions } }, words),
        levels:
          key === "member"
            ? podRoleLevels("member")
            : areaLevelsOfPermissions(permissions),
        href: roleHref(r.id),
      };
    };
    // The roles for people: the five default rows, then the pod's own. One
    // list; a person is given one on their page (People).
    sections.push({
      key: "people",
      label: t("roles.group.people"),
      roles: stored.isSuccess ? team.map(teamRow) : [],
      note: stored.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : stored.isError ? (
        <ResourceRowError
          message={t("home.rolesFailed")}
          onRetry={() => void stored.refetch()}
        />
      ) : members.isError ? (
        <ResourceRowError
          message={t("home.peopleFailed")}
          onRetry={() => void members.refetch()}
        />
      ) : undefined,
    });
  }
  const rows = roleOnlyRows(sections, folded);
  const extra = (row: AccessGridRow) => holderMarks.get(row.key);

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
                count: stored.isSuccess ? team.length : undefined,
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
              onPress={() => setNaming(true)}
            >
              {t("home.newRole")}
            </Button>
          ) : undefined
        }
      />
      <NewRoleDialog
        isOpen={naming}
        onClose={() => setNaming(false)}
        onCreate={(who) => newRole.runFor(who)}
        isPending={newRole.isPending}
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
      {wide ? (
        <AccessGrid
          rows={rows}
          groupBy="role"
          onToggle={(key) => setFolded((f) => toggleFolded(f, key))}
          roleExtra={extra}
        />
      ) : (
        <RolesList sections={sections} holders={holderMarks} />
      )}
    </PageShell>
  );
}

/** What a default row allows, in one line. */
function defaultRoleLine(
  tr: RolesT,
  key: "owner" | "admin" | "editor" | "viewer" | "member"
): string {
  switch (key) {
    case "owner":
      return tr("role.pod.owner.line");
    case "admin":
      return tr("role.pod.admin.line");
    case "member":
      return tr("role.pod.member.line");
    case "editor":
      return tr("role.member.editor.line");
    case "viewer":
      return tr("role.member.viewer.line");
  }
}

/** The Roles grid on a phone: each section's roles as rows, each a door. */
function RolesList({
  sections,
  holders,
}: {
  sections: readonly RoleSection[];
  holders: ReadonlyMap<string, ReactNode>;
}) {
  const router = useRouter();
  return (
    <div className="flex flex-col gap-4">
      {sections
        .filter((s) => s.roles.length > 0 || s.note)
        .map((s) => (
          <section
            key={s.key}
            aria-label={s.label}
            className="flex flex-col gap-1"
          >
            <h3 className="px-1 type-meta font-medium text-foreground/80">
              {s.label}
            </h3>
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {s.roles.map((r) => {
                const href = r.href;
                return (
                  <ResourceRow
                    key={r.key}
                    wrap
                    primary={r.name}
                    secondary={r.tag ? `${r.tag} · ${r.line}` : r.line}
                    marks={holders.get(r.key)}
                    onSelect={href ? () => router.push(href) : undefined}
                  />
                );
              })}
            </div>
            {s.note ? <div className="px-1 pt-1">{s.note}</div> : null}
          </section>
        ))}
    </div>
  );
}

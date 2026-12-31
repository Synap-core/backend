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
 *                          duplicate Normal, in the group's own place
 *   For people             Owner, Admin, Member: a person's pod role, with
 *                          who holds it, read-only, opening People
 *   In a space             Owner, Admin, Editor, Viewer: what each allows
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
import type { GrantRole } from "@synap-core/types/grants";
import { resolveMemberRoleLabel } from "@synap-core/types/vocabulary";
import { navHref, personHref } from "../../../../lib/console-nav";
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
  spaceRoleViews,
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
import { useCreateRole } from "../_lib/use-create-role";
import { RoleHoldersMark } from "../_lib/role-holders";
import { useRolesData } from "../_lib/use-roles";

/** What a group with no role to draw says, wide (a row) and on a phone. */
interface SectionState {
  line: string;
  action?: ReactNode;
  node: ReactNode;
}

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
  // A group with no role to draw (loading, failed, none yet) says so in its
  // own place, never under the whole list.
  const states = new Map<string, SectionState>();
  if (forWho !== "people") {
    for (const role of [...builtInRoles(), ...custom])
      holderMarks.set(role.id, agentHolders(role));
    sections.push({
      key: "built-in",
      label: t("roles.group.builtIn"),
      roles: builtInRoles().map(agentRow),
    });
    sections.push({
      key: "custom",
      label: t("roles.group.custom"),
      roles: stored.isSuccess ? custom.map(agentRow) : [],
    });
    const standard = builtInRoles().find((r) => r.id === STANDARD_ROLE_ID);
    // Custom roles belong to the pod: everyone sees them, admins make them.
    // None yet: an INVITE for whoever may make one, else nothing (OMIT).
    if (stored.isLoading)
      states.set("custom", {
        line: t("roles.loading"),
        node: <ResourceRowSkeleton count={1} />,
      });
    else if (stored.isError) {
      const retry = () => void stored.refetch();
      states.set("custom", {
        line: t("home.rolesFailed"),
        action: (
          <Button size="sm" radius="md" variant="flat" onPress={retry}>
            {t("roles.retry")}
          </Button>
        ),
        node: (
          <ResourceRowError message={t("home.rolesFailed")} onRetry={retry} />
        ),
      });
    } else if (custom.length === 0 && canManage) {
      // INVITE: the person can fill it themselves.
      const action = standard ? (
        <Button
          size="sm"
          radius="md"
          variant="flat"
          isLoading={newRole.isPending}
          onPress={() => newRole.run(standard)}
        >
          {t("roles.customEmpty.action")}
        </Button>
      ) : null;
      states.set("custom", {
        line: t("roles.customEmpty.title"),
        action,
        node: (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="type-caption font-medium text-foreground">
                {t("roles.customEmpty.title")}
              </span>
              <span className="type-meta text-foreground/65">
                {t("roles.customEmpty.body")}
              </span>
            </div>
            {action}
          </div>
        ),
      });
    }
  }
  if (forWho !== "agents") {
    for (const p of members.isSuccess ? people : [])
      holderMarks.set(
        `pod:${p.role}`,
        p.holders.length === 0 ? (
          <span className="text-foreground/45">{tr("role.holders.none")}</span>
        ) : (
          <HolderStack
            max={3}
            label={tr("role.holders.people", { n: p.holders.length })}
            holders={p.holders.map((m) => ({
              id: m.id,
              name: m.name,
              kind: "person" as const,
              href: personHref(m.id),
            }))}
          />
        )
      );
    // People by their role over the pod; a person's role is changed on the
    // person, in People.
    sections.push({
      key: "people",
      label: t("roles.group.people"),
      roles: members.isSuccess
        ? people.map((p) => ({
            key: `pod:${p.role}`,
            name: podRoleName(tr, p.role, locale),
            line: tr(`role.pod.${p.role}.line`),
            levels: p.levels,
            href: navHref("members"),
          }))
        : [],
    });
    // What each role in a space allows. No holders: a person's role differs
    // from one space to the next.
    sections.push({
      key: "space",
      label: t("roles.group.space"),
      roles: spaceRoleViews().map((v) => ({
        key: `member:${v.role}`,
        name: resolveMemberRoleLabel(v.role, locale),
        line: tr(`role.member.${v.role}.line`),
        levels: v.levels,
        href: navHref("members"),
      })),
    });
    if (members.isLoading)
      states.set("people", {
        line: t("roles.loading"),
        node: <ResourceRowSkeleton count={2} />,
      });
    else if (members.isError) {
      const retry = () => void members.refetch();
      states.set("people", {
        line: t("home.peopleFailed"),
        action: (
          <Button size="sm" radius="md" variant="flat" onPress={retry}>
            {t("roles.retry")}
          </Button>
        ),
        node: (
          <ResourceRowError message={t("home.peopleFailed")} onRetry={retry} />
        ),
      });
    }
  }
  const rows = sections.flatMap((s): AccessGridRow[] => {
    const state = states.get(s.key);
    if (!state) return roleOnlyRows([s], folded);
    return [
      {
        key: s.key,
        isGroup: false,
        level: 1,
        kind: null,
        label: s.label,
        count: 0,
        holder: null,
        cells: null,
        role: { levels: null, href: null, line: state.line },
      },
    ];
  });
  for (const [key, state] of states)
    if (state.action) holderMarks.set(key, state.action);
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
                count: people.length + spaceRoleViews().length,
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
      {wide ? (
        <AccessGrid
          rows={rows}
          groupBy="role"
          onToggle={(key) => setFolded((f) => toggleFolded(f, key))}
          roleExtra={extra}
        />
      ) : (
        <RolesList sections={sections} holders={holderMarks} states={states} />
      )}
      {forWho !== "agents" && members.isSuccess ? (
        <p className="mt-3 type-meta text-foreground/55">
          {t("roles.peopleReadOnly")}
        </p>
      ) : null}
    </PageShell>
  );
}

/** The Roles grid on a phone: each section's roles as rows, each a door. */
function RolesList({
  sections,
  holders,
  states,
}: {
  sections: readonly RoleSection[];
  holders: ReadonlyMap<string, ReactNode>;
  states: ReadonlyMap<string, SectionState>;
}) {
  const router = useRouter();
  return (
    <div className="flex flex-col gap-4">
      {sections
        .filter((s) => s.roles.length > 0 || states.has(s.key))
        .map((s) => (
          <section
            key={s.key}
            aria-label={s.label}
            className="flex flex-col gap-1"
          >
            <h3 className="px-1 type-meta font-medium text-foreground/80">
              {s.label}
            </h3>
            {states.get(s.key)?.node}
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
          </section>
        ))}
    </div>
  );
}

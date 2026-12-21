"use client";

/**
 * Permissions — roles first (founder, 10–11 Dec 2026, variant A of the
 * approved preview, `pm-home-a`). The common question is "what does this
 * role allow, and who holds it", so the page answers it top-left; the full
 * grid (Who can do what, `/access`) is one click down in the header.
 *
 *   banner      the viewer's own Synap AI has no access yet: Connect with
 *               Standard (`synap-ai-banner.tsx`)
 *   agents      a card per role an agent can be given (built-in, then
 *               custom): its name, one line of what it allows, its holders
 *               where today's data proves them (an agent whose limits equal
 *               the role, `roles.ts`)
 *   people      the people's roles in use (a separate system, read-only):
 *               Owner, Admin, Editor, Viewer, from their spaces
 *   exceptions  Never · Asks first · Goes ahead, counted in one row, each a
 *               door to Exceptions filtered to it; then Limits and To review
 *
 * The one primary is New role: it creates the role (`grantRoles.create`,
 * no wizard) and lands on its page. Each section keeps its own read and its
 * own failed state; a failed read is never drawn as "no one".
 */

import { Button } from "@heroui/react";
import { Activity, ChevronRight, Gauge, Grid3x3, Plus } from "lucide-react";
import Link from "next/link";
import { Suspense, useEffect, useMemo, type ReactNode } from "react";
import type { GrantRole } from "@synap-core/types/grants";
import type { ActionRunMode } from "@synap-core/types/governance-rules";
import {
  resolveActionRunModeLabel,
  resolveMemberRoleLabel,
} from "@synap-core/types/vocabulary";
import { navHref } from "../../../lib/console-nav";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { ACCESS_CATALOGS } from "../../_lib/access/copy";
import { andList, areaWord } from "../../_lib/access/access-view";
import { HolderStack } from "../../_lib/access/holder-stack";
import { RoleHoldersMark } from "./_lib/role-holders";
import { ROLES_CATALOGS } from "../../_lib/access/roles-copy";
import {
  exceptionCounts,
  isBuiltInRole,
  roleHref,
  roleLine,
  roleName,
} from "../../_lib/access/roles";
import { MODE_ICON, MODE_TONE } from "../approvals/_lib/approval-line";
import { PageFallback, PageHeader, PageShell } from "../components/page-header";
import { ResourceRowError } from "../components/resource-row";
import { StatusPill } from "../components/status-pill";
import { PERMISSIONS_CATALOGS } from "./_lib/copy";
import { ROLE_GRID, RoleCard } from "./_lib/role-card";
import { SynapAiBanner } from "./_lib/synap-ai-banner";
import { useCreateRole } from "./_lib/use-create-role";
import { useRolesData } from "./_lib/use-roles";

/** The order the exceptions are counted in: the strongest first. */
const MODES: readonly ActionRunMode[] = ["never", "ask", "auto"];

export default function PermissionsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <PermissionsInner />
    </Suspense>
  );
}

function PermissionsInner() {
  const t = useT(PERMISSIONS_CATALOGS);
  const tr = useT(ROLES_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const words = useMemo(
    () => ({
      area: (id: Parameters<typeof areaWord>[1]) => areaWord(ta, id),
      and: (items: string[]) => andList(ta, items),
    }),
    [ta]
  );
  const { stored, held, members, roles, holders, canManage, meta, people } =
    useRolesData();
  const rules = trpc.governanceRules.listAll.useQuery(undefined, {
    staleTime: 30_000,
  });
  const limits = trpc.governanceCeilings.list.useQuery(
    { workspaceId: [] },
    { staleTime: 30_000 }
  );
  useEffect(() => {
    if (rules.error) redirectToLoginIfUnauthorized(rules.error);
  }, [rules.error]);
  const newRole = useCreateRole(roles);

  const counts = useMemo(
    () => exceptionCounts(rules.data?.rules ?? []),
    [rules.data]
  );
  const peopleInUse = people.filter((p) => p.holders.length > 0);

  const holdersOf = (role: GrantRole) => (
    <RoleHoldersMark
      entry={holders.get(role.id)}
      isLoading={held.isLoading}
      isError={held.isError}
    />
  );

  return (
    <PageShell>
      <PageHeader
        title={t("home.title")}
        actions={
          <>
            <Button
              as={Link}
              href={navHref("whoCan")}
              size="sm"
              variant="flat"
              radius="md"
              startContent={<Grid3x3 className="h-3.5 w-3.5" />}
            >
              {t("home.whoCan")}
            </Button>
            {canManage ? (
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
            ) : null}
          </>
        }
      />

      <SynapAiBanner />

      <Section
        title={t("home.agents")}
        count={stored.isSuccess ? roles.length : null}
        door={{ href: navHref("permRoles"), label: t("home.allRoles") }}
      >
        {held.isError ? (
          // ONE failed read for the section, with its way back: the cards
          // then draw no holders (never "No one", never a line per card).
          <ResourceRowError
            message={t("home.holdersFailed")}
            onRetry={() => void held.refetch()}
          />
        ) : null}
        <div className={ROLE_GRID}>
          {roles.map((role) => (
            <RoleCard
              key={role.id}
              href={roleHref(role.id)}
              name={roleName(tr, role)}
              tag={
                isBuiltInRole(role)
                  ? null
                  : meta.get(role.id)?.scope === "person"
                    ? tr("role.origin.mine")
                    : tr("role.origin.custom")
              }
              line={roleLine(tr, role, words)}
              holders={holdersOf(role)}
            />
          ))}
        </div>
        {stored.isError ? (
          <ResourceRowError
            message={t("home.rolesFailed")}
            onRetry={() => void stored.refetch()}
          />
        ) : null}
      </Section>

      <Section
        title={t("home.people")}
        countLabel={
          members.isSuccess
            ? t("home.people.inUse", { n: peopleInUse.length })
            : null
        }
      >
        {members.isError ? (
          <ResourceRowError
            message={t("home.peopleFailed")}
            onRetry={() => void members.refetch()}
          />
        ) : members.isSuccess ? (
          <div className={ROLE_GRID}>
            {peopleInUse.map((p) => {
              const label = tr("role.holders.people", { n: p.holders.length });
              return (
                <RoleCard
                  key={p.role}
                  // A person's role is changed in People, on the person.
                  href={navHref("members")}
                  name={resolveMemberRoleLabel(p.role, locale)}
                  line={tr(`role.member.${p.role}.line`)}
                  holders={
                    <>
                      <HolderStack
                        label={label}
                        holders={p.holders.map((m) => ({
                          id: m.id,
                          name: m.name ?? m.email,
                          kind: "person" as const,
                        }))}
                      />
                      <span>{label}</span>
                    </>
                  }
                />
              );
            })}
          </div>
        ) : null}
      </Section>

      <Section
        title={t("home.exceptions")}
        count={rules.isSuccess ? rules.data.rules.length : null}
        door={{ href: navHref("approvals"), label: t("home.allExceptions") }}
      >
        {rules.isError ? (
          <ResourceRowError
            message={t("home.exceptionsFailed")}
            onRetry={() => void rules.refetch()}
          />
        ) : (
          // One row of counted verdicts, each a door to Exceptions filtered.
          <div className="flex flex-wrap items-center gap-2">
            {MODES.map((mode) => {
              const Icon = MODE_ICON[mode];
              return (
                <Link
                  key={mode}
                  href={navHref("approvals", { verdict: VERDICT_OF[mode] })}
                  className="inline-flex min-h-9 items-center gap-2 rounded-xl bg-foreground/[0.04] py-1.5 pl-1.5 pr-3 ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-foreground/[0.07] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <StatusPill
                    kind={MODE_TONE[mode]}
                    label={resolveActionRunModeLabel(mode, locale)}
                    icon={Icon}
                  />
                  <span className="text-[14px] font-medium tabular-nums text-foreground">
                    {rules.isSuccess ? counts[mode] : "–"}
                  </span>
                </Link>
              );
            })}
          </div>
        )}
        <div className="mt-3 flex flex-col divide-y divide-foreground/[0.06] rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10">
          <DoorRow
            href={navHref("writeLimits")}
            icon={<Gauge className="h-4 w-4" />}
            label={t("home.limits")}
            value={
              limits.isSuccess
                ? t("home.limits.count", { n: limits.data.ceilings.length })
                : null
            }
          />
          {limits.isError ? (
            <div className="px-4 py-1.5">
              <ResourceRowError
                compact
                message={t("home.limitsFailed")}
                onRetry={() => void limits.refetch()}
              />
            </div>
          ) : null}
          <DoorRow
            href={navHref("calibration")}
            icon={<Activity className="h-4 w-4" />}
            label={t("home.calibration")}
            value={null}
          />
        </div>
      </Section>
    </PageShell>
  );
}

const VERDICT_OF: Record<ActionRunMode, string> = {
  never: "deny",
  ask: "propose",
  auto: "auto",
};

function Section({
  title,
  count,
  countLabel,
  door,
  children,
}: {
  title: string;
  count?: number | null;
  countLabel?: string | null;
  door?: { href: string; label: string };
  children: ReactNode;
}) {
  const tally =
    countLabel ?? (count != null && count > 0 ? String(count) : null);
  return (
    <section aria-label={title} className="mb-8 flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="flex items-baseline gap-1.5 text-[14px] font-medium tracking-tight text-foreground">
          {title}
          {tally ? (
            <span className="text-[13px] tabular-nums text-foreground/45">
              {tally}
            </span>
          ) : null}
        </h2>
        {door ? (
          <Link
            href={door.href}
            className="text-[12.5px] text-foreground/70 underline-offset-2 hover:text-foreground hover:underline"
          >
            {door.label}
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function DoorRow({
  href,
  icon,
  label,
  value,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  value: string | null;
}) {
  return (
    <Link
      href={href}
      className="flex min-h-11 items-center gap-3 px-4 py-2.5 text-[13px] text-foreground transition-colors hover:bg-foreground/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
    >
      <span aria-hidden className="text-foreground/55">
        {icon}
      </span>
      <span className="flex-1">{label}</span>
      {value ? (
        <span className="text-[12.5px] text-foreground/60">
          {value}
        </span>
      ) : null}
      <ChevronRight aria-hidden className="h-4 w-4 text-foreground/40" />
    </Link>
  );
}

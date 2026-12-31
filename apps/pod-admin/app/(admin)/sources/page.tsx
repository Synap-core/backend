"use client";

/**
 * Sources: ONE list of the pod's connections (`_lib/sources-list.tsx`, plan
 * 49858f11 slice U1), with the one section that is not a connection: where the
 * pod may call. Its per-skill hosts are not on Security › Network (which holds
 * the pod-wide list only), so it stays here until they have a home.
 */

import Link from "next/link";
import { ArrowUpRight, Globe } from "lucide-react";
import { Suspense } from "react";
import { trpc } from "../../../lib/trpc";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import { useT } from "../../../lib/i18n/locale-provider";
import { objectPage } from "../../_lib/object/content/markdown-model";
import { PageFallback } from "../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { SectionCard } from "../components/section-card";
import { useConsoleRole } from "../components/side-nav-role";
import { REACH_CATALOGS } from "./_lib/reach-copy";
import { SourcesList } from "./_lib/sources-list";
import { TeamToolsSection } from "./_lib/team-tools-section";

export default function SourcesPage() {
  // "Where the pod may call" reads admin doors (`govConfig.*`): a member's
  // page is their own sources only.
  const isAdmin = useConsoleRole() === "admin";
  // The list reads its filters from the address (`useSearchParams`): wrap in
  // Suspense per Next 16's App Router contract.
  return (
    <Suspense fallback={<PageFallback />}>
      <SourcesList
        footer={
          isAdmin ? (
            <div className="flex flex-col gap-8">
              <TeamToolsSection />
              <WhereThePodMayCallSection />
            </div>
          ) : undefined
        }
      />
    </Suspense>
  );
}

// ─── 4. Where the pod may call ───────────────────────────────────────

/**
 * The hosts outside the pod that tools may call: the pod-wide list
 * (`govConfig.allowedHosts`, managed in Security › Network) and each skill's
 * own declared list (`govConfig.skillHosts`). Two reads, each with its own
 * loading, failed and empty state: one failing never blanks the other.
 */
function WhereThePodMayCallSection() {
  const t = useT(REACH_CATALOGS);
  const podWide = trpc.govConfig.allowedHosts.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  const bySkill = trpc.govConfig.skillHosts.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });

  useReauthOnUnauthorized(podWide.error, bySkill.error);

  const podHosts = (podWide.data?.hosts ?? []).map((h) => h.host);
  const skills = bySkill.data?.skills ?? [];

  return (
    <SectionCard
      title={t("hosts.title")}
      hint={t("hosts.hint")}
      actions={
        <Link
          href="/security?section=network"
          className="inline-flex items-center gap-0.5 type-meta font-medium text-primary underline-offset-2 hover:underline"
        >
          {t("hosts.manage")}
          <ArrowUpRight className="h-3 w-3" aria-hidden />
        </Link>
      }
    >
      <div className="divide-y divide-foreground/[0.05] rounded-lg bg-foreground/[0.02] ring-1 ring-inset ring-foreground/10">
        {podWide.isLoading ? (
          <ResourceRowSkeleton count={1} />
        ) : podWide.isError ? (
          <ResourceRowError
            message={t("hosts.podWideFailed")}
            onRetry={() => void podWide.refetch()}
          />
        ) : podHosts.length === 0 ? (
          <ResourceRowEmpty message={t("hosts.podWideEmpty")} />
        ) : (
          <HostLine label={t("hosts.podWide")} hosts={podHosts} />
        )}

        {/* A skill that declares no host is not listed: absence says zero. */}
        {bySkill.isLoading ? (
          <ResourceRowSkeleton count={1} />
        ) : bySkill.isError ? (
          <ResourceRowError
            message={t("hosts.skillsFailed")}
            onRetry={() => void bySkill.refetch()}
          />
        ) : (
          skills.map((skill) => (
            <HostLine
              key={skill.skillId}
              label={t("hosts.skill", { name: skill.name })}
              href={objectPage("skill", skill.skillId)}
              hosts={skill.hosts}
            />
          ))
        )}
      </div>
      {bySkill.data?.truncated && (
        <p className="mt-3 type-meta text-foreground/65">
          {t("hosts.skillsTruncated", { n: skills.length })}
        </p>
      )}
    </SectionCard>
  );
}

function HostLine({
  label,
  hosts,
  href,
}: {
  label: string;
  hosts: string[];
  href?: string | null;
}) {
  return (
    <div className="flex items-start gap-3 px-3 py-2.5">
      <Globe
        className="mt-0.5 h-4 w-4 shrink-0 text-foreground/65"
        strokeWidth={1.75}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {href ? (
          <Link
            href={href}
            className="type-meta font-medium text-foreground underline-offset-2 hover:underline"
          >
            {label}
          </Link>
        ) : (
          <span className="type-meta font-medium text-foreground">{label}</span>
        )}
        <span className="flex flex-wrap gap-1">
          {hosts.map((host) => (
            <code
              key={host}
              className="rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono type-label text-foreground/85"
            >
              {host}
            </code>
          ))}
        </span>
      </div>
    </div>
  );
}

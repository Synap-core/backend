"use client";

/**
 * Know-how › Personalities — ways of working any agent can take on (founder,
 * 10 Dec 2026): one card each, its name, its one-line purpose, and the
 * skills and rules it carries as marks. It never changes access (said once,
 * on its page). Today's `personalities` rows (`personalities.list`: the
 * pod-wide ones and the reader's own; archived ones are never listed).
 *
 * How many agents hold each is a mark on its card (`personalities.usedBy`,
 * lane W5a, backend#1848); its page lists them and the playbook steps that
 * name it.
 */

import { Bot } from "lucide-react";
import { useMemo } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { GALLERY_GRID, GalleryCard } from "../../components/gallery-card";
import { ListCard, PageHeader } from "../../components/list-page";
import { PageShell } from "../../components/page-header";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS } from "../_lib/copy";
import {
  livePersonalities,
  personalityHref,
  personalityParts,
  type KnowhowSkillSource,
} from "../_lib/knowhow-model";
import { PersonalityIcon, RuleIcon, SkillIcon } from "../_lib/knowhow-parts";

export default function PersonalitiesPage() {
  const t = useT(KNOWHOW_CATALOGS);
  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const skills = useAllSkills();
  const rows = useMemo(
    () => livePersonalities(personalities.data?.personalities ?? []),
    [personalities.data]
  );
  const known = skills.skills as readonly KnowhowSkillSource[] | null;
  // Who holds each (lane W5a's `personalities.usedBy`), one read per card.
  const usage = trpc.useQueries((q) =>
    rows.map((p) =>
      q.personalities.usedBy(
        { slug: p.slug },
        { staleTime: 30_000, retry: false }
      )
    )
  );

  return (
    <PageShell>
      <PageHeader
        title={t("section.personalities")}
        description={t("personalities.description")}
      />
      <ListCard
        variant="flat"
        title={t("section.personalities")}
        count={personalities.data ? rows.length : null}
        loading={personalities.isLoading}
        isError={personalities.isError}
        onRetry={() => void personalities.refetch()}
        errorMessage={t("personalities.failed")}
        rowCount={rows.length}
        emptyMessage={t("personalities.empty")}
        skeletonRows={3}
      >
        <div className={GALLERY_GRID}>
          {rows.map((p, i) => {
            // The marks are facts only once the skills read answered.
            const parts = known ? personalityParts(p, known) : null;
            const agents = usage[i]?.data?.agents.length ?? 0;
            return (
              <GalleryCard
                key={p.id}
                href={personalityHref(p.slug)}
                Icon={PersonalityIcon}
                title={p.name}
                chip={
                  p.scope === "person" ? t("personality.onlyYou") : undefined
                }
                description={p.description ?? undefined}
                foot={
                  agents > 0 ||
                  (parts &&
                    (parts.skills.length > 0 || parts.rules.length > 0)) ? (
                    <span className="flex items-center gap-3">
                      {agents > 0 && (
                        <Mark
                          Icon={Bot}
                          label={t("personality.marks.agents", { n: agents })}
                          n={agents}
                        />
                      )}
                      {parts && parts.skills.length > 0 && (
                        <Mark
                          Icon={SkillIcon}
                          label={t("personality.marks.skills", {
                            n: parts.skills.length,
                          })}
                          n={parts.skills.length}
                        />
                      )}
                      {parts && parts.rules.length > 0 && (
                        <Mark
                          Icon={RuleIcon}
                          label={t("personality.marks.rules", {
                            n: parts.rules.length,
                          })}
                          n={parts.rules.length}
                        />
                      )}
                    </span>
                  ) : undefined
                }
              />
            );
          })}
        </div>
      </ListCard>
    </PageShell>
  );
}

/** A count with its icon; the words are its accessible name and tooltip. */
function Mark({
  Icon,
  label,
  n,
}: {
  Icon: typeof SkillIcon;
  label: string;
  n: number;
}) {
  return (
    <span
      className="inline-flex items-center gap-1 tabular-nums"
      role="img"
      title={label}
      aria-label={label}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {n}
    </span>
  );
}

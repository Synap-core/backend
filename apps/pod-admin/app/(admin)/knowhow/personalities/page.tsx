"use client";

/**
 * Know-how › Personalities — ways of working any agent can take on (founder,
 * 10 Dec 2026): one card each, its name, its one-line purpose, and what it
 * carries, each count in words ("2 skills · 1 rule"). It never changes access (said once,
 * on its page). Today's `personalities` rows (`personalities.list`: the
 * pod-wide ones and the reader's own; archived ones are never listed).
 *
 * How many agents hold each is a count on its card (`personalities.usedBy`,
 * lane W5a, backend#1848); its page lists them and the playbook steps that
 * name it.
 */

import { Button } from "@heroui/react";
import { Plus } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { HolderStack } from "../../../_lib/access/holder-stack";
import { GALLERY_GRID, GalleryCard } from "../../components/gallery-card";
import { ListCard, PageHeader } from "../../components/list-page";
import { PageShell } from "../../components/page-header";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import {
  livePersonalities,
  personalityHref,
  personalityParts,
  type KnowhowSkillSource,
} from "../../../_lib/knowhow/knowhow-model";
import { PersonalityForm } from "../_lib/personality-form";
import { PersonalityIcon } from "../../../_lib/knowhow/knowhow-parts";

export default function PersonalitiesPage() {
  const t = useT(KNOWHOW_CATALOGS);
  const personalities = trpc.personalities.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  const skills = useAllSkills({ includeExpired: true });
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

  const [creating, setCreating] = useState(false);

  return (
    <PageShell>
      <PageHeader
        title={t("section.personalities")}
        description={t("personalities.description")}
        actions={
          <Button
            size="sm"
            color="primary"
            radius="md"
            startContent={<Plus className="h-4 w-4" aria-hidden />}
            onPress={() => setCreating(true)}
          >
            {t("personality.new")}
          </Button>
        }
      />
      {creating && <PersonalityForm onClose={() => setCreating(false)} />}
      <ListCard
        variant="flat"
        // The page's title already says it.
        hideTitle
        title={t("section.personalities")}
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
            const holders = usage[i]?.data?.agents ?? [];
            const agents = holders.length;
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
                // Each count says what it counts ("2 skills · 1 rule"),
                // never a bare icon and a number.
                foot={footOf(
                  [
                    agents > 0
                      ? t("personality.marks.agents", { n: agents })
                      : null,
                    parts && parts.skills.length > 0
                      ? t("personality.marks.skills", {
                          n: parts.skills.length,
                        })
                      : null,
                    parts && parts.rules.length > 0
                      ? t("personality.marks.rules", { n: parts.rules.length })
                      : null,
                  ],
                  // Who holds it, as the one avatar stack; the words say how many.
                  <HolderStack
                    holders={holders.map((a) => ({
                      id: a.agentUserId,
                      name: a.name?.trim() || t("personality.unnamedAgent"),
                      kind: "agent" as const,
                      ai: Boolean(a.synapAi),
                    }))}
                    label={t("personality.marks.agents", { n: agents })}
                  />
                )}
              />
            );
          })}
        </div>
      </ListCard>
    </PageShell>
  );
}

/** The card's counts in words, one line; nothing when it counts nothing. */
function footOf(parts: ReadonlyArray<string | null>, stack?: ReactNode) {
  const words = parts.filter((p): p is string => Boolean(p));
  return words.length > 0 ? (
    <span className="inline-flex flex-wrap items-center gap-2">
      {stack}
      <span className="tabular-nums">{words.join(" · ")}</span>
    </span>
  ) : undefined;
}

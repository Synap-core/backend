"use client";

/**
 * Know-how › Skills — every INSTRUCTION skill the reader can see (founder,
 * 10–11 Dec 2026): know-how an agent loads when the work calls for it. They
 * moved out of Tools, which keeps what runs (capabilities, code). Rules are
 * skills too and live under Rules (`isKnowhowSkill`).
 *
 * One filter row: search and ONE Where chip whose values are the scopes the
 * skills are in. Each row: its name, where it applies, how it reaches an
 * agent ("Every turn" / "When it fits", and the space's "when" line), and Off
 * only when it is off. A row opens the skill's page (`/knowhow/skills/<id>`;
 * a member's, the `/open/skill/<id>` receiver). Receivers: `?where=`,
 * `?focus=<skill id>`.
 */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import {
  FilterChip,
  ListCard,
  ListToolbar,
  PageHeader,
} from "../../components/list-page";
import {
  ListSearch,
  useDebouncedQuery,
} from "../../components/list-search-box";
import { PageFallback, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { useConsoleRole } from "../../components/side-nav-role";
import { useFocusRow } from "../../components/use-focus-row";
import { useAllSkills } from "../../tools/_lib/use-all-skills";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import {
  knowhowHref,
  knowhowSkillsOf,
  matchesKnowhowSearch,
  turnOnHref,
  whereOptions,
  type KnowhowSkillSource,
} from "../../../_lib/knowhow/knowhow-model";
import {
  KnowhowEmpty,
  OffBanner,
  SkillLine,
  useWhereLabel,
} from "../../../_lib/knowhow/knowhow-parts";
import { KnowhowNewButton } from "../_lib/new-menu";

export default function SkillsPage() {
  return (
    <Suspense fallback={<PageFallback />}>
      <SkillsInner />
    </Suspense>
  );
}

function SkillsInner() {
  const t = useT(KNOWHOW_CATALOGS);
  const role = useConsoleRole();
  const params = useSearchParams();
  const where = params.get("where");
  const search = useDebouncedQuery();

  const skills = useAllSkills();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
    retry: false,
  });
  useEffect(() => {
    if (skills.error) redirectToLoginIfUnauthorized(skills.error);
  }, [skills.error]);

  const label = useWhereLabel(spaces.data);
  const rows = useMemo(
    () =>
      knowhowSkillsOf(
        (skills.skills ?? []) as readonly KnowhowSkillSource[],
        spaces.data ?? []
      ),
    [skills.skills, spaces.data]
  );
  const shown = rows.filter(
    (r) =>
      (!where || r.where === where) && matchesKnowhowSearch(r, search.query)
  );
  const offRows = rows.filter((r) => !r.on);
  useFocusRow({ ready: !skills.isLoading });

  // A fresh pod: one invitation, no search or filter over nothing.
  const none = !skills.isLoading && !skills.isError && rows.length === 0;

  return (
    <PageShell>
      <PageHeader
        title={t("section.skills")}
        description={t("skills.description")}
        actions={
          none || role !== "admin" ? undefined : (
            <KnowhowNewButton only="skill" />
          )
        }
      />

      {/* A failed read: the shared failed-read line where the list would be
          (no search, filter or count over a list that did not load). */}
      {skills.isError ? (
        <ResourceRowError
          message={t("skills.failed")}
          onRetry={skills.refetch}
        />
      ) : (
        <>
          {!none && (
            <ListToolbar
              search={
                <ListSearch
                  value={search.input}
                  onChange={search.setInput}
                  label={t("skills.search")}
                  className=""
                />
              }
              filters={
                <FilterChip
                  label={t("filter.where")}
                  allLabel={t("filter.anywhere")}
                  param="where"
                  value={where}
                  options={whereOptions(rows, label)}
                />
              }
            />
          )}

          {/* An off skill reaches no agent: say which, with the one door that
          turns it on after its words are read (an admin's door). */}
          {role === "admin" && offRows.length > 0 && (
            // Apart from the list under it, never touching its card.
            <div className="mb-3">
              <OffBanner
                lead={
                  offRows.length === 1 ? (
                    <>
                      <b className="font-medium">{offRows[0]!.name}</b>{" "}
                      {t("skills.offOne")}
                    </>
                  ) : (
                    <>
                      {t("skills.offMany", { n: offRows.length })}{" "}
                      <span className="inline-flex flex-wrap gap-x-3">
                        {offRows.map((row) => (
                          // Each opens its own words, then turns on.
                          <Link
                            key={row.id}
                            href={turnOnHref(role, row.id)}
                            className="rounded-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                          >
                            {row.name}
                          </Link>
                        ))}
                      </span>
                    </>
                  )
                }
                detail={t("skills.offWhy")}
                href={
                  offRows.length === 1 ? turnOnHref(role, offRows[0]!.id) : null
                }
              />
            </div>
          )}

          <ListCard
            title={t("skills.list")}
            count={skills.isLoading || skills.capped ? null : shown.length}
            loading={skills.isLoading}
            isError={false}
            onRetry={skills.refetch}
            errorMessage={t("skills.failed")}
            rowCount={shown.length}
            emptyMessage={
              none ? (
                // A member cannot write one here: EXPLAIN, with no action.
                <KnowhowEmpty
                  title={t("skills.empty")}
                  hint={
                    role === "admin"
                      ? t("skills.empty.hint")
                      : t("skills.empty.member")
                  }
                  action={
                    role === "admin" ? (
                      <KnowhowNewButton only="skill" />
                    ) : undefined
                  }
                />
              ) : search.query ? (
                t("skills.none", { query: search.query })
              ) : (
                t("skills.noneHere")
              )
            }
            skeletonRows={5}
            footer={
              skills.capped ? (
                <p className="px-1 pt-3 text-[12px] text-foreground/65">
                  {t("skills.partial", { count: skills.shown })}
                </p>
              ) : undefined
            }
          >
            <div className="-mx-2 divide-y divide-foreground/[0.05]">
              {shown.map((row) => (
                <SkillLine
                  key={row.id}
                  row={row}
                  where={label(row.where)}
                  href={knowhowHref(role, "skill", row.id)}
                />
              ))}
            </div>
          </ListCard>
        </>
      )}
    </PageShell>
  );
}

"use client";

/**
 * Data for a member: the types of the records they can see, as tiles
 * (`kind-tiles.tsx`), over the one list they filter.
 */
import { Button } from "@heroui/react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PageHeader, PageShell } from "../../components/page-header";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { entitiesFilterFrom } from "../../entities/filter-params";
import {
  KIND_TILE_CAP,
  shownKinds,
} from "../../entities/_lib/member-entities-model";
import { MemberEntityList } from "../../entities/_lib/member-entity-list";
import { useMemberKinds } from "../../entities/_lib/use-member-kinds";
import { DATA_CATALOGS } from "./copy";
import { KindTiles } from "./kind-tiles";

export function MemberDataPage() {
  const params = useSearchParams();
  const initial = entitiesFilterFrom(params);
  return (
    <MemberData
      key={`${initial.space ?? ""}|${initial.kind}`}
      initial={initial}
    />
  );
}

function MemberData({
  initial,
}: {
  initial: { space: string | null; kind: string };
}) {
  const t = useT(DATA_CATALOGS);
  const [kind, setKind] = useState(initial.kind);
  const [showAll, setShowAll] = useState(false);
  const kinds = useMemberKinds();
  const shown = shownKinds(kinds.kinds, showAll, kind);

  return (
    <PageShell width="wide">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="flex flex-col gap-8">
        {/* No record of any type: no section, the list below says so. */}
        {(kinds.isLoading || kinds.isError || kinds.kinds.length > 0) && (
          <SectionCard variant="flat" title={t("types")}>
            {kinds.isError ? (
              <ResourceRowError
                message={t("types.failed")}
                onRetry={kinds.refetch}
              />
            ) : kinds.isLoading ? (
              <ResourceRowSkeleton count={2} />
            ) : (
              <KindTiles kinds={shown} selected={kind} onSelect={setKind} />
            )}
            {kinds.kinds.length > KIND_TILE_CAP && (
              <Button
                size="sm"
                variant="light"
                radius="md"
                className="self-start"
                aria-expanded={showAll}
                onPress={() => setShowAll(!showAll)}
              >
                {showAll ? t("types.fewer") : t("types.all")}
              </Button>
            )}
          </SectionCard>
        )}
        <MemberEntityList
          kind={kind}
          onKindChange={setKind}
          initialSpace={initial.space}
          kinds={kinds.kinds}
          title={t("records")}
          heading
        />
      </div>
    </PageShell>
  );
}

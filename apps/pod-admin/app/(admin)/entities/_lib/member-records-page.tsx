"use client";

/**
 * A member's records, on Entities and on Data: the one list of what they can
 * see, and with `tiles` (Data) its types first, each filtering the list
 * (`data/_lib/kind-tiles.tsx`). Links keep the admin page's params
 * (`?space=`, `?kind=`, `?focus=`); the page is keyed by them, so a second
 * link starts from its own filters.
 */
import { Button } from "@heroui/react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PageHeader, PageShell } from "../../components/page-header";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { DATA_CATALOGS } from "../../data/_lib/copy";
import { KindTiles } from "../../data/_lib/kind-tiles";
import { ENTITIES_CATALOGS } from "../copy";
import { entitiesFilterFrom, keepEntitiesFilter } from "../filter-params";
import { MemberEntityList } from "./member-entity-list";
import { KIND_TILE_CAP, shownKinds } from "./member-entities-model";
import { useMemberKinds } from "./use-member-kinds";

export function MemberRecordsPage({ tiles = false }: { tiles?: boolean }) {
  const params = useSearchParams();
  const initial = entitiesFilterFrom(params);
  return <MemberRecords initial={initial} tiles={tiles} />;
}

function MemberRecords({
  initial,
  tiles,
}: {
  initial: { space: string | null; kind: string };
  tiles: boolean;
}) {
  const t = useT(ENTITIES_CATALOGS);
  const td = useT(DATA_CATALOGS);
  const [kind, setKindState] = useState(initial.kind);
  const [space, setSpaceState] = useState(initial.space);
  // Another link to this page changes the filter; one's own choice already has.
  useEffect(() => {
    setKindState(initial.kind);
    setSpaceState(initial.space);
  }, [initial.kind, initial.space]);
  // The choice is in the address, so a reload or coming back keeps it.
  const setKind = (next: string) => {
    setKindState(next);
    keepEntitiesFilter({ space, kind: next });
  };
  const setSpace = (next: string | null) => {
    setSpaceState(next);
    keepEntitiesFilter({ space: next, kind });
  };
  const [showAll, setShowAll] = useState(false);
  const kinds = useMemberKinds(space);
  const failed = kinds.isError && (
    <ResourceRowError
      message={tiles ? td("types.failed") : t("member.kindsFailed")}
      onRetry={kinds.refetch}
    />
  );

  return (
    <PageShell width="wide">
      <PageHeader
        title={tiles ? td("title") : t("title")}
        description={tiles ? td("description") : t("member.description")}
      />
      <div className={`flex flex-col ${tiles ? "gap-8" : "gap-4"}`}>
        {!tiles && failed}
        {/* No record of any type: no section, the list below says so. */}
        {tiles &&
          (kinds.isLoading || kinds.isError || kinds.kinds.length > 0) && (
            <SectionCard variant="flat" title={td("types")}>
              {failed ||
                (kinds.isLoading ? (
                  <ResourceRowSkeleton count={2} />
                ) : (
                  <KindTiles
                    kinds={shownKinds(kinds.kinds, showAll, kind)}
                    selected={kind}
                    onSelect={setKind}
                  />
                ))}
              {kinds.kinds.length > KIND_TILE_CAP && (
                <Button
                  size="sm"
                  variant="light"
                  radius="md"
                  className="self-start"
                  aria-expanded={showAll}
                  onPress={() => setShowAll(!showAll)}
                >
                  {showAll ? td("types.fewer") : td("types.all")}
                </Button>
              )}
            </SectionCard>
          )}
        <MemberEntityList
          kind={kind}
          onKindChange={setKind}
          space={space}
          onSpaceChange={setSpace}
          kinds={kinds.kinds}
          title={tiles ? td("records") : t("title")}
          heading={tiles}
        />
      </div>
    </PageShell>
  );
}

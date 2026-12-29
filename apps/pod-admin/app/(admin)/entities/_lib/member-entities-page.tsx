"use client";

/**
 * Entities for a member: the records they can see, in one list. Links keep
 * the admin page's params (`?space=`, `?kind=`, `?focus=`); it is keyed by
 * them, so a second link starts from its own filters.
 */
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PageHeader, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";
import { ENTITIES_CATALOGS } from "../copy";
import { entitiesFilterFrom } from "../filter-params";
import { MemberEntityList } from "./member-entity-list";
import { useMemberKinds } from "./use-member-kinds";

export function MemberEntitiesPage() {
  const params = useSearchParams();
  const initial = entitiesFilterFrom(params);
  return (
    <MemberEntities
      key={`${initial.space ?? ""}|${initial.kind}`}
      initial={initial}
    />
  );
}

function MemberEntities({
  initial,
}: {
  initial: { space: string | null; kind: string };
}) {
  const t = useT(ENTITIES_CATALOGS);
  const [kind, setKind] = useState(initial.kind);
  const kinds = useMemberKinds();
  return (
    <PageShell width="wide">
      <PageHeader title={t("title")} description={t("member.description")} />
      <div className="flex flex-col gap-4">
        {kinds.isError && (
          <ResourceRowError
            message={t("member.kindsFailed")}
            onRetry={kinds.refetch}
          />
        )}
        <MemberEntityList
          kind={kind}
          onKindChange={setKind}
          initialSpace={initial.space}
          kinds={kinds.kinds}
          title={t("title")}
        />
      </div>
    </PageShell>
  );
}

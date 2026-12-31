"use client";

/**
 * "Members": what a service lists inside this record, in its order, 50 rows
 * at a time (`relations.members`). A record listed at two places is two rows,
 * one at each place. A link nobody ordered (one a person made) follows the
 * ordered ones.
 *
 * OMIT when the record carries no members (most records), and draw nothing
 * while the first read is in flight. A read that FAILED says so with its
 * retry, never "nothing in it": an empty answer and a failed read are
 * different facts. A parent whose members all left the list says it is empty;
 * one whose members are still being read says how many are here so far, and one
 * never read says they have not arrived, never that it is empty.
 *
 * Each row ends with a few of its own kind's fields (the pod chooses them), quiet.
 */

import { useState } from "react";
import { Button } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { SectionCard } from "../../(admin)/components/section-card";
import { openT } from "../../open/copy";
import { ObjectPageLink } from "../beside/beside-door";
import { kindIcon, kindLabel } from "./kind-icon";
import { objectPage } from "./content/markdown-model";
import {
  MEMBERS_PAGE,
  memberFacts,
  memberRows,
  membersCount,
  type MembersAnswer,
} from "./members-model";

const DOOR =
  "inline-flex min-w-0 items-center gap-1.5 rounded-sm type-caption [overflow-wrap:anywhere] text-foreground/80 underline decoration-foreground/25 underline-offset-2 hover:text-foreground hover:decoration-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

export function MembersSection({ entityId }: { entityId: string }) {
  const t = openT();
  const [pages, setPages] = useState(1);
  const reads = trpc.useQueries((q) =>
    Array.from({ length: pages }, (_, i) =>
      q.relations.members(
        { entityId, limit: MEMBERS_PAGE, offset: i * MEMBERS_PAGE },
        { retry: false, staleTime: 30_000 }
      )
    )
  );
  const labels = trpc.relations.listTypes.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60_000,
  });
  const first = reads[0];
  if (!first || first.isLoading) return null;
  // The first page failing is the section failing. A later page failing
  // leaves the rows already read where they are, with its own line below.
  if (first.isError) {
    return (
      <SectionCard variant="flat" title={t("members.title")}>
        <ResourceRowError
          message={t("members.failed")}
          onRetry={() => void first.refetch()}
        />
      </SectionCard>
    );
  }
  const laterFailed = reads.slice(1).find((r) => r.isError);
  const head = first.data as MembersAnswer | undefined;
  if (!head || head.types.length === 0) return null;

  const answers = reads.map((r) => r.data as MembersAnswer | undefined);
  const rows = memberRows(answers);
  const total = head.total;
  const count = membersCount(head, t);
  const loadingMore = reads.some((r) => r.isLoading);
  // The kind's word says something only when the rows are not all of one kind.
  const showKind = new Set(rows.map((m) => m.kind)).size > 1;
  const typeRows = labels.data?.types as
    ReadonlyArray<{ type: string; label?: string }> | undefined;
  const title =
    head.types.length === 1
      ? (typeRows?.find((x) => x.type === head.types[0])?.label ??
        t("members.title"))
      : t("members.title");

  return (
    <SectionCard variant="flat" title={title} count={count}>
      {rows.length === 0 ? (
        <p className="type-caption text-foreground/65">
          {head.filling
            ? t("members.notYet", { members: title.toLowerCase() })
            : t("members.empty")}
        </p>
      ) : (
        <ol className="flex flex-col" data-members>
          {rows.map((m) => {
            const Icon = kindIcon(m.kind);
            const href = objectPage("entity", m.entityId);
            const name = m.title.trim() || t("connected.untitled");
            const facts = memberFacts(m, head.fieldDefs);
            return (
              <li
                key={m.key}
                className="flex min-h-6 min-w-0 items-center gap-2 py-0.5"
              >
                <span
                  aria-hidden
                  className="w-8 shrink-0 text-right type-meta tabular-nums text-foreground/45"
                >
                  {m.position === null ? "" : m.position + 1}
                </span>
                <Icon
                  aria-hidden
                  className="h-4 w-4 shrink-0 text-foreground/50"
                />
                {href ? (
                  <ObjectPageLink href={href} className={DOOR}>
                    {name}
                  </ObjectPageLink>
                ) : (
                  <span className="type-caption text-foreground/60 [overflow-wrap:anywhere]">
                    {name}
                  </span>
                )}
                {showKind && (
                  <span className="shrink-0 type-meta text-foreground/50">
                    {kindLabel(m.kind)}
                  </span>
                )}
                {facts.length > 0 && (
                  <span
                    data-member-facts
                    className="ml-auto flex min-w-0 max-w-[50%] justify-end gap-3 type-meta text-foreground/60"
                  >
                    {facts.map((f) => (
                      <span
                        key={f.key}
                        title={`${f.label}: ${f.value}`}
                        className={
                          f.short
                            ? "shrink-0 whitespace-nowrap"
                            : "min-w-0 truncate"
                        }
                      >
                        {f.value}
                      </span>
                    ))}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {laterFailed && (
        <ResourceRowError
          compact
          message={t("members.moreFailed")}
          onRetry={() => void laterFailed.refetch()}
        />
      )}
      {rows.length < total && !laterFailed && (
        <Button
          size="sm"
          variant="light"
          radius="md"
          className="mt-1.5"
          isDisabled={loadingMore}
          onPress={() => setPages((n) => n + 1)}
        >
          {t("members.showMore", { shown: rows.length, n: total })}
        </Button>
      )}
    </SectionCard>
  );
}

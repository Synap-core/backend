"use client";

/**
 * The one field of a start's form that names a RECORD: choose one of the kind
 * the playbook works on, or name a new one. Nothing is written here; the form
 * answers which (`RecordAnswer`) and the start makes the new one.
 *
 * Only what the run door takes is listed: the run's own space and the records
 * every space shares. Typing narrows by name, and drops the choice: what is
 * chosen is always a row on screen. A new one is offered once the search has
 * answered for the words typed and nothing carries that very name.
 */
import { Input } from "@heroui/react";
import { FilePlus2, FileText } from "lucide-react";
import { useState } from "react";
import { TITLE_HARD_MAX } from "@synap-core/types/titles";
import {
  nounParams,
  resolveNoun,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../(admin)/components/resource-row";
import { formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { PickerList, PickerRow, useDebounced } from "../picker/picker";
import { COMMAND_BAR_CATALOGS } from "./copy";
import type { RecordAnswer, RecordNeed } from "./routes-model";

/** Rows listed before the person types to narrow. */
export const RECORD_ROWS = 5;
const SEARCH_DEBOUNCE_MS = 250;

export function RecordField({
  need,
  value,
  onChange,
  autoFocus = false,
}: {
  need: RecordNeed;
  value: RecordAnswer | null;
  onChange: (value: RecordAnswer | null) => void;
  autoFocus?: boolean;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  const [typed, setTyped] = useState("");
  const name = typed.trim();
  const query = useDebounced(name, SEARCH_DEBOUNCE_MS);
  const read = trpc.entities.list.useQuery(
    {
      profileSlug: need.kind,
      includeDescendants: true,
      workspaceId: need.workspaceId,
      includePodWide: true,
      limit: RECORD_ROWS,
      ...(query
        ? {
            filters: [
              { field: "title", operator: "contains" as const, value: query },
            ],
          }
        : {}),
    },
    { retry: false, staleTime: 15_000 }
  );
  const noun = nounParams(resolveNoun(need.kind));
  const label = t("ask.record.search", noun);
  const items = read.data?.items ?? [];
  const more = (read.data?.total ?? 0) - items.length;
  const taken = items.some(
    (r) => (r.title ?? "").trim().toLowerCase() === name.toLowerCase()
  );
  const mayCreate =
    name !== "" && name === query && read.data !== undefined && !taken;

  return (
    <div className="flex flex-col gap-2">
      <Input
        size="sm"
        autoFocus={autoFocus}
        maxLength={TITLE_HARD_MAX}
        label={label}
        value={typed}
        onValueChange={(v) => {
          setTyped(v);
          onChange(null);
        }}
      />
      {read.isError ? (
        <ResourceRowError
          compact
          message={t("ask.record.failed")}
          onRetry={() => void read.refetch()}
          retrying={read.isFetching}
        />
      ) : !read.data ? (
        <ResourceRowSkeleton count={2} />
      ) : (
        <>
          {items.length === 0 && (
            <p className="type-meta text-foreground/65">
              {query ? t("ask.record.noMatch") : t("ask.record.none", noun)}
            </p>
          )}
          {(items.length > 0 || mayCreate) && (
            <PickerList label={label}>
              {items.map((r) => (
                <PickerRow
                  key={r.id}
                  selected={
                    value !== null && "id" in value && value.id === r.id
                  }
                  icon={<FileText className="h-4 w-4" aria-hidden />}
                  name={r.title?.trim() || t("ask.record.untitled")}
                  meta={`${resolveObjectNoun(r.type)} · ${t(
                    "ask.record.updated",
                    { when: formatRelative(r.updatedAt) }
                  )}`}
                  onPress={() => onChange({ id: r.id })}
                />
              ))}
              {mayCreate && (
                <PickerRow
                  selected={value !== null && "create" in value}
                  icon={<FilePlus2 className="h-4 w-4" aria-hidden />}
                  name={t("ask.record.create", { name })}
                  meta={t("ask.record.new", noun)}
                  onPress={() => onChange({ create: name })}
                />
              )}
            </PickerList>
          )}
          {more > 0 && (
            <p className="type-meta text-foreground/65">
              {t("ask.record.more", { n: more })}
            </p>
          )}
        </>
      )}
    </div>
  );
}

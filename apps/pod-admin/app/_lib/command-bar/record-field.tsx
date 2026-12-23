"use client";

/**
 * The one field of a start's form that names a RECORD: choose one of the kind
 * the playbook works on, or name a new one. Nothing is written here; the form
 * answers which (`RecordAnswer`) and the start does it.
 *
 * ONE ENTITY, ROLES ON TOP: before a new one is offered, the pod is asked who
 * already has this very name (`entities.named`), across every kind the role
 * can sit on. A person who is already here is offered first, to be made a
 * lead; a second one with the same name is only made when asked for as such.
 *
 * Typing drops the choice: what is chosen is always a row on screen. A record
 * kept in another space is said in words, never a row that would be refused.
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
import type { RecordAnswer, RecordNeed, RecordOffer } from "./routes-model";

/** Rows listed; typing narrows them. Who already has the name is always one. */
export const RECORD_ROWS = 3;
const SEARCH_DEBOUNCE_MS = 250;

interface Row {
  id: string;
  name: string;
  meta: string;
  /** What to know before choosing it: a full line, never cut like `meta`. */
  asks?: string;
  answer: RecordAnswer;
}

const chosen = (row: RecordAnswer, value: RecordAnswer | null): boolean => {
  if (value === null) return false;
  if ("id" in row) return "id" in value && value.id === row.id;
  if ("attach" in row) return "attach" in value && value.attach === row.attach;
  return "create" in value;
};

export function RecordField({
  need,
  value,
  onChange,
  offer = null,
  autoFocus = false,
}: {
  need: RecordNeed;
  value: RecordAnswer | null;
  onChange: (value: RecordAnswer | null) => void;
  /** What the last try left: the record it made, and what that looks like. */
  offer?: RecordOffer | null;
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
  // Never answered from memory: a record made a second ago has the name too.
  const named = trpc.entities.named.useQuery(
    { title: query, profileSlug: need.kind, workspaceId: need.workspaceId },
    { enabled: query !== "", retry: false, staleTime: 0 }
  );
  const noun = { ...nounParams(resolveNoun(need.kind)) };
  const label = t("ask.record.search", noun);
  const untitled = t("ask.record.untitled");
  const settled = name === query;
  const known =
    settled && query !== "" && !named.isFetching ? named.data : null;

  /** One that is here without the role: choosing it gives it the role. */
  const asRole = (r: {
    id: string;
    title: string | null;
    kind: string;
  }): Row => {
    const kind = nounParams(resolveNoun(r.kind));
    return {
      id: r.id,
      name: r.title?.trim() || untitled,
      meta: resolveObjectNoun(r.kind),
      asks: t("ask.record.makeRole", {
        ...kind,
        name: r.title?.trim() || untitled,
        role: noun.obj,
        roleV: noun.objV,
      }),
      answer: { attach: r.id, name: r.title?.trim() || untitled },
    };
  };
  /** The same name with other accents: asked, never taken for the same one. */
  const asQuestion = (r: {
    id: string;
    title: string | null;
    kind: string;
    fit: string;
  }): Row => {
    const title = r.title?.trim() || untitled;
    const kind = { ...nounParams(resolveNoun(r.kind)) };
    return {
      id: r.id,
      name: t("ask.record.use", { name: title }),
      meta: resolveObjectNoun(r.kind),
      asks:
        r.fit === "needs_role"
          ? t("ask.record.isItThemRole", {
              ...kind,
              name: title,
              role: noun.obj,
              roleV: noun.objV,
            })
          : t("ask.record.isItThem", { ...kind, name: title }),
      answer:
        r.fit === "needs_role" ? { attach: r.id, name: title } : { id: r.id },
    };
  };
  const usable = (r: { workspaceId: string | null }) =>
    r.workspaceId === null || r.workspaceId === need.workspaceId;
  const items = read.data?.items ?? [];
  const elsewhere = [
    ...items.filter((r) => !usable(r)),
    ...(known?.records.filter((r) => r.fit === "other_space") ?? []),
  ];
  const all: Row[] = [
    ...(query === ""
      ? (offer?.rows.map((r) =>
          r.made || !need.role
            ? {
                id: r.id,
                name: r.title,
                meta: r.made
                  ? t("ask.record.justMade")
                  : resolveObjectNoun(r.kind),
                answer: { id: r.id },
              }
            : asRole(r)
        ) ?? [])
      : []),
    ...(known?.records.flatMap((r): Row[] =>
      r.fit === "other_space"
        ? []
        : r.near
          ? [asQuestion(r)]
          : r.fit === "needs_role"
            ? [asRole(r)]
            : [
                {
                  id: r.id,
                  name: r.title?.trim() || untitled,
                  meta: t("ask.record.sameName"),
                  answer: { id: r.id },
                },
              ]
    ) ?? []),
    ...items.filter(usable).map((r) => ({
      id: r.id,
      name: r.title?.trim() || untitled,
      meta: `${resolveObjectNoun(r.type)} · ${t("ask.record.updated", {
        when: formatRelative(r.updatedAt),
      })}`,
      answer: { id: r.id },
    })),
  ];
  const unique = all.filter(
    (r, i) => all.findIndex((x) => x.id === r.id) === i
  );
  // Those of this name, and what the last try left, are never cut.
  const first = all.length - items.filter(usable).length;
  const rows = unique.slice(0, Math.max(RECORD_ROWS, first));
  const listed = new Set(rows.map((r) => r.id));
  const more =
    (read.data?.total ?? 0) -
    items.filter((r) => listed.has(r.id) || !usable(r)).length;
  const failed = read.isError || (query !== "" && named.isError);
  const beside = known?.records.map((r) => r.id) ?? [];
  const twin =
    known?.waiting === true || known?.records.some((r) => !r.near) === true;
  const near = !twin && beside.length > 0;
  // Only once the pod has answered for this very name.
  const mayCreate = !failed && !!known && read.data !== undefined;
  const ready =
    !failed && read.data !== undefined && settled && (query === "" || !!known);

  return (
    <div className="flex flex-col gap-2">
      {offer && (
        <p className="type-meta text-foreground/80">
          {t(offer.note.key, { name: offer.note.name })}
        </p>
      )}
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
      {/* What the search found, for who does not see the rows appear. */}
      <p role="status" className="sr-only">
        {ready ? t("ask.record.found", { n: rows.length }) : ""}
      </p>
      {failed ? (
        <ResourceRowError
          compact
          message={t("ask.record.failed")}
          onRetry={() => {
            if (read.isError) void read.refetch();
            if (named.isError) void named.refetch();
          }}
          retrying={read.isFetching || named.isFetching}
        />
      ) : !read.data ? (
        <ResourceRowSkeleton count={2} />
      ) : (
        <>
          {ready &&
            rows.length === 0 &&
            !twin &&
            !near &&
            elsewhere.length === 0 && (
              <p className="type-meta text-foreground/65">
                {query === ""
                  ? t("ask.record.none", noun)
                  : known?.status === "unchecked"
                    ? t("ask.record.unchecked")
                    : t("ask.record.noMatch")}
              </p>
            )}
          {rows.map(
            (r) =>
              r.asks && (
                <p key={r.id} className="type-meta text-foreground/80">
                  {r.asks}
                </p>
              )
          )}
          {known?.waiting && (
            <p className="type-meta text-foreground/65">
              {t("ask.record.waiting", { name })}
            </p>
          )}
          {elsewhere.length > 0 && (
            <p className="type-meta text-foreground/65">
              {t("ask.record.elsewhere", {
                names: [
                  ...new Set(elsewhere.map((r) => r.title?.trim() || untitled)),
                ].join(", "),
              })}
            </p>
          )}
          {(rows.length > 0 || mayCreate) && (
            <PickerList label={label}>
              {rows.map((r) => (
                <PickerRow
                  key={r.id}
                  selected={chosen(r.answer, value)}
                  icon={<FileText className="h-4 w-4" aria-hidden />}
                  name={r.name}
                  meta={r.meta}
                  onPress={() => onChange(r.answer)}
                />
              ))}
              {mayCreate && (
                <PickerRow
                  selected={value !== null && "create" in value}
                  icon={<FilePlus2 className="h-4 w-4" aria-hidden />}
                  name={t(
                    twin
                      ? "ask.record.another"
                      : near
                        ? "ask.record.anyway"
                        : "ask.record.create",
                    { name }
                  )}
                  meta={t(twin ? "ask.record.second" : "ask.record.new", noun)}
                  onPress={() => onChange({ create: name, beside })}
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

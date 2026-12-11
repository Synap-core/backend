"use client";

/**
 * The Roles table: a row per role, the seven areas once as column headers,
 * each cell the ONE access mark (`AccessLevelMark`, bare: the column names
 * the area), and who holds it as an avatar stack. Groups are rows on a
 * surface tone. On a phone a table cannot compare columns, so each role is a
 * row with its line and its holders (rules/ui-rules "Tables").
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import {
  ACCESS_AREAS,
  type AccessAreaId,
  type AreaLevel,
} from "@synap-core/types/grants";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { MD_UP, useMediaQuery } from "../../../../lib/use-media-query";
import { ACCESS_CATALOGS } from "../../../_lib/access/copy";
import { areaWord } from "../../../_lib/access/access-view";
import { AccessLevelMark } from "../../../_lib/access/level-mark";
import { PERMISSIONS_CATALOGS } from "./copy";

export interface RolesTableRow {
  readonly key: string;
  readonly name: string;
  readonly tag?: string | null;
  readonly line: string;
  readonly levels: Readonly<Record<AccessAreaId, AreaLevel>>;
  /** Null = read-only (a person's role opens People). */
  readonly href: string | null;
  readonly holders: ReactNode;
}

export interface RolesTableGroup {
  readonly key: string;
  readonly label: string;
  readonly rows: readonly RolesTableRow[];
  /** Drawn under the group when it has no row (an INVITE), or a note. */
  readonly after?: ReactNode;
}

export function RolesTable({ groups }: { groups: readonly RolesTableGroup[] }) {
  const wide = useMediaQuery(MD_UP);
  return wide ? <WideTable groups={groups} /> : <PhoneList groups={groups} />;
}

function WideTable({ groups }: { groups: readonly RolesTableGroup[] }) {
  const t = useT(PERMISSIONS_CATALOGS);
  const ta = useT(ACCESS_CATALOGS);
  const locale = useConsoleLocale();
  const span = ACCESS_AREAS.length + 2;
  return (
    <div className="overflow-x-auto rounded-2xl ring-1 ring-inset ring-foreground/10">
      <table
        aria-label={t("roles.aria")}
        className="w-full border-separate border-spacing-0 text-[12.5px]"
      >
        <thead>
          <tr>
            <th
              scope="col"
              className="border-b border-foreground/[0.08] px-4 py-2.5 text-left font-medium text-foreground/65"
            >
              {t("roles.col.role")}
            </th>
            {ACCESS_AREAS.map((a) => (
              <th
                key={a.id}
                scope="col"
                className="w-[92px] border-b border-foreground/[0.08] px-2 py-2.5 text-left align-bottom font-normal text-foreground/65"
              >
                {areaWord(ta, a.id)}
              </th>
            ))}
            <th
              scope="col"
              className="border-b border-foreground/[0.08] px-4 py-2.5 text-right font-normal text-foreground/65"
            >
              {t("roles.col.heldBy")}
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.key}>
              <tr>
                <th
                  scope="colgroup"
                  colSpan={span}
                  className="border-b border-foreground/[0.06] bg-foreground/[0.03] px-4 py-2 text-left text-[12px] font-medium text-foreground/70"
                >
                  {g.label}
                  {g.rows.length > 0 ? (
                    <span className="ml-1.5 tabular-nums text-foreground/45">
                      {g.rows.length}
                    </span>
                  ) : null}
                </th>
              </tr>
              {g.rows.map((r) => (
                <tr
                  key={r.key}
                  className="transition-colors hover:bg-foreground/[0.03]"
                >
                  <th
                    scope="row"
                    className="border-b border-foreground/[0.06] px-4 py-2.5 text-left font-normal"
                  >
                    <span className="flex flex-col gap-0.5">
                      <span className="flex items-baseline gap-2">
                        {r.href ? (
                          <Link
                            href={r.href}
                            className="font-medium text-foreground underline-offset-2 hover:underline"
                          >
                            {r.name}
                          </Link>
                        ) : (
                          <span className="font-medium text-foreground">
                            {r.name}
                          </span>
                        )}
                        {r.tag ? (
                          <span className="text-[11.5px] text-foreground/55">
                            {r.tag}
                          </span>
                        ) : null}
                      </span>
                      <span className="line-clamp-1 text-[12px] text-foreground/60">
                        {r.line}
                      </span>
                    </span>
                  </th>
                  {ACCESS_AREAS.map((a) => (
                    <td
                      key={a.id}
                      className="border-b border-foreground/[0.06] px-2 py-2.5"
                    >
                      <AccessLevelMark
                        level={r.levels[a.id]}
                        bare
                        locale={locale}
                      />
                    </td>
                  ))}
                  <td className="border-b border-foreground/[0.06] px-4 py-2.5">
                    <span className="flex items-center justify-end gap-2 text-[12px] text-foreground/65">
                      {r.holders}
                    </span>
                  </td>
                </tr>
              ))}
              {g.after ? (
                <tr>
                  <td
                    colSpan={span}
                    className="border-b border-foreground/[0.06] px-4 py-3"
                  >
                    {g.after}
                  </td>
                </tr>
              ) : null}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PhoneList({ groups }: { groups: readonly RolesTableGroup[] }) {
  return (
    <div className="flex flex-col gap-5">
      {groups.map((g) => (
        <section
          key={g.key}
          aria-label={g.label}
          className="flex flex-col gap-2"
        >
          <h3 className="text-[12px] font-medium text-foreground/75">
            {g.label}
          </h3>
          <div className="flex flex-col divide-y divide-foreground/[0.06] rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10">
            {g.rows.map((r) => {
              const body = (
                <>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {r.name}
                      {r.tag ? (
                        <span className="ml-2 text-[11.5px] font-normal text-foreground/55">
                          {r.tag}
                        </span>
                      ) : null}
                    </span>
                    <span className="line-clamp-1 text-[12px] text-foreground/60">
                      {r.line}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-[12px] text-foreground/65">
                    {r.holders}
                  </span>
                </>
              );
              return r.href ? (
                <Link
                  key={r.key}
                  href={r.href}
                  className="flex min-h-12 items-center gap-3 px-4 py-2.5"
                >
                  {body}
                  <ChevronRight
                    aria-hidden
                    className="h-4 w-4 shrink-0 text-foreground/40"
                  />
                </Link>
              ) : (
                <div
                  key={r.key}
                  className="flex min-h-12 items-center gap-3 px-4 py-2.5"
                >
                  {body}
                </div>
              );
            })}
            {g.after ? <div className="px-4 py-3">{g.after}</div> : null}
          </div>
        </section>
      ))}
    </div>
  );
}

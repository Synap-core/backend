"use client";

/**
 * What a connection may reach, drawn: the scopes its provider granted as
 * chips (`describeReach`). Shared by the Sources list's drawer and the
 * Source page's rail.
 */

import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REACH_CATALOGS } from "./reach-copy";
import { describeReach, type ReachInput, type ScopeChip } from "./reach-model";

/** Every scope, with when the pod read them; the two "not" states say why. */
export function ReachDetail({ row }: { row: ReachInput }) {
  const t = useT(REACH_CATALOGS);
  const view = describeReach(row, Number.POSITIVE_INFINITY);
  if (view.state !== "listed") {
    const notReported = view.state === "not_reported";
    return (
      <div className="flex flex-col gap-0.5">
        <span className="text-[12.5px] text-foreground/85">
          {t(notReported ? "reach.notReported" : "reach.notRead")}
        </span>
        <span className="text-[11.5px] text-foreground/65">
          {t(notReported ? "reach.notReportedWhy" : "reach.notReadWhy")}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex flex-wrap items-center gap-1">
        {view.all.map((scope) => (
          <ScopeCode key={scope.value} scope={scope} />
        ))}
      </span>
      {row.scopesReadAt && (
        <span className="text-[11px] text-foreground/65">
          {t("reach.readAt", { when: formatRelative(row.scopesReadAt) })}
        </span>
      )}
    </div>
  );
}

/** A scope by its short name; the full scope as the provider wrote it on hover. */
export function ScopeCode({ scope }: { scope: ScopeChip }) {
  return (
    <code
      title={scope.value}
      className="rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-foreground/85"
    >
      {scope.label}
    </code>
  );
}

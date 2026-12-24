"use client";

/**
 * What a connection may reach, in plain words (`describeReach`): the areas
 * its provider granted, the scopes as written behind Details. Drawn in the
 * Source page's rail.
 */

import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { AdvancedPanel } from "../../../_lib/object/advanced-panel";
import { REACH_CATALOGS } from "./reach-copy";
import { describeReach, type ReachInput } from "./reach-model";

/** Every scope, with when the pod read them; the two "not" states say why. */
export function ReachDetail({ row }: { row: ReachInput }) {
  const t = useT(REACH_CATALOGS);
  const view = describeReach(row);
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
      <span className="text-[12.5px] text-foreground/85">
        {view.areas
          .map(({ area, readOnly }) =>
            readOnly
              ? t("reach.readOnly", { area: t(`reach.area.${area}`) })
              : t(`reach.area.${area}`)
          )
          .join(", ")}
      </span>
      {row.scopesReadAt && (
        <span className="text-[11px] text-foreground/65">
          {t("reach.readAt", { when: formatRelative(row.scopesReadAt) })}
        </span>
      )}
      {/* As the service wrote them, for whoever needs to check. */}
      <AdvancedPanel
        ids={[{ label: t("reach.raw"), value: view.scopes.join(" ") }]}
      />
    </div>
  );
}

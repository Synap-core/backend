"use client";

/**
 * The words of the one "Approve everything" confirm (`review-sweep-confirm.ts`
 * holds the counts): what it covers, how many, by type, which are pushes,
 * deploys or cannot be undone, what an approval of a release is, and how many
 * stay because they need the person.
 */

import { resolveReviewPackageLabel } from "@synap-core/types/vocabulary";
import { useT } from "../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import type { SweepScope } from "./review-groups";
import type { SweepConfirm } from "./review-sweep-confirm";

const CATALOGS = { en, fr };

export function SweepConfirmBody({
  confirm,
  scope,
}: {
  confirm: SweepConfirm;
  scope: SweepScope;
}) {
  const t = useT(CATALOGS);
  if (confirm.total === 0) {
    return <p>{t("sweep.confirm.nothing")}</p>;
  }
  const scopeLine =
    scope.kind === "all"
      ? t("sweep.confirm.scope.all")
      : scope.none
        ? t("sweep.confirm.scope.none")
        : scope.name
          ? t("sweep.confirm.scope.project", { name: scope.name })
          : t("sweep.confirm.scope.another");
  const named = [
    confirm.pushes > 0 && t("sweep.confirm.pushes", { n: confirm.pushes }),
    confirm.publishes > 0 &&
      t("sweep.confirm.publishes", { n: confirm.publishes }),
    confirm.deploys > 0 && t("sweep.confirm.deploys", { n: confirm.deploys }),
    confirm.ships > 0 && t("sweep.confirm.ships", { n: confirm.ships }),
    confirm.highRisk > 0 &&
      t("sweep.confirm.highRisk", { n: confirm.highRisk }),
  ].filter((line): line is string => typeof line === "string");
  const hasRelease =
    confirm.pushes + confirm.publishes + confirm.deploys + confirm.ships > 0;
  return (
    <div className="flex flex-col gap-3 text-foreground/85">
      <p>{scopeLine}</p>
      <div>
        <p className="font-medium text-foreground">
          {t("sweep.confirm.byType")}
        </p>
        <ul className="mt-1 flex flex-col gap-0.5">
          {confirm.byPackage.map((g) => (
            <li key={g.package}>
              {t("sweep.confirm.type", {
                label: resolveReviewPackageLabel(g.package),
                n: g.n,
              })}
            </li>
          ))}
        </ul>
      </div>
      {named.length > 0 && (
        <ul data-sweep-named="" className="flex flex-col gap-0.5 font-medium">
          {named.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {confirm.irreversible > 0 && (
        <div data-sweep-irreversible="">
          <p className="font-medium text-foreground">
            {t("sweep.confirm.irreversible", { n: confirm.irreversible })}
          </p>
          <ul className="mt-1 flex max-h-40 list-disc flex-col gap-0.5 overflow-y-auto pl-4">
            {confirm.irreversibleTitles.map((title, i) => (
              <li key={`${i}-${title}`} className="break-words">
                {title}
              </li>
            ))}
          </ul>
        </div>
      )}
      {hasRelease && <p>{t("sweep.confirm.recordsOnly")}</p>}
      <p>{t("sweep.confirm.each")}</p>
      {confirm.stays > 0 && (
        <p data-sweep-stays="">
          {t("sweep.confirm.stays", { n: confirm.stays })}
        </p>
      )}
      {confirm.unread > 0 && (
        <p data-sweep-unread="">
          {t("sweep.confirm.unread", { n: confirm.unread })}
        </p>
      )}
    </div>
  );
}

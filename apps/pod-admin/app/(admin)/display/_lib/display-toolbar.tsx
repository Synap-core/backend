"use client";

/**
 * The gallery / list switch above a place that keeps its own page and draws
 * a list (Views and boards, Single objects). The three console sections
 * (Looks, Cells, Pages) draw galleries of previews and have no switch
 * (founder-validated design, 6 Dec 2026: the Layout switch was cut); the
 * sidebar replaced the part switch.
 */
import { usePathname } from "next/navigation";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ViewSwitch } from "../../components/view-switch";
import { CATALOGS } from "./copy";
import { activeDisplayPlace, placeDrawsList } from "./display-tabs";
import { useDisplayLayout } from "./use-display-layout";

export function DisplayToolbarEnd() {
  const pathname = usePathname() ?? "";
  const place = activeDisplayPlace(pathname);
  if (place === null || !placeDrawsList(place)) return null;
  return (
    <div className="mb-4 flex justify-end">
      <DisplayLayoutSwitch />
    </div>
  );
}

/** The one gallery / list switch, kept per person. */
export function DisplayLayoutSwitch() {
  const t = useT(CATALOGS);
  const { layout, setLayout } = useDisplayLayout();
  return (
    <ViewSwitch
      view={layout}
      onChange={setLayout}
      labels={{
        aria: t("layout.label"),
        list: t("layout.list"),
        gallery: t("layout.gallery"),
      }}
    />
  );
}

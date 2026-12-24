"use client";

/**
 * The ONE gallery / list switch (Views, Documents, Pages, the attached
 * surfaces), kept per person (`useDisplayLayout`). The frame draws it in its
 * row of controls where a place draws a list (`placeDrawsList`); the two
 * collections outside the frame (Documents and Pages) draw it in their own.
 */
import { useT } from "../../../../lib/i18n/locale-provider";
import { ViewSwitch } from "../../components/view-switch";
import { CATALOGS } from "./copy";
import { useDisplayLayout } from "./use-display-layout";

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

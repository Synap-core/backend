"use client";

/**
 * The end of a Display place's ONE toolbar row (page-grammar §9: search, one
 * chip per filter, then the tabs or view switch): the part switch when the
 * tab has parts (Looks: each kind · single objects; Building blocks: cells ·
 * renderers), then the gallery / list switch when the place draws a list.
 * The frame's one toolbar row (`display-frame.tsx` `DisplayToolbar`) puts
 * this in its `tabs` slot, so the switches sit in the same spot on every
 * place and never in a second row.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ViewSwitch } from "../../components/view-switch";
import { CATALOGS } from "./copy";
import {
  activeDisplayPlace,
  activeDisplayTab,
  displayParts,
  displayTabHref,
  hasParts,
  placeDrawsList,
  type DisplayPlaceKey,
  type DisplayTabKey,
} from "./display-tabs";
import { useDisplayLayout } from "./use-display-layout";

export function DisplayToolbarEnd() {
  const pathname = usePathname() ?? "";
  const tab = activeDisplayTab(pathname);
  const place = activeDisplayPlace(pathname);
  const drawsList = place !== null && placeDrawsList(place);
  return (
    <div className="flex items-center gap-2">
      {tab && place && hasParts(tab) && (
        <DisplayPartSwitch tab={tab} active={place} />
      )}
      {drawsList && <DisplayLayoutSwitch />}
    </div>
  );
}

/** The parts of a tab: each a route, so each a link, the current one marked. */
export function DisplayPartSwitch({
  tab,
  active,
}: {
  tab: DisplayTabKey;
  active: DisplayPlaceKey;
}) {
  const t = useT(CATALOGS);
  return (
    <nav
      aria-label={t("parts.label")}
      className="inline-flex items-center gap-0.5 rounded-md bg-foreground/[0.04] p-0.5 ring-1 ring-inset ring-foreground/10"
    >
      {displayParts(tab).map((part) => {
        const current = part.key === active;
        return (
          <Link
            key={part.key}
            href={displayTabHref(part.key as DisplayPlaceKey)}
            aria-current={current ? "page" : undefined}
            className={[
              "inline-flex h-7 items-center rounded-[5px] px-2.5 text-[12px] font-medium transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              current
                ? "bg-foreground/[0.08] text-foreground"
                : "text-foreground/60 hover:text-foreground",
            ].join(" ")}
          >
            {part.label ? t(part.label) : null}
          </Link>
        );
      })}
    </nav>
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

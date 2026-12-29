"use client";

/** Page, Slides or PDF: which of the three is being set up. */

import { Tab, Tabs } from "@heroui/react";
import { useT } from "../../../lib/i18n/locale-provider";
import { PAGE_TYPES, type PageType } from "../object/content/made-page";
import { PERSONALIZE_CATALOGS } from "./copy";
import type { PanelMove } from "./personalize-model";
import { typeWord } from "./words";

export function TypeTabs({
  type,
  onMove,
}: {
  type: PageType;
  onMove: (move: PanelMove) => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  return (
    <Tabs
      size="sm"
      variant="underlined"
      aria-label={t("type.label")}
      selectedKey={type}
      onSelectionChange={(key) => onMove({ do: "type", type: key as PageType })}
    >
      {PAGE_TYPES.map((each) => (
        <Tab key={each} title={typeWord(t, each)} />
      ))}
    </Tabs>
  );
}

"use client";

/** "Ready-made spaces": the Marketplace's templates, over the page. */
import { Button } from "@heroui/react";
import Link from "next/link";
import { navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { OpensMarketplace } from "../../marketplace/_lib/marketplace-link";
import { CATALOGS } from "./copy";

export function ReadyMadeButton() {
  const t = useT(CATALOGS);
  return (
    <OpensMarketplace request={() => ({ filter: { kind: "template" } })}>
      <Button
        as={Link}
        href={navHref("marketplace")}
        size="sm"
        variant="flat"
        radius="md"
      >
        {t("readyMade")}
      </Button>
    </OpensMarketplace>
  );
}

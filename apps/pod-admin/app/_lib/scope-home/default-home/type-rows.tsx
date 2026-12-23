"use client";

/** A space's own types, one door each, the most used first; capped. */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { Box } from "lucide-react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ResourceRow } from "../../../(admin)/components/resource-row";
import { kindHref } from "../../../(admin)/kinds/_lib/kind-cards-model";
import { glyphIcon } from "../../object/kind-icon";
import { DEFAULT_HOME_CATALOGS } from "./copy";
import { byCount, HOME_ROWS, type HomeType } from "./model";

export function TypeRows({ types }: { types: HomeType[] }) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const router = useRouter();
  const { rows, more } = useCapped(byCount(types));
  return (
    <>
      {rows.map((x) => (
        <ResourceRow
          key={x.slug}
          Icon={(x.icon && glyphIcon(x.icon)) || Box}
          primary={x.name}
          secondary={
            x.count > 0 ? t("type.records", { n: x.count }) : t("type.empty")
          }
          onSelect={() => router.push(kindHref(x.slug))}
        />
      ))}
      {more}
    </>
  );
}

/** The first rows of a list, and the quiet act that shows them all. */
export function useCapped<T>(all: T[]) {
  const t = useT(DEFAULT_HOME_CATALOGS);
  const [open, setOpen] = useState(false);
  const capped = !open && all.length > HOME_ROWS;
  return {
    rows: capped ? all.slice(0, HOME_ROWS) : all,
    more: capped ? (
      <Button
        size="sm"
        variant="light"
        radius="md"
        className="self-start"
        onPress={() => setOpen(true)}
      >
        {t("showAll", { n: all.length })}
      </Button>
    ) : null,
  };
}

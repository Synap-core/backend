"use client";

/**
 * "All types (124)": the door to the types a space does not use, for any list
 * that `foldTypes` split. A disclosure: the button keeps its place and the
 * focus, and the rest opens under it. It starts closed each time it is drawn
 * and remembers nothing.
 */
import { useId, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { SPACE_TYPES_CATALOGS } from "./copy";

export function AllTypesFold({
  total,
  children,
}: {
  /** Every type of the list, the ones already shown included. */
  total: number;
  /** The folded types, drawn as the list draws its own. */
  children: ReactNode;
}) {
  const t = useT(SPACE_TYPES_CATALOGS);
  const [open, setOpen] = useState(false);
  const id = useId();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="flex flex-col gap-3">
      <Button
        size="sm"
        variant="light"
        radius="md"
        className="self-start"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        startContent={<Chevron size={14} aria-hidden />}
        onPress={() => setOpen((o) => !o)}
      >
        {t("fold.all", { n: total })}
      </Button>
      {false && <div id={id}>{children}</div>}
    </div>
  );
}

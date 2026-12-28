"use client";

/**
 * `MakePageDoor` — the quiet "Make a page" entry for a document, with the
 * sheet it opens. One component, one line wherever a document has a door:
 * the document page uses it today; the document's menu, the command bar and
 * the Pages empty state ("Start from a document", after its picker) render
 * `MakePageSheet` itself with the document they hold.
 */

import { useState } from "react";
import { Button } from "@heroui/react";
import { FilePlus2 } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { MAKE_PAGE_CATALOGS } from "./copy";
import { MakePageSheet } from "./make-page-sheet";

export function MakePageDoor({
  documentId,
  title,
}: {
  documentId: string;
  title: string;
}) {
  const t = useT(MAKE_PAGE_CATALOGS);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="flat"
        startContent={<FilePlus2 className="h-4 w-4" aria-hidden />}
        onPress={() => setOpen(true)}
      >
        {t("door.label")}
      </Button>
      <MakePageSheet
        isOpen={open}
        onClose={() => setOpen(false)}
        documentId={documentId}
        title={title}
      />
    </>
  );
}

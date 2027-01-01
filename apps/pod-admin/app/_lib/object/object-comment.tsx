"use client";

/**
 * Comment on a saved view or a page, from the page that shows it: one icon
 * beside Share, opening the comment box every screen uses (`CommentPanel`).
 * The comment goes in the thing's own conversation. A text document has its
 * comments in its editor's margin, so it never draws this one.
 */

import { useCallback, useRef, useState } from "react";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@heroui/react";
import { MessageSquare } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./content/local-pack/copy";
import { CommentPanel } from "./content/local-pack/local-pack-comment";
import type { ObjectCommentTarget } from "./content/local-pack/local-pack-comment-model";

const CATALOGS = { en, fr };

export function ObjectComment({
  object,
  overlay = false,
}: ObjectCommentTarget & {
  /** A window control over a page cell (`page-window.ts`). */
  overlay?: boolean;
}) {
  const t = useT(CATALOGS);
  const [open, setOpen] = useState(false);
  // A picture's full-size viewer takes the focus from inside the popover.
  const viewing = useRef(false);
  const onViewerChange = useCallback((next: boolean) => {
    viewing.current = next;
  }, []);
  return (
    <Popover
      placement="bottom-end"
      isOpen={open}
      onOpenChange={(next) => {
        if (next || !viewing.current) setOpen(next);
      }}
    >
      <PopoverTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius={overlay ? "full" : "md"}
          aria-label={t("localPack.comment")}
          title={t("localPack.comment")}
          className={overlay ? "bg-background/80 backdrop-blur-sm" : "shrink-0"}
          data-object-comment={object.type}
        >
          <MessageSquare aria-hidden className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label={t("localPack.comment")}
        className="w-80 max-w-[92vw] p-0"
      >
        <CommentPanel target={{ object }} onViewerChange={onViewerChange} />
      </PopoverContent>
    </Popover>
  );
}
